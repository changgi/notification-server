// src/inbox/inboxService.js  (v23)
// 통합 수신함 — 수신자별 모든 채널 메시지를 한 곳에서 관리
// 읽음/미읽음, 별표, 폴더, 검색, 뱃지 카운트
'use strict';

const Database = require('better-sqlite3');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = path.join(__dirname, '../../data/notifications.db');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initInboxTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS inbox_messages (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      recipient    TEXT    NOT NULL,
      thread_id    INTEGER,               -- NULL = 독립 메시지
      channel      TEXT    NOT NULL,      -- EMAIL|SMS|KAKAO|INAPP
      direction    TEXT    NOT NULL DEFAULT 'inbound',  -- inbound|outbound
      sender       TEXT,
      subject      TEXT,
      body         TEXT    NOT NULL,
      html_body    TEXT,
      attachments  TEXT,                  -- JSON [{ name, url, size }]
      is_read      INTEGER DEFAULT 0,
      is_starred   INTEGER DEFAULT 0,
      is_archived  INTEGER DEFAULT 0,
      is_deleted   INTEGER DEFAULT 0,
      folder       TEXT    DEFAULT 'inbox', -- inbox|sent|drafts|trash|spam
      labels       TEXT,                  -- JSON ['중요', '팔로업']
      priority     INTEGER DEFAULT 0,     -- 0=보통, 1=중요, 2=긴급
      external_id  TEXT,                  -- 외부 메시지 ID (이메일 Message-ID 등)
      metadata     TEXT,
      received_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
      read_at      DATETIME
    );

    CREATE TABLE IF NOT EXISTS inbox_folders (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id  TEXT NOT NULL DEFAULT 'default',
      recipient  TEXT NOT NULL,
      name       TEXT NOT NULL,
      color      TEXT DEFAULT '#6c63ff',
      icon       TEXT DEFAULT '📁',
      sort_order INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(tenant_id, recipient, name)
    );

    CREATE INDEX IF NOT EXISTS idx_im_tenant   ON inbox_messages(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_im_recip    ON inbox_messages(recipient);
    CREATE INDEX IF NOT EXISTS idx_im_thread   ON inbox_messages(thread_id);
    CREATE INDEX IF NOT EXISTS idx_im_folder   ON inbox_messages(folder, is_deleted);
    CREATE INDEX IF NOT EXISTS idx_im_unread   ON inbox_messages(is_read, recipient);
    CREATE INDEX IF NOT EXISTS idx_im_starred  ON inbox_messages(is_starred);
    CREATE INDEX IF NOT EXISTS idx_if_recip    ON inbox_folders(tenant_id, recipient);
  `);
  db.close();
  logger.info('[Inbox] 테이블 초기화 완료');
}

// ── 메시지 추가 ───────────────────────────────────────────────────
function addMessage({
  tenantId = 'default', recipient, threadId = null,
  channel = 'EMAIL', direction = 'outbound', sender,
  subject, body, htmlBody, attachments = [],
  folder = 'inbox', labels = [], priority = 0,
  externalId, metadata,
}) {
  if (!recipient) throw new Error('recipient 필수');
  if (!body)      throw new Error('body 필수');

  const db = getDb();
  const id = db.prepare(`
    INSERT INTO inbox_messages
      (tenant_id,recipient,thread_id,channel,direction,sender,subject,body,html_body,
       attachments,folder,labels,priority,external_id,metadata)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    tenantId, recipient, threadId || null,
    channel.toUpperCase(), direction, sender || null,
    subject || null, body, htmlBody || null,
    JSON.stringify(attachments), folder,
    JSON.stringify(labels), priority,
    externalId || null,
    metadata ? JSON.stringify(metadata) : null,
  ).lastInsertRowid;

  const msg = db.prepare('SELECT * FROM inbox_messages WHERE id=?').get(id);
  db.close();

  // 실시간 뱃지 업데이트
  setImmediate(() => _pushBadgeUpdate(tenantId, recipient));

  return _parse(msg);
}

