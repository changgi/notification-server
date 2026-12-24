// src/apigateway/gatewayService.js  (v30)
// API 게이트웨이 — 단일 진입점, 라우팅, 인증, 변환, 서킷 브레이커
'use strict';

const Database = require('better-sqlite3');
const path     = require('path');
const crypto   = require('crypto');
const logger   = require('../utils/logger');

const DB_PATH = path.join(__dirname, '../../data/notifications.db');
const getDb   = () => new Database(DB_PATH);

// 서킷 브레이커 상태
const circuitState = new Map(); // routeId → { state, failures, lastFailAt, openedAt }
const CIRCUIT_THRESHOLD = 5;
const CIRCUIT_TIMEOUT   = 60000; // 60초

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initGatewayTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS gateway_routes (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      route_id     TEXT    UNIQUE NOT NULL,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      name         TEXT    NOT NULL,
      match_path   TEXT    NOT NULL,       -- 매칭 패턴 (prefix or exact)
      match_method TEXT    DEFAULT 'ANY',  -- GET|POST|ANY 등
      target_path  TEXT    NOT NULL,       -- 실제 처리 경로
      -- 기능
      auth_required INTEGER DEFAULT 1,
      rate_limit_rpm INTEGER DEFAULT 0,   -- 0=제한없음 (분당 요청)
      timeout_ms   INTEGER DEFAULT 30000,
      -- 변환
      add_headers  TEXT,                  -- JSON {key:val} 추가할 요청 헤더
      strip_prefix TEXT,                  -- 경로에서 제거할 prefix
      -- 서킷 브레이커
      circuit_breaker INTEGER DEFAULT 0,
      -- 상태
      is_active    INTEGER DEFAULT 1,
      hit_count    INTEGER DEFAULT 0,
      error_count  INTEGER DEFAULT 0,
      avg_resp_ms  REAL    DEFAULT 0,
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS gateway_logs (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      route_id     TEXT,
      method       TEXT,
      path         TEXT,
      status_code  INTEGER,
      resp_ms      INTEGER,
      api_key      TEXT,
      ip           TEXT,
      error        TEXT,
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS gateway_transforms (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      route_id    TEXT    NOT NULL,
      stage       TEXT    NOT NULL DEFAULT 'request',  -- request|response
      type        TEXT    NOT NULL,   -- add_header|remove_header|rename_header|add_field|template
      config      TEXT    NOT NULL,  -- JSON 변환 설정
      sort_order  INTEGER DEFAULT 0,
      is_active   INTEGER DEFAULT 1,
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_gr_tenant ON gateway_routes(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_gl_tenant ON gateway_logs(tenant_id, created_at DESC);
  `);

  _seedDefaultRoutes(db);
  db.close();
  logger.info('[Gateway] 테이블 초기화 완료');
}

// ── 라우트 CRUD ───────────────────────────────────────────────────
function listRoutes(tenantId = 'default') {
  const db   = getDb();
  const rows = db.prepare('SELECT * FROM gateway_routes WHERE tenant_id=? ORDER BY created_at').all(tenantId);
  db.close();
  return rows.map(_parseRoute);
}

function getRoute(routeId) {
  const db = getDb();
  const r  = db.prepare('SELECT * FROM gateway_routes WHERE route_id=?').get(routeId);
  db.close();
  return r ? _parseRoute(r) : null;
}

function createRoute({
  tenantId = 'default', name, matchPath, matchMethod = 'ANY',
  targetPath, authRequired = true, rateLimitRpm = 0,
  timeoutMs = 30000, addHeaders = {}, stripPrefix,
  circuitBreaker = false,
}) {
  if (!name || !matchPath || !targetPath) throw new Error('name, matchPath, targetPath 필수');
  const routeId = 'rt_' + crypto.randomBytes(5).toString('hex');
  const db      = getDb();
  db.prepare(`
    INSERT INTO gateway_routes
      (route_id,tenant_id,name,match_path,match_method,target_path,auth_required,rate_limit_rpm,timeout_ms,add_headers,strip_prefix,circuit_breaker)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(routeId, tenantId, name, matchPath, matchMethod.toUpperCase(),
         targetPath, authRequired ? 1 : 0, rateLimitRpm, timeoutMs,
         JSON.stringify(addHeaders), stripPrefix || null, circuitBreaker ? 1 : 0);
  const r = db.prepare('SELECT * FROM gateway_routes WHERE route_id=?').get(routeId);
  db.close();
  return _parseRoute(r);
}

function updateRoute(routeId, updates) {
  const db = getDb();
  const r  = db.prepare('SELECT * FROM gateway_routes WHERE route_id=?').get(routeId);
  if (!r) { db.close(); return null; }
  const allowed = ['name','match_path','match_method','target_path','auth_required',
    'rate_limit_rpm','timeout_ms','add_headers','strip_prefix','circuit_breaker','is_active'];
  const sets = []; const vals = [];
  allowed.forEach(f => {
    const jk = f.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
    const v  = updates[jk] !== undefined ? updates[jk] : updates[f];
    if (v !== undefined) { sets.push(`${f}=?`); vals.push(typeof v === 'object' ? JSON.stringify(v) : v); }
  });
  if (sets.length) db.prepare(`UPDATE gateway_routes SET ${sets.join(',')} WHERE route_id=?`).run(...vals, routeId);
  const result = db.prepare('SELECT * FROM gateway_routes WHERE route_id=?').get(routeId);
  db.close();
  return _parseRoute(result);
}

function deleteRoute(routeId) {
  const db = getDb();
  db.prepare('DELETE FROM gateway_routes WHERE route_id=?').run(routeId);
  db.close();
}

// ── 요청 처리 ─────────────────────────────────────────────────────
/**
 * 게이트웨이를 통한 요청 라우팅
 */
function matchRoute(method, urlPath, tenantId = 'default') {
  const db     = getDb();
  const routes = db.prepare('SELECT * FROM gateway_routes WHERE tenant_id=? AND is_active=1 ORDER BY LENGTH(match_path) DESC').all(tenantId);
  db.close();

  for (const route of routes) {
    const methodOk = route.match_method === 'ANY' || route.match_method === method.toUpperCase();
    const pathOk   = urlPath.startsWith(route.match_path);
    if (methodOk && pathOk) return _parseRoute(route);
  }
  return null;
}

function recordRequest(routeId, tenantId, { method, path, statusCode, respMs, apiKey, ip, error } = {}) {
  try {
    const db = getDb();
    db.prepare(`
      INSERT INTO gateway_logs(tenant_id,route_id,method,path,status_code,resp_ms,api_key,ip,error)
      VALUES(?,?,?,?,?,?,?,?,?)
    `).run(tenantId, routeId || null, method, path, statusCode, respMs, apiKey, ip, error || null);

    if (routeId) {
      db.prepare(`
        UPDATE gateway_routes SET
          hit_count=hit_count+1,
          error_count=error_count+${statusCode >= 400 ? 1 : 0},
          avg_resp_ms=ROUND((avg_resp_ms*hit_count+?)/(hit_count+1),1)
        WHERE route_id=?
      `).run(respMs || 0, routeId);
    }
    db.close();
  } catch {}
}

// ── 서킷 브레이커 ─────────────────────────────────────────────────
function getCircuitState(routeId) {
  const cs = circuitState.get(routeId);
  if (!cs) return 'closed';
  if (cs.state === 'open') {
    if (Date.now() - cs.openedAt > CIRCUIT_TIMEOUT) {
      cs.state = 'half-open';
      return 'half-open';
    }
    return 'open';
  }
  return cs.state;
}

function recordSuccess(routeId) {
  const cs = circuitState.get(routeId);
  if (cs?.state === 'half-open') {
    circuitState.set(routeId, { state: 'closed', failures: 0, lastFailAt: null, openedAt: null });
  }
}

function recordFailure(routeId) {
  const cs = circuitState.get(routeId) || { state: 'closed', failures: 0 };
  cs.failures++;
  cs.lastFailAt = Date.now();
  if (cs.failures >= CIRCUIT_THRESHOLD) {
    cs.state    = 'open';
    cs.openedAt = Date.now();
    logger.warn('[Gateway] 서킷 오픈', { routeId, failures: cs.failures });
  }
  circuitState.set(routeId, cs);
}

// ── 변환 규칙 ─────────────────────────────────────────────────────
function addTransform({ routeId, stage = 'request', type, config, sortOrder = 0 }) {
  const db = getDb();
  const id = db.prepare('INSERT INTO gateway_transforms(route_id,stage,type,config,sort_order) VALUES(?,?,?,?,?)')
    .run(routeId, stage, type, JSON.stringify(config), sortOrder).lastInsertRowid;
  db.close();
  return id;
}

function applyTransforms(routeId, stage, data) {
  const db         = getDb();
  const transforms = db.prepare('SELECT * FROM gateway_transforms WHERE route_id=? AND stage=? AND is_active=1 ORDER BY sort_order').all(routeId, stage);
  db.close();

  let result = { ...data };
  transforms.forEach(t => {
    const cfg = tryParse(t.config, {});
    switch (t.type) {
      case 'add_header':
        result.headers = { ...(result.headers || {}), [cfg.name]: cfg.value };
        break;
      case 'remove_header':
        if (result.headers) delete result.headers[cfg.name];
        break;
      case 'add_field':
        result.body = { ...(result.body || {}), [cfg.name]: cfg.value };
        break;
    }
  });
  return result;
}

// ── 통계 ─────────────────────────────────────────────────────────
function getLogs({ tenantId = 'default', routeId, page = 1, limit = 50 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(200, parseInt(limit));
  const off = (pg - 1) * lim;
  const where  = routeId ? 'WHERE tenant_id=? AND route_id=?' : 'WHERE tenant_id=?';
  const params = routeId ? [tenantId, routeId] : [tenantId];
  const total  = db.prepare(`SELECT COUNT(*) AS cnt FROM gateway_logs ${where}`).get(...params).cnt;
  const rows   = db.prepare(`SELECT * FROM gateway_logs ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`).all(...params, lim, off);
  db.close();
  return { data: rows, pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(DISTINCT r.route_id) AS total_routes,
      SUM(r.is_active) AS active_routes, SUM(r.hit_count) AS total_hits,
      SUM(r.error_count) AS total_errors,
      COUNT(l.id) AS log_count,
      AVG(l.resp_ms) AS avg_resp_ms
    FROM gateway_routes r
    LEFT JOIN gateway_logs l ON l.route_id=r.route_id
    WHERE r.tenant_id=?
  `).get(tenantId);
  db.close();
  return { ...row, circuitBreakers: circuitState.size, avg_resp_ms: row.avg_resp_ms ? +row.avg_resp_ms.toFixed(1) : 0 };
}

function _seedDefaultRoutes(db) {
  const count = db.prepare("SELECT COUNT(*) AS cnt FROM gateway_routes WHERE tenant_id='default'").get().cnt;
  if (count > 0) return;

  const routes = [
    { routeId:'rt_sms',      name:'SMS API',          matchPath:'/api/sms',          targetPath:'/api/sms',       rateLimitRpm:100 },
    { routeId:'rt_email',    name:'Email API',         matchPath:'/api/email',        targetPath:'/api/email',     rateLimitRpm:100 },
    { routeId:'rt_omni',     name:'Omnichannel API',   matchPath:'/api/omnichannel',  targetPath:'/api/omnichannel', rateLimitRpm:50 },
    { routeId:'rt_analytics',name:'Analytics API',    matchPath:'/api/analytics',    targetPath:'/api/analytics', rateLimitRpm:200 },
    { routeId:'rt_graphql',  name:'GraphQL API',      matchPath:'/api/graphql',      targetPath:'/api/graphql',   rateLimitRpm:300, authRequired:0 },
  ];

  const ins = db.prepare(`INSERT OR IGNORE INTO gateway_routes(route_id,tenant_id,name,match_path,target_path,rate_limit_rpm,auth_required) VALUES(?,?,?,?,?,?,?)`);
  routes.forEach(r => ins.run(r.routeId, 'default', r.name, r.matchPath, r.targetPath, r.rateLimitRpm || 0, r.authRequired !== 0 ? 1 : 0));
}

function _parseRoute(r) {
  if (!r) return null;
  return { ...r, addHeaders: tryParse(r.add_headers, {}), isActive: !!r.is_active, authRequired: !!r.auth_required, circuitBreaker: !!r.circuit_breaker };
}
function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initGatewayTables,
  listRoutes, getRoute, createRoute, updateRoute, deleteRoute,
  matchRoute, recordRequest, addTransform, applyTransforms,
  getCircuitState, recordSuccess, recordFailure,
  getLogs, getStats,
};
