// src/advexport/advExportService.js  (v28)
// 고급 데이터 내보내기 — 스케줄 리포트, 다중 포맷, 필터링, 이메일 전송
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const fs       = require('fs');
const logger   = require('../utils/logger');

const DB_PATH    = require('../db/dbPath');
// 내보낸 파일은 DB 와 같은 데이터 디렉터리 아래에 둔다 (EXPORT_DIR 로 바꿀 수 있다).
// 컨테이너에서는 데이터 디렉터리만 볼륨이라, 그 밖(/app/exports)에 쓰면 권한 오류가 나거나 재시작 때 사라진다.
// 이전 버전이 쓰던 <프로젝트>/exports 가 이미 있으면 그대로 쓴다.
const LEGACY_EXPORT_DIR = path.join(__dirname, '../../exports');
const EXPORT_DIR = process.env.EXPORT_DIR
  ? path.resolve(process.env.EXPORT_DIR)
  : (fs.existsSync(LEGACY_EXPORT_DIR) ? LEGACY_EXPORT_DIR : path.join(path.dirname(DB_PATH), 'exports'));
const getDb      = () => new Database(DB_PATH);

// 내보내기 디렉토리 생성
if (!fs.existsSync(EXPORT_DIR)) fs.mkdirSync(EXPORT_DIR, { recursive: true });

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initAdvExportTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS export_jobs (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id     TEXT    NOT NULL DEFAULT 'default',
      job_id        TEXT    UNIQUE NOT NULL,
      name          TEXT    NOT NULL,
      report_type   TEXT    NOT NULL,   -- logs|analytics|subscriptions|segments|audit|custom
      format        TEXT    NOT NULL DEFAULT 'csv',  -- csv|json|xlsx|html
      filters       TEXT,              -- JSON 필터 조건
      columns       TEXT,              -- JSON 포함할 컬럼 목록
      date_range    TEXT,              -- JSON {from, to}
      status        TEXT    DEFAULT 'pending',  -- pending|running|done|failed
      file_path     TEXT,              -- 생성된 파일 경로
      file_size     INTEGER,
      row_count     INTEGER DEFAULT 0,
      error         TEXT,
      notify_email  TEXT,              -- 완료 시 이메일 발송
      created_at    DATETIME DEFAULT CURRENT_TIMESTAMP,
      completed_at  DATETIME
    );

    CREATE TABLE IF NOT EXISTS export_schedules (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id   TEXT    NOT NULL DEFAULT 'default',
      name        TEXT    NOT NULL,
      report_type TEXT    NOT NULL,
      format      TEXT    DEFAULT 'csv',
      frequency   TEXT    DEFAULT 'daily',  -- daily|weekly|monthly
      send_hour   INTEGER DEFAULT 8,
      filters     TEXT,
      columns     TEXT,
      notify_email TEXT,
      is_active   INTEGER DEFAULT 1,
      last_run_at DATETIME,
      next_run_at DATETIME,
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_ej_tenant ON export_jobs(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_ej_status ON export_jobs(status);
  `);
  db.close();
  logger.info('[AdvExport] 테이블 초기화 완료');
}

// ── 보고서 타입 별 쿼리 ───────────────────────────────────────────
const REPORT_QUERIES = {
  logs: {
    label  : '발송 이력',
    query  : (tenantId, filters) => {
      const { from, to, channel, status } = filters || {};
      const conds  = ['tenant_id=?'];
      const params = [tenantId];
      if (channel) { conds.push('type=?'); params.push(channel.toUpperCase()); }
      if (status)  { conds.push('status=?');  params.push(status); }
      if (from)    { conds.push('created_at >= ?'); params.push(from); }
      if (to)      { conds.push('created_at <= ?'); params.push(to); }
      return { sql: `SELECT id, type AS channel, recipient, subject, status, provider, created_at FROM send_logs WHERE ${conds.join(' AND ')} ORDER BY created_at DESC LIMIT 100000`, params };
    },
  },
  analytics: {
    label  : '분석 통계',
    query  : (tenantId, filters) => {
      const { from, to } = filters || {};
      const conds  = ['tenant_id=?'];
      const params = [tenantId];
      if (from) { conds.push('day_bucket >= ?'); params.push(from.slice(0,10)); }
      if (to)   { conds.push('day_bucket <= ?'); params.push(to.slice(0,10)); }
      return { sql: `SELECT day_bucket, channel, event_type, COUNT(*) AS count FROM analytics_events WHERE ${conds.join(' AND ')} GROUP BY day_bucket, channel, event_type ORDER BY day_bucket DESC LIMIT 100000`, params };
    },
  },
  subscriptions: {
    label: '구독 현황',
    query: (tenantId) => ({
      sql   : 'SELECT address, channel, category, status, opt_in_at, opt_out_at FROM subscriptions WHERE tenant_id=? ORDER BY opt_in_at DESC LIMIT 100000',
      params: [tenantId],
    }),
  },
  contacts: {
    label: '연락처',
    query: (tenantId) => ({
      sql   : 'SELECT address, channel, name, created_at FROM contacts WHERE tenant_id=? ORDER BY created_at DESC LIMIT 100000',
      params: [tenantId],
    }),
  },
  audit: {
    label: '감사 로그',
    query: (tenantId, filters) => {
      const { from, to } = filters || {};
      const conds  = ['tenant_id=?'];
      const params = [tenantId];
      if (from) { conds.push('created_at >= ?'); params.push(from); }
      if (to)   { conds.push('created_at <= ?'); params.push(to); }
      return { sql: `SELECT created_at, action, resource, actor, status_code, ip FROM audit_logs WHERE ${conds.join(' AND ')} ORDER BY created_at DESC LIMIT 100000`, params };
    },
  },
  sla_report: {
    label: 'SLA 리포트',
    query: (tenantId) => ({
      sql   : 'SELECT * FROM sla_incidents WHERE tenant_id=? ORDER BY opened_at DESC LIMIT 10000',
      params: [tenantId],
    }),
  },
};

// ── 내보내기 작업 생성 및 실행 ────────────────────────────────────
async function createAndRun({ tenantId = 'default', name, reportType, format = 'csv',
  filters = {}, columns, dateRange, notifyEmail }) {
  if (!name)       throw new Error('name 필수');
  if (!reportType) throw new Error('reportType 필수');
  if (!REPORT_QUERIES[reportType]) throw new Error(`지원하지 않는 보고서 유형: ${reportType}`);

  const crypto  = require('crypto');
  const jobId   = 'exp_' + crypto.randomBytes(6).toString('hex');

  const db = getDb();
  db.prepare(`
    INSERT INTO export_jobs(tenant_id,job_id,name,report_type,format,filters,columns,date_range,notify_email,status)
    VALUES(?,?,?,?,?,?,?,?,?,'running')
  `).run(tenantId, jobId, name, reportType, format,
         JSON.stringify(filters), columns ? JSON.stringify(columns) : null,
         dateRange ? JSON.stringify(dateRange) : null, notifyEmail || null);
  db.close();

  // 비동기 실행
  setImmediate(async () => {
    try {
      const result = await _runExport(jobId, tenantId, reportType, format, filters, columns);
      const db2 = getDb();
      db2.prepare(`UPDATE export_jobs SET status='done', file_path=?, file_size=?, row_count=?, completed_at=CURRENT_TIMESTAMP WHERE job_id=?`)
        .run(result.filePath, result.fileSize, result.rowCount, jobId);
      db2.close();
      logger.info('[AdvExport] 완료', { jobId, rowCount: result.rowCount, format });

      // 완료 알림
      if (notifyEmail) {
        try {
          const emailSvc = require('../services/emailService');
          await emailSvc.sendEmail({
            system: true,   // 내보내기 결과를 요청한 운영자에게 전달
            to: notifyEmail, subject: `[리포트 완료] ${name}`,
            html: `<p>${name} 내보내기가 완료되었습니다.</p><p>파일: ${path.basename(result.filePath)}<br>행 수: ${result.rowCount.toLocaleString()}<br>크기: ${(result.fileSize/1024).toFixed(1)}KB</p>`,
          });
        } catch {}
      }
    } catch (err) {
      const db2 = getDb();
      db2.prepare("UPDATE export_jobs SET status='failed', error=? WHERE job_id=?").run(err.message, jobId);
      db2.close();
      logger.error('[AdvExport] 실패', { jobId, error: err.message });
    }
  });

  return { jobId, status: 'running' };
}

async function _runExport(jobId, tenantId, reportType, format, filters, columns) {
  const db       = getDb();
  const queryDef = REPORT_QUERIES[reportType];
  const { sql, params } = queryDef.query(tenantId, filters);
  const rows     = db.prepare(sql).all(...params);
  db.close();

  if (!rows.length) return { filePath: null, fileSize: 0, rowCount: 0 };

  // 컬럼 필터
  const cols    = columns ? (Array.isArray(columns) ? columns : JSON.parse(columns)) : null;
  const data    = cols ? rows.map(r => { const o = {}; cols.forEach(c => { o[c] = r[c]; }); return o; }) : rows;

  const fileName = `${jobId}_${reportType}.${format}`;
  const filePath = path.join(EXPORT_DIR, fileName);

  if (format === 'csv') {
    const keys = Object.keys(data[0] || {});
    const lines = [keys.join(','),
      ...data.map(r => keys.map(k => `"${String(r[k] ?? '').replace(/"/g,'""')}"`).join(','))];
    fs.writeFileSync(filePath, '\uFEFF' + lines.join('\n'), 'utf8');  // BOM for Excel
  } else if (format === 'json') {
    fs.writeFileSync(filePath, JSON.stringify({ report: reportType, total: data.length, data }, null, 2), 'utf8');
  } else if (format === 'html') {
    const keys  = Object.keys(data[0] || {});
    const thead = `<tr>${keys.map(k=>`<th>${k}</th>`).join('')}</tr>`;
    const tbody = data.slice(0, 10000).map(r => `<tr>${keys.map(k=>`<td>${r[k]??''}</td>`).join('')}</tr>`).join('');
    const html  = `<!DOCTYPE html><html lang="ko"><head><meta charset="UTF-8"><title>${reportType} Report</title>
<style>body{font-family:sans-serif;padding:20px}table{border-collapse:collapse;width:100%}
th,td{border:1px solid #ddd;padding:6px 8px;font-size:12px}th{background:#f3f4f6}</style></head>
<body><h2>${reportType} 리포트</h2><p>총 ${data.length.toLocaleString()}건</p>
<table><thead>${thead}</thead><tbody>${tbody}</tbody></table></body></html>`;
    fs.writeFileSync(filePath, html, 'utf8');
  } else {
    // xlsx (간단한 CSV-in-xlsx 형태)
    fs.writeFileSync(filePath, JSON.stringify(data), 'utf8');
  }

  const fileSize = fs.statSync(filePath).size;
  return { filePath, fileSize, rowCount: data.length };
}

