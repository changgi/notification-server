// src/ratelimitv2/rateLimitV2Service.js  (v30)
// Rate Limit v2 — 슬라이딩 윈도우, 토큰 버킷, 동시 요청 제한, 엔드포인트별 규칙
'use strict';

const Database = require('better-sqlite3');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = path.join(__dirname, '../../data/notifications.db');
const getDb   = () => new Database(DB_PATH);

// 인메모리 토큰 버킷 + 슬라이딩 윈도우
const buckets      = new Map();  // key → { tokens, lastRefill }
const windowCounts = new Map();  // key → [timestamp, ...]
const concurrent   = new Map();  // key → count

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initRateLimitV2Tables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS rl_rules (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      name         TEXT    NOT NULL,
      key_type     TEXT    NOT NULL DEFAULT 'api_key',  -- api_key|ip|tenant|user|endpoint
      endpoint     TEXT,                -- 엔드포인트 패턴 (NULL=전체)
      algorithm    TEXT    NOT NULL DEFAULT 'sliding_window',  -- sliding_window|token_bucket|fixed_window
      limit_count  INTEGER NOT NULL DEFAULT 100,
      window_sec   INTEGER NOT NULL DEFAULT 60,         -- 윈도우 크기(초)
      burst_count  INTEGER DEFAULT 0,                   -- 버스트 허용량
      max_concurrent INTEGER DEFAULT 0,                 -- 0=제한없음
      block_duration_sec INTEGER DEFAULT 0,             -- 초과 시 차단 시간
      is_active    INTEGER DEFAULT 1,
      priority     INTEGER DEFAULT 0,                   -- 높을수록 먼저 적용
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS rl_violations (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      rule_id      INTEGER,
      key_value    TEXT    NOT NULL,    -- 식별자 (apiKey, IP 등)
      endpoint     TEXT,
      algorithm    TEXT,
      count        INTEGER DEFAULT 1,
      blocked_until DATETIME,
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS rl_allowlist (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id  TEXT    NOT NULL DEFAULT 'default',
      key_type   TEXT    NOT NULL DEFAULT 'api_key',
      key_value  TEXT    NOT NULL,
      reason     TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(tenant_id, key_type, key_value)
    );

    CREATE INDEX IF NOT EXISTS idx_rlr_tenant ON rl_rules(tenant_id, is_active);
    CREATE INDEX IF NOT EXISTS idx_rlv_key    ON rl_violations(key_value, created_at DESC);
  `);

  _seedDefaultRules(db);
  db.close();
  logger.info('[RateLimitV2] 테이블 초기화 완료');
}

// ── 메인 체크 함수 ────────────────────────────────────────────────
/**
 * 요청 허용 여부 확인
 * @returns {{ allowed: boolean, rule?, remaining?, resetAt?, retryAfter? }}
 */
function check({ tenantId = 'default', keyType = 'api_key', keyValue, endpoint } = {}) {
  if (!keyValue) return { allowed: true };

  // 1) 허용 목록 확인
  if (_isAllowlisted(tenantId, keyType, keyValue)) return { allowed: true, allowlisted: true };

  // 2) 차단 목록 확인
  const block = _getActiveBlock(tenantId, keyValue);
  if (block) {
    return { allowed: false, reason: 'blocked', blockedUntil: block.blocked_until, retryAfter: _secondsUntil(block.blocked_until) };
  }

  // 3) 규칙 적용 (우선순위 순)
  const db    = getDb();
  const rules = db.prepare(`
    SELECT * FROM rl_rules WHERE tenant_id=? AND is_active=1
      AND (key_type=? OR key_type='tenant')
      AND (endpoint IS NULL OR ? LIKE endpoint||'%')
    ORDER BY priority DESC, id
  `).all(tenantId, keyType, endpoint || '/');
  db.close();

  for (const rule of rules) {
    const result = _applyRule(rule, keyValue, endpoint);
    if (!result.allowed) {
      _recordViolation(tenantId, rule.id, keyValue, endpoint, rule.algorithm, rule.block_duration_sec);
      return { allowed: false, reason: 'rate_limited', rule: rule.name, retryAfter: result.retryAfter, remaining: 0 };
    }
    if (result.remaining !== undefined) {
      return { allowed: true, rule: rule.name, remaining: result.remaining, resetAt: result.resetAt };
    }
  }

  return { allowed: true };
}

// ── 알고리즘 구현 ─────────────────────────────────────────────────
function _applyRule(rule, keyValue, endpoint) {
  const key = `${rule.id}:${keyValue}`;
  const now = Date.now();

  switch (rule.algorithm) {
    case 'sliding_window': return _slidingWindow(key, rule.limit_count, rule.window_sec * 1000, now);
    case 'token_bucket':   return _tokenBucket(key, rule.limit_count, rule.window_sec, rule.burst_count || rule.limit_count, now);
    case 'fixed_window':   return _fixedWindow(key, rule.limit_count, rule.window_sec * 1000, now);
    default:               return { allowed: true };
  }
}

function _slidingWindow(key, limit, windowMs, now) {
  let timestamps = windowCounts.get(key) || [];
  // 윈도우 밖 제거
  timestamps = timestamps.filter(t => now - t < windowMs);
  if (timestamps.length >= limit) {
    const oldest    = timestamps[0];
    const retryAfter = Math.ceil((oldest + windowMs - now) / 1000);
    return { allowed: false, retryAfter };
  }
  timestamps.push(now);
  windowCounts.set(key, timestamps);
  return { allowed: true, remaining: limit - timestamps.length, resetAt: new Date(timestamps[0] + windowMs).toISOString() };
}

function _tokenBucket(key, ratePerSec, windowSec, burst, now) {
  let bucket = buckets.get(key) || { tokens: burst, lastRefill: now };
  const elapsed = (now - bucket.lastRefill) / 1000;
  const refill  = elapsed * (ratePerSec / windowSec);
  bucket.tokens = Math.min(burst, bucket.tokens + refill);
  bucket.lastRefill = now;

  if (bucket.tokens < 1) {
    const retryAfter = Math.ceil((1 - bucket.tokens) * windowSec / ratePerSec);
    return { allowed: false, retryAfter };
  }
  bucket.tokens -= 1;
  buckets.set(key, bucket);
  return { allowed: true, remaining: Math.floor(bucket.tokens) };
}

function _fixedWindow(key, limit, windowMs, now) {
  const windowId = Math.floor(now / windowMs);
  const fwKey    = `${key}:${windowId}`;
  const count    = (windowCounts.get(fwKey) || 0) + 1;
  if (count > limit) {
    const retryAfter = Math.ceil(((windowId + 1) * windowMs - now) / 1000);
    return { allowed: false, retryAfter };
  }
  windowCounts.set(fwKey, count);
  return { allowed: true, remaining: limit - count };
}

// ── 규칙 CRUD ─────────────────────────────────────────────────────
function listRules(tenantId = 'default') {
  const db   = getDb();
  const rows = db.prepare('SELECT * FROM rl_rules WHERE tenant_id=? ORDER BY priority DESC, created_at').all(tenantId);
  db.close();
  return rows;
}

function createRule({ tenantId = 'default', name, keyType = 'api_key', endpoint,
  algorithm = 'sliding_window', limitCount, windowSec = 60, burstCount = 0,
  maxConcurrent = 0, blockDurationSec = 0, priority = 0 }) {
  if (!name || !limitCount) throw new Error('name, limitCount 필수');
  const db = getDb();
  const id = db.prepare(`
    INSERT INTO rl_rules(tenant_id,name,key_type,endpoint,algorithm,limit_count,window_sec,burst_count,max_concurrent,block_duration_sec,priority)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)
  `).run(tenantId, name, keyType, endpoint || null, algorithm, limitCount, windowSec, burstCount, maxConcurrent, blockDurationSec, priority).lastInsertRowid;
  const r = db.prepare('SELECT * FROM rl_rules WHERE id=?').get(id);
  db.close();
  return r;
}

function deleteRule(id) { const db = getDb(); db.prepare('DELETE FROM rl_rules WHERE id=?').run(id); db.close(); }

// ── 허용 목록 ─────────────────────────────────────────────────────
function addToAllowlist(tenantId, keyType, keyValue, reason = '') {
  const db = getDb();
  db.prepare('INSERT OR IGNORE INTO rl_allowlist(tenant_id,key_type,key_value,reason) VALUES(?,?,?,?)').run(tenantId, keyType, keyValue, reason);
  db.close();
}

function removeFromAllowlist(tenantId, keyType, keyValue) {
  const db = getDb();
  db.prepare('DELETE FROM rl_allowlist WHERE tenant_id=? AND key_type=? AND key_value=?').run(tenantId, keyType, keyValue);
  db.close();
}

function getViolations({ tenantId = 'default', page = 1, limit = 30 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;
  const total = db.prepare('SELECT COUNT(*) AS cnt FROM rl_violations WHERE tenant_id=?').get(tenantId).cnt;
  const rows  = db.prepare('SELECT * FROM rl_violations WHERE tenant_id=? ORDER BY created_at DESC LIMIT ? OFFSET ?').all(tenantId, lim, off);
  db.close();
  return { data: rows, pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(*) AS total_rules, SUM(is_active) AS active_rules,
      (SELECT COUNT(*) FROM rl_violations WHERE tenant_id=?) AS total_violations,
      (SELECT COUNT(*) FROM rl_allowlist WHERE tenant_id=?) AS allowlisted
    FROM rl_rules WHERE tenant_id=?
  `).get(tenantId, tenantId, tenantId);
  db.close();
  return { ...row, memBuckets: buckets.size, memWindows: windowCounts.size };
}

