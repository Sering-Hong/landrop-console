const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const { WebSocketServer } = require('ws');
const { LanDropDB } = require('./db');
const {
  getLanAddresses,
  detectDeviceFromUA,
  isLocalhostRequest,
  getClientIp,
  generateQrDataUrl,
} = require('./network');

function decodeFilename(rawName) {
  if (!rawName) return 'file';
  try {
    // multer 在 multipart/form-data 下常以 latin1 解码 UTF-8 文件名
    const decoded = Buffer.from(rawName, 'latin1').toString('utf8');
    // 简单检查是否包含替换字符，若无则使用 decoded
    if (!decoded.includes('\ufffd')) return decoded;
  } catch (_) {}
  return rawName;
}

function classifyMime(mimeType = '', fileName = '') {
  const mime = String(mimeType).toLowerCase();
  const ext = path.extname(fileName).toLowerCase();
  if (
    mime.startsWith('image/') ||
    ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.svg', '.heic', '.avif'].includes(ext)
  ) {
    return 'image';
  }
  if (
    mime.startsWith('video/') ||
    ['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v'].includes(ext)
  ) {
    return 'video';
  }
  if (
    mime.startsWith('audio/') ||
    ['.mp3', '.wav', '.m4a', '.ogg', '.flac', '.aac'].includes(ext)
  ) {
    return 'audio';
  }
  return 'file';
}

