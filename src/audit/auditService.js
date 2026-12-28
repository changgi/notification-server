// src/audit/auditService.js  (v15)
// 감사 로그 — 모든 관리자 작업 추적 (CRUD, 발송, 설정 변경)
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initAuditTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS audit_logs (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id   TEXT    NOT NULL DEFAULT 'default',
      actor       TEXT,                   -- API Key 이름 or 'system'
      actor_key   TEXT,                   -- API Key prefix
      action      TEXT    NOT NULL,       -- CREATE|UPDATE|DELETE|SEND|LOGIN|CONFIG|...
      resource    TEXT    NOT NULL,       -- template|flow|chain|quota|subscription|...
      resource_id TEXT,                   -- 대상 리소스 ID
      summary     TEXT,                   -- 사람이 읽을 수 있는 설명
      before_data TEXT,                   -- JSON 변경 전 상태
      after_data  TEXT,                   -- JSON 변경 후 상태
      ip_address  TEXT,
      user_agent  TEXT,
      endpoint    TEXT,
      method      TEXT,
      status_code INTEGER,
      duration_ms INTEGER,
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS audit_settings (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id   TEXT    NOT NULL DEFAULT 'default',
      retain_days INTEGER DEFAULT 90,     -- 보관 기간
      log_reads   INTEGER DEFAULT 0,      -- GET 요청도 기록할지
      log_sends   INTEGER DEFAULT 1,      -- 발송 이벤트 기록
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(tenant_id)
    );

    CREATE INDEX IF NOT EXISTS idx_al_tenant   ON audit_logs(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_al_action   ON audit_logs(action);
    CREATE INDEX IF NOT EXISTS idx_al_resource ON audit_logs(resource);
    CREATE INDEX IF NOT EXISTS idx_al_actor    ON audit_logs(actor);
    CREATE INDEX IF NOT EXISTS idx_al_created  ON audit_logs(created_at);
  `);
  db.close();
  logger.info('[Audit] 테이블 초기화 완료');
}

// ── 로그 기록 ─────────────────────────────────────────────────────
/**
 * @param {object} opts
 * @param {string} opts.tenantId
 * @param {string} opts.actor        API Key 이름
 * @param {string} opts.actorKey     API Key prefix
 * @param {string} opts.action       CREATE|UPDATE|DELETE|SEND|CONFIG|VIEW
 * @param {string} opts.resource     리소스 종류
 * @param {string} [opts.resourceId]
 * @param {string} [opts.summary]    사람이 읽을 설명
 * @param {*}      [opts.before]
 * @param {*}      [opts.after]
 * @param {string} [opts.ip]
 * @param {string} [opts.ua]
 * @param {string} [opts.endpoint]
 * @param {string} [opts.method]
 * @param {number} [opts.statusCode]
 * @param {number} [opts.durationMs]
 */
function log({
  tenantId = 'default', actor = 'system', actorKey,
  action, resource, resourceId, summary,
  before, after, ip, ua, endpoint, method, statusCode, durationMs,
}) {
  try {
    const db = getDb();
    db.prepare(`
      INSERT INTO audit_logs
        (tenant_id,actor,actor_key,action,resource,resource_id,summary,
         before_data,after_data,ip_address,user_agent,endpoint,method,status_code,duration_ms)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      tenantId, actor, actorKey || null, action, resource,
      resourceId != null ? String(resourceId) : null,
      summary || null,
      before != null ? JSON.stringify(before) : null,
      after  != null ? JSON.stringify(after)  : null,
      ip || null, ua || null, endpoint || null, method || null,
      statusCode || null, durationMs || null,
    );
    db.close();
  } catch (err) {
    logger.error('[Audit] 로그 기록 실패', { error: err.message });
  }
}

