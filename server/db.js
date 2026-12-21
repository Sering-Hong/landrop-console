const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { v4: uuidv4 } = require('uuid');

function generatePairCode() {
  return String(crypto.randomInt(100000, 1000000));
}

function generateToken() {
  return crypto.randomBytes(24).toString('hex');
}

function createCodedError(code, message, status = 400) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  return err;
}

class LanDropDB {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.filesDir = path.join(dataDir, 'files');
    this.thumbsDir = path.join(dataDir, 'thumbs');
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.filesDir, { recursive: true });
    fs.mkdirSync(this.thumbsDir, { recursive: true });

    this.dbPath = path.join(this.dataDir, 'landrop.db');
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA foreign_keys = ON;');

    this._settingsCache = null;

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
        thumb_path TEXT,
        media_width INTEGER DEFAULT 0,
        media_height INTEGER DEFAULT 0,
        media_duration REAL DEFAULT 0,
        sender_device_id TEXT,
        sender_name TEXT NOT NULL DEFAULT '本机电脑',
        sender_type TEXT NOT NULL DEFAULT 'desktop',
        created_at INTEGER NOT NULL,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
      );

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

    // 向后兼容迁移：为老库补齐媒体元数据与缩略图列
    const existingCols = new Set(
      this.db
        .prepare('PRAGMA table_info(messages)')
        .all()
        .map((c) => c.name)
    );
    if (!existingCols.has('thumb_path')) {
      this.db.exec('ALTER TABLE messages ADD COLUMN thumb_path TEXT;');
    }
    if (!existingCols.has('media_width')) {
      this.db.exec('ALTER TABLE messages ADD COLUMN media_width INTEGER DEFAULT 0;');
    }
    if (!existingCols.has('media_height')) {
      this.db.exec('ALTER TABLE messages ADD COLUMN media_height INTEGER DEFAULT 0;');
    }
    if (!existingCols.has('media_duration')) {
      this.db.exec('ALTER TABLE messages ADD COLUMN media_duration REAL DEFAULT 0;');
    }

    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_messages_conv_time
        ON messages(conversation_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_messages_file_path
        ON messages(file_path);
      CREATE INDEX IF NOT EXISTS idx_messages_thumb_path
        ON messages(thumb_path);
      CREATE INDEX IF NOT EXISTS idx_messages_conv_type_time
        ON messages(conversation_id, type, created_at DESC);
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

    ensureSetting('server_id', uuidv4());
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

  _invalidateSettingsCache() {
    this._settingsCache = null;
  }

  _safeUnlink(relPath, baseDir) {
    if (!relPath) return;
    try {
      const root = path.resolve(baseDir);
      const fullPath = path.resolve(root, relPath);
      if (!fullPath.startsWith(root + path.sep)) return;
      if (fs.existsSync(fullPath)) {
        fs.unlinkSync(fullPath);
      }
    } catch (_) {
      // 容错（如 Windows EBUSY 或已被删除）
    }
  }

  _removeDirIfEmpty(dirPath) {
    try {
      const root = path.resolve(this.filesDir);
      const resolved = path.resolve(dirPath);
      if (!resolved.startsWith(root + path.sep)) return;
      if (!fs.existsSync(resolved)) return;
      const entries = fs.readdirSync(resolved);
      if (entries.length === 0) {
        fs.rmSync(resolved, { recursive: true, force: true });
      }
    } catch (_) {}
  }

  _assertCategoryExists(categoryId) {
    if (categoryId === null || categoryId === undefined || categoryId === '') {
      return null;
    }
    const found = this.db
      .prepare('SELECT id FROM categories WHERE id = ?')
      .get(String(categoryId));
    if (!found) {
      throw createCodedError('INVALID_CATEGORY', '指定的分类不存在', 400);
    }
    return found.id;
  }

  // ---------- Settings ----------
  getSettings() {
    if (this._settingsCache) {
      return { ...this._settingsCache };
    }
    const rows = this.db.prepare('SELECT key, value FROM settings').all();
    const map = {};
    for (const r of rows) map[r.key] = r.value;

    let serverId = map.server_id;
    if (!serverId) {
      serverId = uuidv4();
      this.db
        .prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)')
        .run('server_id', serverId);
    }

    const result = {
      serverId,
      hostName: map.host_name || os.hostname(),
      authMode: map.auth_mode || 'trusted',
      pairCode: map.pair_code || generatePairCode(),
      storageDir: this.filesDir,
    };
    this._settingsCache = result;
    return { ...result };
  }

  setHostName(hostName) {
    const clean = String(hostName || '').trim().slice(0, 40);
    if (!clean) return this.getSettings();
    this.db
      .prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      )
      .run('host_name', clean);
    this.db
      .prepare('UPDATE devices SET name = ? WHERE is_host = 1')
      .run(clean);
    this._invalidateSettingsCache();
    return this.getSettings();
  }

  setAuthMode(authMode) {
    if (authMode !== 'trusted' && authMode !== 'open') {
      return this.getSettings();
    }
    this.db
      .prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      )
      .run('auth_mode', authMode);
    this._invalidateSettingsCache();
    return this.getSettings();
  }

  rotatePairCode() {
    this.db
      .prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      )
      .run('pair_code', generatePairCode());
    this._invalidateSettingsCache();
    return this.getSettings();
  }

  updateSettings({ hostName, authMode, regeneratePairCode } = {}) {
    if (hostName !== undefined && String(hostName).trim()) {
      this.setHostName(hostName);
    }
    if (authMode === 'trusted' || authMode === 'open') {
      this.setAuthMode(authMode);
    }
    if (regeneratePairCode) {
      this.rotatePairCode();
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
    const rows = this.db
      .prepare(
        `WITH msg_stats AS (
           SELECT
             conversation_id,
             COUNT(*) AS message_count,
             SUM(CASE WHEN type != 'text' THEN 1 ELSE 0 END) AS file_count
           FROM messages
           GROUP BY conversation_id
         ),
         ranked_msgs AS (
           SELECT
             conversation_id,
             id,
             type,
             content,
             file_name,
             sender_name,
             created_at,
             ROW_NUMBER() OVER (
               PARTITION BY conversation_id
               ORDER BY created_at DESC, id DESC
             ) AS rn
           FROM messages
         )
         SELECT
           c.*,
           cat.name AS category_name,
           cat.color AS category_color,
           COALESCE(s.message_count, 0) AS message_count,
           COALESCE(s.file_count, 0) AS file_count,
           lm.id AS lm_id,
           lm.type AS lm_type,
           lm.content AS lm_content,
           lm.file_name AS lm_file_name,
           lm.sender_name AS lm_sender_name,
           lm.created_at AS lm_created_at
         FROM conversations c
         LEFT JOIN categories cat ON c.category_id = cat.id
         LEFT JOIN msg_stats s ON s.conversation_id = c.id
         LEFT JOIN ranked_msgs lm ON lm.conversation_id = c.id AND lm.rn = 1
         ORDER BY c.pinned DESC, c.last_message_at DESC, c.created_at DESC`
      )
      .all();

    return rows.map((row) => {
      const {
        lm_id,
        lm_type,
        lm_content,
        lm_file_name,
        lm_sender_name,
        lm_created_at,
        ...conv
      } = row;

      const lastMessage = lm_id
        ? {
            id: lm_id,
            type: lm_type,
            content: lm_content,
            file_name: lm_file_name,
            sender_name: lm_sender_name,
            created_at: lm_created_at,
          }
        : null;

      return {
        ...conv,
        pinned: Boolean(conv.pinned),
        last_message: lastMessage,
      };
    });
  }

  getAggregateStats() {
    const row = this.db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM conversations) AS conversation_count,
           COUNT(*) AS message_count,
           COALESCE(SUM(CASE WHEN type != 'text' THEN 1 ELSE 0 END), 0) AS file_count,
           COALESCE(SUM(CASE WHEN type != 'text' THEN file_size ELSE 0 END), 0) AS total_bytes
         FROM messages`
      )
      .get();

    return {
      conversationCount: row.conversation_count || 0,
      messageCount: row.message_count || 0,
      fileCount: row.file_count || 0,
      totalBytes: row.total_bytes || 0,
    };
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
    const validCatId = this._assertCategoryExists(categoryId);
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
        validCatId,
        pinned ? 1 : 0,
        String(description || '').slice(0, 120),
        now,
        now
      );
    // 提前创建该对话的本地文件存储目录
    this.getConversationFilesDir(id, { create: true });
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
      categoryId !== undefined
        ? this._assertCategoryExists(categoryId)
        : existing.category_id;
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
    const existing = this.db
      .prepare('SELECT id FROM conversations WHERE id = ?')
      .get(id);
    if (!existing) return false;

    const refs = this.db
      .prepare(
        `SELECT DISTINCT file_path, thumb_path
         FROM messages
         WHERE conversation_id = ?
           AND (file_path IS NOT NULL OR thumb_path IS NOT NULL)`
      )
      .all(id);

    const filesDir = this.getConversationFilesDir(id, { create: false });
    const res = this.db
      .prepare('DELETE FROM conversations WHERE id = ?')
      .run(id);
    if (res.changes === 0) return false;

    const filePaths = new Set();
    const thumbPaths = new Set();
    for (const r of refs) {
      if (r.file_path) filePaths.add(r.file_path);
      if (r.thumb_path) thumbPaths.add(r.thumb_path);
    }

    const fileRefStmt = this.db.prepare(
      'SELECT COUNT(*) as c FROM messages WHERE file_path = ?'
    );
    const thumbRefStmt = this.db.prepare(
      'SELECT COUNT(*) as c FROM messages WHERE thumb_path = ?'
    );

    for (const fp of filePaths) {
      if (fileRefStmt.get(fp).c === 0) {
        this._safeUnlink(fp, this.filesDir);
      }
    }
    for (const tp of thumbPaths) {
      if (thumbRefStmt.get(tp).c === 0) {
        this._safeUnlink(tp, this.thumbsDir);
      }
    }

    // 仅当目录已空时移除（避免误删被其他对话转发引用的原文件）
    this._removeDirIfEmpty(filesDir);
    return true;
  }

  getConversationFilesDir(conversationId, { create = true } = {}) {
    const safeId = String(conversationId).replace(/[^a-zA-Z0-9_-]/g, '');
    const dir = path.join(this.filesDir, safeId);
    if (create) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
  }

  // ---------- Messages ----------
  listMessages(
    conversationId,
    { limit = 60, before = null, beforeId = null, type = null, q = null } = {}
  ) {
    let sql = 'SELECT * FROM messages WHERE conversation_id = ?';
    const params = [conversationId];

    if (before !== null && before !== undefined && before !== '') {
      const beforeTs = Number(before);
      if (Number.isFinite(beforeTs)) {
        if (beforeId) {
          sql += ' AND (created_at < ? OR (created_at = ? AND id < ?))';
          params.push(beforeTs, beforeTs, String(beforeId));
        } else {
          sql += ' AND created_at < ?';
          params.push(beforeTs);
        }
      }
    }

    if (type && type !== 'all') {
      if (type === 'media') {
        sql += " AND type IN ('image', 'video')";
      } else if (type === 'files') {
        sql += " AND type IN ('file', 'audio', 'video', 'image')";
      } else {
        sql += ' AND type = ?';
        params.push(String(type));
      }
    }

    if (q && String(q).trim()) {
      const like = `%${String(q).trim()}%`;
      sql += ' AND (content LIKE ? OR file_name LIKE ?)';
      params.push(like, like);
    }

    const safeLimit = Math.max(1, Math.min(Number(limit) || 60, 500));
    sql += ' ORDER BY created_at DESC, id DESC LIMIT ?';
    params.push(safeLimit + 1);

    const rows = this.db.prepare(sql).all(...params);
    const hasMore = rows.length > safeLimit;
    const pageRows = hasMore ? rows.slice(0, safeLimit) : rows;
    return {
      messages: pageRows.reverse(),
      hasMore,
    };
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
    thumbPath = null,
    mediaWidth = 0,
    mediaHeight = 0,
    mediaDuration = 0,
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
          thumb_path, media_width, media_height, media_duration,
          sender_device_id, sender_name, sender_type, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
        thumbPath || null,
        Number(mediaWidth) || 0,
        Number(mediaHeight) || 0,
        Number(mediaDuration) || 0,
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

  createMessagesBatch(items) {
    if (!Array.isArray(items) || items.length === 0) return [];

    const insertStmt = this.db.prepare(
      `INSERT INTO messages (
        id, conversation_id, type, content, file_name, file_path, file_size, mime_type,
        thumb_path, media_width, media_height, media_duration,
        sender_device_id, sender_name, sender_type, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const updateConvStmt = this.db.prepare(
      'UPDATE conversations SET last_message_at = ? WHERE id = ?'
    );
    const selectMsgStmt = this.db.prepare('SELECT * FROM messages WHERE id = ?');

    const baseNow = Date.now();
    const insertedIds = [];
    const convMaxTime = new Map();

    this.db.exec('BEGIN');
    try {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const id = uuidv4();
        const createdAt = baseNow + i;
        insertStmt.run(
          id,
          item.conversationId,
          item.type,
          item.content || '',
          item.fileName || null,
          item.filePath || null,
          item.fileSize || 0,
          item.mimeType || null,
          item.thumbPath || null,
          Number(item.mediaWidth) || 0,
          Number(item.mediaHeight) || 0,
          Number(item.mediaDuration) || 0,
          item.senderDeviceId || null,
          item.senderName || '本机电脑',
          item.senderType || 'desktop',
          createdAt
        );
        insertedIds.push(id);
        const prevMax = convMaxTime.get(item.conversationId) || 0;
        if (createdAt > prevMax) {
          convMaxTime.set(item.conversationId, createdAt);
        }
      }

      for (const [convId, ts] of convMaxTime.entries()) {
        updateConvStmt.run(ts, convId);
      }

      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch (_) {}
      throw err;
    }

    return insertedIds.map((id) => selectMsgStmt.get(id));
  }

  updateMessageMediaMeta(id, { thumbPath, mediaWidth, mediaHeight, mediaDuration } = {}) {
    const existing = this.getMessage(id);
    if (!existing) return null;

    const sets = [];
    const params = [];
    if (thumbPath !== undefined) {
      sets.push('thumb_path = ?');
      params.push(thumbPath);
    }
    if (mediaWidth !== undefined) {
      sets.push('media_width = ?');
      params.push(Number(mediaWidth) || 0);
    }
    if (mediaHeight !== undefined) {
      sets.push('media_height = ?');
      params.push(Number(mediaHeight) || 0);
    }
    if (mediaDuration !== undefined) {
      sets.push('media_duration = ?');
      params.push(Number(mediaDuration) || 0);
    }

    if (sets.length === 0) return existing;

    params.push(id);
    this.db
      .prepare(`UPDATE messages SET ${sets.join(', ')} WHERE id = ?`)
      .run(...params);
    return this.getMessage(id);
  }

  getMessage(id) {
    return this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  }

  deleteMessage(id) {
    const msg = this.getMessage(id);
    if (!msg) return null;
    this.db.prepare('DELETE FROM messages WHERE id = ?').run(id);

    if (msg.file_path) {
      const refCount = this.db
        .prepare('SELECT COUNT(*) as c FROM messages WHERE file_path = ?')
        .get(msg.file_path).c;
      if (refCount === 0) {
        this._safeUnlink(msg.file_path, this.filesDir);
      }
    }

    if (msg.thumb_path) {
      const thumbRefCount = this.db
        .prepare('SELECT COUNT(*) as c FROM messages WHERE thumb_path = ?')
        .get(msg.thumb_path).c;
      if (thumbRefCount === 0) {
        this._safeUnlink(msg.thumb_path, this.thumbsDir);
      }
    }

    return msg;
  }

  clearConversationMessages(conversationId) {
    const refs = this.db
      .prepare(
        `SELECT DISTINCT file_path, thumb_path
         FROM messages
         WHERE conversation_id = ?
           AND (file_path IS NOT NULL OR thumb_path IS NOT NULL)`
      )
      .all(conversationId);

    this.db
      .prepare('DELETE FROM messages WHERE conversation_id = ?')
      .run(conversationId);

    const filePaths = new Set();
    const thumbPaths = new Set();
    for (const r of refs) {
      if (r.file_path) filePaths.add(r.file_path);
      if (r.thumb_path) thumbPaths.add(r.thumb_path);
    }

    const fileRefStmt = this.db.prepare(
      'SELECT COUNT(*) as c FROM messages WHERE file_path = ?'
    );
    const thumbRefStmt = this.db.prepare(
      'SELECT COUNT(*) as c FROM messages WHERE thumb_path = ?'
    );

    for (const fp of filePaths) {
      if (fileRefStmt.get(fp).c === 0) {
        this._safeUnlink(fp, this.filesDir);
      }
    }
    for (const tp of thumbPaths) {
      if (thumbRefStmt.get(tp).c === 0) {
        this._safeUnlink(tp, this.thumbsDir);
      }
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
      this._invalidateSettingsCache();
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

module.exports = { LanDropDB, generatePairCode };
