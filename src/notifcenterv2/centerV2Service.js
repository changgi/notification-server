// src/notifcenterv2/centerV2Service.js  (v29)
// 알림 센터 v2 — 리치 알림, 반응(이모지), 그룹핑, 우선순위 큐, 실시간 배지
'use strict';

const Database = require('better-sqlite3');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = path.join(__dirname, '../../data/notifications.db');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initCenterV2Tables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS ncv2_notifications (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      recipient    TEXT    NOT NULL,
      group_key    TEXT,                    -- 그룹핑 키 (같은 그룹 묶음)
      category     TEXT    DEFAULT 'general',
      type         TEXT    DEFAULT 'info',  -- info|success|warning|error|update|promo
      priority     INTEGER DEFAULT 0,       -- 0=보통, 1=중요, 2=긴급
      title        TEXT    NOT NULL,
      body         TEXT    NOT NULL,
      icon         TEXT,                    -- 아이콘 URL or 이모지
      image_url    TEXT,                    -- 리치 이미지
      action_url   TEXT,                    -- 클릭 시 이동 URL
      actions      TEXT,                    -- JSON [{label,url,type}] 인라인 버튼
      metadata     TEXT,                    -- JSON 추가 데이터
      is_read      INTEGER DEFAULT 0,
      is_starred   INTEGER DEFAULT 0,
      is_archived  INTEGER DEFAULT 0,
      reactions    TEXT    DEFAULT '{}',    -- JSON {emoji: count}
      read_at      DATETIME,
      expires_at   DATETIME,               -- NULL = 만료 없음
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS ncv2_reactions (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      notification_id INTEGER NOT NULL REFERENCES ncv2_notifications(id) ON DELETE CASCADE,
      reactor      TEXT    NOT NULL,       -- 반응한 사용자
      emoji        TEXT    NOT NULL,       -- 이모지 (👍❤️🎉😮 등)
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(notification_id, reactor)
    );

    CREATE TABLE IF NOT EXISTS ncv2_preferences (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      recipient    TEXT    NOT NULL,
      category     TEXT    NOT NULL DEFAULT 'all',
      enabled      INTEGER DEFAULT 1,
      sound        INTEGER DEFAULT 1,
      vibrate      INTEGER DEFAULT 1,
      min_priority INTEGER DEFAULT 0,    -- 최소 표시 우선순위
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(tenant_id, recipient, category)
    );

    CREATE INDEX IF NOT EXISTS idx_ncv2_recip    ON ncv2_notifications(tenant_id, recipient);
    CREATE INDEX IF NOT EXISTS idx_ncv2_unread   ON ncv2_notifications(is_read, recipient);
    CREATE INDEX IF NOT EXISTS idx_ncv2_group    ON ncv2_notifications(group_key);
    CREATE INDEX IF NOT EXISTS idx_ncv2_priority ON ncv2_notifications(priority DESC, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ncv2r_notif   ON ncv2_reactions(notification_id);
  `);
  db.close();
  logger.info('[NotifCenterV2] 테이블 초기화 완료');
}

// ── 알림 발송 ─────────────────────────────────────────────────────
function push({
  tenantId = 'default', recipient, groupKey, category = 'general',
  type = 'info', priority = 0, title, body, icon, imageUrl,
  actionUrl, actions = [], metadata, expiresInMin,
}) {
  if (!recipient) throw new Error('recipient 필수');
  if (!title)     throw new Error('title 필수');
  if (!body)      throw new Error('body 필수');

  // 환경설정 확인
  const pref = getPreference(tenantId, recipient, category);
  if (pref && !pref.enabled) return { pushed: false, reason: '카테고리 비활성' };
  if (pref && priority < pref.min_priority) return { pushed: false, reason: '우선순위 낮음' };

  const expiresAt = expiresInMin ? new Date(Date.now() + expiresInMin * 60000).toISOString() : null;

  const db = getDb();
  const id = db.prepare(`
    INSERT INTO ncv2_notifications
      (tenant_id,recipient,group_key,category,type,priority,title,body,icon,image_url,action_url,actions,metadata,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(tenantId, recipient, groupKey || null, category, type, priority,
         title, body, icon || null, imageUrl || null, actionUrl || null,
         JSON.stringify(actions), metadata ? JSON.stringify(metadata) : null,
         expiresAt).lastInsertRowid;
  db.close();

  // 실시간 배지 업데이트
  setImmediate(() => _pushBadge(tenantId, recipient));

  return { pushed: true, id, title };
}

/**
 * 여러 수신자에게 브로드캐스트
 */
function broadcast({ tenantId = 'default', recipients = [], ...rest }) {
  let count = 0;
  recipients.forEach(r => {
    const result = push({ tenantId, recipient: r, ...rest });
    if (result.pushed) count++;
  });
  return { sent: count, total: recipients.length };
}

/**
 * 세그먼트 전체에 발송
 */
function pushToSegment(segmentId, tenantId = 'default', notifData) {
  try {
    const segSvc    = require('../segment/segmentService');
    const recipients = segSvc.getRecipients(segmentId, { tenantId });
    return broadcast({ tenantId, recipients, ...notifData });
  } catch (err) {
    return { error: err.message };
  }
}

// ── 알림 조회 ─────────────────────────────────────────────────────
function list({
  tenantId = 'default', recipient, category, type, isRead, priority,
  groupKey, search, page = 1, limit = 30,
} = {}) {
  if (!recipient) throw new Error('recipient 필수');
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;

  const conds  = ['tenant_id=?', 'recipient=?', 'is_archived=0',
    "(expires_at IS NULL OR expires_at > datetime('now'))"];
  const params = [tenantId, recipient];
  if (category) { conds.push('category=?');  params.push(category); }
  if (type)     { conds.push('type=?');       params.push(type); }
  if (groupKey) { conds.push('group_key=?');  params.push(groupKey); }
  if (isRead !== undefined) { conds.push('is_read=?'); params.push(isRead ? 1 : 0); }
  if (priority  !== undefined) { conds.push('priority>=?'); params.push(parseInt(priority)); }
  if (search)   { conds.push('(title LIKE ? OR body LIKE ?)'); params.push(`%${search}%`, `%${search}%`); }

  const where  = 'WHERE ' + conds.join(' AND ');
  const total  = db.prepare(`SELECT COUNT(*) AS cnt FROM ncv2_notifications ${where}`).get(...params).cnt;
  const unread = db.prepare(`SELECT COUNT(*) AS cnt FROM ncv2_notifications WHERE tenant_id=? AND recipient=? AND is_read=0 AND is_archived=0`).get(tenantId, recipient).cnt;
  const rows   = db.prepare(`
    SELECT * FROM ncv2_notifications ${where}
    ORDER BY priority DESC, created_at DESC LIMIT ? OFFSET ?
  `).all(...params, lim, off);
  db.close();

  return {
    data: rows.map(_parse),
    unreadCount: unread,
    pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) },
  };
}

