const test = require('node:test');
const assert = require('node:assert/strict');
const dgram = require('node:dgram');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLanDropServer, isPrivateOrLocalOrigin, decodeFilename } = require('../app');
const { getLanAddresses, getLanSignature } = require('../network');

test('LanDrop 后端核心流程与安全防护集成测试', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'landrop-test-'));
  const srv = createLanDropServer({
    dataDir: tmpDir,
    port: 0,
    enableDiscovery: false,
    onOpenFolder: () => {},
  });
  const info = await srv.start();
  const baseUrl = `http://127.0.0.1:${info.port}`;

  try {
    // 0. 公开探活接口检查（包含 serverId、version、addresses）
    const pingRes = await fetch(`${baseUrl}/api/ping`);
    assert.equal(pingRes.status, 200);
    const pingData = await pingRes.json();
    assert.equal(pingData.app, 'landrop-console');
    assert.ok(pingData.serverId && typeof pingData.serverId === 'string');
    assert.ok(pingData.version);
    assert.ok(Array.isArray(pingData.addresses) && pingData.addresses.length > 0);

    // 1. 安全检查：拦截公网恶意 Origin，放行本地/内网/Tailscale/.local/null Origin
    const evilRes = await fetch(`${baseUrl}/api/auth/status`, {
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(evilRes.status, 403);
    assert.equal(isPrivateOrLocalOrigin('null'), true);
    assert.equal(isPrivateOrLocalOrigin('http://macbook.local:17890'), true);
    assert.equal(isPrivateOrLocalOrigin('http://100.64.10.20:17890'), true);
    assert.equal(isPrivateOrLocalOrigin('http://169.254.1.2:17890'), true);
    assert.equal(isPrivateOrLocalOrigin('http://[fd12:3456::1]:17890'), true);
    assert.equal(isPrivateOrLocalOrigin('http://[fe80::1]:17890'), true);
    assert.equal(isPrivateOrLocalOrigin('https://evil.example.com'), false);

    // 2. 本机自动认证 + 安全响应头 + serverId / canOpenFolder 检查
    const statusRes = await fetch(`${baseUrl}/api/auth/status`);
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(statusRes.headers.get('x-frame-options'), 'DENY');
    const status = await statusRes.json();
    assert.equal(status.authenticated, true);
    assert.equal(status.isHost, true);
    assert.equal(status.canOpenFolder, true);
    assert.equal(status.serverId, pingData.serverId);

    // 2.1 /api/server-info 检查 serverId 与过期/非法 ?ip= 回退保护
    const serverInfoRes = await fetch(`${baseUrl}/api/server-info`);
    const serverInfo = await serverInfoRes.json();
    assert.equal(serverInfo.serverId, pingData.serverId);
    assert.match(serverInfo.pairCode, /^\d{6}$/);
    assert.ok(serverInfo.qrDataUrl.startsWith('data:image/png;base64,'));

    const staleIpRes = await fetch(`${baseUrl}/api/server-info?ip=192.168.250.251`);
    const staleInfo = await staleIpRes.json();
    assert.equal(staleInfo.selectedIp, staleInfo.addresses[0].address);
    assert.ok(!staleInfo.pairUrl.includes('192.168.250.251'));

    // 3. 模拟手机配对成功
    const okPair = await fetch(`${baseUrl}/api/auth/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairCode: serverInfo.pairCode, deviceName: '测试 iPhone' }),
    });
    assert.equal(okPair.status, 200);
    const paired = await okPair.json();
    assert.ok(paired.token);
    assert.equal(paired.device.name, '测试 iPhone');

    // 手机访问 /api/auth/status 时 canOpenFolder 为 false
    const phoneStatusRes = await fetch(`${baseUrl}/api/auth/status`, {
      headers: { 'X-Device-Token': paired.token },
    });
    const phoneStatus = await phoneStatusRes.json();
    assert.equal(phoneStatus.isHost, false);
    assert.equal(phoneStatus.canOpenFolder, false);
    assert.equal(phoneStatus.serverId, pingData.serverId);

    // 4. 安全检查：非主机设备调用主机管理接口被拒绝 (403)
    const phoneSetRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Device-Token': paired.token,
      },
      body: JSON.stringify({ authMode: 'open' }),
    });
    assert.equal(phoneSetRes.status, 403);

    const phoneDelDev = await fetch(`${baseUrl}/api/devices/${paired.device.id}`, {
      method: 'DELETE',
      headers: { 'X-Device-Token': paired.token },
    });
    assert.equal(phoneDelDev.status, 403);

    // 5. 分类管理 + 多对话管理 + 非法 categoryId 返回 400
    const badConvRes = await fetch(`${baseUrl}/api/conversations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '非法分类对话', categoryId: 'cat-nonexistent' }),
    });
    assert.equal(badConvRes.status, 400);

    const catRes = await fetch(`${baseUrl}/api/categories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '报销发票', color: '#ef4444' }),
    });
    assert.equal(catRes.status, 201);
    const cat = await catRes.json();

    const convRes = await fetch(`${baseUrl}/api/conversations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '2026 差旅票据',
        icon: '🧾',
        categoryId: cat.id,
        pinned: true,
      }),
    });
    assert.equal(convRes.status, 201);
    const conv = await convRes.json();

    const badPatchConv = await fetch(`${baseUrl}/api/conversations/${conv.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ categoryId: 'cat-missing-999' }),
    });
    assert.equal(badPatchConv.status, 400);

    // 6. 发送文字消息 + 全局搜索
    const textRes = await fetch(`${baseUrl}/api/conversations/${conv.id}/messages/text`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '高铁票 358 元 https://example.com' }),
    });
    assert.equal(textRes.status, 201);
    const { message: textMsg } = await textRes.json();

    const searchRes = await fetch(
      `${baseUrl}/api/search?q=${encodeURIComponent('高铁票')}`
    );
    const { results } = await searchRes.json();
    assert.equal(results.length, 1);
    assert.equal(results[0].id, textMsg.id);

    // 7. 上传中文文件名图片（允许 inline）+ 上传恶意 SVG（强制 attachment 防 XSS）
    const form = new FormData();
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const evilSvg = Buffer.from('<svg onload="alert(1)"></svg>');
    form.append('files', new Blob([fakePng], { type: 'image/png' }), '测试原图照片.png');
    form.append('files', new Blob([evilSvg], { type: 'image/svg+xml' }), '恶意脚本.svg');

    const upRes = await fetch(`${baseUrl}/api/conversations/${conv.id}/messages/upload`, {
      method: 'POST',
      body: form,
    });
    assert.equal(upRes.status, 201);
    const { messages: uploaded } = await upRes.json();
    assert.equal(uploaded.length, 2);

    const pngMsg = uploaded.find((m) => m.file_name === '测试原图照片.png');
    const svgMsg = uploaded.find((m) => m.file_name === '恶意脚本.svg');
    assert.equal(pngMsg.type, 'image');
    assert.equal(svgMsg.type, 'file');

    const dlPng = await fetch(`${baseUrl}/api/files/${pngMsg.id}`);
    assert.equal(dlPng.status, 200);
    assert.ok(dlPng.headers.get('content-disposition').startsWith('inline;'));
    assert.equal(dlPng.headers.get('content-security-policy'), "default-src 'none'; sandbox");
    assert.deepEqual(Buffer.from(await dlPng.arrayBuffer()), fakePng);

    const dlSvg = await fetch(`${baseUrl}/api/files/${svgMsg.id}`);
    assert.equal(dlSvg.status, 200);
    assert.ok(dlSvg.headers.get('content-disposition').startsWith('attachment;'));
    assert.equal(dlSvg.headers.get('content-type'), 'application/octet-stream');

    // 8. 存储统计接口校验
    const statsRes = await fetch(`${baseUrl}/api/stats`);
    assert.equal(statsRes.status, 200);
    const stats = await statsRes.json();
    assert.equal(stats.fileCount, 2);
    assert.equal(stats.totalBytes, fakePng.length + evilSvg.length);

    // 9. 转发消息 + 主机重命名与撤销设备
    const fwdRes = await fetch(`${baseUrl}/api/messages/${pngMsg.id}/forward`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetConversationId: 'conv-default' }),
    });
    assert.equal(fwdRes.status, 201);

    const renameRes = await fetch(`${baseUrl}/api/devices/${paired.device.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '主力 iPhone 16' }),
    });
    assert.equal(renameRes.status, 200);

    const delDevRes = await fetch(`${baseUrl}/api/devices/${paired.device.id}`, {
      method: 'DELETE',
    });
    assert.equal(delDevRes.status, 200);

    // 10. 安全检查：配对码连续输错 5 次触发 429 锁定
    for (let i = 0; i < 5; i++) {
      const r = await fetch(`${baseUrl}/api/auth/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairCode: '000000', deviceName: '爆破测试' }),
      });
      assert.equal(r.status, 403);
    }
    const lockedRes = await fetch(`${baseUrl}/api/auth/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairCode: serverInfo.pairCode, deviceName: '爆破测试' }),
    });
    assert.equal(lockedRes.status, 429);
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Range 断点续传、HEAD、ETag/304 与 RFC 5987 Content-Disposition 完整测试', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'landrop-range-'));
  const srv = createLanDropServer({ dataDir: tmpDir, port: 0, enableDiscovery: false });
  const info = await srv.start();
  const baseUrl = `http://127.0.0.1:${info.port}`;

  try {
    const payload = Buffer.from('0123456789ABCDEF'); // 16 bytes
    const fileName = '报告(最终版)*中文!.mp4';
    const form = new FormData();
    form.append('files', new Blob([payload], { type: 'video/mp4' }), fileName);

    const upRes = await fetch(`${baseUrl}/api/conversations/conv-default/upload`, {
      method: 'POST',
      body: form,
    });
    assert.equal(upRes.status, 201);
    const { messages } = await upRes.json();
    const msg = messages[0];
    assert.equal(msg.type, 'video');
    assert.equal(msg.file_name, fileName);

    // 1. 完整 GET + 双格式 Content-Disposition（ASCII fallback + RFC 5987 转义括号与星号）+ ETag
    const fullRes = await fetch(`${baseUrl}/api/files/${msg.id}`);
    assert.equal(fullRes.status, 200);
    const cd = fullRes.headers.get('content-disposition');
    assert.ok(cd.includes('filename="'), `missing ASCII filename in ${cd}`);
    assert.ok(cd.includes("filename*=UTF-8''"), `missing RFC5987 filename* in ${cd}`);
    assert.ok(cd.includes('%28') && cd.includes('%29') && cd.includes('%2A') && cd.includes('%21'));
    const etag = fullRes.headers.get('etag');
    assert.ok(etag && etag.startsWith('"') && etag.endsWith('"'));
    assert.equal(fullRes.headers.get('cache-control'), 'private, max-age=31536000, immutable');
    assert.deepEqual(Buffer.from(await fullRes.arrayBuffer()), payload);

    // 2. If-None-Match 命中返回 304
    const notModRes = await fetch(`${baseUrl}/api/files/${msg.id}`, {
      headers: { 'If-None-Match': etag },
    });
    assert.equal(notModRes.status, 304);

    // 3. HEAD 请求短路（无 body，保留 Content-Length 与 ETag）
    const headRes = await fetch(`${baseUrl}/api/files/${msg.id}`, { method: 'HEAD' });
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers.get('content-length'), '16');
    assert.equal(headRes.headers.get('etag'), etag);
    assert.equal((await headRes.arrayBuffer()).byteLength, 0);

    // 4. bytes=0-3
    const r1 = await fetch(`${baseUrl}/api/files/${msg.id}`, {
      headers: { Range: 'bytes=0-3' },
    });
    assert.equal(r1.status, 206);
    assert.equal(r1.headers.get('content-range'), 'bytes 0-3/16');
    assert.equal(r1.headers.get('content-length'), '4');
    assert.equal(await r1.text(), '0123');

    // 5. bytes=4-
    const r2 = await fetch(`${baseUrl}/api/files/${msg.id}`, {
      headers: { Range: 'bytes=4-' },
    });
    assert.equal(r2.status, 206);
    assert.equal(r2.headers.get('content-range'), 'bytes 4-15/16');
    assert.equal(await r2.text(), '456789ABCDEF');

    // 6. 后缀范围 bytes=-4
    const r3 = await fetch(`${baseUrl}/api/files/${msg.id}`, {
      headers: { Range: 'bytes=-4' },
    });
    assert.equal(r3.status, 206);
    assert.equal(r3.headers.get('content-range'), 'bytes 12-15/16');
    assert.equal(await r3.text(), 'CDEF');

    // 7. 超长 end 自动钳制到 size - 1
    const r4 = await fetch(`${baseUrl}/api/files/${msg.id}`, {
      headers: { Range: 'bytes=10-99999' },
    });
    assert.equal(r4.status, 206);
    assert.equal(r4.headers.get('content-range'), 'bytes 10-15/16');
    assert.equal(await r4.text(), 'ABCDEF');

    // 8. 非法范围均返回 416 + Content-Range: bytes */16
    for (const badRange of ['bytes=16-20', 'bytes=8-4', 'bytes=abc-def', 'bytes=-', 'items=0-3']) {
      const rBad = await fetch(`${baseUrl}/api/files/${msg.id}`, {
        headers: { Range: badRange },
      });
      assert.equal(rBad.status, 416, `Expected 416 for ${badRange}`);
      assert.equal(rBad.headers.get('content-range'), 'bytes */16');
    }

    // 9. 无封面视频请求 /thumb 返回 204
    const videoThumb = await fetch(`${baseUrl}/api/files/${msg.id}/thumb`);
    assert.equal(videoThumb.status, 204);
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('缩略图上传/缓存/懒生成与跨对话转发 refCount 删除保护测试', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'landrop-thumbs-'));
  let lazyThumbCalls = 0;
  const fakeThumbBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

  const srv = createLanDropServer({
    dataDir: tmpDir,
    port: 0,
    enableDiscovery: false,
    generateThumbnail: async (_inPath, outPath) => {
      lazyThumbCalls += 1;
      await fs.promises.writeFile(outPath, fakeThumbBytes);
      return { width: 1200, height: 800 };
    },
  });
  const info = await srv.start();
  const baseUrl = `http://127.0.0.1:${info.port}`;

  try {
    // 创建源对话 A 与目标对话 B
    const convA = await (
      await fetch(`${baseUrl}/api/conversations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '源对话A' }),
      })
    ).json();
    const convB = await (
      await fetch(`${baseUrl}/api/conversations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '目标对话B' }),
      })
    ).json();

    // 1. 携带 thumbs + meta 上传图片
    const origImg = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6]);
    const uploadedThumb = Buffer.from('RIFFxxxxWEBPVP8 ');
    const form = new FormData();
    form.append('files', new Blob([origImg], { type: 'image/png' }), '带缩略图照片.png');
    form.append('thumbs', new Blob([uploadedThumb], { type: 'image/webp' }), 'thumb.webp');
    form.append(
      'meta',
      JSON.stringify([{ width: 1920, height: 1080, duration: 0, thumbIndex: 0 }])
    );

    const upRes = await fetch(`${baseUrl}/api/conversations/${convA.id}/upload`, {
      method: 'POST',
      body: form,
    });
    assert.equal(upRes.status, 201);
    const { messages } = await upRes.json();
    const imgMsg = messages[0];
    assert.ok(imgMsg.thumb_path);
    assert.equal(imgMsg.media_width, 1920);
    assert.equal(imgMsg.media_height, 1080);

    // 校验 /thumb 返回上传的 webp + ETag + 304
    const thumbRes = await fetch(`${baseUrl}/api/files/${imgMsg.id}/thumb`);
    assert.equal(thumbRes.status, 200);
    assert.equal(thumbRes.headers.get('content-type'), 'image/webp');
    assert.equal(thumbRes.headers.get('cache-control'), 'private, max-age=31536000, immutable');
    assert.deepEqual(Buffer.from(await thumbRes.arrayBuffer()), uploadedThumb);
    const thumbEtag = thumbRes.headers.get('etag');
    const thumb304 = await fetch(`${baseUrl}/api/files/${imgMsg.id}/thumb`, {
      headers: { 'If-None-Match': thumbEtag },
    });
    assert.equal(thumb304.status, 304);

    // 2. 转发该消息到对话 B，然后彻底删除源对话 A！
    const fwdRes = await fetch(`${baseUrl}/api/messages/${imgMsg.id}/forward`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetConversationId: convB.id }),
    });
    assert.equal(fwdRes.status, 201);
    const { message: fwdMsg } = await fwdRes.json();
    assert.equal(fwdMsg.file_path, imgMsg.file_path);
    assert.equal(fwdMsg.thumb_path, imgMsg.thumb_path);

    // 删除源对话 A 后，对话 B 中转发的原图与缩略图必须依然完好可读！
    const delConvA = await fetch(`${baseUrl}/api/conversations/${convA.id}`, {
      method: 'DELETE',
    });
    assert.equal(delConvA.status, 200);

    const fwdFileRes = await fetch(`${baseUrl}/api/files/${fwdMsg.id}`);
    assert.equal(fwdFileRes.status, 200);
    assert.deepEqual(Buffer.from(await fwdFileRes.arrayBuffer()), origImg);

    const fwdThumbRes = await fetch(`${baseUrl}/api/files/${fwdMsg.id}/thumb`);
    assert.equal(fwdThumbRes.status, 200);
    assert.deepEqual(Buffer.from(await fwdThumbRes.arrayBuffer()), uploadedThumb);

    // 当对话 B 的转发消息也被删除（refCount 归零），原文件与缩略图才被物理清理
    const savedFilePath = path.join(srv.db.filesDir, fwdMsg.file_path);
    const savedThumbPath = path.join(srv.db.thumbsDir, fwdMsg.thumb_path);
    assert.equal(fs.existsSync(savedFilePath), true);
    assert.equal(fs.existsSync(savedThumbPath), true);

    const delFwd = await fetch(`${baseUrl}/api/messages/${fwdMsg.id}`, { method: 'DELETE' });
    assert.equal(delFwd.status, 200);
    assert.equal(fs.existsSync(savedFilePath), false);
    assert.equal(fs.existsSync(savedThumbPath), false);

    // 3. 无客户端缩略图的图片，触发服务端懒生成并回填 DB，后续请求直接命中磁盘缓存
    const formNoThumb = new FormData();
    formNoThumb.append('files', new Blob([origImg], { type: 'image/png' }), '无缩略图.png');
    const upNoThumb = await (
      await fetch(`${baseUrl}/api/conversations/${convB.id}/upload`, {
        method: 'POST',
        body: formNoThumb,
      })
    ).json();
    const lazyMsg = upNoThumb.messages[0];
    assert.equal(lazyMsg.thumb_path, null);

    // 并发请求同一张图的 /thumb，应去重只调用一次 generateThumbnail
    const [t1, t2] = await Promise.all([
      fetch(`${baseUrl}/api/files/${lazyMsg.id}/thumb`),
      fetch(`${baseUrl}/api/files/${lazyMsg.id}/thumb`),
    ]);
    assert.equal(t1.status, 200);
    assert.equal(t2.status, 200);
    assert.deepEqual(Buffer.from(await t1.arrayBuffer()), fakeThumbBytes);
    assert.equal(lazyThumbCalls, 1);

    const updatedMsg = srv.db.getMessage(lazyMsg.id);
    assert.ok(updatedMsg.thumb_path);
    assert.equal(updatedMsg.media_width, 1200);
    assert.equal(updatedMsg.media_height, 800);

    // 4. 混合文件稀疏缩略图上传（[pdf, png] + thumbs=[thumb_1.webp] + meta hasThumb 标志）
    const sparseForm = new FormData();
    sparseForm.append('files', new Blob([Buffer.from('%PDF-1.4')], { type: 'application/pdf' }), '文档.pdf');
    sparseForm.append('files', new Blob([origImg], { type: 'image/png' }), '第二张图.png');
    sparseForm.append('thumbs', new Blob([uploadedThumb], { type: 'image/webp' }), 'thumb_1.webp');
    sparseForm.append(
      'meta',
      JSON.stringify([
        { width: 0, height: 0, duration: 0, hasThumb: false },
        { width: 1280, height: 720, duration: 0, hasThumb: true },
      ])
    );
    const sparseRes = await fetch(`${baseUrl}/api/conversations/${convB.id}/messages/upload`, {
      method: 'POST',
      body: sparseForm,
    });
    assert.equal(sparseRes.status, 201);
    const sparseData = await sparseRes.json();
    assert.equal(sparseData.messages.length, 2);
    assert.equal(sparseData.messages[0].thumb_path, null);
    assert.ok(sparseData.messages[1].thumb_path);
    assert.equal(sparseData.messages[1].media_width, 1280);
    assert.equal(sparseData.messages[1].media_height, 720);
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('listMessages 类型过滤、hasMore 精确分页与同时间戳 beforeId 断链保护', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'landrop-page-'));
  const srv = createLanDropServer({ dataDir: tmpDir, port: 0, enableDiscovery: false });
  const info = await srv.start();
  const baseUrl = `http://127.0.0.1:${info.port}`;

  try {
    const conv = await (
      await fetch(`${baseUrl}/api/conversations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '分页与筛选测试' }),
      })
    ).json();

    // 构造 5 条不同类型消息（含同时间戳测试 beforeId）
    const fixedTs = Date.now() - 10000;
    const insertStmt = srv.db.db.prepare(
      `INSERT INTO messages (id, conversation_id, type, content, file_name, sender_name, sender_type, created_at)
       VALUES (?, ?, ?, ?, ?, '本机', 'desktop', ?)`
    );
    insertStmt.run('msg-1', conv.id, 'text', '文本1', null, fixedTs);
    insertStmt.run('msg-2', conv.id, 'image', '', 'a.png', fixedTs);
    insertStmt.run('msg-3', conv.id, 'video', '', 'b.mp4', fixedTs);
    insertStmt.run('msg-4', conv.id, 'file', '', 'c.pdf', fixedTs + 100);
    insertStmt.run('msg-5', conv.id, 'image', '', 'd.png', fixedTs + 200);

    // 1. 按 type 筛选（MediaDrawer）
    const imgOnly = await (
      await fetch(`${baseUrl}/api/conversations/${conv.id}/messages?type=image`)
    ).json();
    assert.equal(imgOnly.messages.length, 2);
    assert.equal(imgOnly.hasMore, false);
    assert.ok(imgOnly.messages.every((m) => m.type === 'image'));

    const mediaOnly = await (
      await fetch(`${baseUrl}/api/conversations/${conv.id}/messages?type=media`)
    ).json();
    assert.equal(mediaOnly.messages.length, 3);

    // 2. 分页遍历全部 5 条消息（limit=2 + before + beforeId），零重复零遗漏
    const collected = [];
    let before = null;
    let beforeId = null;
    let guard = 0;

    while (guard < 10) {
      guard += 1;
      const qs = new URLSearchParams({ limit: '2' });
      if (before !== null) qs.set('before', String(before));
      if (beforeId !== null) qs.set('beforeId', String(beforeId));
      const page = await (
        await fetch(`${baseUrl}/api/conversations/${conv.id}/messages?${qs}`)
      ).json();
      collected.unshift(...page.messages);
      if (!page.hasMore) break;
      before = page.messages[0].created_at;
      beforeId = page.messages[0].id;
    }

    assert.deepEqual(
      collected.map((m) => m.id),
      ['msg-1', 'msg-2', 'msg-3', 'msg-4', 'msg-5']
    );
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('getLanAddresses 虚拟网卡/APIPA/Fake-IP 过滤、优先级与 decodeFilename 测试', () => {
  const mockIfaces = {
    lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }],
    docker0: [{ family: 'IPv4', internal: false, address: '172.17.0.1' }],
    'br-9f8e7d': [{ family: 'IPv4', internal: false, address: '172.18.0.1' }],
    veth1234: [{ family: 'IPv4', internal: false, address: '172.19.0.2' }],
    tailscale0: [{ family: 'IPv4', internal: false, address: '100.64.1.5' }],
    utun3: [{ family: 'IPv4', internal: false, address: '10.200.0.1' }],
    'vEthernet (WSL)': [{ family: 'IPv4', internal: false, address: '172.25.16.1' }],
    'Mihomo Meta': [{ family: 'IPv4', internal: false, address: '198.18.0.1' }],
    'Clash': [{ family: 'IPv4', internal: false, address: '198.19.0.1' }],
    'sing-box': [{ family: 'IPv4', internal: false, address: '172.19.0.1' }],
    wg0: [{ family: 'IPv4', internal: false, address: '10.8.0.2' }],
    'VMware Network Adapter VMnet8': [{ family: 'IPv4', internal: false, address: '192.168.184.1' }],
    'Npcap Loopback Adapter': [{ family: 'IPv4', internal: false, address: '169.254.12.34' }],
    eth0: [
      { family: 'IPv4', internal: false, address: '169.254.88.99' }, // APIPA excluded
      { family: 'IPv4', internal: false, address: '198.18.1.2' }, // Fake-IP excluded
      { family: 'IPv4', internal: false, address: '0.0.0.0' }, // 0.0.0.0 excluded
      { family: 'IPv4', internal: false, address: '10.0.0.12' },
    ],
    'Wi-Fi': [{ family: 'IPv4', internal: false, address: '192.168.31.100' }],
    '以太网': [{ family: 'IPv4', internal: false, address: '192.168.1.50' }],
  };

  const addrs = getLanAddresses(mockIfaces);
  assert.deepEqual(
    addrs.map((a) => a.address),
    ['192.168.31.100', '192.168.1.50', '10.0.0.12']
  );
  assert.equal(addrs[0].interface, 'Wi-Fi');
  assert.equal(getLanSignature(mockIfaces), '10.0.0.12,192.168.1.50,192.168.31.100');

  // 全部是虚拟/无效网卡时回退到 127.0.0.1
  const fallback = getLanAddresses({
    docker0: [{ family: 'IPv4', internal: false, address: '172.17.0.1' }],
    eth0: [{ family: 'IPv4', internal: false, address: '169.254.1.1' }],
  });
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].address, '127.0.0.1');

  // decodeFilename 不损坏已是 UTF-8 的中文字符串，同时能修复 latin1 编码的 UTF-8 字节
  assert.equal(decodeFilename('中文原图.png'), '中文原图.png');
  const latin1Mojibake = Buffer.from('中文原图.png', 'utf8').toString('latin1');
  assert.equal(decodeFilename(latin1Mojibake), '中文原图.png');
});

test('UDP 局域网发现应答器（文本探针 & JSON 探针）测试', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'landrop-udp-'));
  const srv = createLanDropServer({
    dataDir: tmpDir,
    port: 0,
    enableDiscovery: true,
    discoveryPort: 0, // 临时随机端口，避免并发测试冲突
  });
  const info = await srv.start();
  assert.ok(info.discoveryPort > 0);

  function probeUdp(payloadStr) {
    return new Promise((resolve, reject) => {
      const client = dgram.createSocket('udp4');
      const timer = setTimeout(() => {
        client.close();
        reject(new Error('UDP discovery probe timed out'));
      }, 3000);

      client.once('message', (msg) => {
        clearTimeout(timer);
        client.close();
        try {
          resolve(JSON.parse(msg.toString('utf8')));
        } catch (err) {
          reject(err);
        }
      });

      client.once('error', (err) => {
        clearTimeout(timer);
        client.close();
        reject(err);
      });

      const buf = Buffer.from(payloadStr, 'utf8');
      client.send(buf, info.discoveryPort, '127.0.0.1');
    });
  }

  try {
    const resText = await probeUdp('LANDROP_DISCOVER');
    assert.equal(resText.app, 'landrop-console');
    assert.equal(resText.type, 'announce');
    assert.equal(resText.version, 2);
    assert.equal(resText.serverId, info.serverId);
    assert.equal(resText.port, info.port);
    assert.ok(Array.isArray(resText.addresses) && resText.addresses.length > 0);

    const resJson = await probeUdp(JSON.stringify({ type: 'discover' }));
    assert.equal(resJson.type, 'announce');
    assert.equal(resJson.serverId, info.serverId);
    assert.equal(resJson.port, info.port);
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
