const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createLanDropServer } = require('../app');

const JPEG = Buffer.concat([
  Buffer.from('ffd8ffe000104a46494600010100000100010000', 'hex'),
  Buffer.alloc(2000, 1),
  Buffer.from('ffd9', 'hex'),
]);

async function withServer(fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'landrop-transfer-'));
  const srv = createLanDropServer({ dataDir: tmpDir, port: 0, enableDiscovery: false });
  const info = await srv.start();
  const baseUrl = `http://127.0.0.1:${info.port}`;
  try {
    const list = await (await fetch(`${baseUrl}/api/conversations`)).json();
    await fn({ srv, tmpDir, baseUrl, port: info.port, convId: list.conversations[0].id });
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function upload(baseUrl, convId, { thumbField, clientId, name = 'a.jpg', count = 1 } = {}) {
  const form = new FormData();
  // 旧版手机先发 thumb 再发 files，新版相反，两种顺序都要能处理
  if (thumbField === 'thumb') form.append('thumb', new Blob([JPEG], { type: 'image/jpeg' }), 'thumb.jpg');
  for (let i = 0; i < count; i++) {
    form.append('files', new Blob([JPEG], { type: 'image/jpeg' }), name);
  }
  if (thumbField === 'thumbs') form.append('thumbs', new Blob([JPEG], { type: 'image/jpeg' }), 'thumb_0.jpg');
  const qs = clientId ? `?clientId=${clientId}` : '';
  const res = await fetch(`${baseUrl}/api/conversations/${convId}/messages/upload${qs}`, {
    method: 'POST',
    body: form,
  });
  return { status: res.status, body: await res.json() };
}

function listFiles(dir) {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => e.name);
}

test('新旧手机端的缩略图字段（thumbs / thumb）都能上传并显示缩略图', async () => {
  await withServer(async ({ baseUrl, convId }) => {
    for (const thumbField of ['thumbs', 'thumb', undefined]) {
      const res = await upload(baseUrl, convId, { thumbField });
      assert.equal(res.status, 201, `${thumbField}: ${JSON.stringify(res.body)}`);
      const msg = res.body.messages[0];
      assert.equal(Boolean(msg.thumb_path), Boolean(thumbField));
      if (thumbField) {
        const thumb = await fetch(`${baseUrl}/api/files/${msg.id}/thumb`);
        assert.equal(thumb.status, 200);
        assert.equal((await thumb.arrayBuffer()).byteLength, JPEG.length);
      }
    }
  });
});

test('同一 clientId 重发不会产生重复消息，也不留下多余文件', async () => {
  await withServer(async ({ srv, tmpDir, baseUrl, convId }) => {
    const first = await upload(baseUrl, convId, { clientId: 'client-0001', thumbField: 'thumbs' });
    assert.equal(first.status, 201);
    const filesBefore = listFiles(srv.db.filesDir).length;

    const again = await upload(baseUrl, convId, { clientId: 'client-0001', thumbField: 'thumbs' });
    assert.equal(again.status, 200);
    assert.equal(again.body.duplicate, true);
    assert.equal(again.body.messages[0].id, first.body.messages[0].id);
    assert.equal(listFiles(srv.db.filesDir).length, filesBefore);

    // 并发重发同样只保留一条
    const pair = await Promise.all([
      upload(baseUrl, convId, { clientId: 'client-0002' }),
      upload(baseUrl, convId, { clientId: 'client-0002' }),
    ]);
    assert.equal(pair[0].body.messages[0].id, pair[1].body.messages[0].id);

    // 消息被删除后，同一 clientId 允许重新上传
    await fetch(`${baseUrl}/api/messages/${first.body.messages[0].id}`, { method: 'DELETE' });
    const reupload = await upload(baseUrl, convId, { clientId: 'client-0001' });
    assert.equal(reupload.status, 201);
    assert.notEqual(reupload.body.messages[0].id, first.body.messages[0].id);
    assert.ok(tmpDir);
  });
});

test('上传中途断线后清理半截文件，随后重发成功', async () => {
  await withServer(async ({ srv, baseUrl, port, convId }) => {
    await new Promise((resolve) => {
      const req = http.request({
        port,
        method: 'POST',
        path: `/api/conversations/${convId}/messages/upload?clientId=client-0003`,
        headers: { 'Content-Type': 'multipart/form-data; boundary=XX', 'Content-Length': 10_000_000 },
      });
      req.on('error', () => {});
      req.on('close', resolve);
      req.write(
        '--XX\r\nContent-Disposition: form-data; name="files"; filename="big.bin"\r\n' +
          'Content-Type: application/octet-stream\r\n\r\n'
      );
      req.write(Buffer.alloc(300_000, 7));
      setTimeout(() => req.destroy(), 200);
    });
    await new Promise((r) => setTimeout(r, 400));
    assert.deepEqual(listFiles(srv.db.filesDir), []);

    const res = await upload(baseUrl, convId, { clientId: 'client-0003' });
    assert.equal(res.status, 201);
  });
});

test('字段不认识与数量超限给出各自准确的提示', async () => {
  await withServer(async ({ baseUrl, convId }) => {
    const form = new FormData();
    form.append('unknown', new Blob([JPEG]), 'x.jpg');
    const res = await fetch(`${baseUrl}/api/conversations/${convId}/messages/upload`, {
      method: 'POST',
      body: form,
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, 'LIMIT_UNEXPECTED_FILE');
    assert.match(body.message, /版本/);

    const many = await upload(baseUrl, convId, { count: 51 });
    assert.equal(many.status, 400);
    assert.match(many.body.message, /50/);
  });
});

test('空闲连接保持时间足够长，避免手机复用连接时被重置', async () => {
  await withServer(async ({ srv }) => {
    assert.ok(srv.server.keepAliveTimeout >= 60000);
    assert.ok(srv.server.headersTimeout > srv.server.keepAliveTimeout);
    assert.equal(srv.server.requestTimeout, 0);
  });
});
