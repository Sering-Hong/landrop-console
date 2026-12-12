const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { v4: uuidv4 } = require('uuid');

function generatePairCode() {
  return String(crypto.randomInt(100000, 999999));
}

function generateToken() {
  return crypto.randomBytes(24).toString('hex');
}

class LanDropDB {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.filesDir = path.join(dataDir, 'files');
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.filesDir, { recursive: true });

    this.dbPath = path.join(this.dataDir, 'landrop.db');
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');

    this._initSchema();
    this._seedDefaults();
  }

  _initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS categories (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        color TEXT NOT NULL DEFAULT '#10b981',
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        icon TEXT NOT NULL DEFAULT '💬',
        category_id TEXT,
        pinned INTEGER NOT NULL DEFAULT 0,
        description TEXT NOT NULL DEFAULT '',
        last_message_at INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        type TEXT NOT NULL,
        content TEXT NOT NULL DEFAULT '',
        file_name TEXT,
        file_path TEXT,
        file_size INTEGER DEFAULT 0,
        mime_type TEXT,
        sender_device_id TEXT,
        sender_name TEXT NOT NULL DEFAULT '本机电脑',
        sender_type TEXT NOT NULL DEFAULT 'desktop',
        created_at INTEGER NOT NULL,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_messages_conv_time
        ON messages(conversation_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS devices (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        type TEXT NOT NULL DEFAULT 'phone',
        token TEXT UNIQUE NOT NULL,
        ip TEXT NOT NULL DEFAULT '',
        user_agent TEXT NOT NULL DEFAULT '',
        trusted INTEGER NOT NULL DEFAULT 1,
        is_host INTEGER NOT NULL DEFAULT 0,
        last_seen_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
  }

  _seedDefaults() {
    const now = Date.now();
    const defaultHostName = `${os.hostname()}`;

    const ensureSetting = (key, value) => {
      this.db
        .prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)')
        .run(key, String(value));
    };

    ensureSetting('host_name', defaultHostName);
    ensureSetting('auth_mode', 'trusted'); // 'trusted' | 'open'
    ensureSetting('pair_code', generatePairCode());

    // 确保本机宿主设备存在
    const hostDevice = this.db
      .prepare('SELECT * FROM devices WHERE is_host = 1 LIMIT 1')
      .get();
    if (!hostDevice) {
      this.db
        .prepare(
          `INSERT INTO devices (id, name, type, token, ip, user_agent, trusted, is_host, last_seen_at, created_at)
           VALUES (?, ?, 'desktop', ?, '127.0.0.1', 'LanDrop Host', 1, 1, ?, ?)`
        )
        .run('host-local', defaultHostName, generateToken(), now, now);
    }

    // 初始化默认分类和默认对话（仅当表为空时）
    const convCount = this.db
      .prepare('SELECT COUNT(*) as c FROM conversations')
      .get().c;
    if (convCount === 0) {
      const catWork = 'cat-work';
      const catLife = 'cat-life';
      const catMedia = 'cat-media';

      const insertCat = this.db.prepare(
        'INSERT OR IGNORE INTO categories (id, name, color, sort_order, created_at) VALUES (?, ?, ?, ?, ?)'
      );
      insertCat.run(catWork, '工作资料', '#3b82f6', 1, now);
      insertCat.run(catLife, '日常随手', '#10b981', 2, now);
      insertCat.run(catMedia, '图片影音', '#f59e0b', 3, now);

      const insertConv = this.db.prepare(
        `INSERT INTO conversations (id, name, icon, category_id, pinned, description, last_message_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      insertConv.run(
        'conv-default',
        '文件传输助手',
        '⚡',
        catLife,
        1,
        '日常手机与电脑互传文字、截图、文件',
        now,
        now
      );
      insertConv.run(
        'conv-photos',
        '手机原图相册',
        '🖼️',
        catMedia,
        0,
        '专门接收手机无损原图和视频',
        now - 1000,
        now - 1000
      );
      insertConv.run(
        'conv-work',
        '工作文档与链接',
        '💼',
        catWork,
        0,
        'PDF、表格、网址链接与备忘',
        now - 2000,
        now - 2000
      );

      // 插入一条欢迎引导消息
      this.db
        .prepare(
          `INSERT INTO messages (id, conversation_id, type, content, sender_device_id, sender_name, sender_type, created_at)
           VALUES (?, 'conv-default', 'text', ?, 'host-local', ?, 'desktop', ?)`
        )
        .run(
          uuidv4(),
          '欢迎使用 LanDrop 局域网传输控制台！\n• 点击左上角二维码，用手机扫码即可免密长期配对，下次直接打开网页就能用\n• 支持 Ctrl+V 直接粘贴截图、拖拽文件上传、手机原图多选发送\n• 左侧可以自由新建多个对话与分类，每个对话的文件都会自动分文件夹保存到本地',
          defaultHostName,
          now
        );
    }
  }

  // ---------- Settings ----------
  getSettings() {
    const rows = this.db.prepare('SELECT key, value FROM settings').all();
    const map = {};
    for (const r of rows) map[r.key] = r.value;
    return {
      hostName: map.host_name || os.hostname(),
      authMode: map.auth_mode || 'trusted',
      pairCode: map.pair_code || generatePairCode(),
      storageDir: this.filesDir,
    };
  }

  updateSettings({ hostName, authMode, regeneratePairCode }) {
    const upsert = this.db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    );
    if (hostName !== undefined && String(hostName).trim()) {
      const clean = String(hostName).trim().slice(0, 40);
      upsert.run('host_name', clean);
      this.db
        .prepare('UPDATE devices SET name = ? WHERE is_host = 1')
        .run(clean);
    }
    if (authMode === 'trusted' || authMode === 'open') {
      upsert.run('auth_mode', authMode);
    }
    if (regeneratePairCode) {
      upsert.run('pair_code', generatePairCode());
    }
    return this.getSettings();
  }

  // ---------- Categories ----------
  listCategories() {
    return this.db
      .prepare('SELECT * FROM categories ORDER BY sort_order ASC, created_at ASC')
      .all();
  }

  createCategory({ name, color = '#10b981' }) {
    const id = `cat-${uuidv4().slice(0, 8)}`;
    const now = Date.now();
    const maxOrder = this.db
      .prepare('SELECT COALESCE(MAX(sort_order), 0) as m FROM categories')
      .get().m;
    this.db
      .prepare(
        'INSERT INTO categories (id, name, color, sort_order, created_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run(id, String(name).trim().slice(0, 24), color, maxOrder + 1, now);
    return this.db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
  }

  updateCategory(id, { name, color }) {
    const existing = this.db
      .prepare('SELECT * FROM categories WHERE id = ?')
      .get(id);
    if (!existing) return null;
    const nextName =
      name !== undefined ? String(name).trim().slice(0, 24) : existing.name;
    const nextColor = color !== undefined ? color : existing.color;
    this.db
      .prepare('UPDATE categories SET name = ?, color = ? WHERE id = ?')
      .run(nextName, nextColor, id);
    return this.db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
  }

  deleteCategory(id) {
    const res = this.db.prepare('DELETE FROM categories WHERE id = ?').run(id);
    return res.changes > 0;
  }

  // ---------- Conversations ----------
  listConversations() {
    const convs = this.db
      .prepare(
        `SELECT c.*,
          cat.name as category_name,
          cat.color as category_color,
          (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) as message_count,
          (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id AND m.type != 'text') as file_count
         FROM conversations c
         LEFT JOIN categories cat ON c.category_id = cat.id
         ORDER BY c.pinned DESC, c.last_message_at DESC, c.created_at DESC`
      )
      .all();

    const lastMsgStmt = this.db.prepare(
      `SELECT id, type, content, file_name, sender_name, created_at
       FROM messages
       WHERE conversation_id = ?
       ORDER BY created_at DESC
       LIMIT 1`
    );

    return convs.map((c) => {
      const lastMessage = lastMsgStmt.get(c.id) || null;
      return {
        ...c,
        pinned: Boolean(c.pinned),
        last_message: lastMessage,
      };
    });
  }

  getConversation(id) {
    const c = this.db
      .prepare(
        `SELECT c.*, cat.name as category_name, cat.color as category_color
         FROM conversations c
         LEFT JOIN categories cat ON c.category_id = cat.id
         WHERE c.id = ?`
      )
      .get(id);
    if (!c) return null;
    return { ...c, pinned: Boolean(c.pinned) };
  }

  createConversation({ name, icon = '💬', categoryId = null, description = '', pinned = false }) {
    const id = `conv-${uuidv4().slice(0, 8)}`;
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO conversations (id, name, icon, category_id, pinned, description, last_message_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        String(name).trim().slice(0, 40),
        icon || '💬',
        categoryId || null,
        pinned ? 1 : 0,
        String(description || '').slice(0, 120),
        now,
        now
      );
    // 提前创建该对话的本地文件存储目录
    fs.mkdirSync(this.getConversationFilesDir(id), { recursive: true });
    return this.getConversation(id);
  }

  updateConversation(id, { name, icon, categoryId, pinned, description }) {
    const existing = this.db
      .prepare('SELECT * FROM conversations WHERE id = ?')
      .get(id);
    if (!existing) return null;

    const nextName =
      name !== undefined ? String(name).trim().slice(0, 40) : existing.name;
    const nextIcon = icon !== undefined ? icon : existing.icon;
    const nextCat =
      categoryId !== undefined ? categoryId || null : existing.category_id;
    const nextPinned =
      pinned !== undefined ? (pinned ? 1 : 0) : existing.pinned;
    const nextDesc =
      description !== undefined
        ? String(description).slice(0, 120)
        : existing.description;

    this.db
      .prepare(
        `UPDATE conversations
         SET name = ?, icon = ?, category_id = ?, pinned = ?, description = ?
         WHERE id = ?`
      )
      .run(nextName, nextIcon, nextCat, nextPinned, nextDesc, id);

    return this.getConversation(id);
  }

  deleteConversation(id) {
    const filesDir = this.getConversationFilesDir(id);
    const fileRows = this.db
      .prepare('SELECT DISTINCT file_path FROM messages WHERE conversation_id = ? AND file_path IS NOT NULL')
      .all(id);
    const res = this.db
      .prepare('DELETE FROM conversations WHERE id = ?')
      .run(id);
    if (res.changes > 0) {
      // 转发到其他对话的消息会共用原文件，只删除已无引用的文件，避免其他对话里的图片/文件丢失
      for (const row of fileRows) {
        this.removeFileIfUnreferenced(row.file_path);
      }
      try {
        if (fs.existsSync(filesDir) && fs.readdirSync(filesDir).length === 0) {
          fs.rmdirSync(filesDir);
        }
      } catch (_) {}
    }
    return res.changes > 0;
  }

  /** 缩略图统一放在 files/.thumbs 下，按原文件相对路径命名，转发消息天然共用 */
  getThumbPath(relFilePath) {
    const flat = String(relFilePath).replace(/[\\/]/g, '__');
    const dir = path.join(this.filesDir, '.thumbs');
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, `${flat}.jpg`);
  }

  removeFileIfUnreferenced(relFilePath) {
    if (!relFilePath) return;
    const refCount = this.db
      .prepare('SELECT COUNT(*) as c FROM messages WHERE file_path = ?')
      .get(relFilePath).c;
    if (refCount > 0) return;
    const fullPath = path.join(this.filesDir, relFilePath);
    try {
      if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
    } catch (_) {}
    try {
      const thumb = this.getThumbPath(relFilePath);
      if (fs.existsSync(thumb)) fs.unlinkSync(thumb);
    } catch (_) {}
  }

  getConversationFilesDir(conversationId) {
    const safeId = String(conversationId).replace(/[^a-zA-Z0-9_-]/g, '');
    const dir = path.join(this.filesDir, safeId);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  // ---------- Messages ----------
  listMessages(conversationId, { limit = 200, before = null, type = null, q = null } = {}) {
    let sql = 'SELECT * FROM messages WHERE conversation_id = ?';
    const params = [conversationId];

    if (before) {
      sql += ' AND created_at < ?';
      params.push(Number(before));
    }
    if (type && type !== 'all') {
      if (type === 'media') {
        sql += " AND type IN ('image', 'video')";
      } else if (type === 'files') {
        sql += " AND type IN ('file', 'audio', 'video', 'image')";
      } else {
        sql += ' AND type = ?';
        params.push(type);
      }
    }
    if (q && String(q).trim()) {
      const like = `%${String(q).trim()}%`;
      sql += ' AND (content LIKE ? OR file_name LIKE ?)';
      params.push(like, like);
    }

    sql += ' ORDER BY created_at DESC LIMIT ?';
    params.push(Math.min(Number(limit) || 200, 500));

    const rows = this.db.prepare(sql).all(...params);
    return rows.reverse();
  }

  searchMessages(query, limit = 50) {
    const like = `%${String(query).trim()}%`;
    return this.db
      .prepare(
        `SELECT m.*, c.name as conversation_name, c.icon as conversation_icon
         FROM messages m
         JOIN conversations c ON m.conversation_id = c.id
         WHERE m.content LIKE ? OR m.file_name LIKE ?
         ORDER BY m.created_at DESC
         LIMIT ?`
      )
      .all(like, like, limit);
  }

  createMessage({
    conversationId,
    type,
    content = '',
    fileName = null,
    filePath = null,
    fileSize = 0,
    mimeType = null,
    senderDeviceId = null,
    senderName = '本机电脑',
    senderType = 'desktop',
  }) {
    const id = uuidv4();
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO messages (
          id, conversation_id, type, content, file_name, file_path, file_size, mime_type,
          sender_device_id, sender_name, sender_type, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        conversationId,
        type,
        content,
        fileName,
        filePath,
        fileSize || 0,
        mimeType,
        senderDeviceId,
        senderName,
        senderType,
        now
      );

    this.db
      .prepare('UPDATE conversations SET last_message_at = ? WHERE id = ?')
      .run(now, conversationId);

    return this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  }

  getMessage(id) {
    return this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  }

  deleteMessage(id) {
    const msg = this.getMessage(id);
    if (!msg) return null;
    this.db.prepare('DELETE FROM messages WHERE id = ?').run(id);
    // 仅当没有其他转发消息引用该文件时删除物理文件
    if (msg.file_path) this.removeFileIfUnreferenced(msg.file_path);
    return msg;
  }

  clearConversationMessages(conversationId) {
    const msgs = this.db
      .prepare('SELECT file_path FROM messages WHERE conversation_id = ? AND file_path IS NOT NULL')
      .all(conversationId);
    this.db
      .prepare('DELETE FROM messages WHERE conversation_id = ?')
      .run(conversationId);

    for (const m of msgs) {
      this.removeFileIfUnreferenced(m.file_path);
    }
    return true;
  }

  // ---------- Devices ----------
  getHostDevice() {
    return this.db.prepare('SELECT * FROM devices WHERE is_host = 1 LIMIT 1').get();
  }

  getDeviceByToken(token) {
    if (!token) return null;
    return this.db
      .prepare('SELECT * FROM devices WHERE token = ? AND trusted = 1')
      .get(token);
  }

  getDeviceById(id) {
    return this.db.prepare('SELECT * FROM devices WHERE id = ?').get(id);
  }

  listDevices() {
    return this.db
      .prepare(
        `SELECT id, name, type, ip, user_agent, trusted, is_host, last_seen_at, created_at
         FROM devices
         ORDER BY is_host DESC, last_seen_at DESC`
      )
      .all()
      .map((d) => ({
        ...d,
        trusted: Boolean(d.trusted),
        is_host: Boolean(d.is_host),
      }));
  }

  registerTrustedDevice({ name, type = 'phone', ip = '', userAgent = '' }) {
    const id = `dev-${uuidv4().slice(0, 8)}`;
    const token = generateToken();
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO devices (id, name, type, token, ip, user_agent, trusted, is_host, last_seen_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, 0, ?, ?)`
      )
      .run(
        id,
        String(name || '手机设备').trim().slice(0, 40),
        type,
        token,
        ip,
        userAgent,
        now,
        now
      );
    return this.db.prepare('SELECT * FROM devices WHERE id = ?').get(id);
  }

  touchDevice(id, ip) {
    const now = Date.now();
    if (ip) {
      this.db
        .prepare('UPDATE devices SET last_seen_at = ?, ip = ? WHERE id = ?')
        .run(now, ip, id);
    } else {
      this.db
        .prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?')
        .run(now, id);
    }
  }

  renameDevice(id, name) {
    const clean = String(name || '').trim().slice(0, 40);
    if (!clean) return null;
    const device = this.getDeviceById(id);
    if (!device) return null;
    this.db.prepare('UPDATE devices SET name = ? WHERE id = ?').run(clean, id);
    if (device.is_host) {
      this.db
        .prepare(
          "INSERT INTO settings (key, value) VALUES ('host_name', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
        )
        .run(clean);
    }
    return this.getDeviceById(id);
  }

  revokeDevice(id) {
    const device = this.getDeviceById(id);
    if (!device || device.is_host) return false;
    const res = this.db.prepare('DELETE FROM devices WHERE id = ?').run(id);
    return res.changes > 0;
  }

  close() {
    this.db.close();
  }
}

module.exports = { LanDropDB };