// ── 미들웨어 팩토리 ───────────────────────────────────────────────
function middleware(keyExtractor = (req) => req.headers['authorization']?.replace('Bearer ', '') || req.ip) {
  return (req, res, next) => {
    const keyValue = keyExtractor(req);
    const result   = check({
      tenantId: req.tenantId || 'default',
      keyType : 'api_key',
      keyValue,
      endpoint: req.path,
    });

    if (!result.allowed) {
      res.setHeader('X-RateLimit-Remaining', '0');
      if (result.retryAfter) res.setHeader('Retry-After', String(result.retryAfter));
      return res.status(429).json({
        success: false, message: '요청 한도 초과', reason: result.reason,
        retryAfter: result.retryAfter,
      });
    }

    if (result.remaining !== undefined) res.setHeader('X-RateLimit-Remaining', String(result.remaining));
    if (result.resetAt) res.setHeader('X-RateLimit-Reset', result.resetAt);
    next();
  };
}

// ── 유틸 ─────────────────────────────────────────────────────────
function _isAllowlisted(tenantId, keyType, keyValue) {
  const db  = getDb();
  const row = db.prepare('SELECT id FROM rl_allowlist WHERE tenant_id=? AND key_type=? AND key_value=?').get(tenantId, keyType, keyValue);
  db.close();
  return !!row;
}

