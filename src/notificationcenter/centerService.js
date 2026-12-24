// src/notificationcenter/centerService.js  (v17)
// 인앱 알림 센터 — 수신자별 알림 저장·읽음·삭제 REST API
// 웹/모바일 클라이언트에서 미읽음 배지, 알림 목록, 읽음 처리에 사용
'use strict';

const Database = require('better-sqlite3');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = path.join(__dirname, '../../data/notifications.db');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initCenterTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS nc_notifications (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id   TEXT    NOT NULL DEFAULT 'default',
      recipient   TEXT    NOT NULL,         -- 수신자 식별자 (userId, email 등)
      title       TEXT    NOT NULL,
      body        TEXT    NOT NULL,
      type        TEXT    DEFAULT 'info',   -- info|success|warning|error|promo
      category    TEXT    DEFAULT 'general',-- general|system|marketing|alert|...
      icon        TEXT,                     -- 아이콘 URL or emoji
      image       TEXT,                     -- 썸네일 이미지 URL
      action_url  TEXT,                     -- 클릭 시 이동할 URL
      action_label TEXT,                   -- 버튼 레이블
      is_read     INTEGER DEFAULT 0,
      is_archived INTEGER DEFAULT 0,
      read_at     DATETIME,
      expires_at  DATETIME,                 -- NULL = 만료 없음
      priority    INTEGER DEFAULT 0,        -- 0=보통, 1=중요, 2=긴급
      metadata    TEXT,                     -- JSON 추가 데이터
      log_id      INTEGER,                  -- send_logs 연결
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS nc_preferences (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT NOT NULL DEFAULT 'default',
      recipient    TEXT NOT NULL,
      category     TEXT NOT NULL DEFAULT 'general',
      enabled      INTEGER DEFAULT 1,
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(tenant_id, recipient, category)
    );

    CREATE INDEX IF NOT EXISTS idx_nc_tenant    ON nc_notifications(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_nc_recip     ON nc_notifications(recipient);
    CREATE INDEX IF NOT EXISTS idx_nc_unread    ON nc_notifications(is_read, recipient);
    CREATE INDEX IF NOT EXISTS idx_nc_created   ON nc_notifications(created_at);
    CREATE INDEX IF NOT EXISTS idx_ncp_recip    ON nc_preferences(recipient);
  `);
  db.close();
  logger.info('[NotificationCenter] 테이블 초기화 완료');
}

// ── 알림 생성 ─────────────────────────────────────────────────────
function push({
  tenantId = 'default', recipient, title, body,
  type = 'info', category = 'general', icon, image,
  actionUrl, actionLabel, priority = 0, expiresAt, metadata, logId,
}) {
  if (!recipient) throw new Error('recipient 필수');
  if (!title)     throw new Error('title 필수');
  if (!body)      throw new Error('body 필수');

  // 수신 설정 확인
  if (!isEnabled(tenantId, recipient, category)) {
    return { skipped: true, reason: '수신 설정 비활성' };
  }

  const db  = getDb();
  const id  = db.prepare(`
    INSERT INTO nc_notifications
      (tenant_id,recipient,title,body,type,category,icon,image,
       action_url,action_label,priority,expires_at,metadata,log_id)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    tenantId, recipient, title, body, type, category,
    icon || null, image || null, actionUrl || null, actionLabel || null,
    priority, expiresAt || null,
    metadata ? JSON.stringify(metadata) : null, logId || null,
  ).lastInsertRowid;

  const notif = db.prepare('SELECT * FROM nc_notifications WHERE id=?').get(id);
  db.close();

  // 실시간 Socket.io 전송 시도
  setImmediate(() => {
    try {
      const io = require('../realtime/socketServer').getIo?.();
      if (io) io.to(`user:${recipient}`).emit('notification', _parse(notif));
    } catch {}
  });

  return _parse(notif);
}

// 여러 수신자에게 동시 발송
function pushBulk(notifications) {
  return notifications.map(n => { try { return push(n); } catch (e) { return { error: e.message, ...n }; } });
}

// ── 알림 조회 ─────────────────────────────────────────────────────
function list({
  tenantId = 'default', recipient, category, type,
  unreadOnly = false, archived = false,
  page = 1, limit = 30,
} = {}) {
  if (!recipient) throw new Error('recipient 필수');
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;

  const conds  = ['tenant_id=?', 'recipient=?', 'is_archived=?'];
  const params = [tenantId, recipient, archived ? 1 : 0];

  if (category)  { conds.push('category=?');  params.push(category); }
  if (type)      { conds.push('type=?');       params.push(type); }
  if (unreadOnly){ conds.push('is_read=0'); }

  // 만료 알림 제외
  conds.push("(expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)");

  const where = 'WHERE ' + conds.join(' AND ');
  const total  = db.prepare(`SELECT COUNT(*) AS cnt FROM nc_notifications ${where}`).get(...params).cnt;
  const unread = db.prepare(`SELECT COUNT(*) AS cnt FROM nc_notifications WHERE tenant_id=? AND recipient=? AND is_read=0 AND is_archived=0`).get(tenantId, recipient).cnt;
  const rows   = db.prepare(
    `SELECT * FROM nc_notifications ${where} ORDER BY priority DESC, created_at DESC LIMIT ? OFFSET ?`
  ).all(...params, lim, off);
  db.close();

  return {
    data: rows.map(_parse),
    unreadCount: unread,
    pagination : { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) },
  };
}