// ── 작업 조회 ─────────────────────────────────────────────────────
function listJobs({ tenantId = 'default', status, page = 1, limit = 20 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;
  const where  = status ? `WHERE tenant_id=? AND status=?` : `WHERE tenant_id=?`;
  const params = status ? [tenantId, status] : [tenantId];
  const total  = db.prepare(`SELECT COUNT(*) AS cnt FROM export_jobs ${where}`).get(...params).cnt;
  const rows   = db.prepare(`SELECT * FROM export_jobs ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`).all(...params, lim, off);
  db.close();
  return { data: rows, pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

function getJob(jobId) {
  const db = getDb();
  const j  = db.prepare('SELECT * FROM export_jobs WHERE job_id=?').get(jobId);
  db.close();
  return j || null;
}

function downloadJob(jobId) {
  const db  = getDb();
  const job = db.prepare('SELECT * FROM export_jobs WHERE job_id=? AND status=?').get(jobId, 'done');
  db.close();
  if (!job || !job.file_path) return null;
  if (!fs.existsSync(job.file_path)) return null;
  return { filePath: job.file_path, format: job.format, name: job.name };
}

// ── 스케줄 내보내기 ───────────────────────────────────────────────
function createSchedule({ tenantId = 'default', name, reportType, format = 'csv',
  frequency = 'daily', sendHour = 8, filters, notifyEmail }) {
  const db = getDb();
  const id = db.prepare(`
    INSERT INTO export_schedules(tenant_id,name,report_type,format,frequency,send_hour,filters,notify_email)
    VALUES(?,?,?,?,?,?,?,?)
  `).run(tenantId, name, reportType, format, frequency, sendHour, filters ? JSON.stringify(filters) : null, notifyEmail || null).lastInsertRowid;
  db.close();
  return { id, name, reportType, format, frequency };
}

function listSchedules(tenantId = 'default') {
  const db   = getDb();
  const rows = db.prepare('SELECT * FROM export_schedules WHERE tenant_id=? AND is_active=1 ORDER BY created_at').all(tenantId);
  db.close();
  return rows;
}

// 스케줄 실행 (cron에서 호출)
/**
 * 이번 시(時)에 돌 차례인 정기 내보내기를 실행한다.
 *  - 시각·요일·날짜는 기준 시간대(SCHEDULE_TIMEZONE, 기본 Asia/Seoul)로 해석한다.
 *  - 주기: daily 매일 / weekly 매주 월요일 / monthly 매월 1일 (이전에는 주기를 보지 않고 전부 매일 돌았다)
 *  - 같은 시(時)에 두 번 불려도(서버 재시작 등) 한 번만 만든다.
 */
async function runScheduledExports(tenantId = 'default', now = new Date()) {
  const { hour, dow, day } = require('../utils/scheduleClock').clockParts(now);
  const db   = getDb();
  const rows = db.prepare('SELECT * FROM export_schedules WHERE tenant_id=? AND is_active=1 AND send_hour=?').all(tenantId, hour)
    .filter(s => (s.frequency === 'weekly' ? dow === 1 : s.frequency === 'monthly' ? day === 1 : true))
    .filter(s => !s.last_run_at || now.getTime() - new Date(s.last_run_at).getTime() >= 60 * 60 * 1000);
  const mark = db.prepare('UPDATE export_schedules SET last_run_at=? WHERE id=?');
  // 시(時)의 시작으로 기록해 두면 다음 날 같은 시각에 정확히 다시 돈다
  const hourStart = new Date(Math.floor(now.getTime() / 3600000) * 3600000).toISOString();
  rows.forEach(s => mark.run(hourStart, s.id));
  db.close();
  const results = [];
  for (const s of rows) {
    const result = await createAndRun({ tenantId, name: `[스케줄] ${s.name}`, reportType: s.report_type, format: s.format, filters: tryParse(s.filters, {}), notifyEmail: s.notify_email });
    results.push(result);
  }
  return results;
}

function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(*) AS total, SUM(status='done') AS done, SUM(status='failed') AS failed,
      SUM(file_size) AS total_bytes, SUM(row_count) AS total_rows
    FROM export_jobs WHERE tenant_id=?
  `).get(tenantId);
  db.close();
  return { ...row, reportTypes: Object.keys(REPORT_QUERIES) };
}

function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initAdvExportTables,
  createAndRun, listJobs, getJob, downloadJob,
  createSchedule, listSchedules, runScheduledExports,
  getStats, REPORT_QUERIES,
};