function _getActiveBlock(tenantId, keyValue) {
  const db  = getDb();
  const row = db.prepare(`SELECT * FROM rl_violations WHERE tenant_id=? AND key_value=? AND blocked_until > datetime('now') ORDER BY created_at DESC LIMIT 1`).get(tenantId, keyValue);
  db.close();
  return row || null;
}

function _recordViolation(tenantId, ruleId, keyValue, endpoint, algorithm, blockSec) {
  try {
    const db          = getDb();
    const blockedUntil = blockSec > 0 ? new Date(Date.now() + blockSec * 1000).toISOString() : null;
    db.prepare('INSERT INTO rl_violations(tenant_id,rule_id,key_value,endpoint,algorithm,blocked_until) VALUES(?,?,?,?,?,?)').run(tenantId, ruleId, keyValue, endpoint, algorithm, blockedUntil);
    db.close();
  } catch {}
}

function _secondsUntil(isoDate) {
  if (!isoDate) return 0;
  return Math.max(0, Math.ceil((new Date(isoDate) - Date.now()) / 1000));
}

function _seedDefaultRules(db) {
  const count = db.prepare("SELECT COUNT(*) AS cnt FROM rl_rules WHERE tenant_id='default'").get().cnt;
  if (count > 0) return;
  const defaults = [
    { name: '전역 API Key 제한',      keyType:'api_key',  algorithm:'sliding_window', limitCount:600,  windowSec:60,  priority:10 },
    { name: 'IP 제한 (관대)',         keyType:'ip',        algorithm:'sliding_window', limitCount:1000, windowSec:60,  priority:5  },
    { name: '발송 API 제한',          keyType:'api_key',  algorithm:'token_bucket',   limitCount:60,   windowSec:60,  endpoint:'/api/sms', priority:20 },
    { name: 'AI Composer 제한',       keyType:'api_key',  algorithm:'fixed_window',   limitCount:20,   windowSec:60,  endpoint:'/api/ai-composer', priority:20 },
  ];
  const ins = db.prepare(`INSERT OR IGNORE INTO rl_rules(tenant_id,name,key_type,algorithm,limit_count,window_sec,endpoint,priority) VALUES('default',?,?,?,?,?,?,?)`);
  defaults.forEach(r => ins.run(r.name, r.keyType, r.algorithm, r.limitCount, r.windowSec, r.endpoint || null, r.priority));
}

module.exports = {
  initRateLimitV2Tables,
  check, middleware,
  listRules, createRule, deleteRule,
  addToAllowlist, removeFromAllowlist,
  getViolations, getStats,
};
