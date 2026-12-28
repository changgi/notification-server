// src/widgetengine/widgetEngineService.js  (v32)
// 실시간 대시보드 위젯 엔진 — 설정 가능한 위젯, 데이터 바인딩, 자동 갱신
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 내장 위젯 타입 ────────────────────────────────────────────────
const WIDGET_TYPES = {
  kpi_card   : { label: 'KPI 카드',        params: ['metric','unit','goal','color','icon'] },
  bar_chart  : { label: '막대 차트',       params: ['metric','groupBy','limit','color'] },
  line_chart : { label: '선 차트',         params: ['metric','days','channel'] },
  donut_chart: { label: '도넛 차트',       params: ['metric','groupBy'] },
  table      : { label: '데이터 테이블',   params: ['query','columns','limit'] },
  funnel     : { label: '퍼널 차트',       params: ['stages'] },
  heatmap    : { label: '히트맵',          params: ['metric','xAxis','yAxis'] },
  text_stat  : { label: '텍스트 통계',     params: ['value','label','color'] },
};

// ── 내장 데이터 소스 ──────────────────────────────────────────────
// 날짜는 함수로 감싸지 않고 범위로 비교한다 — DATE(created_at)=… 는 색인을 못 타서 그 테넌트의 이력 전체를 읽는다.
const DATA_SOURCES = {
  sends_today: (db, tenantId) =>
    db.prepare("SELECT COUNT(*) AS value FROM send_logs WHERE tenant_id=? AND created_at >= DATE('now') AND created_at < DATE('now','+1 day')").get(tenantId)?.value || 0,

  sends_month: (db, tenantId) =>
    db.prepare("SELECT COUNT(*) AS value FROM send_logs WHERE tenant_id=? AND created_at >= DATE('now','start of month') AND created_at < DATE('now','start of month','+1 month')").get(tenantId)?.value || 0,

  success_rate: (db, tenantId) => {
    const r = db.prepare("SELECT ROUND(CAST(SUM(status='success') AS REAL)/MAX(COUNT(*),1)*100,2) AS value FROM send_logs WHERE tenant_id=? AND created_at >= DATE('now') AND created_at < DATE('now','+1 day')").get(tenantId);
    return r?.value || 0;
  },

  active_subs: (db, tenantId) =>
    db.prepare("SELECT COUNT(*) AS value FROM subscriptions WHERE tenant_id=? AND status='active'").get(tenantId)?.value || 0,

  unread_alerts: (db, tenantId) =>
    db.prepare("SELECT COUNT(*) AS value FROM collab_alerts WHERE tenant_id=? AND status='open'").get(tenantId)?.value || 0,

  queue_pending: (db, tenantId) =>
    db.prepare("SELECT COUNT(*) AS value FROM smart_retry_queue WHERE tenant_id=? AND status='pending'").get(tenantId)?.value || 0,

  daily_trend: (db, tenantId, params = {}) => {
    const days = Math.min(365, Math.max(1, parseInt(params.days) || 7));
    return db.prepare(`
      SELECT DATE(created_at) AS date, COUNT(*) AS value
      FROM send_logs WHERE tenant_id=? AND created_at > date('now', '-${days} days')
      GROUP BY DATE(created_at) ORDER BY date ASC
    `).all(tenantId);
  },

  channel_breakdown: (db, tenantId) =>
    db.prepare("SELECT type AS label, COUNT(*) AS value FROM send_logs WHERE tenant_id=? AND created_at >= DATE('now') AND created_at < DATE('now','+1 day') GROUP BY type").all(tenantId),

  top_templates: (db, tenantId) => {
    try {
      return db.prepare("SELECT t.name AS label, COUNT(*) AS value FROM send_logs sl JOIN templates t ON t.id=sl.template_id WHERE sl.tenant_id=? GROUP BY t.id ORDER BY value DESC LIMIT 5").all(tenantId);
    } catch { return []; }
  },

  sla_summary: (db, tenantId) =>
    db.prepare("SELECT channel AS label, COUNT(*) AS value FROM sla_incidents WHERE tenant_id=? AND status='open' GROUP BY channel").all(tenantId),

  mem_usage: () => {
    const m = process.memoryUsage();
    return +(m.heapUsed / m.heapTotal * 100).toFixed(1);
  },
};