// ── 상태 업데이트 ─────────────────────────────────────────────────
function markRead(tenantId, recipient, ids = []) {
  const db  = getDb();
  const now = new Date().toISOString();
  if (ids.length) {
    const ph = ids.map(() => '?').join(',');
    db.prepare(`UPDATE ncv2_notifications SET is_read=1, read_at=? WHERE tenant_id=? AND recipient=? AND id IN (${ph})`).run(now, tenantId, recipient, ...ids);
  } else {
    db.prepare(`UPDATE ncv2_notifications SET is_read=1, read_at=? WHERE tenant_id=? AND recipient=? AND is_read=0`).run(now, tenantId, recipient);
  }
  const unread = db.prepare(`SELECT COUNT(*) AS cnt FROM ncv2_notifications WHERE tenant_id=? AND recipient=? AND is_read=0`).get(tenantId, recipient).cnt;
  db.close();
  setImmediate(() => _pushBadge(tenantId, recipient, unread));
  return { unreadCount: unread };
}

function toggleStar(tenantId, id) {
  const db  = getDb();
  const n   = db.prepare('SELECT is_starred FROM ncv2_notifications WHERE id=? AND tenant_id=?').get(id, tenantId);
  if (!n) { db.close(); return null; }
  const val = n.is_starred ? 0 : 1;
  db.prepare('UPDATE ncv2_notifications SET is_starred=? WHERE id=?').run(val, id);
  db.close();
  return { isStarred: !!val };
}

