const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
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

const SAFE_INLINE_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/ogg',
  'audio/mp4',
  'audio/aac',
  'audio/flac',
]);

const DANGEROUS_EXTS = new Set([
  '.html',
  '.htm',
  '.xhtml',
  '.svg',
  '.svgz',
  '.xml',
  '.js',
  '.mjs',
  '.cjs',
  '.swf',
]);

function isPrivateOrLocalOrigin(origin) {
  if (!origin) return true;
  if (origin === 'capacitor://localhost' || origin === 'ionic://localhost') {
    return true;
  }
  try {
    const u = new URL(origin);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname;
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return true;
    if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    return false;
  } catch {
    return false;
  }
}

function safeCompareCode(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function decodeFilename(rawName) {
  if (!rawName) return 'file';
  try {
    const decoded = Buffer.from(rawName, 'latin1').toString('utf8');
    if (!decoded.includes('\ufffd')) return decoded;
  } catch (_) {}
  return rawName;
}

function classifyMime(mimeType = '', fileName = '') {
  const mime = String(mimeType).toLowerCase();
  const ext = path.extname(fileName).toLowerCase();
  // SVG 含脚本风险，归类为普通文件强制下载，避免当作图片直接渲染
  if (ext === '.svg' || mime === 'image/svg+xml') {
    return 'file';
  }
  if (
    mime.startsWith('image/') ||
    ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.heic', '.avif'].includes(ext)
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
  // 配对码防爆破记录：ip -> { failures, lockedUntil }
  const pairAttempts = new Map();
  let actualPort = port;

  // ---------- 基础安全头与严格局域网 CORS ----------
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');

    const origin = req.headers.origin;
    if (origin && !isPrivateOrLocalOrigin(origin)) {
      return res.status(403).json({
        error: 'FORBIDDEN_ORIGIN',
        message: '已拦截来自外部域名的跨站请求',
      });
    }
    return next();
  });

  app.use(
    cors({
      origin: (origin, cb) => {
        if (isPrivateOrLocalOrigin(origin)) {
          cb(null, true);
        } else {
          cb(null, false);
        }
      },
      credentials: false,
      exposedHeaders: ['X-Issued-Device-Token'],
    })
  );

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
    const origin = req.headers.origin;
    if (origin && !isPrivateOrLocalOrigin(origin)) {
      ws.close(4003, 'Forbidden origin');
      return;
    }

    const url = new URL(req.url, `http://localhost:${actualPort}`);
    const token = url.searchParams.get('token') || '';
    const isLocal = isLocalhostRequest(req);
    const settings = db.getSettings();

    let device = null;
    if (token) {
      device = db.getDeviceByToken(token);
    }
    if (!device && isLocal) {
      device = db.getHostDevice();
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

  // ---------- 认证与权限中间件 ----------
  function resolveDevice(req) {
    // 若显式带了已信任设备 token，优先识别该设备（也方便区分本机测试与手机身份）
    const token = req.headers['x-device-token'] || req.query.token || '';
    if (token) {
      const dev = db.getDeviceByToken(String(token));
      if (dev) {
        db.touchDevice(dev.id, getClientIp(req));
        return dev;
      }
    }
    if (isLocalhostRequest(req)) {
      return db.getHostDevice();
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

  function requireHost(req, res, next) {
    if (!req.device || !req.device.is_host) {
      return res.status(403).json({
        error: 'HOST_ONLY',
        message: '此安全管理操作仅允许在电脑主机端执行',
      });
    }
    return next();
  }

  // ---------- 公开接口（探活、配对与状态检查） ----------
  app.get('/api/ping', (_req, res) => {
    const settings = db.getSettings();
    res.json({
      app: 'landrop-console',
      hostName: settings.hostName,
      authMode: settings.authMode,
      port: actualPort,
    });
  });

  app.get('/api/auth/status', (req, res) => {
    const settings = db.getSettings();
    const device = resolveDevice(req);
    const detected = detectDeviceFromUA(req.headers['user-agent']);

    if (device) {
      return res.json({
        authenticated: true,
        isHost: Boolean(device.is_host),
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
    const ip = getClientIp(req);
    const now = Date.now();
    const record = pairAttempts.get(ip) || { failures: 0, lockedUntil: 0 };

    if (record.lockedUntil > now) {
      const remainSec = Math.ceil((record.lockedUntil - now) / 1000);
      return res.status(429).json({
        error: 'TOO_MANY_ATTEMPTS',
        message: `配对码连续输错次数过多，请 ${remainSec} 秒后再试`,
      });
    }

    const { pairCode, deviceName } = req.body || {};
    const settings = db.getSettings();

    if (
      settings.authMode === 'trusted' &&
      !safeCompareCode(String(pairCode || '').trim(), String(settings.pairCode).trim())
    ) {
      record.failures += 1;
      if (record.failures >= 5) {
        record.lockedUntil = now + 5 * 60 * 1000;
        record.failures = 0;
      }
      pairAttempts.set(ip, record);
      return res.status(403).json({
        error: 'INVALID_PAIR_CODE',
        message: '配对码不正确，请查看电脑端控制台上的 6 位配对码',
      });
    }

    pairAttempts.delete(ip);
    const detected = detectDeviceFromUA(req.headers['user-agent']);
    const finalName = String(deviceName || '').trim() || detected.defaultName;
    const created = db.registerTrustedDevice({
      name: finalName,
      type: detected.type,
      ip,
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
    const isHost = Boolean(req.device.is_host);
    const pairUrl =
      isHost && settings.authMode === 'trusted'
        ? `${baseUrl}/?pair=${settings.pairCode}`
        : baseUrl;
    const qrDataUrl = await generateQrDataUrl(pairUrl);

    res.json({
      port: actualPort,
      hostName: settings.hostName,
      authMode: settings.authMode,
      pairCode: isHost ? settings.pairCode : '',
      storageDir: isHost ? settings.storageDir : '',
      addresses,
      selectedIp,
      baseUrl,
      pairUrl,
      qrDataUrl,
      isHost,
      canOpenFolder: isHost && typeof onOpenFolder === 'function',
    });
  });

  app.get('/api/stats', requireAuth, (_req, res) => {
    const stats = db.db
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM conversations) as conversation_count,
          (SELECT COUNT(*) FROM messages) as message_count,
          (SELECT COUNT(*) FROM messages WHERE type != 'text') as file_count,
          (SELECT COALESCE(SUM(file_size), 0) FROM messages WHERE type != 'text') as total_bytes`
      )
      .get();
    res.json({
      conversationCount: stats.conversation_count,
      messageCount: stats.message_count,
      fileCount: stats.file_count,
      totalBytes: stats.total_bytes,
    });
  });

  app.patch('/api/settings', requireAuth, requireHost, (req, res) => {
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
    res.json({
      devices,
      currentDeviceId: req.device.id,
      isHost: Boolean(req.device.is_host),
    });
  });

  app.patch('/api/devices/:id', requireAuth, (req, res) => {
    // 仅允许主机重命名任意设备，或设备重命名自身
    if (!req.device.is_host && req.device.id !== req.params.id) {
      return res.status(403).json({
        error: 'FORBIDDEN',
        message: '仅电脑主机可以重命名其他设备',
      });
    }
    const { name } = req.body || {};
    const updated = db.renameDevice(req.params.id, name);
    if (!updated) {
      return res.status(404).json({ error: 'Device not found' });
    }
    broadcastDevices();
    res.json(updated);
  });

  app.delete('/api/devices/:id', requireAuth, requireHost, (req, res) => {
    const ok = db.revokeDevice(req.params.id);
    if (!ok) {
      return res.status(400).json({ error: '无法移除本机或设备不存在' });
    }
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

  app.post('/api/conversations/:id/open-folder', requireAuth, requireHost, (req, res) => {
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
      fileSize: 4 * 1024 * 1024 * 1024,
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

  // 文件读取 / 视频 Range 流式播放 / 安全下载（防 XSS）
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
    const mime = String(msg.mime_type || 'application/octet-stream').toLowerCase();
    const ext = path.extname(msg.file_name || '').toLowerCase();
    const canInline =
      req.query.download !== '1' &&
      !DANGEROUS_EXTS.has(ext) &&
      SAFE_INLINE_MIMES.has(mime);

    const encodedName = encodeURIComponent(msg.file_name || 'file');

    res.setHeader(
      'Content-Type',
      canInline ? mime : 'application/octet-stream'
    );
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader(
      'Content-Disposition',
      `${canInline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodedName}`
    );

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

  // ---------- 全局安全错误处理（不泄露堆栈） ----------
  app.use((err, _req, res, _next) => {
    if (err instanceof multer.MulterError) {
      return res.status(400).json({
        error: err.code,
        message:
          err.code === 'LIMIT_FILE_COUNT'
            ? '单次最多上传 50 个文件'
            : err.code === 'LIMIT_FILE_SIZE'
              ? '单个文件超过 4GB 限制'
              : `上传错误：${err.message}`,
      });
    }
    return res.status(500).json({
      error: 'INTERNAL_ERROR',
      message: '服务器内部错误，请稍后重试',
    });
  });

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
