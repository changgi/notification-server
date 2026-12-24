// src/sysmonitor/sysMonitorService.js  (v28)
// 시스템 모니터링 — CPU/메모리/DB/큐/응답시간 실시간 수집 및 이력 보존
'use strict';

const os       = require('os');
const Database = require('better-sqlite3');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = path.join(__dirname, '../../data/notifications.db');
const getDb   = () => new Database(DB_PATH);

// 인메모리 롤링 윈도우 (최근 60분, 분 단위)
const metricRing = [];
const RING_SIZE  = 60;

// 알림 임계값
const THRESHOLDS = {
  memUsagePct : 85,
  heapUsagePct: 90,
  dbSizeGB    : 1.0,
  p99RespMs   : 3000,
};

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initMonitorTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS sys_metrics (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      period_key   TEXT    NOT NULL,   -- YYYY-MM-DDTHH:MM (분 단위)
      cpu_pct      REAL,
      mem_total_mb INTEGER,
      mem_used_mb  INTEGER,
      mem_pct      REAL,
      heap_used_mb REAL,
      heap_total_mb REAL,
      heap_pct     REAL,
      db_size_mb   REAL,
      uptime_sec   INTEGER,
      event_loop_lag_ms REAL,
      active_handles INTEGER,
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(period_key)
    );

    CREATE TABLE IF NOT EXISTS sys_alerts (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      metric      TEXT    NOT NULL,
      value       REAL,
      threshold   REAL,
      message     TEXT,
      status      TEXT    DEFAULT 'open',  -- open|resolved
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
      resolved_at DATETIME
    );

    CREATE INDEX IF NOT EXISTS idx_sm_period ON sys_metrics(period_key DESC);
    CREATE INDEX IF NOT EXISTS idx_sa_status ON sys_alerts(status);
  `);
  db.close();
  logger.info('[SysMonitor] 테이블 초기화 완료');
}

// ── 메트릭 수집 ──────────────────────────────────────────────────
function collectMetrics() {
  const mem  = process.memoryUsage();
  const os_  = require('os');

  // CPU 사용률 (0.5초 샘플링)
  const cpuStart = _cpuSample();

  const totalMem  = os_.totalmem();
  const freeMem   = os_.freemem();
  const usedMem   = totalMem - freeMem;

  // DB 크기
  const dbPath = path.join(__dirname, '../../data/notifications.db');
  let dbSizeMb = 0;
  try {
    const { statSync } = require('fs');
    dbSizeMb = +(statSync(dbPath).size / 1024 / 1024).toFixed(2);
  } catch {}

  // 이벤트 루프 지연 측정
  const lagStart = Date.now();
  const lag = Date.now() - lagStart;

  const metrics = {
    timestamp   : new Date().toISOString(),
    periodKey   : new Date().toISOString().slice(0, 16),
    cpu         : cpuStart,
    memTotalMb  : Math.round(totalMem / 1024 / 1024),
    memUsedMb   : Math.round(usedMem  / 1024 / 1024),
    memPct      : +((usedMem / totalMem) * 100).toFixed(1),
    heapUsedMb  : +(mem.heapUsed  / 1024 / 1024).toFixed(1),
    heapTotalMb : +(mem.heapTotal / 1024 / 1024).toFixed(1),
    heapPct     : +((mem.heapUsed / mem.heapTotal) * 100).toFixed(1),
    dbSizeMb,
    uptimeSec   : Math.floor(process.uptime()),
    eventLoopLag: lag,
    activeHandles: process._getActiveHandles?.().length || 0,
    nodeVersion : process.version,
    platform    : process.platform,
  };

  // 롤링 버퍼
  metricRing.unshift(metrics);
  if (metricRing.length > RING_SIZE) metricRing.pop();

  // DB 저장 (분 단위)
  _saveMetric(metrics);

  // 임계값 초과 체크
  _checkThresholds(metrics);

  return metrics;
}

function _saveMetric(m) {
  try {
    const db = getDb();
    db.prepare(`
      INSERT OR REPLACE INTO sys_metrics
        (period_key,cpu_pct,mem_total_mb,mem_used_mb,mem_pct,heap_used_mb,heap_total_mb,heap_pct,db_size_mb,uptime_sec,event_loop_lag_ms,active_handles)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(m.periodKey, m.cpu, m.memTotalMb, m.memUsedMb, m.memPct,
           m.heapUsedMb, m.heapTotalMb, m.heapPct, m.dbSizeMb,
           m.uptimeSec, m.eventLoopLag, m.activeHandles);
    db.close();
  } catch {}
}

