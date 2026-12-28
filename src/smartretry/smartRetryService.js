// src/smartretry/smartRetryService.js  (v27)
// 스마트 재발송 — 실패 원인 분류 + AI 기반 재시도 전략 + 채널 대체
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 실패 분류 사전 ─────────────────────────────────────────────────
const FAILURE_PATTERNS = {
  // 재시도 가능
  retryable: {
    timeout         : { pattern: /timeout|timed.?out/i,         delay: 60,   maxRetries: 3 },
    rate_limit      : { pattern: /rate.?limit|429|too many/i,   delay: 300,  maxRetries: 5 },
    server_error    : { pattern: /5\d\d|server error|internal/i, delay: 120,  maxRetries: 3 },
    network_error   : { pattern: /network|connection|ECONNREF/i, delay: 30,   maxRetries: 4 },
    queue_full      : { pattern: /queue.?full|busy/i,            delay: 60,   maxRetries: 3 },
  },
  // 재시도 불가
  permanent: {
    invalid_address : { pattern: /invalid.?(email|address|phone)|not.?exist|no.?such/i },
    unsubscribed    : { pattern: /unsubscrib|opt.?out|blocked/i },
    spam_block      : { pattern: /spam|blacklist|dmarc|spf fail/i },
    credential_error: { pattern: /invalid.?key|auth|credential|401|403/i },
    content_rejected: { pattern: /content.?reject|policy.?violat/i },
  },
};

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initSmartRetryTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS smart_retry_queue (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id     TEXT    NOT NULL DEFAULT 'default',
      original_log_id INTEGER,          -- send_logs.id
      channel       TEXT    NOT NULL,
      recipient     TEXT    NOT NULL,
      subject       TEXT,
      content       TEXT,
      template_id   INTEGER,
      failure_code  TEXT,               -- 실패 분류 코드
      failure_msg   TEXT,               -- 원래 오류 메시지
      strategy      TEXT    DEFAULT 'exponential',  -- immediate|fixed|exponential|jitter
      attempt_count INTEGER DEFAULT 0,
      max_attempts  INTEGER DEFAULT 3,
      next_retry_at DATETIME,
      last_attempt_at DATETIME,
      status        TEXT    DEFAULT 'pending',  -- pending|retrying|success|failed|cancelled|promoted
      promoted_to   TEXT,               -- 채널 변경 시 대체 채널
      result        TEXT,               -- JSON 최종 결과
      created_at    DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_srq_tenant ON smart_retry_queue(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_srq_status ON smart_retry_queue(status);
    CREATE INDEX IF NOT EXISTS idx_srq_next   ON smart_retry_queue(next_retry_at);
  `);
  db.close();
  logger.info('[SmartRetry] 테이블 초기화 완료');
}

// ── 실패 분류 ─────────────────────────────────────────────────────
function classifyFailure(errorMsg = '') {
  // 재시도 가능 패턴 체크
  for (const [code, cfg] of Object.entries(FAILURE_PATTERNS.retryable)) {
    if (cfg.pattern.test(errorMsg)) {
      return { code, retryable: true, delay: cfg.delay, maxRetries: cfg.maxRetries };
    }
  }
  // 영구 실패 패턴 체크
  for (const [code] of Object.entries(FAILURE_PATTERNS.permanent)) {
    if (FAILURE_PATTERNS.permanent[code].pattern.test(errorMsg)) {
      return { code, retryable: false, delay: 0, maxRetries: 0 };
    }
  }
  // 기본: 1회 재시도
  return { code: 'unknown', retryable: true, delay: 300, maxRetries: 1 };
}

// ── 재시도 큐 추가 ─────────────────────────────────────────────────
function enqueue({
  tenantId = 'default', originalLogId, channel, recipient,
  subject, content, templateId, errorMsg,
  strategy = 'exponential', maxAttempts,
}) {
  if (!channel || !recipient) throw new Error('channel, recipient 필수');
  const failure    = classifyFailure(errorMsg);
  if (!failure.retryable) {
    logger.info('[SmartRetry] 영구 실패 — 재시도 생략', { code: failure.code, recipient });
    return { queued: false, reason: failure.code };
  }

  const maxAtt    = maxAttempts || failure.maxRetries;
  const nextRetry = new Date(Date.now() + failure.delay * 1000).toISOString();

  const db = getDb();
  const id = db.prepare(`
    INSERT INTO smart_retry_queue
      (tenant_id,original_log_id,channel,recipient,subject,content,template_id,
       failure_code,failure_msg,strategy,max_attempts,next_retry_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(tenantId, originalLogId || null, channel.toUpperCase(), recipient,
         subject || null, content || null, templateId || null,
         failure.code, errorMsg || null, strategy, maxAtt, nextRetry).lastInsertRowid;
  db.close();

  logger.info('[SmartRetry] 큐 추가', { id, recipient, failureCode: failure.code, nextRetry });
  return { queued: true, retryId: id, failureCode: failure.code, nextRetry };
}

// ── 재시도 실행 ────────────────────────────────────────────────────
async function processRetries(tenantId = 'default') {
  const db  = getDb();
  const now = new Date().toISOString();
  const due = db.prepare(`
    SELECT * FROM smart_retry_queue
    WHERE tenant_id=? AND status='pending' AND next_retry_at <= ?
      AND attempt_count < max_attempts
    ORDER BY next_retry_at ASC LIMIT 50
  `).all(tenantId, now);
  db.close();

  const results = [];
  for (const item of due) {
    results.push(await _executeRetry(item));
  }
  return results;
}

async function _executeRetry(item) {
  const db = getDb();
  db.prepare("UPDATE smart_retry_queue SET status='retrying', last_attempt_at=CURRENT_TIMESTAMP, attempt_count=attempt_count+1 WHERE id=?").run(item.id);
  db.close();

  try {
    let result;
    const ch = item.channel;

    if (ch === 'EMAIL') {
      result = await require('../services/dispatch').send({ channel: 'EMAIL', isRetry: true, tenantId: item.tenant_id, to: item.recipient, subject: item.subject || '알림', html: item.content || '' });
    } else if (ch === 'SMS') {
      result = await require('../services/dispatch').send({ channel: 'SMS', isRetry: true, tenantId: item.tenant_id, to: item.recipient, content: item.content || '' });
    }

    // 성공
    const db2 = getDb();
    db2.prepare("UPDATE smart_retry_queue SET status='success', result=? WHERE id=?")
      .run(JSON.stringify({ success: true }), item.id);
    db2.close();
    logger.info('[SmartRetry] 재시도 성공', { id: item.id, recipient: item.recipient });
    return { retryId: item.id, status: 'success', channel: ch };

  } catch (err) {
    const newAttempts = (item.attempt_count || 0) + 1;
    const maxed       = newAttempts >= item.max_attempts;

    if (maxed) {
      // 채널 프로모션: 이메일 실패 → SMS 대체
      // 같은 채널로는 더 시도하지 않는다. 다른 채널(이메일↔문자)의 주소를 연락처에서 찾을 수 있으면 그쪽으로 한 번 보낸다.
      const promoted = _promoteChannel(item.channel);
      const altAddress = promoted && require('../contacts/alternateAddress').findAlternateAddress(item.tenant_id, item.recipient, promoted);
      let outcome;
      if (altAddress) {
        try {
          await require('../services/dispatch').send({
            channel: promoted, isRetry: true, tenantId: item.tenant_id, to: altAddress, subject: item.subject || '알림',
            content: promoted === 'SMS' ? (item.content || '') : undefined, html: promoted === 'EMAIL' ? (item.content || '') : undefined,
          });
          outcome = { status: 'promoted', result: { promoted: true, toChannel: promoted, toAddress: altAddress } };
        } catch (e) {
          outcome = { status: 'failed', result: { error: err.message, promotionError: e.message, toChannel: promoted } };
        }
      } else {
        outcome = { status: 'failed', result: { error: err.message, note: promoted ? `${promoted} 주소를 연락처에서 찾지 못해 채널을 바꾸지 못함` : undefined } };
      }
      const db2 = getDb();
      db2.prepare('UPDATE smart_retry_queue SET status=?, promoted_to=?, result=? WHERE id=?')
        .run(outcome.status, outcome.status === 'promoted' ? promoted : null, JSON.stringify(outcome.result), item.id);
      db2.close();
      logger.info('[SmartRetry] 최대 시도 도달', { id: item.id, status: outcome.status, toChannel: promoted });
      return outcome.status === 'promoted'
        ? { retryId: item.id, status: 'promoted', toChannel: promoted, toAddress: altAddress }
        : { retryId: item.id, status: 'failed', error: err.message };
    }

    // 다음 재시도 시각 계산
    const delay    = _computeDelay(item.strategy, newAttempts);
    const nextTime = new Date(Date.now() + delay * 1000).toISOString();
    const db2      = getDb();
    db2.prepare("UPDATE smart_retry_queue SET status='pending', next_retry_at=?, result=? WHERE id=?")
      .run(nextTime, JSON.stringify({ lastError: err.message, attempt: newAttempts }), item.id);
    db2.close();
    return { retryId: item.id, status: 'rescheduled', nextRetry: nextTime };
  }
}

// ── 큐 관리 ──────────────────────────────────────────────────────
function listQueue({ tenantId = 'default', status, channel, page = 1, limit = 30 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;
  const conds  = ['tenant_id=?'];
  const params = [tenantId];
  if (status)  { conds.push('status=?');  params.push(status); }
  if (channel) { conds.push('channel=?'); params.push(channel.toUpperCase()); }
  const where = 'WHERE ' + conds.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS cnt FROM smart_retry_queue ${where}`).get(...params).cnt;
  const rows  = db.prepare(`SELECT * FROM smart_retry_queue ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
    .all(...params, lim, off);
  db.close();
  return { data: rows, pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

function cancel(retryId) {
  const db = getDb();
  db.prepare("UPDATE smart_retry_queue SET status='cancelled' WHERE id=?").run(retryId);
  db.close();
}

function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(*) AS total,
      SUM(status='pending')   AS pending,
      SUM(status='success')   AS success,
      SUM(status='failed')    AS failed,
      SUM(status='promoted')  AS promoted,
      SUM(status='cancelled') AS cancelled,
      AVG(attempt_count)      AS avg_attempts
    FROM smart_retry_queue WHERE tenant_id=?
  `).get(tenantId);
  db.close();
  return { ...row, avg_attempts: row.avg_attempts ? +row.avg_attempts.toFixed(1) : 0 };
}

// ── 유틸 ─────────────────────────────────────────────────────────
function _computeDelay(strategy, attempt) {
  switch (strategy) {
    case 'immediate'   : return 5;
    case 'fixed'       : return 300;
    case 'exponential' : return Math.min(3600, 60 * Math.pow(2, attempt - 1));
    case 'jitter'      : return Math.floor(60 * Math.pow(2, attempt - 1) * (0.5 + Math.random() * 0.5));
    default            : return 300;
  }
}

function _promoteChannel(channel) {
  const fallbacks = { EMAIL: 'SMS', SMS: 'KAKAO', KAKAO: null };
  return fallbacks[channel] || null;
}

module.exports = {
  initSmartRetryTables,
  classifyFailure, enqueue, processRetries,
  listQueue, cancel, getStats,
};