function createLanDropServer({ dataDir, webDistDir, port = 17890, onOpenFolder } = {}) {
  const db = new LanDropDB(dataDir);
  const app = express();
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  // 在线设备连接映射：deviceId -> Set<WebSocket>
  const onlineSockets = new Map();
  let actualPort = port;

  app.use(cors());
  app.use(express.json({ limit: '10mb' }));

  // ---------- WebSocket 广播 ----------
  function getOnlineDeviceIds() {
    const ids = new Set(['host-local']);
    for (const [devId, sockets] of onlineSockets.entries()) {
      if (sockets.size > 0) ids.add(devId);
    }
    return Array.from(ids);
  }

  function broadcast(event, payload) {
    const data = JSON.stringify({ event, payload, timestamp: Date.now() });
    for (const client of wss.clients) {
      if (client.readyState === 1) {
        client.send(data);
      }
    }
  }

  function broadcastDevices() {
    const onlineIds = new Set(getOnlineDeviceIds());
    const devices = db.listDevices().map((d) => ({
      ...d,
      online: onlineIds.has(d.id),
    }));
    broadcast('devices:updated', { devices });
  }

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url, `http://localhost:${actualPort}`);
    const token = url.searchParams.get('token') || '';
    const isLocal = isLocalhostRequest(req);
    const settings = db.getSettings();

    let device = null;
    if (isLocal) {
      device = db.getHostDevice();
    } else if (token) {
      device = db.getDeviceByToken(token);
    }

    if (!device && settings.authMode === 'trusted') {
      ws.close(4001, 'Unauthorized device');
      return;
    }

    const deviceId = device ? device.id : 'guest';
    ws.deviceId = deviceId;

    if (device) {
      db.touchDevice(device.id, getClientIp(req));
    }

    if (!onlineSockets.has(deviceId)) {
      onlineSockets.set(deviceId, new Set());
    }
    onlineSockets.get(deviceId).add(ws);
    broadcastDevices();

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'ping') {
          ws.send(JSON.stringify({ event: 'pong', timestamp: Date.now() }));
        }
      } catch (_) {}
    });

    ws.on('close', () => {
      const set = onlineSockets.get(deviceId);
      if (set) {
        set.delete(ws);
        if (set.size === 0) onlineSockets.delete(deviceId);
      }
      broadcastDevices();
    });
  });

  // ---------- 认证中间件 ----------
  function resolveDevice(req) {
    if (isLocalhostRequest(req)) {
      return db.getHostDevice();
    }
    const token =
      req.headers['x-device-token'] ||
      req.query.token ||
      '';
    if (token) {
      const dev = db.getDeviceByToken(String(token));
      if (dev) {
        db.touchDevice(dev.id, getClientIp(req));
        return dev;
      }
    }
    return null;
  }

  function requireAuth(req, res, next) {
    const device = resolveDevice(req);
    if (device) {
      req.device = device;
      return next();
    }
    const settings = db.getSettings();
    if (settings.authMode === 'open') {
      // 开放模式：自动给新局域网设备签发长期信任身份
      const detected = detectDeviceFromUA(req.headers['user-agent']);
      const created = db.registerTrustedDevice({
        name: detected.defaultName,
        type: detected.type,
        ip: getClientIp(req),
        userAgent: req.headers['user-agent'] || '',
      });
      req.device = created;
      res.setHeader('X-Issued-Device-Token', created.token);
      broadcastDevices();
      return next();
    }
    return res.status(401).json({
      error: 'DEVICE_NOT_PAIRED',
      message: '请先扫描电脑端二维码或输入 6 位配对码完成一次配对',
    });
  }

  // ---------- 公开接口（配对与状态检查） ----------
  app.get('/api/auth/status', (req, res) => {
    const settings = db.getSettings();
    const isLocal = isLocalhostRequest(req);
    const device = resolveDevice(req);
    const detected = detectDeviceFromUA(req.headers['user-agent']);

    if (device) {
      return res.json({
        authenticated: true,
        isHost: isLocal || Boolean(device.is_host),
        authMode: settings.authMode,
        hostName: settings.hostName,
        device: {
          id: device.id,
          name: device.name,
          type: device.type,
          isHost: Boolean(device.is_host),
        },
      });
    }

    if (settings.authMode === 'open') {
      const created = db.registerTrustedDevice({
        name: detected.defaultName,
        type: detected.type,
        ip: getClientIp(req),
        userAgent: req.headers['user-agent'] || '',
      });
      broadcastDevices();
      return res.json({
        authenticated: true,
        isHost: false,
        authMode: settings.authMode,
        hostName: settings.hostName,
        token: created.token,
        device: {
          id: created.id,
          name: created.name,
          type: created.type,
          isHost: false,
        },
      });
    }

    return res.json({
      authenticated: false,
      isHost: false,
      authMode: settings.authMode,
      hostName: settings.hostName,
      suggestedDeviceName: detected.defaultName,
      suggestedDeviceType: detected.type,
    });
  });

  app.post('/api/auth/pair', (req, res) => {
    const { pairCode, deviceName } = req.body || {};
    const settings = db.getSettings();

    if (
      settings.authMode === 'trusted' &&
      String(pairCode || '').trim() !== String(settings.pairCode).trim()
    ) {
      return res.status(403).json({
        error: 'INVALID_PAIR_CODE',
        message: '配对码不正确，请查看电脑端控制台上的 6 位配对码',
      });
    }

    const detected = detectDeviceFromUA(req.headers['user-agent']);
    const finalName = String(deviceName || '').trim() || detected.defaultName;
    const created = db.registerTrustedDevice({
      name: finalName,
      type: detected.type,
      ip: getClientIp(req),
      userAgent: req.headers['user-agent'] || '',
    });

    broadcastDevices();

    return res.json({
      authenticated: true,
      token: created.token,
      device: {
        id: created.id,
        name: created.name,
        type: created.type,
        isHost: false,
      },
    });
  });

  // ---------- 系统与局域网连接信息 ----------
  app.get('/api/server-info', requireAuth, async (req, res) => {
    const settings = db.getSettings();
    const addresses = getLanAddresses();
    const selectedIp = req.query.ip
      ? String(req.query.ip)
      : addresses[0].address;
    const baseUrl = `http://${selectedIp}:${actualPort}`;
    const pairUrl =
      settings.authMode === 'trusted'
        ? `${baseUrl}/?pair=${settings.pairCode}`
        : baseUrl;
    const qrDataUrl = await generateQrDataUrl(pairUrl);

    res.json({
      port: actualPort,
      hostName: settings.hostName,
      authMode: settings.authMode,
      pairCode: settings.pairCode,
      storageDir: settings.storageDir,
      addresses,
      selectedIp,
      baseUrl,
      pairUrl,
      qrDataUrl,
      canOpenFolder: typeof onOpenFolder === 'function',
    });
  });

  app.patch('/api/settings', requireAuth, (req, res) => {
    const updated = db.updateSettings(req.body || {});
    broadcast('settings:updated', { settings: updated });
    broadcastDevices();
    res.json(updated);
  });

  // ---------- 设备管理（信任设备列表） ----------
  app.get('/api/devices', requireAuth, (req, res) => {
    const onlineIds = new Set(getOnlineDeviceIds());
    const devices = db.listDevices().map((d) => ({
      ...d,
      online: onlineIds.has(d.id),
    }));
    res.json({ devices, currentDeviceId: req.device.id });
  });

  app.patch('/api/devices/:id', requireAuth, (req, res) => {
    const { name } = req.body || {};
    const updated = db.renameDevice(req.params.id, name);
    if (!updated) {
      return res.status(404).json({ error: 'Device not found' });
    }
    broadcastDevices();
    res.json(updated);
  });

  app.delete('/api/devices/:id', requireAuth, (req, res) => {
    const ok = db.revokeDevice(req.params.id);
    if (!ok) {
      return res.status(400).json({ error: '无法移除本机或设备不存在' });
    }
    // 断开被撤销设备的 WebSocket
    const sockets = onlineSockets.get(req.params.id);
    if (sockets) {
      for (const s of sockets) {
        try {
          s.close(4003, 'Device revoked');
        } catch (_) {}
      }
      onlineSockets.delete(req.params.id);
    }
    broadcastDevices();
    res.json({ ok: true });
  });

  // ---------- 分类管理 ----------
  app.get('/api/categories', requireAuth, (req, res) => {
    res.json({ categories: db.listCategories() });
  });

  app.post('/api/categories', requireAuth, (req, res) => {
    const { name, color } = req.body || {};
    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: '分类名称不能为空' });
    }
    const created = db.createCategory({ name, color });
    broadcast('categories:updated', { categories: db.listCategories() });
    res.status(201).json(created);
  });

  app.patch('/api/categories/:id', requireAuth, (req, res) => {
    const updated = db.updateCategory(req.params.id, req.body || {});
    if (!updated) return res.status(404).json({ error: '分类不存在' });
    broadcast('categories:updated', { categories: db.listCategories() });
    broadcast('conversations:updated', { conversations: db.listConversations() });
    res.json(updated);
  });

  app.delete('/api/categories/:id', requireAuth, (req, res) => {
    const ok = db.deleteCategory(req.params.id);
    if (!ok) return res.status(404).json({ error: '分类不存在' });
    broadcast('categories:updated', { categories: db.listCategories() });
    broadcast('conversations:updated', { conversations: db.listConversations() });
    res.json({ ok: true });
  });

  // ---------- 对话管理 ----------
  app.get('/api/conversations', requireAuth, (req, res) => {
    res.json({ conversations: db.listConversations() });
  });

  app.post('/api/conversations', requireAuth, (req, res) => {
    const { name, icon, categoryId, description, pinned } = req.body || {};
    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: '对话名称不能为空' });
    }
    const created = db.createConversation({
      name,
      icon,
      categoryId,
      description,
      pinned,
    });
    broadcast('conversations:updated', { conversations: db.listConversations() });
    res.status(201).json(created);
  });

  app.patch('/api/conversations/:id', requireAuth, (req, res) => {
    const updated = db.updateConversation(req.params.id, req.body || {});
    if (!updated) return res.status(404).json({ error: '对话不存在' });
    broadcast('conversations:updated', { conversations: db.listConversations() });
    res.json(updated);
  });

  app.delete('/api/conversations/:id', requireAuth, (req, res) => {
    const ok = db.deleteConversation(req.params.id);
    if (!ok) return res.status(404).json({ error: '对话不存在' });
    broadcast('conversations:updated', { conversations: db.listConversations() });
    res.json({ ok: true });
  });

  app.post('/api/conversations/:id/clear', requireAuth, (req, res) => {
    const conv = db.getConversation(req.params.id);
    if (!conv) return res.status(404).json({ error: '对话不存在' });
    db.clearConversationMessages(req.params.id);
    broadcast('conversation:cleared', { conversationId: req.params.id });
    broadcast('conversations:updated', { conversations: db.listConversations() });
    res.json({ ok: true });
  });

  app.post('/api/conversations/:id/open-folder', requireAuth, (req, res) => {
    const conv = db.getConversation(req.params.id);
    if (!conv) return res.status(404).json({ error: '对话不存在' });
    const dir = db.getConversationFilesDir(req.params.id);
    if (typeof onOpenFolder === 'function') {
      onOpenFolder(dir);
      return res.json({ ok: true, dir });
    }
    return res.json({ ok: false, dir, message: '仅在桌面客户端模式下支持直接打开文件夹' });
  });

  // ---------- 消息与文件上传 ----------
  app.get('/api/conversations/:id/messages', requireAuth, (req, res) => {
    const { limit, before, type, q } = req.query;
    const messages = db.listMessages(req.params.id, { limit, before, type, q });
    res.json({ messages });
  });

  app.get('/api/search', requireAuth, (req, res) => {
    const q = String(req.query.q || '').trim();
    if (!q) return res.json({ results: [] });
    res.json({ results: db.searchMessages(q, 60) });
  });

  // 发送纯文本消息
  app.post('/api/conversations/:id/messages/text', requireAuth, (req, res) => {
    const conv = db.getConversation(req.params.id);
    if (!conv) return res.status(404).json({ error: '对话不存在' });
    const content = String(req.body?.content || '');
    if (!content.trim()) {
      return res.status(400).json({ error: '消息内容不能为空' });
    }
    const msg = db.createMessage({
      conversationId: conv.id,
      type: 'text',
      content,
      senderDeviceId: req.device.id,
      senderName: req.device.name,
      senderType: req.device.type,
    });
    broadcast('message:created', { message: msg });
    broadcast('conversations:updated', { conversations: db.listConversations() });
    res.status(201).json({ message: msg });
  });

  // 批量上传图片/文件
  const upload = multer({
    storage: multer.diskStorage({
      destination: (req, _file, cb) => {
        const dir = db.getConversationFilesDir(req.params.id);
        cb(null, dir);
      },
      filename: (_req, file, cb) => {
        const original = decodeFilename(file.originalname);
        const safeBase = original.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 120);
        const uniquePrefix = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        cb(null, `${uniquePrefix}-${safeBase}`);
      },
    }),
    limits: {
      files: 50,
      fileSize: 4 * 1024 * 1024 * 1024, // 单文件最高 4GB
    },
  });

  app.post(
    '/api/conversations/:id/messages/upload',
    requireAuth,
    (req, res, next) => {
      const conv = db.getConversation(req.params.id);
      if (!conv) return res.status(404).json({ error: '对话不存在' });
      next();
    },
    upload.array('files', 50),
    (req, res) => {
      const files = req.files || [];
      if (files.length === 0) {
        return res.status(400).json({ error: '未收到任何文件' });
      }
      const caption = String(req.body?.caption || '').trim();
      const createdMessages = [];

      for (const f of files) {
        const originalName = decodeFilename(f.originalname);
        const msgType = classifyMime(f.mimetype, originalName);
        const relPath = path.relative(db.filesDir, f.path);

        const msg = db.createMessage({
          conversationId: req.params.id,
          type: msgType,
          content: caption,
          fileName: originalName,
          filePath: relPath,
          fileSize: f.size,
          mimeType: f.mimetype || 'application/octet-stream',
          senderDeviceId: req.device.id,
          senderName: req.device.name,
          senderType: req.device.type,
        });
        createdMessages.push(msg);
        broadcast('message:created', { message: msg });
      }

      broadcast('conversations:updated', { conversations: db.listConversations() });
      res.status(201).json({ messages: createdMessages });
    }
  );

  // 转发消息到其他对话
  app.post('/api/messages/:id/forward', requireAuth, (req, res) => {
    const targetId = req.body?.targetConversationId;
    const orig = db.getMessage(req.params.id);
    if (!orig) return res.status(404).json({ error: '原消息不存在' });
    const targetConv = db.getConversation(targetId);
    if (!targetConv) return res.status(404).json({ error: '目标对话不存在' });

    const msg = db.createMessage({
      conversationId: targetConv.id,
      type: orig.type,
      content: orig.content,
      fileName: orig.file_name,
      filePath: orig.file_path,
      fileSize: orig.file_size,
      mimeType: orig.mime_type,
      senderDeviceId: req.device.id,
      senderName: req.device.name,
      senderType: req.device.type,
    });
    broadcast('message:created', { message: msg });
    broadcast('conversations:updated', { conversations: db.listConversations() });
    res.status(201).json({ message: msg });
  });

  // 删除单条消息
  app.delete('/api/messages/:id', requireAuth, (req, res) => {
    const deleted = db.deleteMessage(req.params.id);
    if (!deleted) return res.status(404).json({ error: '消息不存在' });
    broadcast('message:deleted', {
      id: deleted.id,
      conversationId: deleted.conversation_id,
    });
    broadcast('conversations:updated', { conversations: db.listConversations() });
    res.json({ ok: true });
  });

  // 文件读取 / 视频 Range 流式播放 / 原图下载
  app.get('/api/files/:messageId', requireAuth, (req, res) => {
    const msg = db.getMessage(req.params.messageId);
    if (!msg || !msg.file_path) {
      return res.status(404).json({ error: '文件不存在' });
    }
    const fullPath = path.resolve(db.filesDir, msg.file_path);
    if (!fullPath.startsWith(path.resolve(db.filesDir)) || !fs.existsSync(fullPath)) {
      return res.status(404).json({ error: '本地文件已丢失' });
    }

    const stat = fs.statSync(fullPath);
    const mime = msg.mime_type || 'application/octet-stream';
    const isDownload = req.query.download === '1';
    const encodedName = encodeURIComponent(msg.file_name || 'file');

    res.setHeader('Content-Type', mime);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=86400');

    if (isDownload) {
      res.setHeader(
        'Content-Disposition',
        `attachment; filename*=UTF-8''${encodedName}`
      );
    } else {
      res.setHeader(
        'Content-Disposition',
        `inline; filename*=UTF-8''${encodedName}`
      );
    }

    const range = req.headers.range;
    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;
      if (start >= stat.size || end >= stat.size) {
        res.status(416).setHeader('Content-Range', `bytes */${stat.size}`).end();
        return;
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
      res.setHeader('Content-Length', end - start + 1);
      fs.createReadStream(fullPath, { start, end }).pipe(res);
      return;
    }

    res.setHeader('Content-Length', stat.size);
    fs.createReadStream(fullPath).pipe(res);
  });

  // ---------- 托管前端构建产物 ----------
  if (webDistDir && fs.existsSync(webDistDir)) {
    app.use(express.static(webDistDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/ws')) {
        return next();
      }
      res.sendFile(path.join(webDistDir, 'index.html'));
    });
  }

  // ---------- 启动与停止 ----------
  function start() {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '0.0.0.0', () => {
        actualPort = server.address().port;
        resolve({
          port: actualPort,
          addresses: getLanAddresses(),
          dataDir,
        });
      });
    });
  }

  function stop() {
    return new Promise((resolve) => {
      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch (_) {}
      }
      wss.close(() => {
        server.close(() => {
          db.close();
          resolve();
        });
      });
    });
  }

  return { app, server, db, start, stop };
}

module.exports = { createLanDropServer };
