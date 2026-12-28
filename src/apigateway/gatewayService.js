// src/apigateway/gatewayService.js  (v30)
// API 게이트웨이 — 단일 진입점, 라우팅, 인증, 변환, 서킷 브레이커
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const crypto   = require('crypto');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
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
  routeCache.clear();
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
  routeCache.clear();
  return _parseRoute(result);
}

function deleteRoute(routeId) {
  const db = getDb();
  db.prepare('DELETE FROM gateway_routes WHERE route_id=?').run(routeId);
  db.close();
  routeCache.clear();
}

// ── 요청 처리 ─────────────────────────────────────────────────────
/**
 * 게이트웨이를 통한 요청 라우팅
 */
function matchRoute(method, urlPath, tenantId = 'default') {
  for (const route of _activeRoutes(tenantId)) {
    const methodOk = route.match_method === 'ANY' || route.match_method === method.toUpperCase();
    // 경로 단위로 맞춘다: /api/sms 는 /api/sms/send 에는 맞고 /api/sms-preview 에는 맞지 않는다
    const pathOk   = urlPath === route.match_path || urlPath.startsWith(route.match_path.replace(/\/$/, '') + '/');
    if (methodOk && pathOk) return _parseRoute(route);
  }
  return null;
}

// 요청마다 DB 를 열지 않도록 활성 라우트 목록을 잠깐(5초) 기억한다. 라우트를 바꾸면 바로 비운다.
const routeCache = new Map(); // tenantId → { at, routes }
const ROUTE_CACHE_MS = 5000;
function _activeRoutes(tenantId) {
  const hit = routeCache.get(tenantId);
  if (hit && Date.now() - hit.at < ROUTE_CACHE_MS) return hit.routes;
  const db     = getDb();
  const routes = db.prepare('SELECT * FROM gateway_routes WHERE tenant_id=? AND is_active=1 ORDER BY LENGTH(match_path) DESC').all(tenantId);
  db.close();
  routeCache.set(tenantId, { at: Date.now(), routes });
  return routes;
}

/**
 * 요청이 끝날 때 라우트별 호출 수·오류 수·응답 시간과 요청 기록을 남기는 미들웨어.
 * (이전에는 기록 함수를 부르는 곳이 없어 /api/gateway 의 통계·로그가 항상 0 이었다)
 *
 *  - 인증된 요청만 기록한다. 인증 전에는 어느 테넌트의 요청인지 믿을 수 없다.
 *  - 테넌트가 직접 만든 라우트를 먼저 보고, 없으면 기본(운영자) 라우트에 집계한다.
 *  - API 키는 원문이 아니라 키의 이름만 남긴다.
 *  - GATEWAY_METRICS=false 로 끌 수 있다.
 */
function metricsMiddleware() {
  return (req, res, next) => {
    if (process.env.GATEWAY_METRICS === 'false') return next();
    const startedAt = Date.now();
    const urlPath   = (req.originalUrl || req.url || '').split('?')[0];
    res.on('finish', () => {
      try {
        if (!req.apiKey) return;
        const tenantId = req.tenantId || 'default';
        const route = matchRoute(req.method, urlPath, tenantId) || (tenantId !== 'default' ? matchRoute(req.method, urlPath, 'default') : null);
        if (!route) return;
        recordRequest(route.route_id, tenantId, {
          method: req.method, path: urlPath, statusCode: res.statusCode, respMs: Date.now() - startedAt,
          apiKey: req.apiKey.name || null, ip: req.ip,
        });
        if (res.statusCode >= 500) recordFailure(route.route_id); else recordSuccess(route.route_id);
      } catch (err) {
        logger.warn('[Gateway] 요청 기록 실패', { error: err.message });
      }
    });
    next();
  };
}

/** 보존 기간(GATEWAY_LOG_RETENTION_DAYS, 기본 30일)을 넘긴 요청 기록을 지운다. */
function purgeOldLogs() {
  const days = Math.max(1, parseInt(process.env.GATEWAY_LOG_RETENTION_DAYS, 10) || 30);
  const db   = getDb();
  const n    = db.prepare(`DELETE FROM gateway_logs WHERE created_at < datetime('now', '-${days} days')`).run().changes;
  db.close();
  return n;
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
          error_count=error_count+${Number(statusCode) >= 400 ? 1 : 0},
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
  // 라우트 합계와 요청 기록 합계를 따로 구한다.
  // (둘을 조인해서 합치면 요청 기록 건수만큼 호출 수가 곱해져 부풀려진다)
  const routes = db.prepare(`
    SELECT COUNT(*) AS total_routes, COALESCE(SUM(is_active),0) AS active_routes,
      COALESCE(SUM(hit_count),0) AS total_hits, COALESCE(SUM(error_count),0) AS total_errors
    FROM gateway_routes WHERE tenant_id=?
  `).get(tenantId);
  const logs = db.prepare('SELECT COUNT(*) AS log_count, AVG(resp_ms) AS avg_resp_ms FROM gateway_logs WHERE tenant_id=?').get(tenantId);
  db.close();
  return { ...routes, log_count: logs.log_count, circuitBreakers: circuitState.size, avg_resp_ms: logs.avg_resp_ms ? +logs.avg_resp_ms.toFixed(1) : 0 };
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
  matchRoute, recordRequest, metricsMiddleware, purgeOldLogs, addTransform, applyTransforms,
  getCircuitState, recordSuccess, recordFailure,
  getLogs, getStats,
};
