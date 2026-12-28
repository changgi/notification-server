// src/custommetrics/customMetricsService.js  (v25)
// 커스텀 메트릭 — 사용자 정의 KPI 위젯, 공식 기반 집계, 대시보드 레이아웃 저장
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const { runReadOnly, looksLikeQuery } = require('../utils/readOnlySql');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initCustomMetricsTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS custom_metrics (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      name         TEXT    NOT NULL,
      description  TEXT,
      metric_type  TEXT    NOT NULL DEFAULT 'count',
                                      -- count|sum|avg|rate|custom_sql
      query_sql    TEXT,              -- custom_sql: 직접 SQL (SELECT 단일값 반환)
      params       TEXT,              -- JSON 파라미터 { channel?, from?, to? }
      unit         TEXT    DEFAULT '건',
      format       TEXT    DEFAULT 'number',  -- number|percent|currency|duration
      color        TEXT    DEFAULT '#6c63ff',
      icon         TEXT    DEFAULT '📊',
      goal         REAL,              -- 목표값
      goal_direction TEXT DEFAULT 'higher', -- higher|lower
      is_active    INTEGER DEFAULT 1,
      sort_order   INTEGER DEFAULT 0,
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS metric_snapshots (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      metric_id  INTEGER NOT NULL REFERENCES custom_metrics(id) ON DELETE CASCADE,
      tenant_id  TEXT    NOT NULL DEFAULT 'default',
      value      REAL,
      period_key TEXT    NOT NULL,    -- YYYY-MM-DD
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(metric_id, period_key)
    );

    CREATE TABLE IF NOT EXISTS dashboard_layouts (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id  TEXT    NOT NULL DEFAULT 'default',
      name       TEXT    NOT NULL DEFAULT 'default',
      layout     TEXT    NOT NULL DEFAULT '[]',   -- JSON [{metricId, x, y, w, h}]
      is_default INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(tenant_id, name)
    );

    CREATE INDEX IF NOT EXISTS idx_cm_tenant ON custom_metrics(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_ms_metric ON metric_snapshots(metric_id);
  `);
  db.close();
  logger.info('[CustomMetrics] 테이블 초기화 완료');
}

// ── 내장 메트릭 공식 ──────────────────────────────────────────────
// 날짜는 함수로 감싸지 않고 범위로 비교한다 — DATE(created_at)=… 는 색인을 못 타서 그 테넌트의 이력 전체를 읽는다.
const BUILTIN_QUERIES = {
  // 발송 관련
  total_sent_today: `SELECT COUNT(*) FROM send_logs WHERE tenant_id='{tenantId}' AND created_at >= DATE('now') AND created_at < DATE('now','+1 day')`,
  total_sent_month: `SELECT COUNT(*) FROM send_logs WHERE tenant_id='{tenantId}' AND created_at >= DATE('now','start of month') AND created_at < DATE('now','start of month','+1 month')`,
  success_rate_today: `SELECT ROUND(CAST(SUM(status='success') AS REAL)/MAX(COUNT(*),1)*100,2) FROM send_logs WHERE tenant_id='{tenantId}' AND created_at >= DATE('now') AND created_at < DATE('now','+1 day')`,
  open_rate_today: `SELECT ROUND(CAST(COUNT(*) AS REAL)/(SELECT MAX(COUNT(*),1) FROM send_logs WHERE tenant_id='{tenantId}' AND status='success' AND created_at >= DATE('now') AND created_at < DATE('now','+1 day'))*100,2) FROM analytics_events WHERE tenant_id='{tenantId}' AND event_type='open' AND day_bucket=DATE('now')`,
  active_subscriptions: `SELECT COUNT(*) FROM subscriptions WHERE tenant_id='{tenantId}' AND status='active'`,
  unread_notifications: `SELECT COUNT(*) FROM nc_notifications WHERE tenant_id='{tenantId}' AND is_read=0 AND is_archived=0`,
  open_incidents: `SELECT COUNT(*) FROM sla_incidents WHERE tenant_id='{tenantId}' AND status='open'`,
  pending_gdpr: `SELECT COUNT(*) FROM gdpr_requests WHERE tenant_id='{tenantId}' AND status='pending'`,
};

// ── 메트릭 CRUD ───────────────────────────────────────────────────
function listMetrics(tenantId = 'default') {
  const db   = getDb();
  const rows = db.prepare('SELECT * FROM custom_metrics WHERE tenant_id=? AND is_active=1 ORDER BY sort_order, created_at').all(tenantId);
  db.close();
  return rows.map(r => ({ ...r, params: tryParse(r.params, {}) }));
}

function getMetric(id) {
  const db = getDb();
  const m  = db.prepare('SELECT * FROM custom_metrics WHERE id=?').get(id);
  db.close();
  return m ? { ...m, params: tryParse(m.params, {}) } : null;
}

function createMetric({ tenantId = 'default', name, description, metricType = 'count',
  querySql, params = {}, unit = '건', format = 'number', color = '#6c63ff', icon = '📊',
  goal, goalDirection = 'higher', sortOrder = 0, allowCustomSql = false }) {
  if (!name) throw new Error('name 필수');
  assertSqlAllowed(querySql, tenantId, allowCustomSql);
  if (!querySql && !BUILTIN_QUERIES[metricType]) { const err = new Error(`알 수 없는 metricType: ${metricType} (내장 공식: GET /api/custom-metrics/builtins)`); err.status = 400; throw err; }
  const db = getDb();
  const id = db.prepare(`
    INSERT INTO custom_metrics(tenant_id,name,description,metric_type,query_sql,params,unit,format,color,icon,goal,goal_direction,sort_order)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(tenantId, name, description || null, metricType,
         querySql || null, JSON.stringify(params),
         unit, format, color, icon,
         goal ?? null, goalDirection, sortOrder).lastInsertRowid;
  const m = db.prepare('SELECT * FROM custom_metrics WHERE id=?').get(id);
  db.close();
  return { ...m, params: tryParse(m.params, {}) };
}

function updateMetric(id, updates, { allowCustomSql = false } = {}) {
  const db = getDb();
  const m  = db.prepare('SELECT * FROM custom_metrics WHERE id=?').get(id);
  if (!m) { db.close(); return null; }
  const newSql = updates.querySql !== undefined ? updates.querySql : updates.query_sql;
  try { assertSqlAllowed(newSql, m.tenant_id, allowCustomSql); } catch (err) { db.close(); throw err; }
  const fields = ['name','description','metric_type','query_sql','params','unit','format',
    'color','icon','goal','goal_direction','is_active','sort_order'];
  const sets = []; const vals = [];
  fields.forEach(f => {
    const jk = f.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
    const v  = updates[jk] !== undefined ? updates[jk] : updates[f];
    if (v !== undefined) { sets.push(`${f}=?`); vals.push(typeof v === 'object' ? JSON.stringify(v) : v); }
  });
  if (sets.length) db.prepare(`UPDATE custom_metrics SET ${sets.join(',')} WHERE id=?`).run(...vals, id);
  const result = db.prepare('SELECT * FROM custom_metrics WHERE id=?').get(id);
  db.close();
  return { ...result, params: tryParse(result.params, {}) };
}

function deleteMetric(id) {
  const db = getDb();
  db.prepare('DELETE FROM custom_metrics WHERE id=?').run(id);
  db.close();
}

/** 직접 적은 SQL 을 넣으려는 요청이면 권한과 형태를 확인한다 */
function assertSqlAllowed(sql, tenantId, allowCustomSql) {
  if (sql === undefined || sql === null || sql === '') return;
  const fail = (m, status) => { const err = new Error(m); err.status = status; return err; };
  if (typeof sql !== 'string' || !looksLikeQuery(sql)) throw fail('querySql 은 SELECT 문이어야 합니다', 400);
  if (!allowCustomSql || tenantId !== 'default') throw fail('SQL 지표는 운영자 키로 default 테넌트에만 만들 수 있습니다', 403);
}

// ── 메트릭 값 계산 ────────────────────────────────────────────────
function evaluateMetric(metric, tenantId = 'default') {
  const db = getDb();
  try {
    // 직접 적은 SQL 은 운영자(default 테넌트)의 지표에서만 실행한다.
    // 다른 테넌트에 남아 있는 SQL 지표(이전 버전에서 만든 것)는 실행하지 않는다.
    if (metric.query_sql && tenantId !== 'default') throw new Error('SQL 지표는 운영자(default 테넌트)만 쓸 수 있습니다');
    let sql = metric.query_sql || BUILTIN_QUERIES[metric.metric_type] || '';
    if (!sql) throw new Error(`알 수 없는 지표 유형: ${metric.metric_type}`);
    // 파라미터 치환
    sql = sql.replace(/\{tenantId\}/g, tenantId.replace(/'/g, "''"));
    const params = tryParse(metric.params, {}) || {};
    if (params.channel) sql = sql.replace(/\{channel\}/g, String(params.channel).replace(/'/g, "''"));

    const result = runReadOnly(sql, [], 1)[0];   // 읽기 전용 연결, 조회 한 문장만
    const value  = result ? Object.values(result)[0] : null;
    db.close();
    return { metricId: metric.id, value: value ?? 0, evaluatedAt: new Date().toISOString() };
  } catch (err) {
    db.close();
    logger.warn('[CustomMetrics] 평가 실패', { metricId: metric.id, error: err.message });
    return { metricId: metric.id, value: null, error: err.message };
  }
}

// 모든 활성 메트릭 일괄 평가
function evaluateAll(tenantId = 'default') {
  const metrics = listMetrics(tenantId);
  return metrics.map(m => ({
    ...m,
    ...evaluateMetric(m, tenantId),
    goalMet: m.goal != null ? (
      m.goal_direction === 'higher'
        ? evaluateMetric(m, tenantId).value >= m.goal
        : evaluateMetric(m, tenantId).value <= m.goal
    ) : null,
  }));
}

// 일별 스냅샷 저장 (cron에서 호출)
function takeSnapshot(tenantId = 'default') {
  const metrics = listMetrics(tenantId);
  const today   = new Date().toISOString().slice(0, 10);
  const db      = getDb();
  let saved = 0;
  metrics.forEach(m => {
    const result = evaluateMetric(m, tenantId);
    if (result.value != null) {
      db.prepare(`
        INSERT INTO metric_snapshots(metric_id,tenant_id,value,period_key)
        VALUES(?,?,?,?)
        ON CONFLICT(metric_id,period_key) DO UPDATE SET value=excluded.value
      `).run(m.id, tenantId, result.value, today);
      saved++;
    }
  });
  db.close();
  return saved;
}

function getHistory(metricId, { last = 30 } = {}) {
  const db   = getDb();
  const rows = db.prepare(`
    SELECT period_key AS date, value FROM metric_snapshots
    WHERE metric_id=? ORDER BY period_key DESC LIMIT ?
  `).all(metricId, last);
  db.close();
  return rows.reverse();
}

// ── 내장 메트릭 시드 ─────────────────────────────────────────────
function seedBuiltinMetrics(tenantId = 'default') {
  const defaults = [
    { name: '오늘 발송',     metricType: 'total_sent_today',     unit: '건', color: '#6c63ff', icon: '📤', sortOrder: 0 },
    { name: '이번달 발송',   metricType: 'total_sent_month',     unit: '건', color: '#06b6d4', icon: '📅', sortOrder: 1 },
    { name: '오늘 성공률',   metricType: 'success_rate_today',   unit: '%',  color: '#10b981', icon: '✅', sortOrder: 2, format: 'percent', goal: 98, goalDirection: 'higher' },
    { name: '오늘 오픈율',   metricType: 'open_rate_today',      unit: '%',  color: '#f59e0b', icon: '📬', sortOrder: 3, format: 'percent', goal: 20, goalDirection: 'higher' },
    { name: '활성 구독자',   metricType: 'active_subscriptions', unit: '명', color: '#6c63ff', icon: '👥', sortOrder: 4 },
    { name: '미읽은 알림',   metricType: 'unread_notifications', unit: '건', color: '#f59e0b', icon: '🔔', sortOrder: 5 },
    { name: '오픈 인시던트', metricType: 'open_incidents',       unit: '건', color: '#ef4444', icon: '🚨', sortOrder: 6, goal: 0, goalDirection: 'lower' },
    { name: 'GDPR 대기',    metricType: 'pending_gdpr',         unit: '건', color: '#9ca3af', icon: '🔒', sortOrder: 7, goal: 0, goalDirection: 'lower' },
  ];

  const db = getDb();
  let inserted = 0;
  defaults.forEach(d => {
    const exists = db.prepare('SELECT id FROM custom_metrics WHERE tenant_id=? AND name=?').get(tenantId, d.name);
    if (!exists) {
      createMetric({ tenantId, ...d });
      inserted++;
    }
  });
  db.close();
  return inserted;
}

// ── 레이아웃 관리 ─────────────────────────────────────────────────
function getLayout(tenantId = 'default', name = 'default') {
  const db = getDb();
  const l  = db.prepare('SELECT * FROM dashboard_layouts WHERE tenant_id=? AND name=?').get(tenantId, name);
  db.close();
  return l ? { ...l, layout: tryParse(l.layout, []) } : { name, layout: [] };
}

function saveLayout(tenantId = 'default', name = 'default', layout = []) {
  const db = getDb();
  db.prepare(`
    INSERT INTO dashboard_layouts(tenant_id,name,layout) VALUES(?,?,?)
    ON CONFLICT(tenant_id,name) DO UPDATE SET layout=excluded.layout
  `).run(tenantId, name, JSON.stringify(layout));
  db.close();
}

function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initCustomMetricsTables,
  listMetrics, getMetric, createMetric, updateMetric, deleteMetric,
  evaluateMetric, evaluateAll, takeSnapshot, getHistory,
  seedBuiltinMetrics, getLayout, saveLayout,
  BUILTIN_QUERIES,
};