// ── 조회 ──────────────────────────────────────────────────────────
function listLogs({
  tenantId = 'default', action, resource, actor,
  from, to, page = 1, limit = 50,
} = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(200, Math.max(1, parseInt(limit)));
  const off = (pg - 1) * lim;

  const conds  = ['tenant_id = ?'];
  const params = [tenantId];
  if (action)   { conds.push('action = ?');                params.push(action.toUpperCase()); }
  if (resource) { conds.push('resource = ?');              params.push(resource); }
  if (actor)    { conds.push('actor LIKE ?');              params.push(`%${actor}%`); }
  if (from)     { conds.push("DATE(created_at) >= ?");     params.push(from); }
  if (to)       { conds.push("DATE(created_at) <= ?");     params.push(to); }

  const where = 'WHERE ' + conds.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS cnt FROM audit_logs ${where}`).get(...params).cnt;
  const rows  = db.prepare(
    `SELECT * FROM audit_logs ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`
  ).all(...params, lim, off);
  db.close();

  return {
    data: rows.map(r => ({
      ...r,
      before_data: tryParse(r.before_data),
      after_data : tryParse(r.after_data),
    })),
    pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) },
  };
}

function getLogStats(tenantId = 'default', { from, to } = {}) {
  const db  = getDb();
  // 날짜는 문자열로 끼워 넣지 않고 바인딩한다
  const cond = from ? 'AND DATE(created_at) >= @from' : '';
  const cond2= to   ? 'AND DATE(created_at) <= @to' : '';
  const range = { ...(from ? { from } : {}), ...(to ? { to } : {}) };
  const row  = db.prepare(`
    SELECT
      COUNT(*)                                        AS total,
      COUNT(DISTINCT actor)                           AS actors,
      COUNT(DISTINCT resource)                        AS resources,
      SUM(action='CREATE')   AS creates,
      SUM(action='UPDATE')   AS updates,
      SUM(action='DELETE')   AS deletes,
      SUM(action='SEND')     AS sends,
      SUM(action='CONFIG')   AS configs
    FROM audit_logs WHERE tenant_id=@tenantId ${cond} ${cond2}
  `).get({ tenantId, ...range });

  const byResource = db.prepare(`
    SELECT resource, COUNT(*) AS cnt FROM audit_logs
    WHERE tenant_id=@tenantId ${cond} ${cond2}
    GROUP BY resource ORDER BY cnt DESC LIMIT 10
  `).all({ tenantId, ...range });

  const byDay = db.prepare(`
    SELECT DATE(created_at) AS day, COUNT(*) AS cnt
    FROM audit_logs WHERE tenant_id=@tenantId ${cond} ${cond2}
    GROUP BY day ORDER BY day DESC LIMIT 30
  `).all({ tenantId, ...range });

  db.close();
  return { ...row, byResource, byDay: byDay.reverse() };
}

// ── 보관 정책 ─────────────────────────────────────────────────────
function purgeOldLogs(tenantId = 'default') {
  const db  = getDb();
  const cfg = db.prepare('SELECT retain_days FROM audit_settings WHERE tenant_id=?').get(tenantId);
  const days = Math.max(1, parseInt(cfg?.retain_days) || 90);   // 숫자로 고정
  const res  = db.prepare(`
    DELETE FROM audit_logs
    WHERE tenant_id=? AND created_at < datetime('now', '-${days} days')
  `).run(tenantId);
  db.close();
  logger.info('[Audit] 오래된 로그 삭제', { tenantId, deleted: res.changes, retainDays: days });
  return res.changes;
}

function getSettings(tenantId = 'default') {
  const db  = getDb();
  const cfg = db.prepare('SELECT * FROM audit_settings WHERE tenant_id=?').get(tenantId);
  db.close();
  return cfg || { tenant_id: tenantId, retain_days: 90, log_reads: 0, log_sends: 1 };
}

function updateSettings(tenantId = 'default', { retainDays, logReads, logSends } = {}) {
  const db = getDb();
  db.prepare(`
    INSERT INTO audit_settings(tenant_id, retain_days, log_reads, log_sends)
    VALUES(?,?,?,?)
    ON CONFLICT(tenant_id) DO UPDATE SET
      retain_days = COALESCE(?, retain_days),
      log_reads   = COALESCE(?, log_reads),
      log_sends   = COALESCE(?, log_sends)
  `).run(
    tenantId,
    retainDays ?? 90, logReads != null ? (logReads ? 1 : 0) : 1, logSends != null ? (logSends ? 1 : 0) : 1,
    retainDays ?? null, logReads != null ? (logReads ? 1 : 0) : null, logSends != null ? (logSends ? 1 : 0) : null,
  );
  const cfg = db.prepare('SELECT * FROM audit_settings WHERE tenant_id=?').get(tenantId);
  db.close();
  return cfg;
}

// ── Express 미들웨어 ───────────────────────────────────────────────
/**
 * 모든 쓰기 요청을 자동으로 감사 로그에 기록
 */
function auditMiddleware(req, res, next) {
  const start  = Date.now();
  const method = req.method;

  // GET은 기본적으로 스킵 (설정으로 제어)
  if (method === 'GET' || method === 'OPTIONS') return next();

  const origJson = res.json.bind(res);
  res.json = function (body) {
    const duration = Date.now() - start;
    const action   = _methodToAction(method, req.path);
    const resource = _pathToResource(req.path);

    setImmediate(() => {
      log({
        tenantId  : req.tenantId || 'default',
        actor     : req.apiKeyName || 'anonymous',
        actorKey  : req.apiKeyPrefix,
        action,
        resource,
        resourceId: req.params?.id || req.params?.identifier,
        summary   : `${method} ${req.path}`,
        after     : body?.success ? (body.data || null) : null,
        ip        : req.ip || req.connection?.remoteAddress,
        ua        : req.headers['user-agent'],
        endpoint  : req.path,
        method,
        statusCode: res.statusCode,
        durationMs: duration,
      });
    });

    return origJson(body);
  };

  next();
}

function _methodToAction(method, path) {
  if (path.includes('/send') || path.includes('/execute') || path.includes('/start')) return 'SEND';
  if (path.includes('/config') || path.includes('/settings')) return 'CONFIG';
  switch (method) {
    case 'POST':   return 'CREATE';
    case 'PATCH':  return 'UPDATE';
    case 'PUT':    return 'UPDATE';
    case 'DELETE': return 'DELETE';
    default:       return 'ACTION';
  }
}

function _pathToResource(path) {
  const parts = path.replace('/api/', '').split('/');
  return parts[0] || 'unknown';
}

function tryParse(s) {
  if (!s) return null;
  try { return JSON.parse(s); } catch { return s; }
}

module.exports = {
  initAuditTables,
  log, listLogs, getLogStats, purgeOldLogs,
  getSettings, updateSettings,
  auditMiddleware,
};
