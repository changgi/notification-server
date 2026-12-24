// src/failover/failoverService.js  (v14)
// 채널 장애조치(Failover) 체인 — 1순위 실패 시 2순위 자동 발송
'use strict';

const Database = require('better-sqlite3');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = path.join(__dirname, '../../data/notifications.db');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initFailoverTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS failover_chains (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id   TEXT    NOT NULL DEFAULT 'default',
      name        TEXT    NOT NULL,
      description TEXT,
      is_active   INTEGER DEFAULT 1,
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS failover_steps (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      chain_id    INTEGER NOT NULL REFERENCES failover_chains(id) ON DELETE CASCADE,
      step_order  INTEGER NOT NULL DEFAULT 1,   -- 1=1순위, 2=2순위 ...
      channel     TEXT    NOT NULL,             -- EMAIL|SMS|KAKAO
      provider    TEXT,                         -- smtp|sendgrid|ses|sens 등
      delay_sec   INTEGER DEFAULT 0,            -- 이전 단계 실패 후 대기(초)
      timeout_sec INTEGER DEFAULT 30,
      condition   TEXT,                         -- always|quota_exceeded|provider_error
      template_id INTEGER,                      -- 이 단계에서 사용할 템플릿
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS failover_executions (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      chain_id    INTEGER NOT NULL,
      tenant_id   TEXT    NOT NULL DEFAULT 'default',
      recipient   TEXT,
      step_results TEXT,                        -- JSON [{step,channel,status,error}]
      final_status TEXT,                        -- success|all_failed
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_fc_tenant ON failover_chains(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_fs_chain  ON failover_steps(chain_id);
    CREATE INDEX IF NOT EXISTS idx_fe_chain  ON failover_executions(chain_id);
  `);
  db.close();
  logger.info('[Failover] 테이블 초기화 완료');
}

// ── 체인 CRUD ─────────────────────────────────────────────────────
function listChains(tenantId = 'default') {
  const db   = getDb();
  const rows = db.prepare(`
    SELECT fc.*,
      COUNT(fs.id)  AS step_count,
      COUNT(fe.id)  AS exec_count,
      SUM(CASE WHEN fe.final_status='success' THEN 1 ELSE 0 END) AS success_count
    FROM failover_chains fc
    LEFT JOIN failover_steps      fs ON fs.chain_id = fc.id
    LEFT JOIN failover_executions fe ON fe.chain_id = fc.id
    WHERE fc.tenant_id = ?
    GROUP BY fc.id ORDER BY fc.created_at DESC
  `).all(tenantId);
  db.close();
  return rows;
}

function getChain(id) {
  const db    = getDb();
  const chain = db.prepare('SELECT * FROM failover_chains WHERE id=?').get(id);
  if (!chain) { db.close(); return null; }
  const steps = db.prepare('SELECT * FROM failover_steps WHERE chain_id=? ORDER BY step_order').all(id);
  db.close();
  return { ...chain, steps };
}

function createChain({ tenantId = 'default', name, description, steps = [] }) {
  if (!name)           throw new Error('name 필수');
  if (!steps.length)   throw new Error('steps 최소 1개 필요');
  const db = getDb();
  const chainId = db.prepare(
    'INSERT INTO failover_chains(tenant_id,name,description) VALUES(?,?,?)'
  ).run(tenantId, name, description || null).lastInsertRowid;

  const ins = db.prepare(
    'INSERT INTO failover_steps(chain_id,step_order,channel,provider,delay_sec,timeout_sec,condition,template_id) VALUES(?,?,?,?,?,?,?,?)'
  );
  steps.forEach((s, i) => {
    ins.run(chainId, s.stepOrder ?? (i + 1), s.channel.toUpperCase(),
      s.provider || null, s.delaySec ?? 0, s.timeoutSec ?? 30,
      s.condition || 'always', s.templateId || null);
  });

  const result = getChain(chainId);
  db.close();
  return result;
}

function updateChain(id, { name, description, isActive }) {
  const db = getDb();
  db.prepare(`
    UPDATE failover_chains SET
      name        = COALESCE(?, name),
      description = COALESCE(?, description),
      is_active   = COALESCE(?, is_active)
    WHERE id = ?
  `).run(name ?? null, description ?? null,
         isActive !== undefined ? (isActive ? 1 : 0) : null, id);
  const result = getChain(id);
  db.close();
  return result;
}

function deleteChain(id) {
  const db = getDb();
  db.prepare('DELETE FROM failover_chains WHERE id=?').run(id);
  db.close();
}

// ── 실행 ──────────────────────────────────────────────────────────
/**
 * 체인 실행 — 각 단계를 순서대로 시도, 성공 시 중단
 * @param {number}   chainId
 * @param {object}   message   { recipient, subject?, content, html?, variables? }
 * @param {string}   tenantId
 * @param {Function} sendFn    async (step, message) => { success, error }
 */
async function executeChain(chainId, message, tenantId = 'default', sendFn) {
  const chain = getChain(chainId);
  if (!chain) throw new Error(`체인 #${chainId} 없음`);
  if (!chain.is_active) throw new Error(`체인 #${chainId} 비활성`);

  const stepResults = [];
  let finalStatus   = 'all_failed';

  for (const step of chain.steps) {
    if (step.delay_sec > 0) await sleep(step.delay_sec * 1000);

    try {
      logger.info('[Failover] 단계 시도', { chainId, step: step.step_order, channel: step.channel });
      const result = await withTimeout(sendFn(step, message), step.timeout_sec * 1000);

      stepResults.push({ step: step.step_order, channel: step.channel, status: 'success', result });
      finalStatus = 'success';
      logger.info('[Failover] 단계 성공', { chainId, step: step.step_order });
      break; // 성공 시 중단

    } catch (err) {
      stepResults.push({ step: step.step_order, channel: step.channel, status: 'failed', error: err.message });
      logger.warn('[Failover] 단계 실패, 다음 단계로', { chainId, step: step.step_order, error: err.message });
    }
  }

  // 실행 기록 저장
  const db = getDb();
  db.prepare(`
    INSERT INTO failover_executions(chain_id,tenant_id,recipient,step_results,final_status)
    VALUES(?,?,?,?,?)
  `).run(chainId, tenantId, message.recipient || null,
         JSON.stringify(stepResults), finalStatus);
  db.close();

  return { chainId, finalStatus, steps: stepResults, recipient: message.recipient };
}

// ── 실행 이력 ─────────────────────────────────────────────────────
function listExecutions(chainId, { page = 1, limit = 30 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;
  const total = db.prepare(
    'SELECT COUNT(*) AS cnt FROM failover_executions WHERE chain_id=?'
  ).get(chainId).cnt;
  const rows = db.prepare(`
    SELECT * FROM failover_executions WHERE chain_id=?
    ORDER BY created_at DESC LIMIT ? OFFSET ?
  `).all(chainId, lim, off);
  db.close();
  return {
    data: rows.map(r => ({ ...r, step_results: tryParse(r.step_results, []) })),
    pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) },
  };
}

function getChainStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT
      COUNT(DISTINCT fc.id) AS total_chains,
      SUM(fc.is_active)     AS active_chains,
      COUNT(fe.id)          AS total_execs,
      SUM(fe.final_status='success')    AS success_execs,
      SUM(fe.final_status='all_failed') AS failed_execs
    FROM failover_chains fc
    LEFT JOIN failover_executions fe ON fe.chain_id = fc.id
    WHERE fc.tenant_id = ?
  `).get(tenantId);
  db.close();
  return row;
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`타임아웃 (${ms}ms)`)), ms);
    promise.then(v => { clearTimeout(timer); resolve(v); })
           .catch(e => { clearTimeout(timer); reject(e); });
  });
}

function tryParse(s, fb) { try { return JSON.parse(s); } catch { return fb; } }
const sleep = ms => new Promise(r => setTimeout(r, ms));

module.exports = {
  initFailoverTables,
  listChains, getChain, createChain, updateChain, deleteChain,
  executeChain, listExecutions, getChainStats,
};