const { runReadOnly, looksLikeQuery: isCustomSql } = require('../utils/readOnlySql');

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initWidgetTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS dashboard_widgets (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      widget_id    TEXT    UNIQUE NOT NULL,
      dashboard_id TEXT    NOT NULL DEFAULT 'main',
      name         TEXT    NOT NULL,
      widget_type  TEXT    NOT NULL,
      data_source  TEXT    NOT NULL,   -- DATA_SOURCES 키 or custom SQL
      params       TEXT,               -- JSON 추가 파라미터
      -- 레이아웃
      col          INTEGER DEFAULT 0,
      row          INTEGER DEFAULT 0,
      width        INTEGER DEFAULT 3,  -- 그리드 폭 (1-12)
      height       INTEGER DEFAULT 2,  -- 그리드 높이
      -- 스타일
      color        TEXT    DEFAULT '#6c63ff',
      icon         TEXT    DEFAULT '📊',
      -- 갱신
      refresh_sec  INTEGER DEFAULT 30, -- 0 = 수동
      is_active    INTEGER DEFAULT 1,
      sort_order   INTEGER DEFAULT 0,
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS widget_snapshots (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      widget_id  TEXT    NOT NULL,
      tenant_id  TEXT    NOT NULL DEFAULT 'default',
      value      TEXT,               -- JSON 데이터
      captured_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_dw_tenant  ON dashboard_widgets(tenant_id, dashboard_id);
    CREATE INDEX IF NOT EXISTS idx_ws_widget  ON widget_snapshots(widget_id, captured_at DESC);
  `);

  _seedDefaultWidgets(db);
  db.close();
  logger.info('[WidgetEngine] 테이블 초기화 완료');
}

// ── 위젯 CRUD ─────────────────────────────────────────────────────
function listWidgets(tenantId = 'default', dashboardId = 'main') {
  const db   = getDb();
  const rows = db.prepare('SELECT * FROM dashboard_widgets WHERE tenant_id=? AND dashboard_id=? AND is_active=1 ORDER BY row, col, sort_order').all(tenantId, dashboardId);
  db.close();
  return rows.map(_parseWidget);
}

function createWidget({ tenantId = 'default', dashboardId = 'main', name, widgetType, dataSource,
  params = {}, col = 0, row = 0, width = 3, height = 2,
  color = '#6c63ff', icon = '📊', refreshSec = 30, sortOrder = 0, allowCustomSql = false }) {
  const bad = (m, status = 400) => { const err = new Error(m); err.status = status; return err; };
  if (!name || !widgetType || !dataSource) throw bad('name, widgetType, dataSource 필수');
  if (typeof dataSource !== 'string') throw bad('dataSource 는 문자열이어야 합니다');
  if (!WIDGET_TYPES[widgetType]) throw bad(`widgetType 은 ${Object.keys(WIDGET_TYPES).join(', ')} 중 하나여야 합니다`);
  if (!DATA_SOURCES[dataSource]) {
    // 내장 지표가 아니면 임의 SQL 이다. SQL 은 테넌트 구분 없이 DB 전체를 읽을 수 있으므로
    // 운영자가 default 테넌트의 대시보드에만 둘 수 있다.
    if (!isCustomSql(dataSource)) throw bad(`알 수 없는 dataSource: ${dataSource} (내장: ${Object.keys(DATA_SOURCES).join(', ')})`);
    if (!allowCustomSql || tenantId !== 'default') throw bad('SQL 위젯은 운영자 키로 default 테넌트의 대시보드에만 만들 수 있습니다', 403);
  }
  const crypto   = require('crypto');
  const widgetId = 'wgt_' + crypto.randomBytes(4).toString('hex');
  const db       = getDb();
  db.prepare(`
    INSERT INTO dashboard_widgets(tenant_id,dashboard_id,widget_id,name,widget_type,data_source,params,col,row,width,height,color,icon,refresh_sec,sort_order)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(tenantId, dashboardId, widgetId, name, widgetType, dataSource, JSON.stringify(params),
         col, row, width, height, color, icon, refreshSec, sortOrder);
  const w = db.prepare('SELECT * FROM dashboard_widgets WHERE widget_id=?').get(widgetId);
  db.close();
  return _parseWidget(w);
}

function deleteWidget(widgetId) {
  const db = getDb();
  db.prepare('DELETE FROM dashboard_widgets WHERE widget_id=?').run(widgetId);
  db.close();
}

// ── 데이터 조회 ───────────────────────────────────────────────────
function fetchWidgetData(widgetId, tenantId = 'default') {
  const db     = getDb();
  const widget = db.prepare('SELECT * FROM dashboard_widgets WHERE widget_id=? AND tenant_id=?').get(widgetId, tenantId);
  if (!widget) { db.close(); return null; }

  const params = tryParse(widget.params, {});
  let data;

  try {
    const sourceFn = DATA_SOURCES[widget.data_source];
    if (sourceFn) {
      data = sourceFn(db, tenantId, params);
    } else if (isCustomSql(widget.data_source) && tenantId === 'default') {
      // 임의 SQL 은 운영자(default 테넌트)의 위젯에서만, 읽기 전용 연결로 실행한다.
      // 다른 테넌트에 남아 있는 SQL 위젯(이전 버전에서 만든 것)은 실행하지 않는다.
      data = runReadOnly(widget.data_source, [tenantId]);
    } else {
      data = null;
    }
  } catch (err) {
    data = { error: err.message };
  }

  // 스냅샷 저장 (갱신 주기 있을 때만)
  if (widget.refresh_sec > 0) {
    db.prepare('INSERT INTO widget_snapshots(widget_id,tenant_id,value) VALUES(?,?,?)').run(widgetId, tenantId, JSON.stringify(data));
  }

  db.close();
  return { widgetId, widgetType: widget.widget_type, name: widget.name, data, fetchedAt: new Date().toISOString() };
}

// 대시보드 전체 데이터 일괄 조회
function fetchDashboardData(tenantId = 'default', dashboardId = 'main') {
  const widgets = listWidgets(tenantId, dashboardId);
  const results = {};
  widgets.forEach(w => {
    results[w.widget_id] = fetchWidgetData(w.widget_id, tenantId);
  });
  return { dashboardId, widgets, data: results, fetchedAt: new Date().toISOString() };
}

function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare('SELECT COUNT(*) AS total_widgets, COUNT(DISTINCT dashboard_id) AS dashboards FROM dashboard_widgets WHERE tenant_id=?').get(tenantId);
  db.close();
  return { ...row, dataSourceCount: Object.keys(DATA_SOURCES).length, widgetTypes: Object.keys(WIDGET_TYPES) };
}