// ── 목록 조회 ─────────────────────────────────────────────────────
function listMessages({
  tenantId = 'default', recipient, folder = 'inbox',
  channel, isRead, isStarred,
  search, labels,
  page = 1, limit = 30,
} = {}) {
  if (!recipient) throw new Error('recipient 필수');
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;

  const conds  = ['tenant_id=?', 'recipient=?', 'is_deleted=0'];
  const params = [tenantId, recipient];

  if (folder)    { conds.push('folder=?');    params.push(folder); }
  if (channel)   { conds.push('channel=?');   params.push(channel.toUpperCase()); }
  if (isRead !== undefined) { conds.push('is_read=?'); params.push(isRead ? 1 : 0); }
  if (isStarred) { conds.push('is_starred=1'); }
  if (search)    { conds.push('(subject LIKE ? OR body LIKE ?)'); params.push(`%${search}%`, `%${search}%`); }

  const where = 'WHERE ' + conds.join(' AND ');
  const total  = db.prepare(`SELECT COUNT(*) AS cnt FROM inbox_messages ${where}`).get(...params).cnt;
  const unread = db.prepare(`SELECT COUNT(*) AS cnt FROM inbox_messages WHERE tenant_id=? AND recipient=? AND is_read=0 AND is_deleted=0 AND folder='inbox'`).get(tenantId, recipient).cnt;

  const rows = db.prepare(`SELECT * FROM inbox_messages ${where} ORDER BY priority DESC, received_at DESC LIMIT ? OFFSET ?`)
    .all(...params, lim, off);
  db.close();

  return {
    data: rows.map(_parse),
    unreadCount: unread,
    pagination : { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) },
  };
}

function getMessage(id) {
  const db  = getDb();
  const msg = db.prepare('SELECT * FROM inbox_messages WHERE id=?').get(id);
  db.close();
  return msg ? _parse(msg) : null;
}

// ── 상태 업데이트 ─────────────────────────────────────────────────
function markRead(tenantId, recipient, ids = []) {
  const db  = getDb();
  const now = new Date().toISOString();
  if (ids.length) {
    const ph = ids.map(() => '?').join(',');
    db.prepare(`UPDATE inbox_messages SET is_read=1, read_at=? WHERE tenant_id=? AND recipient=? AND id IN (${ph})`)
      .run(now, tenantId, recipient, ...ids);
  } else {
    db.prepare(`UPDATE inbox_messages SET is_read=1, read_at=? WHERE tenant_id=? AND recipient=? AND is_read=0`)
      .run(now, tenantId, recipient);
  }
  const unread = db.prepare(`SELECT COUNT(*) AS cnt FROM inbox_messages WHERE tenant_id=? AND recipient=? AND is_read=0 AND is_deleted=0`).get(tenantId, recipient).cnt;
  db.close();
  setImmediate(() => _pushBadgeUpdate(tenantId, recipient, unread));
  return { updated: true, unreadCount: unread };
}

function toggleStar(tenantId, id) {
  const db  = getDb();
  const msg = db.prepare('SELECT is_starred FROM inbox_messages WHERE id=? AND tenant_id=?').get(id, tenantId);
  if (!msg) { db.close(); return null; }
  const newVal = msg.is_starred ? 0 : 1;
  db.prepare('UPDATE inbox_messages SET is_starred=? WHERE id=?').run(newVal, id);
  db.close();
  return { isStarred: !!newVal };
}

function moveToFolder(tenantId, ids, folder) {
  const db = getDb();
  const ph = ids.map(() => '?').join(',');
  db.prepare(`UPDATE inbox_messages SET folder=? WHERE tenant_id=? AND id IN (${ph})`)
    .run(folder, tenantId, ...ids);
  db.close();
}

function addLabel(tenantId, id, label) {
  const db  = getDb();
  const msg = db.prepare('SELECT labels FROM inbox_messages WHERE id=? AND tenant_id=?').get(id, tenantId);
  if (!msg) { db.close(); return null; }
  const labels = tryParse(msg.labels, []);
  if (!labels.includes(label)) labels.push(label);
  db.prepare('UPDATE inbox_messages SET labels=? WHERE id=?').run(JSON.stringify(labels), id);
  db.close();
  return { labels };
}

