const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLanDropServer } = require('../app');
const { sniffBuffer, resolveFileType } = require('../filetype');

const JPEG_HEAD = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const HEIC_HEAD = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18]),
  Buffer.from('ftypheic', 'latin1'),
  Buffer.from([0, 0, 0, 0]),
  Buffer.from('mif1heic', 'latin1'),
]);

test('文件头识别：常见照片 / 视频格式', () => {
  assert.equal(sniffBuffer(JPEG_HEAD).mime, 'image/jpeg');
  assert.equal(sniffBuffer(HEIC_HEAD).mime, 'image/heic');
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom', 'latin1'), Buffer.alloc(8)]);
  assert.equal(sniffBuffer(mp4).mime, 'video/mp4');
  const mov = Buffer.concat([Buffer.from([0, 0, 0, 0x14]), Buffer.from('ftypqt  ', 'latin1'), Buffer.alloc(8)]);
  assert.equal(sniffBuffer(mov).mime, 'video/quicktime');
  assert.equal(sniffBuffer(Buffer.from('hello world')), null);
});

test('resolveFileType：无扩展名 + 空 MIME 的安卓相册照片补全类型', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'landrop-ft-'));
  try {
    const p = path.join(dir, 'x');
    fs.writeFileSync(p, JPEG_HEAD);
    const r = resolveFileType({ fullPath: p, fileName: '1000012345', declaredMime: '' });
    assert.equal(r.mime, 'image/jpeg');
    assert.equal(r.fileName, '1000012345.jpg');

    // 扩展名写着 .jpg 但内容是 HEIC：以真实格式为准，文件名保留
    fs.writeFileSync(p, HEIC_HEAD);
    const r2 = resolveFileType({ fullPath: p, fileName: 'IMG_1.jpg', declaredMime: 'image/jpeg' });
    assert.equal(r2.mime, 'image/heic');
    assert.equal(r2.fileName, 'IMG_1.jpg');

    // 普通文本文件不受影响
    fs.writeFileSync(p, 'plain text');
    const r3 = resolveFileType({ fullPath: p, fileName: 'note.txt', declaredMime: 'text/plain' });
    assert.equal(r3.mime, 'text/plain');
    assert.equal(r3.fileName, 'note.txt');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('上传：类型纠正、缩略图、重试去重、Range、删除对话不误删转发文件', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'landrop-up-'));
  const srv = createLanDropServer({ dataDir: tmpDir, port: 0 });
  const info = await srv.start();
  const baseUrl = `http://127.0.0.1:${info.port}`;
  const json = (body) => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  try {
    const convA = await (await fetch(`${baseUrl}/api/conversations`, json({ name: 'A' }))).json();
    const convB = await (await fetch(`${baseUrl}/api/conversations`, json({ name: 'B' }))).json();

    // 1. 无扩展名、application/octet-stream 的照片 + 缩略图 + clientId
    const photo = Buffer.concat([JPEG_HEAD, Buffer.alloc(2048, 7)]);
    const thumb = Buffer.concat([JPEG_HEAD, Buffer.alloc(64, 1)]);
    const form = new FormData();
    form.append('thumb', new Blob([thumb], { type: 'image/jpeg' }), 'thumb.jpg');
    form.append('files', new Blob([photo], { type: 'application/octet-stream' }), '1000012345');
    const clientId = 'cid_test_000001';
    const up = await fetch(
      `${baseUrl}/api/conversations/${convA.id}/messages/upload?clientId=${clientId}`,
      { method: 'POST', body: form }
    );
    assert.equal(up.status, 201);
    const { messages } = await up.json();
    assert.equal(messages.length, 1);
    const msg = messages[0];
    assert.equal(msg.type, 'image');
    assert.equal(msg.mime_type, 'image/jpeg');
    assert.equal(msg.file_name, '1000012345.jpg');
    assert.ok(msg.file_path.endsWith('.jpg'));

    // 2. 缩略图接口返回上传的缩略图
    const th = await fetch(`${baseUrl}/api/files/${msg.id}/thumb`);
    assert.equal(th.status, 200);
    assert.equal(th.headers.get('content-type'), 'image/jpeg');
    assert.deepEqual(Buffer.from(await th.arrayBuffer()), thumb);

    // 3. 原图以 image/jpeg inline 返回
    const orig = await fetch(`${baseUrl}/api/files/${msg.id}`);
    assert.equal(orig.headers.get('content-type'), 'image/jpeg');
    assert.equal(Buffer.from(await orig.arrayBuffer()).length, photo.length);

    // 4. 同一 clientId 重试：不重复入库
    const form2 = new FormData();
    form2.append('files', new Blob([photo], { type: 'image/jpeg' }), '1000012345');
    const dup = await fetch(
      `${baseUrl}/api/conversations/${convA.id}/messages/upload?clientId=${clientId}`,
      { method: 'POST', body: form2 }
    );
    assert.equal(dup.status, 200);
    const dupBody = await dup.json();
    assert.equal(dupBody.duplicate, true);
    assert.equal(dupBody.messages[0].id, msg.id);
    const listA = await (await fetch(`${baseUrl}/api/conversations/${convA.id}/messages`)).json();
    assert.equal(listA.messages.length, 1);

    // 5. Range：普通范围与后缀范围
    const r1 = await fetch(`${baseUrl}/api/files/${msg.id}`, { headers: { Range: 'bytes=0-3' } });
    assert.equal(r1.status, 206);
    assert.equal(Buffer.from(await r1.arrayBuffer()).length, 4);
    const r2 = await fetch(`${baseUrl}/api/files/${msg.id}`, { headers: { Range: 'bytes=-10' } });
    assert.equal(r2.status, 206);
    assert.equal(r2.headers.get('content-range'), `bytes ${photo.length - 10}-${photo.length - 1}/${photo.length}`);
    const r3 = await fetch(`${baseUrl}/api/files/${msg.id}`, { headers: { Range: `bytes=${photo.length + 5}-` } });
    assert.equal(r3.status, 416);

    // 6. 无缩略图的 HEIC：thumb 接口 404，客户端据此显示占位
    const formH = new FormData();
    formH.append('files', new Blob([HEIC_HEAD], { type: '' }), 'IMG_0001.HEIC');
    const upH = await (
      await fetch(`${baseUrl}/api/conversations/${convA.id}/messages/upload`, { method: 'POST', body: formH })
    ).json();
    assert.equal(upH.messages[0].type, 'image');
    const thH = await fetch(`${baseUrl}/api/files/${upH.messages[0].id}/thumb`);
    assert.equal(thH.status, 404);

    // 7. 转发到 B 后删除对话 A：B 中的图片与缩略图仍可访问
    const fwd = await fetch(`${baseUrl}/api/messages/${msg.id}/forward`, json({ targetConversationId: convB.id }));
    assert.equal(fwd.status, 201);
    const fwdMsg = (await fwd.json()).message;
    const del = await fetch(`${baseUrl}/api/conversations/${convA.id}`, { method: 'DELETE' });
    assert.equal(del.status, 200);
    const afterDel = await fetch(`${baseUrl}/api/files/${fwdMsg.id}`);
    assert.equal(afterDel.status, 200);
    const afterThumb = await fetch(`${baseUrl}/api/files/${fwdMsg.id}/thumb`);
    assert.equal(afterThumb.status, 200);
    assert.deepEqual(Buffer.from(await afterThumb.arrayBuffer()), thumb);

    // 8. 再删除 B 中的消息：最后一个引用消失，文件与缩略图一并清理
    const filePath = path.join(tmpDir, 'files', fwdMsg.file_path);
    assert.ok(fs.existsSync(filePath));
    await fetch(`${baseUrl}/api/messages/${fwdMsg.id}`, { method: 'DELETE' });
    assert.ok(!fs.existsSync(filePath));
    assert.ok(!fs.existsSync(srv.db.getThumbPath(fwdMsg.file_path)));
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