// ── 시드 ─────────────────────────────────────────────────────────
function _seedDefaultWidgets(db) {
  const count = db.prepare("SELECT COUNT(*) AS cnt FROM dashboard_widgets WHERE tenant_id='default'").get().cnt;
  if (count > 0) return;

  const ins = db.prepare(`INSERT OR IGNORE INTO dashboard_widgets(tenant_id,dashboard_id,widget_id,name,widget_type,data_source,params,col,row,width,height,color,icon,refresh_sec,sort_order)
    VALUES('default','main',?,?,?,?,?,?,?,?,?,?,?,30,?)`);

  const defaults = [
    ['wgt_001','오늘 발송','kpi_card','sends_today','{}',0,0,2,2,'#6c63ff','📤',0],
    ['wgt_002','이번달 발송','kpi_card','sends_month','{}',2,0,2,2,'#06b6d4','📅',1],
    ['wgt_003','성공률','kpi_card','success_rate','{}',4,0,2,2,'#10b981','✅',2],
    ['wgt_004','활성 구독자','kpi_card','active_subs','{}',6,0,2,2,'#6c63ff','👥',3],
    ['wgt_005','오픈 알림','kpi_card','unread_alerts','{}',8,0,2,2,'#ef4444','🚨',4],
    ['wgt_006','7일 발송 추이','line_chart','daily_trend','{"days":7}',0,2,6,3,'#6c63ff','📈',5],
    ['wgt_007','채널별 오늘','donut_chart','channel_breakdown','{}',6,2,3,3,'#06b6d4','📡',6],
    ['wgt_008','메모리 사용률','kpi_card','mem_usage','{}',9,2,3,2,'#f59e0b','🖥',7],
  ];

  defaults.forEach(([wid,name,wt,ds,p,col,row,w,h,color,icon,sort]) =>
    ins.run(wid,name,wt,ds,p,col,row,w,h,color,icon,sort)
  );
}

function _parseWidget(w) {
  if (!w) return null;
  return { ...w, params: tryParse(w.params, {}), is_active: !!w.is_active };
}
function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initWidgetTables, WIDGET_TYPES, DATA_SOURCES,
  listWidgets, createWidget, deleteWidget,
  fetchWidgetData, fetchDashboardData, getStats,
};
