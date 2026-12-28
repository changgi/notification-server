// src/retry/retryRuleService.js
// 재발송 규칙 엔진 (v11)
// 조건: 실패 채널 유형 + 실패 코드 패턴 → 대체 채널 또는 동일 채널 재발송
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initRetryRuleTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS retry_rules (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id       TEXT    NOT NULL DEFAULT 'default',
      name            TEXT    NOT NULL,
      is_active       INTEGER DEFAULT 1,
      -- 트리거 조건
      trigger_channel TEXT    NOT NULL,          -- SMS|EMAIL|KAKAO|ANY
      trigger_status  TEXT    NOT NULL DEFAULT 'failed', -- failed|partial
      error_pattern   TEXT,                      -- 에러 메시지 포함 문자열 (선택)
      -- 재발송 설정
      action          TEXT    NOT NULL DEFAULT 'retry_same',  -- retry_same|fallback
      fallback_channel TEXT,                     -- fallback 시 대체 채널
      delay_seconds   INTEGER DEFAULT 0,         -- 재발송 딜레이(초)
      max_attempts    INTEGER DEFAULT 2,         -- 자동 재발송 최대 횟수
      priority        INTEGER DEFAULT 100,       -- 낮을수록 우선
      created_at      DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS retry_executions (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      rule_id      INTEGER NOT NULL REFERENCES retry_rules(id) ON DELETE CASCADE,
      log_id       INTEGER,                      -- 원본 send_logs.id
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      channel      TEXT    NOT NULL,
      recipient    TEXT,
      attempt      INTEGER DEFAULT 1,
      status       TEXT    DEFAULT 'pending',    -- pending|sent|failed|skipped
      error_msg    TEXT,
      scheduled_at DATETIME,
      executed_at  DATETIME,
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_rr_tenant   ON retry_rules(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_rex_rule    ON retry_executions(rule_id);
    CREATE INDEX IF NOT EXISTS idx_rex_logid   ON retry_executions(log_id);
    CREATE INDEX IF NOT EXISTS idx_rex_status  ON retry_executions(status);
  `);
  db.close();
  logger.info('[RetryRule] 테이블 초기화 완료');
}

// ── 규칙 CRUD ─────────────────────────────────────────────────────
function listRules(tenantId = 'default') {
  const db   = getDb();
  const rows = db.prepare(`
    SELECT r.*,
      COUNT(e.id)                                                 AS total_executions,
      SUM(CASE WHEN e.status='sent'   THEN 1 ELSE 0 END)         AS success_count,
      SUM(CASE WHEN e.status='failed' THEN 1 ELSE 0 END)         AS fail_count
    FROM retry_rules r
    LEFT JOIN retry_executions e ON e.rule_id = r.id
    WHERE r.tenant_id = ?
    GROUP BY r.id ORDER BY r.priority, r.created_at
  `).all(tenantId);
  db.close();
  return rows;
}

function getRule(id) {
  const db = getDb();
  const r  = db.prepare('SELECT * FROM retry_rules WHERE id=?').get(id);
  db.close();
  return r || null;
}

function createRule({
  tenantId = 'default', name,
  triggerChannel, triggerStatus = 'failed', errorPattern,
  action = 'retry_same', fallbackChannel,
  delaySeconds = 0, maxAttempts = 2, priority = 100,
}) {
  if (!name)           throw new Error('name 필수');
  if (!triggerChannel) throw new Error('triggerChannel 필수');
  if (action === 'fallback' && !fallbackChannel)
    throw new Error('fallback 액션은 fallbackChannel 필수');

  const db = getDb();
  const id = db.prepare(`
    INSERT INTO retry_rules
      (tenant_id,name,trigger_channel,trigger_status,error_pattern,
       action,fallback_channel,delay_seconds,max_attempts,priority)
    VALUES(?,?,?,?,?,?,?,?,?,?)
  `).run(tenantId, name, triggerChannel.toUpperCase(), triggerStatus,
      errorPattern || null, action, fallbackChannel || null,
      delaySeconds, maxAttempts, priority).lastInsertRowid;
  const rule = db.prepare('SELECT * FROM retry_rules WHERE id=?').get(id);
  db.close();
  return rule;
}

function updateRule(id, updates) {
  const db   = getDb();
  const rule = db.prepare('SELECT * FROM retry_rules WHERE id=?').get(id);
  if (!rule) { db.close(); throw new Error('규칙 없음'); }
  const { name, isActive, triggerChannel, triggerStatus, errorPattern,
          action, fallbackChannel, delaySeconds, maxAttempts, priority } = updates;
  db.prepare(`
    UPDATE retry_rules SET
      name             = COALESCE(?, name),
      is_active        = COALESCE(?, is_active),
      trigger_channel  = COALESCE(?, trigger_channel),
      trigger_status   = COALESCE(?, trigger_status),
      error_pattern    = COALESCE(?, error_pattern),
      action           = COALESCE(?, action),
      fallback_channel = COALESCE(?, fallback_channel),
      delay_seconds    = COALESCE(?, delay_seconds),
      max_attempts     = COALESCE(?, max_attempts),
      priority         = COALESCE(?, priority)
    WHERE id = ?
  `).run(
    name ?? null,
    isActive !== undefined ? (isActive ? 1 : 0) : null,
    triggerChannel ? triggerChannel.toUpperCase() : null,
    triggerStatus ?? null, errorPattern ?? null,
    action ?? null, fallbackChannel ?? null,
    delaySeconds ?? null, maxAttempts ?? null, priority ?? null,
    id
  );
  const updated = db.prepare('SELECT * FROM retry_rules WHERE id=?').get(id);
  db.close();
  return updated;
}

function deleteRule(id) {
  const db = getDb();
  db.prepare('DELETE FROM retry_rules WHERE id=?').run(id);
  db.close();
}

// ── 실행 이력 ─────────────────────────────────────────────────────
function listExecutions({ tenantId = 'default', ruleId, status, page = 1, limit = 30 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, Math.max(1, parseInt(limit)));
  const off = (pg - 1) * lim;

  let where = 'WHERE e.tenant_id = ?';
  const params = [tenantId];
  if (ruleId) { where += ' AND e.rule_id = ?'; params.push(ruleId); }
  if (status) { where += ' AND e.status  = ?'; params.push(status); }

  const total = db.prepare(`SELECT COUNT(*) AS cnt FROM retry_executions e ${where}`).get(...params).cnt;
  const rows  = db.prepare(`
    SELECT e.*, r.name AS rule_name
    FROM retry_executions e
    LEFT JOIN retry_rules r ON r.id = e.rule_id
    ${where} ORDER BY e.created_at DESC LIMIT ? OFFSET ?
  `).all(...params, lim, off);
  db.close();
  return { data: rows, pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

// ── 핵심: 발송 실패 이벤트 처리 ───────────────────────────────────
/**
 * 발송 실패 시 호출 — 일치하는 규칙을 찾아 재발송 스케줄 등록
 * @param {object} failedLog  { id, tenantId, channel, recipient, status, errorMsg, attempt }
 * @returns {object|null} 매칭된 실행 항목 or null
 */
function handleSendFailure(failedLog) {
  const { id: logId, tenantId = 'default', channel, recipient, errorMsg = '', attempt = 1 } = failedLog;
  if (!logId) return null;   // 어느 발송 건인지 모르면 재발송할 내용을 찾을 수 없다

  const db    = getDb();
  const rules = db.prepare(`
    SELECT * FROM retry_rules
    WHERE tenant_id=? AND is_active=1
      AND (trigger_channel=? OR trigger_channel='ANY')
    ORDER BY priority
  `).all(tenantId, (channel || '').toUpperCase());

  // 이미 이 log_id 로 몇 번 시도했는지
  const prevAttempts = db.prepare(
    "SELECT COUNT(*) AS cnt FROM retry_executions WHERE log_id=? AND status != 'pending'"
  ).get(logId)?.cnt || 0;

  for (const rule of rules) {
    // 에러 패턴 필터
    if (rule.error_pattern && !errorMsg.includes(rule.error_pattern)) continue;
    // 최대 시도 초과
    if (prevAttempts >= rule.max_attempts) continue;

    const targetChannel = rule.action === 'fallback'
      ? rule.fallback_channel
      : channel;

    const scheduledAt = rule.delay_seconds > 0
      ? new Date(Date.now() + rule.delay_seconds * 1000).toISOString()
      : new Date().toISOString();

    const execId = db.prepare(`
      INSERT INTO retry_executions
        (rule_id,log_id,tenant_id,channel,recipient,attempt,status,scheduled_at)
      VALUES(?,?,?,?,?,?,?,?)
    `).run(rule.id, logId, tenantId, targetChannel, recipient,
           prevAttempts + 1, 'pending', scheduledAt).lastInsertRowid;

    const exec = db.prepare('SELECT * FROM retry_executions WHERE id=?').get(execId);
    db.close();
    logger.info('[RetryRule] 재발송 등록', { execId, ruleId: rule.id, channel: targetChannel, recipient });
    return exec;
  }

  db.close();
  return null;
}

/**
 * pending 상태 재발송 항목 처리 (jobScheduler 에서 cron 호출)
 * 실제 발송은 서비스 레이어로 위임 — 여기서는 콜백 패턴 사용
 */
async function processPendingRetries(sendFn) {
  const db   = getDb();
  const now  = new Date().toISOString();
  const rows = db.prepare(`
    SELECT * FROM retry_executions
    WHERE status='pending' AND scheduled_at <= ?
    LIMIT 50
  `).all(now);
  db.close();

  let processed = 0;
  for (const exec of rows) {
    try {
      await sendFn(exec);
      markExecution(exec.id, 'sent');
      processed++;
    } catch (err) {
      markExecution(exec.id, 'failed', err.message);
      // 이번 시도를 실패로 적은 뒤에 다음 시도를 등록해야 시도 횟수가 맞게 세어진다
      if (typeof err.afterMark === 'function') { try { err.afterMark(); } catch (e) { logger.error('[RetryRule] 다음 재발송 등록 실패', { error: e.message }); } }
      logger.error('[RetryRule] 재발송 실패', { execId: exec.id, error: err.message });
    }
  }
  return processed;
}

function markExecution(id, status, errorMsg = null) {
  const db = getDb();
  db.prepare(`
    UPDATE retry_executions SET status=?, executed_at=CURRENT_TIMESTAMP, error_msg=? WHERE id=?
  `).run(status, errorMsg, id);
  db.close();
}

// 통계
function getRuleStats(tenantId = 'default') {
  const db = getDb();
  const row = db.prepare(`
    SELECT
      COUNT(DISTINCT r.id)                                          AS total_rules,
      SUM(r.is_active)                                             AS active_rules,
      COUNT(e.id)                                                  AS total_executions,
      SUM(CASE WHEN e.status='sent'    THEN 1 ELSE 0 END)         AS sent,
      SUM(CASE WHEN e.status='failed'  THEN 1 ELSE 0 END)         AS failed,
      SUM(CASE WHEN e.status='pending' THEN 1 ELSE 0 END)         AS pending
    FROM retry_rules r
    LEFT JOIN retry_executions e ON e.rule_id = r.id
    WHERE r.tenant_id = ?
  `).get(tenantId);
  db.close();
  return row;
}

module.exports = {
  initRetryRuleTables,
  listRules, getRule, createRule, updateRule, deleteRule,
  listExecutions, handleSendFailure, processPendingRetries, markExecution,
  getRuleStats,
};
