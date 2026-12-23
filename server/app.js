const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { pipeline } = require('stream');
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const { WebSocketServer } = require('ws');
const { version: pkgVersion } = require('../package.json');
const { LanDropDB } = require('./db');
const { createDiscoveryResponder, DEFAULT_DISCOVERY_PORT } = require('./discovery');
const {
  getLanAddresses,
  getLanSignature,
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
  'video/x-m4v',
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/ogg',
  'audio/mp4',
  'audio/x-m4a',
  'audio/aac',
  'audio/flac',
]);

const ALLOWED_THUMB_MIMES = new Set(['image/webp', 'image/jpeg', 'image/jpg']);
const MAX_THUMB_BYTES = 512 * 1024;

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
  if (!origin || origin === 'null') return true;
  if (origin === 'capacitor://localhost' || origin === 'ionic://localhost') {
    return true;
  }
  try {
    const u = new URL(origin);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return true;
    if (host.endsWith('.local')) return true;
    // RFC1918 private IPv4
    if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    // CGNAT / Tailscale 100.64.0.0/10 (100.64.x.x - 100.127.x.x)
    if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    // Link-local 169.254.0.0/16
    if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    // IPv6 ULA (fc00::/7) and Link-Local (fe80::/10)
    if (/^f[cd][0-9a-f]{2}:/i.test(host)) return true;
    if (/^fe[89ab][0-9a-f]:/i.test(host)) return true;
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
  // 若已包含非 Latin1 Unicode 字符（> 0xFF），说明已是正确 UTF-8 字符串，禁止再按 latin1 重解
  for (let i = 0; i < rawName.length; i++) {
    if (rawName.charCodeAt(i) > 0xff) return rawName;
  }
  try {
    const decoded = Buffer.from(rawName, 'latin1').toString('utf8');
    if (!decoded.includes('\ufffd')) return decoded;
  } catch (_) {}
  return rawName;
}

function rfc5987Encode(str) {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()
  );
}

function buildAsciiFilename(fileName) {
  const raw = String(fileName || 'file');
  const ext = path.extname(raw).replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 16);
  const base = raw
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\;]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  if (!base || /^_+$/.test(base)) {
    return `file${ext}`;
  }
  return base.slice(0, 120);
}