function archive(tenantId, ids) {
  const db = getDb();
  const ph = ids.map(() => '?').join(',');
  db.prepare(`UPDATE ncv2_notifications SET is_archived=1 WHERE tenant_id=? AND id IN (${ph})`).run(tenantId, ...ids);
  db.close();
}

// ── 반응 (이모지) ─────────────────────────────────────────────────
const ALLOWED_REACTIONS = ['👍', '❤️', '🎉', '😮', '😢', '😡', '🚀', '👀'];

function react(notificationId, reactor, emoji) {
  if (!ALLOWED_REACTIONS.includes(emoji)) throw new Error(`지원하지 않는 이모지: ${emoji}`);
  const db = getDb();
  // 토글
  const existing = db.prepare('SELECT id FROM ncv2_reactions WHERE notification_id=? AND reactor=?').get(notificationId, reactor);
  if (existing) {
    // 다른 이모지로 변경
    db.prepare('UPDATE ncv2_reactions SET emoji=? WHERE notification_id=? AND reactor=?').run(emoji, notificationId, reactor);
  } else {
    db.prepare('INSERT INTO ncv2_reactions(notification_id,reactor,emoji) VALUES(?,?,?)').run(notificationId, reactor, emoji);
  }
  // 반응 집계
  const counts = db.prepare('SELECT emoji, COUNT(*) AS cnt FROM ncv2_reactions WHERE notification_id=? GROUP BY emoji').all(notificationId);
  const reactions = {};
  counts.forEach(c => { reactions[c.emoji] = c.cnt; });
  db.prepare('UPDATE ncv2_notifications SET reactions=? WHERE id=?').run(JSON.stringify(reactions), notificationId);
  db.close();
  return { reactions };
}

// ── 환경설정 ─────────────────────────────────────────────────────
function setPreference(tenantId, recipient, category, opts = {}) {
  const db = getDb();
  db.prepare(`
    INSERT INTO ncv2_preferences(tenant_id,recipient,category,enabled,sound,vibrate,min_priority)
    VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(tenant_id,recipient,category) DO UPDATE SET
      enabled=excluded.enabled, sound=excluded.sound,
      vibrate=excluded.vibrate, min_priority=excluded.min_priority
  `).run(tenantId, recipient, category,
         opts.enabled !== false ? 1 : 0,
         opts.sound   !== false ? 1 : 0,
         opts.vibrate !== false ? 1 : 0,
         opts.minPriority || 0);
  db.close();
}

function getPreference(tenantId, recipient, category = 'all') {
  const db  = getDb();
  const p   = db.prepare('SELECT * FROM ncv2_preferences WHERE tenant_id=? AND recipient=? AND category=?').get(tenantId, recipient, category);
  db.close();
  return p || null;
}

function getBadgeCount(tenantId, recipient) {
  const db    = getDb();
  const count = db.prepare(`SELECT COUNT(*) AS cnt FROM ncv2_notifications WHERE tenant_id=? AND recipient=? AND is_read=0 AND is_archived=0 AND (expires_at IS NULL OR expires_at > datetime('now'))`).get(tenantId, recipient).cnt;
  db.close();
  return count;
}

function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(*) AS total, SUM(is_read=0) AS unread,
      SUM(is_starred=1) AS starred, SUM(priority=2) AS urgent,
      COUNT(DISTINCT recipient) AS recipients,
      COUNT(DISTINCT category) AS categories
    FROM ncv2_notifications WHERE tenant_id=? AND is_archived=0
  `).get(tenantId);
  db.close();
  return row;
}

// ── 유틸 ─────────────────────────────────────────────────────────
function _pushBadge(tenantId, recipient, unreadCount) {
  try {
    const sseSvc = require('../sse/sseService');
    const cnt    = unreadCount ?? getBadgeCount(tenantId, recipient);
    sseSvc.broadcast('ncv2.badge', { recipient, unreadCount: cnt, tenantId }, tenantId);
  } catch {}
}

function _parse(n) {
  if (!n) return null;
  return { ...n, actions: tryParse(n.actions, []), metadata: tryParse(n.metadata), reactions: tryParse(n.reactions, {}), isRead: !!n.is_read, isStarred: !!n.is_starred };
}

function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initCenterV2Tables,
  push, broadcast, pushToSegment,
  list, markRead, toggleStar, archive,
  react, ALLOWED_REACTIONS,
  setPreference, getPreference, getBadgeCount, getStats,
};