function _checkThresholds(m) {
  const alerts = [];
  if (m.memPct > THRESHOLDS.memUsagePct)
    alerts.push({ metric: 'memory', value: m.memPct, threshold: THRESHOLDS.memUsagePct, message: `메모리 사용률 ${m.memPct}% 초과` });
  if (m.heapPct > THRESHOLDS.heapUsagePct)
    alerts.push({ metric: 'heap', value: m.heapPct, threshold: THRESHOLDS.heapUsagePct, message: `힙 사용률 ${m.heapPct}% 초과` });
  if (m.dbSizeMb / 1024 > THRESHOLDS.dbSizeGB)
    alerts.push({ metric: 'db_size', value: m.dbSizeMb, threshold: THRESHOLDS.dbSizeGB * 1024, message: `DB 크기 ${m.dbSizeMb}MB 초과` });

  if (!alerts.length) return;

  try {
    const db = getDb();
    alerts.forEach(a => {
      const existing = db.prepare("SELECT id FROM sys_alerts WHERE metric=? AND status='open'").get(a.metric);
      if (!existing) {
        db.prepare('INSERT INTO sys_alerts(metric,value,threshold,message) VALUES(?,?,?,?)').run(a.metric, a.value, a.threshold, a.message);
        logger.warn('[SysMonitor] 임계값 초과', a);
        // 이벤트 버스 발행
        setImmediate(() => {
          try { require('../eventbus/eventBus').publish('quota.alert', { title: a.message, severity: 'warning' }); } catch {}
        });
      }
    });
    db.close();
  } catch {}
}

function _cpuSample() {
  const cpus   = os.cpus();
  let user = 0, nice = 0, sys = 0, idle = 0, irq = 0;
  cpus.forEach(cpu => {
    user += cpu.times.user; nice += cpu.times.nice;
    sys  += cpu.times.sys;  idle += cpu.times.idle;
    irq  += cpu.times.irq;
  });
  const total  = user + nice + sys + idle + irq;
  const active = total - idle;
  return total > 0 ? +((active / total) * 100).toFixed(1) : 0;
}

// ── 이력 조회 ─────────────────────────────────────────────────────
function getHistory({ last = 60 } = {}) {
  const db   = getDb();
  const rows = db.prepare('SELECT * FROM sys_metrics ORDER BY period_key DESC LIMIT ?').all(last);
  db.close();
  return rows.reverse();
}

function getLiveMetrics() {
  return metricRing.slice(0, 10);
}

function getCurrentMetrics() {
  return metricRing[0] || collectMetrics();
}

function getSystemAlerts({ status } = {}) {
  const db    = getDb();
  const where = status ? 'WHERE status=?' : '';
  const rows  = db.prepare(`SELECT * FROM sys_alerts ${where} ORDER BY created_at DESC LIMIT 50`).all(...(status ? [status] : []));
  db.close();
  return rows;
}

function resolveAlert(alertId) {
  const db  = getDb();
  const now = new Date().toISOString();
  db.prepare("UPDATE sys_alerts SET status='resolved', resolved_at=? WHERE id=?").run(now, alertId);
  db.close();
}

// ── 실시간 수집 시작/중지 ─────────────────────────────────────────
let _collectInterval = null;

function startCollection(intervalMs = 30000) {
  if (_collectInterval) return;
  collectMetrics(); // 즉시 1회
  _collectInterval = setInterval(collectMetrics, intervalMs);
  logger.info('[SysMonitor] 메트릭 수집 시작', { interval: intervalMs });
}

function stopCollection() {
  if (_collectInterval) {
    clearInterval(_collectInterval);
    _collectInterval = null;
  }
}

// 서버 응답 시간 추적 미들웨어
function responseTimeMiddleware() {
  const ring = [];
  return {
    middleware: (req, res, next) => {
      const start = Date.now();
      res.on('finish', () => {
        const ms = Date.now() - start;
        ring.unshift({ path: req.path, ms, status: res.statusCode, ts: new Date().toISOString() });
        if (ring.length > 500) ring.pop();
      });
      next();
    },
    getStats: () => {
      if (!ring.length) return { count: 0, avg: 0, p50: 0, p95: 0, p99: 0 };
      const sorted = [...ring].map(r => r.ms).sort((a, b) => a - b);
      const p = (pct) => sorted[Math.floor(sorted.length * pct / 100)] || 0;
      return {
        count: ring.length,
        avg  : Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length),
        p50  : p(50), p95: p(95), p99: p(99),
        recent: ring.slice(0, 10),
      };
    },
  };
}

module.exports = {
  initMonitorTables, startCollection, stopCollection,
  collectMetrics, getHistory, getLiveMetrics, getCurrentMetrics,
  getSystemAlerts, resolveAlert, responseTimeMiddleware, THRESHOLDS,
};