function softDelete(tenantId, ids) {
  const db = getDb();
  const ph = ids.map(() => '?').join(',');
  db.prepare(`UPDATE inbox_messages SET is_deleted=1, folder='trash' WHERE tenant_id=? AND id IN (${ph})`)
    .run(tenantId, ...ids);
  db.close();
}

// ── 폴더 관리 ─────────────────────────────────────────────────────
function listFolders(tenantId, recipient) {
  const db = getDb();
  // 기본 폴더 + 커스텀 폴더
  const custom = db.prepare('SELECT * FROM inbox_folders WHERE tenant_id=? AND recipient=? ORDER BY sort_order').all(tenantId, recipient);
  // 폴더별 미읽음 수
  const counts = db.prepare(`
    SELECT folder, COUNT(*) AS total, SUM(is_read=0) AS unread
    FROM inbox_messages WHERE tenant_id=? AND recipient=? AND is_deleted=0
    GROUP BY folder
  `).all(tenantId, recipient);
  db.close();
  const countMap = {};
  counts.forEach(c => { countMap[c.folder] = { total: c.total, unread: c.unread }; });

  const defaults = ['inbox','sent','drafts','trash','spam'].map(f => ({
    name: f, isDefault: true, icon: { inbox:'📥', sent:'📤', drafts:'📝', trash:'🗑️', spam:'⚠️' }[f] || '📁',
    color: '#6c63ff', ...countMap[f],
  }));

  return { defaults, custom };
}

function createFolder(tenantId, recipient, { name, color = '#6c63ff', icon = '📁', sortOrder = 0 }) {
  if (!name) throw new Error('name 필수');
  const db = getDb();
  db.prepare(`
    INSERT INTO inbox_folders(tenant_id,recipient,name,color,icon,sort_order)
    VALUES(?,?,?,?,?,?)
    ON CONFLICT(tenant_id,recipient,name) DO UPDATE SET color=excluded.color, icon=excluded.icon
  `).run(tenantId, recipient, name, color, icon, sortOrder);
  const folder = db.prepare('SELECT * FROM inbox_folders WHERE tenant_id=? AND recipient=? AND name=?').get(tenantId, recipient, name);
  db.close();
  return folder;
}

// ── 통계 ─────────────────────────────────────────────────────────
function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(*) AS total, SUM(is_read=0) AS unread,
      SUM(is_starred=1) AS starred, SUM(is_archived=1) AS archived,
      COUNT(DISTINCT recipient) AS recipients,
      COUNT(DISTINCT channel) AS channels
    FROM inbox_messages WHERE tenant_id=? AND is_deleted=0
  `).get(tenantId);
  db.close();
  return row;
}

function getBadgeCount(tenantId, recipient) {
  const db    = getDb();
  const count = db.prepare(`SELECT COUNT(*) AS cnt FROM inbox_messages WHERE tenant_id=? AND recipient=? AND is_read=0 AND is_deleted=0`).get(tenantId, recipient).cnt;
  db.close();
  return count;
}

// ── Socket.io 뱃지 푸시 ───────────────────────────────────────────
function _pushBadgeUpdate(tenantId, recipient, unreadCount) {
  try {
    const ioModule = require('../realtime/socketServer');
    const io = ioModule.getIo?.();
    if (!io) return;
    const cnt = unreadCount ?? getBadgeCount(tenantId, recipient);
    io.to(`inbox:${tenantId}:${recipient}`).emit('inbox:badge', { recipient, unreadCount: cnt, tenantId });
  } catch {}
}

function _parse(r) {
  if (!r) return null;
  return {
    ...r,
    attachments: tryParse(r.attachments, []),
    labels     : tryParse(r.labels, []),
    metadata   : tryParse(r.metadata),
    isRead     : !!r.is_read,
    isStarred  : !!r.is_starred,
    isArchived : !!r.is_archived,
    isDeleted  : !!r.is_deleted,
  };
}

function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initInboxTables,
  addMessage, listMessages, getMessage,
  markRead, toggleStar, moveToFolder, addLabel, softDelete,
  listFolders, createFolder,
  getStats, getBadgeCount,
};