// 읽음 처리
function markRead(tenantId, recipient, ids = []) {
  const db  = getDb();
  const now = new Date().toISOString();
  if (ids.length) {
    const ph = ids.map(() => '?').join(',');
    db.prepare(`UPDATE nc_notifications SET is_read=1, read_at=? WHERE tenant_id=? AND recipient=? AND id IN (${ph})`)
      .run(now, tenantId, recipient, ...ids);
  } else {
    // 전체 읽음
    db.prepare(`UPDATE nc_notifications SET is_read=1, read_at=? WHERE tenant_id=? AND recipient=? AND is_read=0`)
      .run(now, tenantId, recipient);
  }
  const unread = db.prepare(`SELECT COUNT(*) AS cnt FROM nc_notifications WHERE tenant_id=? AND recipient=? AND is_read=0`).get(tenantId, recipient).cnt;
  db.close();
  return { updated: true, unreadCount: unread };
}

// 아카이브(숨김)
function archive(tenantId, recipient, ids = []) {
  const db = getDb();
  if (ids.length) {
    const ph = ids.map(() => '?').join(',');
    db.prepare(`UPDATE nc_notifications SET is_archived=1 WHERE tenant_id=? AND recipient=? AND id IN (${ph})`)
      .run(tenantId, recipient, ...ids);
  } else {
    db.prepare(`UPDATE nc_notifications SET is_archived=1 WHERE tenant_id=? AND recipient=? AND is_read=1`)
      .run(tenantId, recipient);
  }
  db.close();
  return { archived: true };
}

// 삭제
function remove(tenantId, recipient, id) {
  const db = getDb();
  db.prepare('DELETE FROM nc_notifications WHERE tenant_id=? AND recipient=? AND id=?').run(tenantId, recipient, id);
  db.close();
}

// 만료 알림 자동 정리
function purgeExpired(tenantId = 'default') {
  const db  = getDb();
  const res = db.prepare(`
    DELETE FROM nc_notifications WHERE tenant_id=? AND expires_at IS NOT NULL AND expires_at <= CURRENT_TIMESTAMP
  `).run(tenantId);
  db.close();
  return res.changes;
}

// ── 수신 설정 ─────────────────────────────────────────────────────
function isEnabled(tenantId, recipient, category) {
  const db   = getDb();
  const pref = db.prepare(
    'SELECT enabled FROM nc_preferences WHERE tenant_id=? AND recipient=? AND category=?'
  ).get(tenantId, recipient, category);
  db.close();
  return !pref || pref.enabled === 1;
}

function getPreferences(tenantId, recipient) {
  const db   = getDb();
  const rows = db.prepare('SELECT * FROM nc_preferences WHERE tenant_id=? AND recipient=?').all(tenantId, recipient);
  db.close();
  return rows;
}

function setPreference(tenantId, recipient, category, enabled) {
  const db = getDb();
  db.prepare(`
    INSERT INTO nc_preferences(tenant_id,recipient,category,enabled) VALUES(?,?,?,?)
    ON CONFLICT(tenant_id,recipient,category) DO UPDATE SET enabled=excluded.enabled
  `).run(tenantId, recipient, category, enabled ? 1 : 0);
  db.close();
  return { tenantId, recipient, category, enabled: !!enabled };
}

// ── 통계 ─────────────────────────────────────────────────────────
function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT
      COUNT(*)                        AS total,
      SUM(is_read=0 AND is_archived=0) AS unread,
      SUM(is_read=1)                  AS read,
      SUM(is_archived=1)              AS archived,
      COUNT(DISTINCT recipient)       AS recipients
    FROM nc_notifications WHERE tenant_id=?
  `).get(tenantId);
  const byType = db.prepare(`SELECT type, COUNT(*) AS cnt FROM nc_notifications WHERE tenant_id=? GROUP BY type`).all(tenantId);
  db.close();
  return { ...row, byType };
}

function _parse(r) {
  if (!r) return null;
  return { ...r, metadata: tryParse(r.metadata), is_read: !!r.is_read, is_archived: !!r.is_archived };
}
function tryParse(s) { try { return JSON.parse(s); } catch { return s || null; } }

module.exports = {
  initCenterTables,
  push, pushBulk, list, markRead, archive, remove, purgeExpired,
  isEnabled, getPreferences, setPreference, getStats,
};
