// src/advschedule/advScheduleService.js  (v20)
// 발송 예약 고도화 — cron 표현식, 상대 시간, 반복 규칙, 타임존 지원
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initAdvScheduleTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS adv_schedules (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id       TEXT    NOT NULL DEFAULT 'default',
      name            TEXT    NOT NULL,
      description     TEXT,
      schedule_type   TEXT    NOT NULL DEFAULT 'once',
                                      -- once|cron|relative|recurring
      cron_expr       TEXT,           -- '0 9 * * 1' (매주 월 09:00)
      run_at          DATETIME,       -- once: 특정 시각
      relative_to     TEXT,           -- relative: 기준 이벤트
      relative_offset TEXT,           -- '+2h', '-30m', '+1d'
      recur_rule      TEXT,           -- JSON { freq:'daily'|'weekly', interval, endDate, maxRuns }
      timezone        TEXT    DEFAULT 'Asia/Seoul',
      channel         TEXT    NOT NULL DEFAULT 'EMAIL',
      recipients_type TEXT    DEFAULT 'list',   -- list|segment|contact_group
      recipients      TEXT,           -- JSON 주소 배열 또는 segment_id/group_id
      template_id     INTEGER,
      subject         TEXT,
      content         TEXT,
      variables       TEXT,           -- JSON
      strategy        TEXT    DEFAULT 'first_success',
      status          TEXT    NOT NULL DEFAULT 'active',
                                      -- active|paused|completed|cancelled|error
      last_run_at     DATETIME,
      next_run_at     DATETIME,
      run_count       INTEGER DEFAULT 0,
      max_runs        INTEGER DEFAULT 0,  -- 0 = 무제한
      success_count   INTEGER DEFAULT 0,
      fail_count      INTEGER DEFAULT 0,
      created_at      DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS adv_schedule_runs (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      schedule_id INTEGER NOT NULL REFERENCES adv_schedules(id) ON DELETE CASCADE,
      tenant_id   TEXT    NOT NULL DEFAULT 'default',
      run_number  INTEGER NOT NULL,
      status      TEXT    NOT NULL DEFAULT 'pending',  -- pending|running|success|failed|skipped
      recipient_count INTEGER DEFAULT 0,
      success_count   INTEGER DEFAULT 0,
      fail_count      INTEGER DEFAULT 0,
      started_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
      finished_at DATETIME,
      error       TEXT,
      result      TEXT    -- JSON 요약
    );

    CREATE INDEX IF NOT EXISTS idx_as_tenant   ON adv_schedules(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_as_status   ON adv_schedules(status);
    CREATE INDEX IF NOT EXISTS idx_as_next_run ON adv_schedules(next_run_at);
    CREATE INDEX IF NOT EXISTS idx_asr_sched   ON adv_schedule_runs(schedule_id);
  `);
  db.close();
  logger.info('[AdvSchedule] 테이블 초기화 완료');
}

// ── 스케줄 CRUD ───────────────────────────────────────────────────
function listSchedules({ tenantId = 'default', status, page = 1, limit = 30 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;
  const where  = status ? 'WHERE tenant_id=? AND status=?' : 'WHERE tenant_id=?';
  const params = status ? [tenantId, status] : [tenantId];
  const total  = db.prepare(`SELECT COUNT(*) AS cnt FROM adv_schedules ${where}`).get(...params).cnt;
  const rows   = db.prepare(`SELECT * FROM adv_schedules ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
    .all(...params, lim, off);
  db.close();
  return { data: rows.map(_parse), pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

function getSchedule(id) {
  const db  = getDb();
  const sch = db.prepare('SELECT * FROM adv_schedules WHERE id=?').get(id);
  db.close();
  return sch ? _parse(sch) : null;
}

function createSchedule({
  tenantId = 'default', name, description,
  scheduleType = 'once', cronExpr, runAt, relativeTo, relativeOffset,
  recurRule, timezone = 'Asia/Seoul',
  channel = 'EMAIL', recipientsType = 'list', recipients = [],
  templateId, subject, content, variables = {},
  strategy = 'first_success', maxRuns = 0,
}) {
  if (!name) throw new Error('name 필수');
  _validateSchedule(scheduleType, { cronExpr, runAt, relativeOffset, timezone });

  const db     = getDb();
  const nextAt = _computeNextRun(scheduleType, { cronExpr, runAt, relativeOffset, recurRule, timezone });
  const id     = db.prepare(`
    INSERT INTO adv_schedules
      (tenant_id,name,description,schedule_type,cron_expr,run_at,relative_to,
       relative_offset,recur_rule,timezone,channel,recipients_type,recipients,
       template_id,subject,content,variables,strategy,next_run_at,max_runs)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    tenantId, name, description || null, scheduleType,
    cronExpr || null, runAt || null, relativeTo || null,
    relativeOffset || null, recurRule ? JSON.stringify(recurRule) : null,
    timezone, channel.toUpperCase(), recipientsType,
    JSON.stringify(recipients), templateId || null,
    subject || null, content || null,
    variables ? JSON.stringify(variables) : null,
    strategy, nextAt || null, maxRuns,
  ).lastInsertRowid;

  const result = db.prepare('SELECT * FROM adv_schedules WHERE id=?').get(id);
  db.close();
  return _parse(result);
}

function updateSchedule(id, updates) {
  const db  = getDb();
  const sch = db.prepare('SELECT * FROM adv_schedules WHERE id=?').get(id);
  if (!sch) { db.close(); return null; }

  const allowed = ['name','description','cron_expr','run_at','relative_offset','timezone',
    'channel','recipients','subject','content','variables','strategy','status','max_runs'];
  const sets = []; const vals = [];
  allowed.forEach(f => {
    const jk = f.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
    const v  = updates[jk] !== undefined ? updates[jk] : updates[f];
    if (v !== undefined) { sets.push(`${f}=?`); vals.push(typeof v === 'object' ? JSON.stringify(v) : v); }
  });
  // 실행 시각을 정하는 값이 바뀌면 먼저 검증하고(틀리면 저장하지 않는다), 다음 실행 시각을 다시 계산한다.
  // 일시정지했다가 재개할 때도 다시 계산한다 — 그러지 않으면 멈춰 있던 동안의 지난 시각으로 곧바로 한 번 실행된다.
  const timing  = ['cron_expr', 'run_at', 'relative_offset', 'timezone'].some(f => sets.includes(`${f}=?`));
  const resumed = sets.includes('status=?') && (updates.status === 'active') && sch.status !== 'active';
  const merged  = { ...sch };
  sets.forEach((set, i) => { merged[set.slice(0, -2)] = vals[i]; });
  if (timing) {
    try {
      _validateSchedule(merged.schedule_type, { cronExpr: merged.cron_expr, runAt: merged.run_at, relativeOffset: merged.relative_offset, timezone: merged.timezone });
    } catch (e) { db.close(); throw e; }
  }
  if (sets.length) db.prepare(`UPDATE adv_schedules SET ${sets.join(',')} WHERE id=?`).run(...vals, id);
  if (timing || (resumed && ['cron', 'recurring'].includes(merged.schedule_type))) {
    const next = _computeNextRun(merged.schedule_type, {
      cronExpr: merged.cron_expr, runAt: merged.run_at, relativeOffset: merged.relative_offset,
      recurRule: merged.recur_rule, timezone: merged.timezone,
    });
    db.prepare('UPDATE adv_schedules SET next_run_at=? WHERE id=?').run(next || null, id);
  }
  const result = db.prepare('SELECT * FROM adv_schedules WHERE id=?').get(id);
  db.close();
  return _parse(result);
}

function deleteSchedule(id) {
  const db = getDb();
  db.prepare('DELETE FROM adv_schedules WHERE id=?').run(id);
  db.close();
}

function pauseSchedule(id)  { return updateSchedule(id, { status: 'paused' }); }
function resumeSchedule(id) { return updateSchedule(id, { status: 'active' }); }

// ── 실행 ─────────────────────────────────────────────────────────
/**
 * 만료된 스케줄 처리 (cron에서 1분마다 호출)
 */
async function processDueSchedules(tenantId = 'default', sendFn) {
  const db  = getDb();
  const now = new Date().toISOString();
  const due = db.prepare(`
    SELECT * FROM adv_schedules
    WHERE tenant_id=? AND status='active'
      AND next_run_at IS NOT NULL AND next_run_at <= ?
      AND (max_runs=0 OR run_count < max_runs)
  `).all(tenantId, now);
  db.close();

  const results = [];
  for (const sch of due) {
    results.push(await executeSchedule(sch.id, tenantId, sendFn));
  }
  return results;
}

async function executeSchedule(scheduleId, tenantId = 'default', sendFn) {
  const db  = getDb();
  const sch = db.prepare('SELECT * FROM adv_schedules WHERE id=?').get(scheduleId);
  if (!sch) { db.close(); return null; }

  const runNo = (sch.run_count || 0) + 1;
  const runId = db.prepare(`
    INSERT INTO adv_schedule_runs(schedule_id,tenant_id,run_number,status) VALUES(?,?,?,?)
  `).run(scheduleId, tenantId, runNo, 'running').lastInsertRowid;

  // next_run 미리 업데이트
  const parsed   = _parse(sch);
  const nextRun  = _computeNextRun(sch.schedule_type, {
    cronExpr: sch.cron_expr, recurRule: parsed.recurRule, timezone: sch.timezone,
  });
  const isDone   = (sch.max_runs > 0 && runNo >= sch.max_runs) ||
                   (sch.schedule_type === 'once') ||
                   (!nextRun && sch.schedule_type !== 'cron');

  db.prepare(`UPDATE adv_schedules SET
    run_count=run_count+1, last_run_at=CURRENT_TIMESTAMP,
    next_run_at=?, status=?
    WHERE id=?
  `).run(nextRun || null, isDone ? 'completed' : 'active', scheduleId);
  db.close();

  // 발송
  let successes = 0, failures = 0, error = null;
  try {
    const recipients = require('./scheduleSender').resolveRecipients(sch);
    if (sendFn && recipients.length) {
      for (const recip of recipients) {
        try {
          await sendFn({ schedule: sch, recipient: recip });
          successes++;
        } catch (e) {
          failures++;
          error = error || e.message;   // 왜 실패했는지 실행 기록에 남긴다
        }
      }
    }
    _updateRun(runId, recipients.length && !successes ? 'failed' : 'success', recipients.length, successes, failures, error);
    logger.info('[AdvSchedule] 실행 완료', { scheduleId, runNo, successes, failures });
  } catch (err) {
    error = err.message;
    _updateRun(runId, 'failed', 0, 0, 0, error);
    const db2 = getDb();
    db2.prepare("UPDATE adv_schedules SET fail_count=fail_count+1, status='error' WHERE id=?").run(scheduleId);
    db2.close();
    logger.error('[AdvSchedule] 실행 실패', { scheduleId, error });
  }

  return { runId, scheduleId, runNo, successes, failures, isDone, error };
}

// ── 실행 이력 ────────────────────────────────────────────────────
function listRuns(scheduleId, { page = 1, limit = 30 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;
  const total = db.prepare('SELECT COUNT(*) AS cnt FROM adv_schedule_runs WHERE schedule_id=?').get(scheduleId).cnt;
  const rows  = db.prepare('SELECT * FROM adv_schedule_runs WHERE schedule_id=? ORDER BY started_at DESC LIMIT ? OFFSET ?')
    .all(scheduleId, lim, off);
  db.close();
  return { data: rows, pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(*) AS total,
      SUM(status='active')    AS active,
      SUM(status='paused')    AS paused,
      SUM(status='completed') AS completed,
      SUM(run_count)          AS total_runs,
      SUM(success_count)      AS total_success,
      SUM(fail_count)         AS total_fail
    FROM adv_schedules WHERE tenant_id=?
  `).get(tenantId);
  const upcoming = db.prepare(`
    SELECT * FROM adv_schedules WHERE tenant_id=? AND status='active' AND next_run_at IS NOT NULL
    ORDER BY next_run_at ASC LIMIT 5
  `).all(tenantId);
  db.close();
  return { ...row, upcoming: upcoming.map(_parse) };
}

// ── cron 파서 (단순) ─────────────────────────────────────────────
/**
 * 다음 실행 시각 계산
 * cron 형식: "분 시 일 월 요일"
 */
function _computeNextRun(type, { cronExpr, runAt, relativeOffset, recurRule, timezone } = {}) {
  const now = new Date();
  if (type === 'once' && runAt) return new Date(runAt).toISOString();
  if (type === 'relative' && relativeOffset) {
    const match = relativeOffset.match(/^([+-])(\d+)([mhd])$/);
    if (match) {
      const [, sign, num, unit] = match;
      const ms = { m: 60000, h: 3600000, d: 86400000 }[unit] * parseInt(num);
      return new Date(now.getTime() + (sign === '+' ? ms : -ms)).toISOString();
    }
  }
  if (type === 'cron' && cronExpr) {
    return _nextCron(cronExpr, now, timezone || undefined)?.toISOString() || null;
  }
  if (type === 'recurring' && recurRule) {
    const rule = typeof recurRule === 'string' ? tryParse(recurRule) : recurRule;
    if (!rule) return null;
    const freq = rule.freq || 'daily';
    const interval = (rule.interval || 1);
    const ms = { minutely:60000, hourly:3600000, daily:86400000, weekly:604800000 }[freq];
    return ms ? new Date(now.getTime() + ms * interval).toISOString() : null;
  }
  return null;
}

const _nextCron = require('./cron').nextCron;

function _validateSchedule(type, { cronExpr, runAt, relativeOffset, timezone }) {
  if (timezone && !require('./cron').isValidTimeZone(timezone)) throw new Error(`알 수 없는 시간대: ${timezone}`);
  if (type === 'once'      && !runAt)          throw new Error('once 타입: runAt 필수');
  if (type === 'cron'      && !cronExpr)       throw new Error('cron 타입: cronExpr 필수');
  if (type === 'cron' && !require('./cron').parseCron(cronExpr)) throw new Error('cronExpr 형식이 올바르지 않습니다 (분 시 일 월 요일)');
  if (type === 'once' && Number.isNaN(new Date(runAt).getTime())) throw new Error('runAt 이 올바른 시각이 아닙니다');
  if (type === 'relative'  && !relativeOffset) throw new Error('relative 타입: relativeOffset 필수');
}

function _updateRun(runId, status, recipientCount, successes, failures, error = null) {
  const db = getDb();
  db.prepare(`UPDATE adv_schedule_runs SET status=?, finished_at=CURRENT_TIMESTAMP,
    recipient_count=?, success_count=?, fail_count=?, error=? WHERE id=?`
  ).run(status, recipientCount, successes, failures, error, runId);
  db.close();
}

function _parse(r) {
  if (!r) return null;
  return { ...r, recipients: tryParse(r.recipients, []), variables: tryParse(r.variables, {}), recurRule: tryParse(r.recur_rule) };
}

function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initAdvScheduleTables,
  listSchedules, getSchedule, createSchedule, updateSchedule, deleteSchedule,
  pauseSchedule, resumeSchedule,
  processDueSchedules, executeSchedule,
  listRuns, getStats,
};
