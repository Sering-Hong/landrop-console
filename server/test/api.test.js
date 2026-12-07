const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLanDropServer } = require('../app');

test('LanDrop 后端核心流程集成测试', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'landrop-test-'));
  const srv = createLanDropServer({ dataDir: tmpDir, port: 0 });
  const info = await srv.start();
  const baseUrl = `http://127.0.0.1:${info.port}`;

  try {
    // 1. 本机自动认证 + 获取配对信息
    const statusRes = await fetch(`${baseUrl}/api/auth/status`);
    assert.equal(statusRes.status, 200);
    const status = await statusRes.json();
    assert.equal(status.authenticated, true);
    assert.equal(status.isHost, true);

    const serverInfoRes = await fetch(`${baseUrl}/api/server-info`);
    const serverInfo = await serverInfoRes.json();
    assert.match(serverInfo.pairCode, /^\d{6}$/);
    assert.ok(serverInfo.qrDataUrl.startsWith('data:image/png;base64,'));

    // 2. 模拟手机配对：错误配对码被拒绝，正确配对码签发长期 token
    const badPair = await fetch(`${baseUrl}/api/auth/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairCode: '000000', deviceName: '坏设备' }),
    });
    assert.equal(badPair.status, 403);

    const okPair = await fetch(`${baseUrl}/api/auth/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairCode: serverInfo.pairCode, deviceName: '测试 iPhone' }),
    });
    assert.equal(okPair.status, 200);
    const paired = await okPair.json();
    assert.ok(paired.token);
    assert.equal(paired.device.name, '测试 iPhone');

    // 3. 分类管理：新建分类
    const catRes = await fetch(`${baseUrl}/api/categories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '报销发票', color: '#ef4444' }),
    });
    assert.equal(catRes.status, 201);
    const cat = await catRes.json();
    assert.equal(cat.name, '报销发票');

    // 4. 多对话管理：新建自定义对话、重命名与置顶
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
    assert.equal(conv.name, '2026 差旅票据');
    assert.equal(conv.pinned, true);

    // 5. 发送文字消息 + 全局搜索
    const textRes = await fetch(`${baseUrl}/api/conversations/${conv.id}/messages/text`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '高铁票 358 元 https://example.com' }),
    });
    assert.equal(textRes.status, 201);
    const { message: textMsg } = await textRes.json();
    assert.equal(textMsg.type, 'text');

    const searchRes = await fetch(
      `${baseUrl}/api/search?q=${encodeURIComponent('高铁票')}`
    );
    const { results } = await searchRes.json();
    assert.equal(results.length, 1);
    assert.equal(results[0].id, textMsg.id);

    // 6. 上传中文文件名图片并验证下载字节一致
    const form = new FormData();
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    form.append('files', new Blob([fakePng], { type: 'image/png' }), '测试原图照片.png');

    const upRes = await fetch(`${baseUrl}/api/conversations/${conv.id}/messages/upload`, {
      method: 'POST',
      body: form,
    });
    assert.equal(upRes.status, 201);
    const { messages: uploaded } = await upRes.json();
    assert.equal(uploaded.length, 1);
    assert.equal(uploaded[0].type, 'image');
    assert.equal(uploaded[0].file_name, '测试原图照片.png');

    const dlRes = await fetch(`${baseUrl}/api/files/${uploaded[0].id}`);
    assert.equal(dlRes.status, 200);
    const dlBuf = Buffer.from(await dlRes.arrayBuffer());
    assert.deepEqual(dlBuf, fakePng);

    // 7. 转发消息到默认对话
    const fwdRes = await fetch(`${baseUrl}/api/messages/${uploaded[0].id}/forward`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetConversationId: 'conv-default' }),
    });
    assert.equal(fwdRes.status, 201);

    // 8. 重命名与撤销已配对设备
    const renameRes = await fetch(`${baseUrl}/api/devices/${paired.device.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '主力 iPhone 16' }),
    });
    assert.equal(renameRes.status, 200);
    const renamed = await renameRes.json();
    assert.equal(renamed.name, '主力 iPhone 16');

    const delDevRes = await fetch(`${baseUrl}/api/devices/${paired.device.id}`, {
      method: 'DELETE',
    });
    assert.equal(delDevRes.status, 200);
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
