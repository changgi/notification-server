// src/collab/collabService.js  (v26)
// 실시간 협업 알림 — 팀 멘션, 에스컬레이션, ACK/해결 워크플로우
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initCollabTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS collab_alerts (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id     TEXT    NOT NULL DEFAULT 'default',
      title         TEXT    NOT NULL,
      body          TEXT    NOT NULL,
      severity      TEXT    NOT NULL DEFAULT 'info',  -- info|warning|critical|emergency
      source        TEXT    DEFAULT 'manual',          -- manual|rule|sla|system
      source_ref    TEXT,                              -- 원인 참조 ID
      status        TEXT    NOT NULL DEFAULT 'open',  -- open|acknowledged|resolved|muted
      priority      INTEGER DEFAULT 0,                -- 에스컬레이션 우선순위
      assignee      TEXT,                             -- 담당자 식별자
      team          TEXT,                             -- 팀 식별자
      mentions      TEXT,                             -- JSON [사용자 ID 목록]
      tags          TEXT,                             -- JSON 태그 배열
      ack_by        TEXT,
      ack_at        DATETIME,
      resolved_by   TEXT,
      resolved_at   DATETIME,
      muted_until   DATETIME,
      escalation_level INTEGER DEFAULT 0,
      created_at    DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at    DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS collab_comments (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      alert_id   INTEGER NOT NULL REFERENCES collab_alerts(id) ON DELETE CASCADE,
      tenant_id  TEXT    NOT NULL DEFAULT 'default',
      author     TEXT    NOT NULL,
      body       TEXT    NOT NULL,
      mentions   TEXT,             -- JSON
      is_system  INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS collab_escalation_rules (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id     TEXT    NOT NULL DEFAULT 'default',
      name          TEXT    NOT NULL,
      severity      TEXT    DEFAULT 'critical',
      delay_min     INTEGER DEFAULT 15,       -- ACK 없으면 N분 후 에스컬레이션
      notify_channel TEXT   DEFAULT 'EMAIL',
      notify_targets TEXT,                   -- JSON 알림 수신자 목록
      max_level     INTEGER DEFAULT 3,
      is_active     INTEGER DEFAULT 1,
      created_at    DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS collab_subscriptions (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id  TEXT    NOT NULL DEFAULT 'default',
      user_id    TEXT    NOT NULL,
      alert_id   INTEGER,         -- NULL = 전체 구독
      tags       TEXT,            -- JSON 태그 필터
      severity   TEXT,            -- 특정 심각도만
      channel    TEXT    DEFAULT 'INAPP',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(tenant_id, user_id, alert_id)
    );

    CREATE INDEX IF NOT EXISTS idx_ca_tenant  ON collab_alerts(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_ca_status  ON collab_alerts(status);
    CREATE INDEX IF NOT EXISTS idx_ca_sev     ON collab_alerts(severity);
    CREATE INDEX IF NOT EXISTS idx_cc_alert   ON collab_comments(alert_id);
    CREATE INDEX IF NOT EXISTS idx_cs_user    ON collab_subscriptions(tenant_id, user_id);
  `);
  db.close();
  logger.info('[Collab] 테이블 초기화 완료');
}

// ── 알림 CRUD ─────────────────────────────────────────────────────
function createAlert({ tenantId = 'default', title, body, severity = 'info', source = 'manual',
  sourceRef, assignee, team, mentions = [], tags = [], priority = 0 }) {
  if (!title) throw new Error('title 필수');
  const db = getDb();
  const id = db.prepare(`
    INSERT INTO collab_alerts
      (tenant_id,title,body,severity,source,source_ref,assignee,team,mentions,tags,priority)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)
  `).run(tenantId, title, body || '', severity, source, sourceRef || null,
         assignee || null, team || null,
         JSON.stringify(mentions), JSON.stringify(tags), priority).lastInsertRowid;

  const alert = db.prepare('SELECT * FROM collab_alerts WHERE id=?').get(id);
  db.close();

  // 구독자에게 알림 발송
  setImmediate(() => _notifySubscribers(tenantId, _parseAlert(alert)));

  // 이벤트 버스 발행
  setImmediate(() => {
    try { require('../eventbus/eventBus').publish('quota.alert', { tenantId, title, severity, alertId: id }); }
    catch {}
  });

  logger.info('[Collab] 알림 생성', { id, severity, title });
  return _parseAlert(alert);
}

function listAlerts({
  tenantId = 'default', status, severity, assignee, team, tag,
  page = 1, limit = 30,
} = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;

  const conds  = ['tenant_id=?'];
  const params = [tenantId];
  if (status)   { conds.push('status=?');   params.push(status); }
  if (severity) { conds.push('severity=?'); params.push(severity); }
  if (assignee) { conds.push('assignee=?'); params.push(assignee); }
  if (team)     { conds.push('team=?');     params.push(team); }
  if (tag)      { conds.push("tags LIKE ?"); params.push(`%${tag}%`); }

  const where = 'WHERE ' + conds.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS cnt FROM collab_alerts ${where}`).get(...params).cnt;
  const rows  = db.prepare(`
    SELECT ca.*,
      (SELECT COUNT(*) FROM collab_comments cc WHERE cc.alert_id=ca.id) AS comment_count
    FROM collab_alerts ca ${where}
    ORDER BY
      CASE severity WHEN 'emergency' THEN 0 WHEN 'critical' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END,
      created_at DESC
    LIMIT ? OFFSET ?
  `).all(...params, lim, off);
  db.close();
  return { data: rows.map(_parseAlert), pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

function getAlert(id) {
  const db = getDb();
  const a  = db.prepare('SELECT * FROM collab_alerts WHERE id=?').get(id);
  if (!a) { db.close(); return null; }
  const comments = db.prepare('SELECT * FROM collab_comments WHERE alert_id=? ORDER BY created_at').all(id);
  db.close();
  return { ..._parseAlert(a), comments: comments.map(c => ({ ...c, mentions: tryParse(c.mentions, []) })) };
}

// ── 알림 액션 ─────────────────────────────────────────────────────
function acknowledge(alertId, actor) {
  const db  = getDb();
  const now = new Date().toISOString();
  db.prepare(`UPDATE collab_alerts SET status='acknowledged', ack_by=?, ack_at=?, updated_at=? WHERE id=?`)
    .run(actor, now, now, alertId);
  _addComment(db, alertId, 'system', `${actor}이(가) 알림을 확인했습니다.`, [], true);
  const a = db.prepare('SELECT * FROM collab_alerts WHERE id=?').get(alertId);
  db.close();
  return _parseAlert(a);
}

function resolve(alertId, actor, note = '') {
  const db  = getDb();
  const now = new Date().toISOString();
  db.prepare(`UPDATE collab_alerts SET status='resolved', resolved_by=?, resolved_at=?, updated_at=? WHERE id=?`)
    .run(actor, now, now, alertId);
  _addComment(db, alertId, 'system', `${actor}이(가) 알림을 해결했습니다. ${note}`.trim(), [], true);
  const a = db.prepare('SELECT * FROM collab_alerts WHERE id=?').get(alertId);
  db.close();
  return _parseAlert(a);
}

function mute(alertId, minutes = 60) {
  const db      = getDb();
  const muteEnd = new Date(Date.now() + minutes * 60000).toISOString();
  db.prepare(`UPDATE collab_alerts SET status='muted', muted_until=?, updated_at=? WHERE id=?`)
    .run(muteEnd, new Date().toISOString(), alertId);
  db.close();
  return { muted: true, until: muteEnd };
}

function assign(alertId, assignee) {
  const db  = getDb();
  const now = new Date().toISOString();
  db.prepare(`UPDATE collab_alerts SET assignee=?, updated_at=? WHERE id=?`).run(assignee, now, alertId);
  _addComment(db, alertId, 'system', `알림이 ${assignee}에게 할당되었습니다.`, [], true);
  db.close();
  return { assigned: true, assignee };
}

function escalate(alertId) {
  const db  = getDb();
  const now = new Date().toISOString();
  const a   = db.prepare('SELECT * FROM collab_alerts WHERE id=?').get(alertId);
  if (!a) { db.close(); return null; }
  const newLevel = (a.escalation_level || 0) + 1;
  db.prepare(`UPDATE collab_alerts SET escalation_level=?, updated_at=? WHERE id=?`).run(newLevel, now, alertId);
  _addComment(db, alertId, 'system', `알림이 에스컬레이션 레벨 ${newLevel}로 상승했습니다.`, [], true);
  db.close();
  logger.warn('[Collab] 에스컬레이션', { alertId, level: newLevel });
  return { escalated: true, level: newLevel };
}

// ── 댓글 ─────────────────────────────────────────────────────────
function addComment(alertId, { tenantId = 'default', author, body, mentions = [] }) {
  if (!author || !body) throw new Error('author, body 필수');
  const db = getDb();
  const id = _addComment(db, alertId, author, body, mentions, false);
  const c  = db.prepare('SELECT * FROM collab_comments WHERE id=?').get(id);
  db.close();

  // 멘션된 사용자에게 인앱 알림
  if (mentions.length) {
    setImmediate(() => {
      const centerSvc = require('../notificationcenter/centerService');
      const alert     = getAlert(alertId);
      mentions.forEach(userId => {
        try {
          centerSvc.push({ tenantId, recipient: userId, title: `${author}이(가) 멘션했습니다`, body: body.slice(0, 120), type: 'info', category: 'alert', priority: 1 });
        } catch {}
      });
    });
  }

  return { ...c, mentions: tryParse(c.mentions, []) };
}

// ── 구독 ─────────────────────────────────────────────────────────
function subscribe(tenantId, userId, { alertId, tags, severity, channel = 'INAPP' } = {}) {
  const db = getDb();
  db.prepare(`
    INSERT INTO collab_subscriptions(tenant_id,user_id,alert_id,tags,severity,channel)
    VALUES(?,?,?,?,?,?)
    ON CONFLICT(tenant_id,user_id,alert_id) DO UPDATE SET channel=excluded.channel
  `).run(tenantId, userId, alertId || null, tags ? JSON.stringify(tags) : null, severity || null, channel);
  db.close();
  return { subscribed: true, userId, alertId };
}

// ── 에스컬레이션 규칙 ─────────────────────────────────────────────
function createEscalationRule({ tenantId = 'default', name, severity = 'critical',
  delayMin = 15, notifyChannel = 'EMAIL', notifyTargets = [], maxLevel = 3 }) {
  const db = getDb();
  const id = db.prepare(`
    INSERT INTO collab_escalation_rules(tenant_id,name,severity,delay_min,notify_channel,notify_targets,max_level)
    VALUES(?,?,?,?,?,?,?)
  `).run(tenantId, name, severity, delayMin, notifyChannel, JSON.stringify(notifyTargets), maxLevel).lastInsertRowid;
  const r = db.prepare('SELECT * FROM collab_escalation_rules WHERE id=?').get(id);
  db.close();
  return r;
}

function listEscalationRules(tenantId = 'default') {
  const db   = getDb();
  const rows = db.prepare('SELECT * FROM collab_escalation_rules WHERE tenant_id=? AND is_active=1 ORDER BY created_at').all(tenantId);
  db.close();
  return rows;
}

// 자동 에스컬레이션 체크 (cron에서 호출)
function checkEscalations(tenantId = 'default') {
  const db      = getDb();
  const rules   = db.prepare('SELECT * FROM collab_escalation_rules WHERE tenant_id=? AND is_active=1').all(tenantId);
  const escalated = [];
  rules.forEach(rule => {
    const threshold = new Date(Date.now() - rule.delay_min * 60000).toISOString();
    const overdue   = db.prepare(`
      SELECT * FROM collab_alerts WHERE tenant_id=? AND severity=? AND status='open'
        AND created_at < ? AND escalation_level < ?
    `).all(tenantId, rule.severity, threshold, rule.max_level);
    overdue.forEach(a => {
      // 단계마다 delay_min 씩 더 기다린다: 1단계는 delay_min, 2단계는 2×delay_min 이 지나야 올라간다.
      // (주기적으로 점검하므로, 이 조건이 없으면 기한을 넘긴 알림이 점검할 때마다 한 단계씩 끝까지 올라간다)
      const waited = Date.now() - new Date(a.created_at.includes('T') ? a.created_at : a.created_at.replace(' ', 'T') + 'Z').getTime();
      if (waited < rule.delay_min * 60000 * ((a.escalation_level || 0) + 1)) return;
      escalate(a.id);
      escalated.push(a.id);
    });
  });
  db.close();
  return escalated;
}

// ── 통계 ─────────────────────────────────────────────────────────
function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(*) AS total,
      SUM(status='open')         AS open,
      SUM(status='acknowledged') AS acknowledged,
      SUM(status='resolved')     AS resolved,
      SUM(status='muted')        AS muted,
      SUM(severity='critical')   AS critical,
      SUM(severity='emergency')  AS emergency,
      AVG(CASE WHEN resolved_at IS NOT NULL
          THEN (julianday(resolved_at)-julianday(created_at))*1440 END) AS avg_resolve_min
    FROM collab_alerts WHERE tenant_id=?
  `).get(tenantId);
  db.close();
  return { ...row, avg_resolve_min: row.avg_resolve_min != null ? +row.avg_resolve_min.toFixed(1) : null };
}

// ── 유틸 ─────────────────────────────────────────────────────────
function _addComment(db, alertId, author, body, mentions = [], isSystem = false) {
  return db.prepare(`
    INSERT INTO collab_comments(alert_id,tenant_id,author,body,mentions,is_system)
    SELECT id,tenant_id,?,?,?,? FROM collab_alerts WHERE id=?
  `).run(author, body, JSON.stringify(mentions), isSystem ? 1 : 0, alertId).lastInsertRowid;
}

function _notifySubscribers(tenantId, alert) {
  try {
    const db   = getDb();
    const subs = db.prepare(`
      SELECT * FROM collab_subscriptions WHERE tenant_id=?
        AND (alert_id IS NULL OR alert_id=?)
        AND (severity IS NULL OR severity=?)
    `).all(tenantId, alert.id, alert.severity);
    db.close();

    const centerSvc = require('../notificationcenter/centerService');
    const typeMap   = { info: 'info', warning: 'warning', critical: 'error', emergency: 'error' };
    subs.forEach(sub => {
      try {
        centerSvc.push({ tenantId, recipient: sub.user_id,
          title: `[${alert.severity.toUpperCase()}] ${alert.title}`,
          body: alert.body.slice(0, 200),
          type: typeMap[alert.severity] || 'info',
          category: 'alert', priority: alert.severity === 'emergency' ? 2 : 1,
          metadata: { alertId: alert.id } });
      } catch {}
    });
  } catch {}
}

function _parseAlert(a) {
  if (!a) return null;
  return { ...a, mentions: tryParse(a.mentions, []), tags: tryParse(a.tags, []) };
}
function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initCollabTables,
  createAlert, listAlerts, getAlert,
  acknowledge, resolve, mute, assign, escalate,
  addComment, subscribe,
  createEscalationRule, listEscalationRules, checkEscalations,
  getStats,
};
