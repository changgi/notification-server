// src/flow/flowService.js  (v14)
// 발송 시나리오(Flow) — 다단계 조건부 자동화 워크플로우
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initFlowTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS flows (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id   TEXT    NOT NULL DEFAULT 'default',
      name        TEXT    NOT NULL,
      description TEXT,
      trigger     TEXT    NOT NULL DEFAULT 'manual',  -- manual|signup|purchase|inactivity
      is_active   INTEGER DEFAULT 1,
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS flow_steps (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      flow_id      INTEGER NOT NULL REFERENCES flows(id) ON DELETE CASCADE,
      step_order   INTEGER NOT NULL DEFAULT 1,
      step_type    TEXT    NOT NULL DEFAULT 'send',   -- send|wait|condition|branch
      channel      TEXT,                              -- send 타입일 때
      template_id  INTEGER,
      subject      TEXT,
      body         TEXT,
      delay_value  INTEGER DEFAULT 0,
      delay_unit   TEXT    DEFAULT 'minutes',         -- minutes|hours|days
      condition_key   TEXT,                           -- condition 타입 변수명
      condition_op    TEXT,                           -- eq|neq|gt|lt|contains|exists
      condition_value TEXT,
      true_step    INTEGER,                           -- 조건 true → 이동할 step_order
      false_step   INTEGER,                           -- 조건 false → 이동할 step_order
      metadata     TEXT,
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS flow_runs (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      flow_id      INTEGER NOT NULL,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      recipient    TEXT    NOT NULL,
      status       TEXT    NOT NULL DEFAULT 'running', -- running|completed|failed|stopped
      current_step INTEGER DEFAULT 1,
      context      TEXT,                               -- JSON 변수 컨텍스트
      run_log      TEXT,                               -- JSON [{step,action,at,result}]
      started_at   DATETIME DEFAULT CURRENT_TIMESTAMP,
      finished_at  DATETIME,
      UNIQUE(flow_id, recipient)
    );

    CREATE INDEX IF NOT EXISTS idx_fl_tenant ON flows(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_fls_flow  ON flow_steps(flow_id);
    CREATE INDEX IF NOT EXISTS idx_fr_flow   ON flow_runs(flow_id);
    CREATE INDEX IF NOT EXISTS idx_fr_status ON flow_runs(status);
  `);
  db.close();
  logger.info('[Flow] 테이블 초기화 완료');
}

// ── 플로우 CRUD ────────────────────────────────────────────────────
function listFlows(tenantId = 'default') {
  const db   = getDb();
  const rows = db.prepare(`
    SELECT f.*,
      COUNT(DISTINCT fs.id)              AS step_count,
      COUNT(DISTINCT fr.id)              AS run_count,
      SUM(fr.status='completed')         AS completed,
      SUM(fr.status='running')           AS running,
      SUM(fr.status='failed')            AS failed
    FROM flows f
    LEFT JOIN flow_steps fs ON fs.flow_id = f.id
    LEFT JOIN flow_runs  fr ON fr.flow_id = f.id
    WHERE f.tenant_id = ?
    GROUP BY f.id ORDER BY f.created_at DESC
  `).all(tenantId);
  db.close();
  return rows;
}

function getFlow(id) {
  const db   = getDb();
  const flow = db.prepare('SELECT * FROM flows WHERE id=?').get(id);
  if (!flow) { db.close(); return null; }
  const steps = db.prepare('SELECT * FROM flow_steps WHERE flow_id=? ORDER BY step_order').all(id);
  db.close();
  return { ...flow, steps };
}

function createFlow({ tenantId = 'default', name, description, trigger = 'manual', steps = [] }) {
  if (!name) throw new Error('name 필수');
  const db     = getDb();
  const flowId = db.prepare(
    'INSERT INTO flows(tenant_id,name,description,trigger) VALUES(?,?,?,?)'
  ).run(tenantId, name, description || null, trigger).lastInsertRowid;

  _insertSteps(db, flowId, steps);
  const result = getFlow(flowId);
  db.close();
  return result;
}

function updateFlow(id, { name, description, isActive, steps }) {
  const db = getDb();
  db.prepare(`
    UPDATE flows SET
      name        = COALESCE(?, name),
      description = COALESCE(?, description),
      is_active   = COALESCE(?, is_active)
    WHERE id = ?
  `).run(name ?? null, description ?? null,
         isActive !== undefined ? (isActive ? 1 : 0) : null, id);

  if (Array.isArray(steps)) {
    db.prepare('DELETE FROM flow_steps WHERE flow_id=?').run(id);
    _insertSteps(db, id, steps);
  }
  const result = getFlow(id);
  db.close();
  return result;
}

function deleteFlow(id) {
  const db = getDb();
  db.prepare('DELETE FROM flows WHERE id=?').run(id);
  db.close();
}

function _insertSteps(db, flowId, steps) {
  const ins = db.prepare(`
    INSERT INTO flow_steps
      (flow_id,step_order,step_type,channel,template_id,subject,body,
       delay_value,delay_unit,condition_key,condition_op,condition_value,
       true_step,false_step,metadata)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `);
  steps.forEach((s, i) => {
    ins.run(
      flowId, s.stepOrder ?? (i + 1), s.stepType || 'send',
      s.channel?.toUpperCase() || null, s.templateId || null,
      s.subject || null, s.body || null,
      s.delayValue ?? 0, s.delayUnit || 'minutes',
      s.conditionKey || null, s.conditionOp || null, s.conditionValue || null,
      s.trueStep ?? null, s.falseStep ?? null,
      s.metadata ? JSON.stringify(s.metadata) : null
    );
  });
}

// ── 플로우 실행 ────────────────────────────────────────────────────
/**
 * 플로우 시작 (백그라운드 실행)
 * @param {number}   flowId
 * @param {string}   recipient   수신자 주소
 * @param {object}   context     초기 변수 { name, ... }
 * @param {string}   tenantId
 * @param {Function} sendFn      async (step, recipient, context) => result
 */
async function startFlow(flowId, recipient, context = {}, tenantId = 'default', sendFn) {
  const flow = getFlow(flowId);
  if (!flow)          throw new Error(`플로우 #${flowId} 없음`);
  if (!flow.is_active) throw new Error(`플로우 #${flowId} 비활성`);
  if (!flow.steps.length) throw new Error('steps 없음');

  // 기존 run 중복 확인
  const db = getDb();
  const existing = db.prepare(
    'SELECT id, status FROM flow_runs WHERE flow_id=? AND recipient=?'
  ).get(flowId, recipient);

  let runId;
  if (existing && existing.status === 'running') {
    db.close();
    throw new Error(`${recipient} 이미 실행 중 (runId: ${existing.id})`);
  }
  if (existing) {
    db.prepare(`UPDATE flow_runs SET status='running', current_step=1, context=?, run_log=?, started_at=CURRENT_TIMESTAMP, finished_at=NULL WHERE id=?`)
      .run(JSON.stringify(context), '[]', existing.id);
    runId = existing.id;
  } else {
    runId = db.prepare(
      'INSERT INTO flow_runs(flow_id,tenant_id,recipient,context,run_log) VALUES(?,?,?,?,?)'
    ).run(flowId, tenantId, recipient, JSON.stringify(context), '[]').lastInsertRowid;
  }
  db.close();

  // 비동기 실행
  setImmediate(() => _runFlow(flow, runId, recipient, context, sendFn));

  return { runId, flowId, recipient, status: 'running' };
}

async function _runFlow(flow, runId, recipient, context, sendFn) {
  const stepMap = {};
  flow.steps.forEach(s => { stepMap[s.step_order] = s; });

  let currentOrder = 1;
  const runLog     = [];

  while (currentOrder && stepMap[currentOrder]) {
    const step = stepMap[currentOrder];
    const logEntry = { step: currentOrder, type: step.step_type, at: new Date().toISOString() };

    try {
      if (step.step_type === 'wait') {
        const ms = toMs(step.delay_value, step.delay_unit);
        logEntry.action = `대기 ${step.delay_value}${step.delay_unit}`;
        runLog.push(logEntry);
        _saveRunProgress(runId, currentOrder, context, runLog, 'running');
        await sleep(ms);
        currentOrder++;

      } else if (step.step_type === 'condition') {
        const val     = context[step.condition_key];
        const matched = evalCondition(val, step.condition_op, step.condition_value);
        logEntry.action  = `조건 ${step.condition_key} ${step.condition_op} ${step.condition_value} → ${matched}`;
        logEntry.matched = matched;
        runLog.push(logEntry);
        currentOrder = matched
          ? (step.true_step  || currentOrder + 1)
          : (step.false_step || currentOrder + 1);

      } else if (step.step_type === 'send') {
        // delay 있으면 먼저 대기
        if (step.delay_value > 0) await sleep(toMs(step.delay_value, step.delay_unit));

        const result = await sendFn(step, recipient, context);
        logEntry.action = `발송 ${step.channel}`;
        logEntry.result = result;
        runLog.push(logEntry);

        // 발송 결과를 context에 기록
        context[`step${currentOrder}_status`] = 'success';
        currentOrder++;

      } else if (step.step_type === 'branch') {
        // branch: condition_key 의 값으로 분기 (문자열 매칭)
        const val = String(context[step.condition_key] ?? '');
        const next = step.true_step && val === step.condition_value
          ? step.true_step : (step.false_step || currentOrder + 1);
        logEntry.action = `분기 → step ${next}`;
        runLog.push(logEntry);
        currentOrder = next;

      } else if (step.step_type === 'end') {
        // 갈래의 끝. 없으면 참 갈래를 마친 뒤 그대로 거짓 갈래의 단계로 이어진다.
        logEntry.action = '종료';
        runLog.push(logEntry);
        currentOrder = null;

      } else {
        currentOrder++;
      }

      _saveRunProgress(runId, currentOrder, context, runLog, 'running');

    } catch (err) {
      logEntry.error = err.message;
      runLog.push(logEntry);
      _saveRunProgress(runId, currentOrder, context, runLog, 'failed');
      logger.error('[Flow] 실행 오류', { runId, step: currentOrder, error: err.message });
      return;
    }
  }

  _saveRunProgress(runId, currentOrder, context, runLog, 'completed');
  logger.info('[Flow] 완료', { runId, recipient, steps: runLog.length });
}

function _saveRunProgress(runId, step, context, log, status) {
  const db = getDb();
  db.prepare(`
    UPDATE flow_runs SET
      current_step = ?, context = ?, run_log = ?, status = ?,
      finished_at  = CASE WHEN ? IN ('completed','failed') THEN CURRENT_TIMESTAMP ELSE finished_at END
    WHERE id = ?
  `).run(step, JSON.stringify(context), JSON.stringify(log), status, status, runId);
  db.close();
}

// ── 실행 조회 ─────────────────────────────────────────────────────
function listRuns(flowId, { status, page = 1, limit = 30 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;

  const where  = status ? 'WHERE flow_id=? AND status=?' : 'WHERE flow_id=?';
  const params = status ? [flowId, status] : [flowId];
  const total  = db.prepare(`SELECT COUNT(*) AS cnt FROM flow_runs ${where}`).get(...params).cnt;
  const rows   = db.prepare(`SELECT * FROM flow_runs ${where} ORDER BY started_at DESC LIMIT ? OFFSET ?`)
    .all(...params, lim, off);
  db.close();
  return {
    data: rows.map(r => ({
      ...r,
      context: tryParse(r.context, {}),
      run_log: tryParse(r.run_log, []),
    })),
    pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) },
  };
}

function getRun(runId) {
  const db = getDb();
  const r  = db.prepare('SELECT * FROM flow_runs WHERE id=?').get(runId);
  db.close();
  return r ? { ...r, context: tryParse(r.context, {}), run_log: tryParse(r.run_log, []) } : null;
}

function stopRun(runId) {
  const db = getDb();
  db.prepare(`UPDATE flow_runs SET status='stopped', finished_at=CURRENT_TIMESTAMP WHERE id=?`).run(runId);
  db.close();
}

function getFlowStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT
      COUNT(DISTINCT f.id)            AS total_flows,
      SUM(f.is_active)                AS active_flows,
      COUNT(fr.id)                    AS total_runs,
      SUM(fr.status='completed')      AS completed,
      SUM(fr.status='running')        AS running,
      SUM(fr.status='failed')         AS failed
    FROM flows f
    LEFT JOIN flow_runs fr ON fr.flow_id = f.id
    WHERE f.tenant_id = ?
  `).get(tenantId);
  db.close();
  return row;
}

// ── 유틸 ─────────────────────────────────────────────────────────
function evalCondition(val, op, expected) {
  switch (op) {
    case 'eq':       return String(val) === String(expected);
    case 'neq':      return String(val) !== String(expected);
    case 'gt':       return Number(val)  >  Number(expected);
    case 'lt':       return Number(val)  <  Number(expected);
    case 'gte':      return Number(val)  >= Number(expected);
    case 'lte':      return Number(val)  <= Number(expected);
    case 'contains': return String(val).includes(String(expected));
    case 'exists':   return val !== undefined && val !== null && val !== '';
    case 'empty':    return val === undefined || val === null || val === '';
    default:         return false;
  }
}

function toMs(value, unit) {
  const n = parseInt(value) || 0;
  switch (unit) {
    case 'seconds': return n * 1000;
    case 'hours':   return n * 3600 * 1000;
    case 'days':    return n * 86400 * 1000;
    default:        return n * 60 * 1000; // minutes
  }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
function tryParse(s, fb) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initFlowTables,
  listFlows, getFlow, createFlow, updateFlow, deleteFlow,
  startFlow, listRuns, getRun, stopRun, getFlowStats,
};