function buildContentDisposition(disposition, fileName) {
  const safeName = String(fileName || 'file');
  const ascii = buildAsciiFilename(safeName);
  const encoded = rfc5987Encode(safeName);
  return `${disposition}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

function parseSingleByteRange(rangeHeader, totalSize) {
  if (typeof rangeHeader !== 'string') return null;
  const trimmed = rangeHeader.trim();
  const match = /^bytes=(\d*)-(\d*)$/.exec(trimmed);
  if (!match) return { invalid: true };

  const [, startStr, endStr] = match;
  if (startStr === '' && endStr === '') return { invalid: true };
  if (totalSize <= 0) return { invalid: true };

  if (startStr === '') {
    // Suffix range: bytes=-N
    const suffixLen = Number(endStr);
    if (!Number.isSafeInteger(suffixLen) || suffixLen <= 0) {
      return { invalid: true };
    }
    const start = Math.max(0, totalSize - suffixLen);
    return { start, end: totalSize - 1 };
  }

  const start = Number(startStr);
  if (!Number.isSafeInteger(start) || start < 0 || start >= totalSize) {
    return { invalid: true };
  }

  if (endStr === '') {
    // Open-ended range: bytes=start-
    return { start, end: totalSize - 1 };
  }

  const rawEnd = Number(endStr);
  if (!Number.isSafeInteger(rawEnd) || rawEnd < start) {
    return { invalid: true };
  }
  const end = Math.min(rawEnd, totalSize - 1);
  return { start, end };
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

function parseUploadMeta(rawMeta) {
  if (!rawMeta) return [];
  if (Array.isArray(rawMeta)) {
    return rawMeta.map((item) => {
      if (typeof item === 'string') {
        try {
          const parsed = JSON.parse(item);
          return parsed && typeof parsed === 'object' ? parsed : {};
        } catch {
          return {};
        }
      }
      return item && typeof item === 'object' ? item : {};
    });
  }
  if (typeof rawMeta === 'string') {
    try {
      const parsed = JSON.parse(rawMeta);
      if (Array.isArray(parsed)) return parsed;
      if (parsed && typeof parsed === 'object') return [parsed];
      return [];
    } catch {
      return [];
    }
  }
  return [];
}

function safeUnlinkAbs(filePath) {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch (_) {}
}

function cleanupMulterFiles(filesObj) {
  if (!filesObj) return;
  if (Array.isArray(filesObj)) {
    for (const f of filesObj) safeUnlinkAbs(f?.path);
    return;
  }
  if (typeof filesObj === 'object') {
    for (const list of Object.values(filesObj)) {
      if (Array.isArray(list)) {
        for (const f of list) safeUnlinkAbs(f?.path);
      }
    }
  }
}

function createLanDropServer({
  dataDir,
  webDistDir,
  port = 17890,
  onOpenFolder,
  generateThumbnail,
  enableDiscovery = true,
  discoveryPort = DEFAULT_DISCOVERY_PORT,
  onNetworkChange,
} = {}) {
  const db = new LanDropDB(dataDir);
  const app = express();
  const server = http.createServer(app);
  // 禁止大文件上传/下载在 5 分钟默认超时处被强行切断
  server.requestTimeout = 0;
  // 默认 5 秒就回收空闲连接，手机恰好复用该连接发请求时会被重置，表现为偶发“网络异常”
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 70000;

  const wss = new WebSocketServer({ server, path: '/ws' });

  // 在线设备连接映射：deviceId -> Set<WebSocket>
  const onlineSockets = new Map();
  // 配对码防爆破记录：ip -> { failures, lockedUntil, lastAttemptAt }
  const pairAttempts = new Map();
  // touchDevice 节流缓存：deviceId -> { time, ip }
  const lastDeviceTouch = new Map();
  // 二维码 PNG DataURL 缓存：pairUrl -> dataUrl
  const qrCache = new Map();
  // 缩略图生成并发去重：messageId -> Promise<string|null>
  const inFlightThumbs = new Map();

  let actualPort = port;
  let discovery = null;
  let activeDiscoveryPort = null;
  let wsHeartbeatTimer = null;
  let networkCheckTimer = null;
  let lastLanSig = getLanSignature();
  let stopPromise = null;

  async function getCachedQrDataUrl(pairUrl) {
    if (qrCache.has(pairUrl)) {
      return qrCache.get(pairUrl);
    }
    const dataUrl = await generateQrDataUrl(pairUrl);
    if (qrCache.size >= 24) {
      const oldestKey = qrCache.keys().next().value;
      qrCache.delete(oldestKey);
    }
    qrCache.set(pairUrl, dataUrl);
    return dataUrl;
  }

  function throttledTouchDevice(deviceId, ip) {
    const now = Date.now();
    const prev = lastDeviceTouch.get(deviceId);
    if (!prev || now - prev.time >= 30000 || (ip && prev.ip !== ip)) {
      lastDeviceTouch.set(deviceId, { time: now, ip: ip || prev?.ip || '' });
      db.touchDevice(deviceId, ip);
    }
  }

  function prunePairAttempts(now) {
    for (const [ip, rec] of pairAttempts.entries()) {
      const lockExpired = rec.lockedUntil > 0 && rec.lockedUntil <= now;
      const stale = now - (rec.lastAttemptAt || 0) > 15 * 60 * 1000;
      if (lockExpired || (rec.lockedUntil === 0 && stale)) {
        pairAttempts.delete(ip);
      }
    }
  }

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
      exposedHeaders: [
        'X-Issued-Device-Token',
        'Content-Disposition',
        'Content-Length',
        'Content-Range',
        'Accept-Ranges',
        'ETag',
      ],
    })
  );

  app.use(express.json({ limit: '10mb' }));

  // ---------- WebSocket 广播与心跳 ----------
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
        try {
          client.send(data);
        } catch (_) {}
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
    ws.on('error', () => {});

    const origin = req.headers.origin;
    if (origin && !isPrivateOrLocalOrigin(origin)) {
      ws.close(4003, 'Forbidden origin');
      return;
    }

    let url;
    try {
      url = new URL(req.url || '/ws', `http://localhost:${actualPort || 17890}`);
    } catch {
      ws.close(4000, 'Invalid URL');
      return;
    }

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
    ws.isAlive = true;

    if (device) {
      throttledTouchDevice(device.id, getClientIp(req));
    }

    if (!onlineSockets.has(deviceId)) {
      onlineSockets.set(deviceId, new Set());
    }
    onlineSockets.get(deviceId).add(ws);
    broadcastDevices();

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (raw) => {
      ws.isAlive = true;
      try {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'ping') {
          try {
            ws.send(JSON.stringify({ event: 'pong', timestamp: Date.now() }));
          } catch (_) {}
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
        throttledTouchDevice(dev.id, getClientIp(req));
        return dev;
      }
    }
    if (isLocalhostRequest(req)) {
      return db.getHostDevice();
    }
    return null;
  }

  function isHostDevice(device) {
    return Boolean(device && device.is_host);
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
    if (!isHostDevice(req.device)) {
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
      version: pkgVersion,
      serverId: settings.serverId,
      hostName: settings.hostName,
      authMode: settings.authMode,
      port: actualPort,
      addresses: getLanAddresses(),
    });
  });

  app.get('/api/auth/status', (req, res) => {
    const settings = db.getSettings();
    const device = resolveDevice(req);
    const detected = detectDeviceFromUA(req.headers['user-agent']);

    if (device) {
      const isHost = isHostDevice(device);
      return res.json({
        authenticated: true,
        isHost,
        canOpenFolder: isHost && typeof onOpenFolder === 'function',
        serverId: settings.serverId,
        authMode: settings.authMode,
        hostName: settings.hostName,
        device: {
          id: device.id,
          name: device.name,
          type: device.type,
          isHost,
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
        canOpenFolder: false,
        serverId: settings.serverId,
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
      canOpenFolder: false,
      serverId: settings.serverId,
      authMode: settings.authMode,
      hostName: settings.hostName,
      suggestedDeviceName: detected.defaultName,
      suggestedDeviceType: detected.type,
    });
  });

  app.post('/api/auth/pair', (req, res) => {
    const ip = getClientIp(req);
    const now = Date.now();
    prunePairAttempts(now);
    const record = pairAttempts.get(ip) || {
      failures: 0,
      lockedUntil: 0,
      lastAttemptAt: now,
    };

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
      record.lastAttemptAt = now;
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
      serverId: settings.serverId,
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
    const requestedIp = req.query.ip ? String(req.query.ip).trim() : '';
    const validAddr = requestedIp
      ? addresses.find((a) => a.address === requestedIp)
      : null;
    const selectedIp = validAddr ? validAddr.address : addresses[0].address;
    const baseUrl = `http://${selectedIp}:${actualPort}`;
    const isHost = isHostDevice(req.device);
    const pairUrl =
      isHost && settings.authMode === 'trusted'
        ? `${baseUrl}/?pair=${settings.pairCode}`
        : baseUrl;
    const qrDataUrl = await getCachedQrDataUrl(pairUrl);

    res.json({
      serverId: settings.serverId,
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
    res.json(db.getAggregateStats());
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
      isHost: isHostDevice(req.device),
    });
  });

  app.patch('/api/devices/:id', requireAuth, (req, res) => {
    // 仅允许主机重命名任意设备，或设备重命名自身
    if (!isHostDevice(req.device) && req.device.id !== req.params.id) {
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
    lastDeviceTouch.delete(req.params.id);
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
  app.get('/api/categories', requireAuth, (_req, res) => {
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
  app.get('/api/conversations', requireAuth, (_req, res) => {
    res.json({ conversations: db.listConversations() });
  });

  app.post('/api/conversations', requireAuth, (req, res, next) => {
    const { name, icon, categoryId, description, pinned } = req.body || {};
    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: '对话名称不能为空' });
    }
    try {
      const created = db.createConversation({
        name,
        icon,
        categoryId,
        description,
        pinned,
      });
      broadcast('conversations:updated', { conversations: db.listConversations() });
      return res.status(201).json(created);
    } catch (err) {
      if (err?.code === 'INVALID_CATEGORY') {
        return res.status(400).json({ error: err.code, message: err.message });
      }
      return next(err);
    }
  });

  app.patch('/api/conversations/:id', requireAuth, (req, res, next) => {
    try {
      const updated = db.updateConversation(req.params.id, req.body || {});
      if (!updated) return res.status(404).json({ error: '对话不存在' });
      broadcast('conversations:updated', { conversations: db.listConversations() });
      return res.json(updated);
    } catch (err) {
      if (err?.code === 'INVALID_CATEGORY') {
        return res.status(400).json({ error: err.code, message: err.message });
      }
      return next(err);
    }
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
    const { limit, before, beforeId, type, q } = req.query;
    const { messages, hasMore } = db.listMessages(req.params.id, {
      limit,
      before,
      beforeId,
      type,
      q,
    });
    res.json({ messages, hasMore });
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

  const isThumbField = (name) => name === 'thumbs' || name === 'thumb';

  function resolveUploadTarget(req, file) {
    const uniquePrefix = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    if (isThumbField(file.fieldname)) {
      fs.mkdirSync(db.thumbsDir, { recursive: true });
      const ext = String(file.mimetype || '').toLowerCase() === 'image/webp' ? '.webp' : '.jpg';
      return { dir: db.thumbsDir, name: `thumb-${uniquePrefix}${ext}` };
    }
    const safeBase = decodeFilename(file.originalname)
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .slice(0, 120);
    return { dir: db.getConversationFilesDir(req.params.id), name: `${uniquePrefix}-${safeBase}` };
  }

  // 自行落盘而不用 multer.diskStorage：后者在客户端断线时不会关闭写入流，半截文件会一直留在磁盘上
  const uploadStorage = {
    _handleFile(req, file, cb) {
      let target;
      try {
        target = resolveUploadTarget(req, file);
      } catch (err) {
        cb(err);
        return;
      }
      const fullPath = path.join(target.dir, target.name);
      const out = fs.createWriteStream(fullPath);
      req._uploadStreams.add(out);
      pipeline(file.stream, out, (err) => {
        req._uploadStreams.delete(out);
        if (err) {
          safeUnlinkAbs(fullPath);
          cb(err);
          return;
        }
        req._uploadPaths.push(fullPath);
        cb(null, {
          destination: target.dir,
          filename: target.name,
          path: fullPath,
          size: out.bytesWritten,
        });
      });
    },
    _removeFile(_req, file, cb) {
      safeUnlinkAbs(file.path);
      cb(null);
    },
  };

  const upload = multer({
    storage: uploadStorage,
    limits: {
      files: 100,
      fileSize: 4 * 1024 * 1024 * 1024,
    },
  });

  // 上传去重：客户端超时重发时带同一个 clientId，若上次其实已收下（只是响应丢了）就直接返回原消息
  const recentUploads = new Map(); // `${conversationId}:${clientId}` -> { ids, at }
  const UPLOAD_DEDUP_TTL = 30 * 60 * 1000;

  function uploadDedupKey(req) {
    const clientId = String(req.query.clientId || '').trim();
    return /^[A-Za-z0-9_-]{8,64}$/.test(clientId) ? `${req.params.id}:${clientId}` : '';
  }

  function lookupUpload(key) {
    const hit = key ? recentUploads.get(key) : null;
    if (!hit) return null;
    const messages = hit.ids.map((id) => db.getMessage(id)).filter(Boolean);
    // 消息已被用户删除则视为没传过，允许重新发送
    if (Date.now() - hit.at > UPLOAD_DEDUP_TTL || messages.length !== hit.ids.length) {
      recentUploads.delete(key);
      return null;
    }
    return messages;
  }

  function rememberUpload(key, messages) {
    if (!key) return;
    recentUploads.set(key, { ids: messages.map((m) => m.id), at: Date.now() });
    if (recentUploads.size > 1000) {
      recentUploads.delete(recentUploads.keys().next().value);
    }
  }

  const uploadFieldsMiddleware = upload.fields([
    { name: 'files', maxCount: 50 },
    { name: 'thumbs', maxCount: 50 },
    { name: 'thumb', maxCount: 1 }, // v1.1.x 手机端的字段名
  ]);

  const handleUploadPipeline = [
    requireAuth,
    (req, res, next) => {
      const conv = db.getConversation(req.params.id);
      if (!conv) return res.status(404).json({ error: '对话不存在' });

      const duplicate = lookupUpload(uploadDedupKey(req));
      if (duplicate) {
        // 继续读完并丢弃请求体再应答，避免客户端还在发送时连接被重置
        req.on('error', () => {});
        req.on('end', () => res.status(200).json({ messages: duplicate, duplicate: true }));
        req.resume();
        return undefined;
      }

      req._uploadCommitted = false;
      req._uploadStreams = new Set();
      req._uploadPaths = [];
      req.on('aborted', () => {
        if (req._uploadCommitted) return;
        for (const out of req._uploadStreams) out.destroy(new Error('客户端已断开'));
        for (const p of req._uploadPaths) safeUnlinkAbs(p);
      });
      return next();
    },
    uploadFieldsMiddleware,
    (req, res, next) => {
      const uploadedFiles = Array.isArray(req.files?.files) ? req.files.files : [];
      const uploadedThumbs = [...(req.files?.thumbs || []), ...(req.files?.thumb || [])];

      if (uploadedFiles.length === 0) {
        cleanupMulterFiles(req.files);
        return res.status(400).json({ error: '未收到任何文件' });
      }

      // 两次重发同时在途时，先完成的那次生效，后到的直接丢弃
      const dedupKey = uploadDedupKey(req);
      const duplicate = lookupUpload(dedupKey);
      if (duplicate) {
        cleanupMulterFiles(req.files);
        return res.status(200).json({ messages: duplicate, duplicate: true });
      }

      const caption = String(req.body?.caption || '').trim();
      const metaList = parseUploadMeta(req.body?.meta);

      // 校验上传的缩略图（仅允许 webp/jpeg 且 <= 512KB）
      const validThumbMask = uploadedThumbs.map((t) => {
        const mime = String(t.mimetype || '').toLowerCase();
        return ALLOWED_THUMB_MIMES.has(mime) && t.size > 0 && t.size <= MAX_THUMB_BYTES;
      });
      // 支持通过原文件名 thumb_<index>.webp/jpg 精确映射稀疏缩略图
      const thumbByFileIdx = new Map();
      for (let ti = 0; ti < uploadedThumbs.length; ti++) {
        const nameMatch = /^thumb_(\d+)\./i.exec(uploadedThumbs[ti].originalname || '');
        if (nameMatch) {
          const fileIdx = Number(nameMatch[1]);
          if (Number.isInteger(fileIdx) && !thumbByFileIdx.has(fileIdx)) {
            thumbByFileIdx.set(fileIdx, ti);
          }
        }
      }

      const usedThumbIndices = new Set();
      let sequentialThumbCursor = 0;

      const batchItems = [];
      for (let i = 0; i < uploadedFiles.length; i++) {
        const f = uploadedFiles[i];
        const meta = metaList[i] && typeof metaList[i] === 'object' ? metaList[i] : {};
        const originalName = decodeFilename(f.originalname);
        const msgType = classifyMime(f.mimetype, originalName);
        const relPath = path.relative(db.filesDir, f.path);

        let matchedThumbIdx = -1;
        if (Number.isInteger(meta.thumbIndex) && meta.thumbIndex >= 0) {
          matchedThumbIdx = meta.thumbIndex;
        } else if (thumbByFileIdx.has(i)) {
          matchedThumbIdx = thumbByFileIdx.get(i);
        } else if (meta.hasThumb === true) {
          while (
            sequentialThumbCursor < uploadedThumbs.length &&
            usedThumbIndices.has(sequentialThumbCursor)
          ) {
            sequentialThumbCursor += 1;
          }
          if (sequentialThumbCursor < uploadedThumbs.length) {
            matchedThumbIdx = sequentialThumbCursor;
            sequentialThumbCursor += 1;
          }
        } else if (
          meta.thumbIndex !== null &&
          meta.hasThumb !== false &&
          i < uploadedThumbs.length
        ) {
          matchedThumbIdx = i;
        }

        let thumbPath = null;
        if (
          matchedThumbIdx >= 0 &&
          matchedThumbIdx < uploadedThumbs.length &&
          validThumbMask[matchedThumbIdx] &&
          !usedThumbIndices.has(matchedThumbIdx)
        ) {
          usedThumbIndices.add(matchedThumbIdx);
          thumbPath = path.basename(uploadedThumbs[matchedThumbIdx].path);
        }

        const mediaWidth = Number(meta.width) > 0 ? Math.round(Number(meta.width)) : 0;
        const mediaHeight = Number(meta.height) > 0 ? Math.round(Number(meta.height)) : 0;
        const mediaDuration = Number(meta.duration) > 0 ? Number(meta.duration) : 0;

        batchItems.push({
          conversationId: req.params.id,
          type: msgType,
          content: caption,
          fileName: originalName,
          filePath: relPath,
          fileSize: f.size,
          mimeType: f.mimetype || 'application/octet-stream',
          thumbPath,
          mediaWidth,
          mediaHeight,
          mediaDuration,
          senderDeviceId: req.device.id,
          senderName: req.device.name,
          senderType: req.device.type,
        });
      }

      // 清理无效或未使用的缩略图临时文件
      for (let i = 0; i < uploadedThumbs.length; i++) {
        if (!usedThumbIndices.has(i)) {
          safeUnlinkAbs(uploadedThumbs[i].path);
        }
      }

      let createdMessages;
      try {
        createdMessages = db.createMessagesBatch(batchItems);
        req._uploadCommitted = true;
        rememberUpload(dedupKey, createdMessages);
      } catch (err) {
        cleanupMulterFiles(req.files);
        return next(err);
      }

      if (createdMessages.length > 1) {
        broadcast('messages:batch_created', {
          conversationId: req.params.id,
          messages: createdMessages,
        });
      } else if (createdMessages.length === 1) {
        broadcast('message:created', { message: createdMessages[0] });
      }

      broadcast('conversations:updated', { conversations: db.listConversations() });
      return res.status(201).json({ messages: createdMessages });
    },
  ];

  // 同时兼容新版 /upload 与历史 /messages/upload 路径
  app.post('/api/conversations/:id/messages/upload', ...handleUploadPipeline);
  app.post('/api/conversations/:id/upload', ...handleUploadPipeline);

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
      thumbPath: orig.thumb_path,
      mediaWidth: orig.media_width,
      mediaHeight: orig.media_height,
      mediaDuration: orig.media_duration,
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

  async function sendStaticImmutableMedia(req, res, fullPath, mimeType, etagKey) {
    let stat;
    try {
      stat = await fs.promises.stat(fullPath);
      if (!stat.isFile()) return false;
    } catch {
      return false;
    }

    const etag = `"${etagKey}-${stat.size}-${Math.floor(stat.mtimeMs)}"`;
    res.setHeader('Content-Type', mimeType);
    res.setHeader('ETag', etag);
    res.setHeader('Last-Modified', stat.mtime.toUTCString());
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");

    if (req.headers['if-none-match'] === etag) {
      res.status(304).end();
      return true;
    }

    res.setHeader('Content-Length', stat.size);
    if (req.method === 'HEAD') {
      res.status(200).end();
      return true;
    }

    const stream = fs.createReadStream(fullPath);
    stream.on('error', () => {
      if (!res.headersSent) res.status(500).end();
      else res.destroy();
    });
    res.on('close', () => stream.destroy());
    stream.pipe(res);
    return true;
  }

  // 缩略图接口（优先已保存缩略图 -> 懒生成缩略图 -> 原图回退 -> 204）
  app.get('/api/files/:messageId/thumb', requireAuth, async (req, res, next) => {
    try {
      let msg = db.getMessage(req.params.messageId);
      if (!msg) return res.status(404).json({ error: '消息不存在' });

      const thumbsRoot = path.resolve(db.thumbsDir);
      const filesRoot = path.resolve(db.filesDir);

      // 1. 已有缩略图且磁盘存在
      if (msg.thumb_path) {
        const thumbFull = path.resolve(thumbsRoot, msg.thumb_path);
        if (thumbFull.startsWith(thumbsRoot + path.sep)) {
          const thumbMime = msg.thumb_path.toLowerCase().endsWith('.webp')
            ? 'image/webp'
            : 'image/jpeg';
          const served = await sendStaticImmutableMedia(
            req,
            res,
            thumbFull,
            thumbMime,
            `thumb-${msg.id}`
          );
          if (served) return;
        }
      }

      // 2. 无缩略图且为图片，若注入了 generateThumbnail 则按需生成（并发去重）
      if (msg.type === 'image' && msg.file_path && typeof generateThumbnail === 'function') {
        const origFull = path.resolve(filesRoot, msg.file_path);
        if (origFull.startsWith(filesRoot + path.sep)) {
          let pending = inFlightThumbs.get(msg.id);
          if (!pending) {
            pending = (async () => {
              try {
                await fs.promises.access(origFull, fs.constants.R_OK);
                fs.mkdirSync(thumbsRoot, { recursive: true });
                const finalName = `thumb-${msg.id}.jpg`;
                const tmpPath = path.join(thumbsRoot, `.tmp-${msg.id}-${Date.now()}.jpg`);
                const finalPath = path.join(thumbsRoot, finalName);
                const meta = await generateThumbnail(origFull, tmpPath, 480);
                if (fs.existsSync(tmpPath)) {
                  await fs.promises.rename(tmpPath, finalPath);
                  db.updateMessageMediaMeta(msg.id, {
                    thumbPath: finalName,
                    mediaWidth: meta?.width || msg.media_width || 0,
                    mediaHeight: meta?.height || msg.media_height || 0,
                  });
                  return finalPath;
                }
                return null;
              } catch {
                return null;
              } finally {
                inFlightThumbs.delete(msg.id);
              }
            })();
            inFlightThumbs.set(msg.id, pending);
          }

          const generatedPath = await pending;
          if (generatedPath) {
            const served = await sendStaticImmutableMedia(
              req,
              res,
              generatedPath,
              'image/jpeg',
              `thumb-${msg.id}`
            );
            if (served) return;
          }
        }
      }

      // 3. 图片仍无缩略图时回退到原图（仅限安全可内联图片）
      if (msg.type === 'image' && msg.file_path) {
        const origFull = path.resolve(filesRoot, msg.file_path);
        const mime = String(msg.mime_type || '').toLowerCase();
        const ext = path.extname(msg.file_name || '').toLowerCase();
        if (
          origFull.startsWith(filesRoot + path.sep) &&
          !DANGEROUS_EXTS.has(ext) &&
          SAFE_INLINE_MIMES.has(mime)
        ) {
          const served = await sendStaticImmutableMedia(
            req,
            res,
            origFull,
            mime,
            `img-${msg.id}`
          );
          if (served) return;
        }
      }

      // 4. 无封面的视频/普通文件返回 204 No Content
      return res.status(204).end();
    } catch (err) {
      return next(err);
    }
  });

  // 文件读取 / 视频 Range 流式播放 / 安全下载（防 XSS + ETag/304 + RFC 9110 Range + HEAD）
  app.get('/api/files/:messageId', requireAuth, async (req, res, next) => {
    try {
      const msg = db.getMessage(req.params.messageId);
      if (!msg || !msg.file_path) {
        return res.status(404).json({ error: '文件不存在' });
      }

      const filesRoot = path.resolve(db.filesDir);
      const fullPath = path.resolve(filesRoot, msg.file_path);
      if (!fullPath.startsWith(filesRoot + path.sep)) {
        return res.status(404).json({ error: '本地文件已丢失' });
      }

      let stat;
      try {
        stat = await fs.promises.stat(fullPath);
        if (!stat.isFile()) {
          return res.status(404).json({ error: '本地文件已丢失' });
        }
      } catch {
        return res.status(404).json({ error: '本地文件已丢失' });
      }

      const mime = String(msg.mime_type || 'application/octet-stream').toLowerCase();
      const ext = path.extname(msg.file_name || '').toLowerCase();
      const canInline =
        req.query.download !== '1' &&
        !DANGEROUS_EXTS.has(ext) &&
        SAFE_INLINE_MIMES.has(mime);

      const etag = `"${msg.id}-${stat.size}-${Math.floor(stat.mtimeMs)}"`;

      res.setHeader('Content-Type', canInline ? mime : 'application/octet-stream');
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('ETag', etag);
      res.setHeader('Last-Modified', stat.mtime.toUTCString());
      res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.setHeader(
        'Content-Disposition',
        buildContentDisposition(canInline ? 'inline' : 'attachment', msg.file_name || 'file')
      );

      const rangeHeader = req.headers.range;
      if (!rangeHeader && req.headers['if-none-match'] === etag) {
        return res.status(304).end();
      }

      if (rangeHeader) {
        const parsed = parseSingleByteRange(rangeHeader, stat.size);
        if (!parsed || parsed.invalid) {
          res.status(416).setHeader('Content-Range', `bytes */${stat.size}`).end();
          return;
        }

        const { start, end } = parsed;
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
        res.setHeader('Content-Length', end - start + 1);

        if (req.method === 'HEAD') {
          res.end();
          return;
        }

        const stream = fs.createReadStream(fullPath, { start, end });
        stream.on('error', () => {
          if (!res.headersSent) res.status(500).end();
          else res.destroy();
        });
        res.on('close', () => stream.destroy());
        stream.pipe(res);
        return;
      }

      res.setHeader('Content-Length', stat.size);
      if (req.method === 'HEAD') {
        res.status(200).end();
        return;
      }

      const stream = fs.createReadStream(fullPath);
      stream.on('error', () => {
        if (!res.headersSent) res.status(500).end();
        else res.destroy();
      });
      res.on('close', () => stream.destroy());
      stream.pipe(res);
    } catch (err) {
      return next(err);
    }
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
  app.use((err, req, res, _next) => {
    if (req && req.files && !req._uploadCommitted) {
      cleanupMulterFiles(req.files);
    }
    if (err instanceof multer.MulterError) {
      return res.status(400).json({
        error: err.code,
        message:
          err.code === 'LIMIT_FILE_COUNT' ||
          (err.code === 'LIMIT_UNEXPECTED_FILE' && ['files', 'thumbs'].includes(err.field))
            ? '单次最多上传 50 个文件'
            : err.code === 'LIMIT_UNEXPECTED_FILE'
              ? '手机端与电脑端版本不兼容，请把两边都更新到最新版本'
              : err.code === 'LIMIT_FILE_SIZE'
                ? '单个文件超过 4GB 限制'
                : `上传错误：${err.message}`,
      });
    }
    if (err && err.code === 'ENOSPC') {
      return res.status(507).json({
        error: 'DISK_FULL',
        message: '电脑磁盘空间不足，无法保存文件',
      });
    }
    if (err && typeof err.status === 'number' && err.status >= 400 && err.status < 500) {
      return res.status(err.status).json({
        error: err.code || 'BAD_REQUEST',
        message: err.message || '请求参数无效',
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
      server.listen(port, '0.0.0.0', async () => {
        actualPort = server.address().port;
        lastLanSig = getLanSignature();

        // WebSocket 服务端心跳保活（每 20 秒 ping，失联自动清理）
        wsHeartbeatTimer = setInterval(() => {
          for (const client of wss.clients) {
            if (client.isAlive === false) {
              try {
                client.terminate();
              } catch (_) {}
              continue;
            }
            client.isAlive = false;
            try {
              client.ping();
            } catch (_) {}
          }
        }, 20000);
        wsHeartbeatTimer.unref?.();

        // 每 5 秒检测局域网 IP 变化并推送 network:changed
        networkCheckTimer = setInterval(() => {
          try {
            const sig = getLanSignature();
            if (sig !== lastLanSig) {
              lastLanSig = sig;
              const addresses = getLanAddresses();
              const settings = db.getSettings();
              const payload = {
                addresses,
                serverId: settings.serverId,
                port: actualPort,
              };
              broadcast('network:changed', payload);
              if (typeof onNetworkChange === 'function') {
                try {
                  onNetworkChange(payload);
                } catch (_) {}
              }
            }
          } catch (_) {}
        }, 5000);
        networkCheckTimer.unref?.();

        // 启动 UDP 局域网发现应答器（失败不阻断 HTTP 服务）
        if (enableDiscovery !== false) {
          discovery = createDiscoveryResponder({
            discoveryPort,
            getAnnouncePayload: () => {
              const settings = db.getSettings();
              return {
                serverId: settings.serverId,
                hostName: settings.hostName,
                authMode: settings.authMode,
                port: actualPort,
                addresses: getLanAddresses(),
              };
            },
          });
          try {
            const discInfo = await discovery.start();
            activeDiscoveryPort = discInfo.port;
          } catch (err) {
            console.warn('UDP discovery responder skipped:', err.message);
            discovery = null;
            activeDiscoveryPort = null;
          }
        }

        const settings = db.getSettings();
        resolve({
          serverId: settings.serverId,
          port: actualPort,
          discoveryPort: activeDiscoveryPort,
          addresses: getLanAddresses(),
          dataDir,
        });
      });
    });
  }

  function stop() {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      if (wsHeartbeatTimer) {
        clearInterval(wsHeartbeatTimer);
        wsHeartbeatTimer = null;
      }
      if (networkCheckTimer) {
        clearInterval(networkCheckTimer);
        networkCheckTimer = null;
      }

      if (discovery) {
        try {
          await discovery.stop();
        } catch (_) {}
        discovery = null;
        activeDiscoveryPort = null;
      }

      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch (_) {}
      }

      await new Promise((resolve) => {
        try {
          wss.close(() => resolve());
        } catch (_) {
          resolve();
        }
      });

      await new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(fallbackTimer);
          resolve();
        };
        const fallbackTimer = setTimeout(finish, 2000);
        fallbackTimer.unref?.();
        try {
          server.closeAllConnections?.();
          server.close(finish);
        } catch (_) {
          finish();
        }
      });

      try {
        db.close();
      } catch (_) {}
    })();
    return stopPromise;
  }

  return { app, server, db, start, stop };
}

module.exports = {
  createLanDropServer,
  isPrivateOrLocalOrigin,
  decodeFilename,
  parseSingleByteRange,
  buildContentDisposition,
};
