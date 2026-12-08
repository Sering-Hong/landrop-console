const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLanDropServer } = require('../app');

test('LanDrop 后端核心流程与安全防护集成测试', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'landrop-test-'));
  const srv = createLanDropServer({ dataDir: tmpDir, port: 0 });
  const info = await srv.start();
  const baseUrl = `http://127.0.0.1:${info.port}`;

  try {
    // 0. 公开探活接口检查
    const pingRes = await fetch(`${baseUrl}/api/ping`);
    assert.equal(pingRes.status, 200);
    const pingData = await pingRes.json();
    assert.equal(pingData.app, 'landrop-console');

    // 1. 安全检查：拦截公网恶意 Origin 跨站请求
    const evilRes = await fetch(`${baseUrl}/api/auth/status`, {
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(evilRes.status, 403);

    // 2. 本机自动认证 + 安全响应头检查
    const statusRes = await fetch(`${baseUrl}/api/auth/status`);
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(statusRes.headers.get('x-frame-options'), 'DENY');
    const status = await statusRes.json();
    assert.equal(status.authenticated, true);
    assert.equal(status.isHost, true);

    const serverInfoRes = await fetch(`${baseUrl}/api/server-info`);
    const serverInfo = await serverInfoRes.json();
    assert.match(serverInfo.pairCode, /^\d{6}$/);
    assert.ok(serverInfo.qrDataUrl.startsWith('data:image/png;base64,'));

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

    // 5. 分类管理 + 多对话管理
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
