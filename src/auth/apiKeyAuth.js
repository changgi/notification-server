// src/auth/apiKeyAuth.js
const crypto = require('crypto');
const db = require('../db/database');
const logger = require('../utils/logger');

// ── API Key 테이블 초기화 ──────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS api_keys (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    key_hash    TEXT NOT NULL UNIQUE,
    key_prefix  TEXT NOT NULL,           -- 식별용 앞 8자 (평문)
    scopes      TEXT DEFAULT 'all',      -- JSON 배열: ["sms","email","admin"]
    rate_limit  INTEGER DEFAULT 100,     -- 분당 허용 건수
    is_active   INTEGER DEFAULT 1,
    last_used   DATETIME,
    expires_at  DATETIME,               -- NULL = 무기한
    created_at  DATETIME DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE IF NOT EXISTS api_key_usage (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    key_id     INTEGER NOT NULL,
    endpoint   TEXT,
    method     TEXT,
    status     INTEGER,
    created_at DATETIME DEFAULT (datetime('now','localtime'))
  );

  CREATE INDEX IF NOT EXISTS idx_api_keys_hash   ON api_keys(key_hash);
  CREATE INDEX IF NOT EXISTS idx_api_keys_active ON api_keys(is_active);
  CREATE INDEX IF NOT EXISTS idx_usage_key       ON api_key_usage(key_id);
  CREATE INDEX IF NOT EXISTS idx_usage_created   ON api_key_usage(created_at);
`);

// 환경변수 마스터 키 (관리용)
const MASTER_KEY = process.env.MASTER_API_KEY || 'dev-master-key-change-in-production';

/**
 * 새 API Key 생성
 * @returns {{ rawKey, prefix, keyHash }}
 */
function generateApiKey() {
  const raw = 'nk_' + crypto.randomBytes(32).toString('hex');
  const prefix = raw.slice(0, 10);
  const hash = crypto.createHash('sha256').update(raw).digest('hex');
  return { rawKey: raw, prefix, keyHash: hash };
}

/**
 * API Key 등록
 */
function createApiKey({ name, scopes = ['all'], rateLimit = 100, expiresAt = null }) {
  const { rawKey, prefix, keyHash } = generateApiKey();

  const stmt = db.prepare(`
    INSERT INTO api_keys (name, key_hash, key_prefix, scopes, rate_limit, expires_at)
    VALUES (@name, @keyHash, @prefix, @scopes, @rateLimit, @expiresAt)
  `);
  const result = stmt.run({
    name, keyHash, prefix,
    scopes: JSON.stringify(scopes),
    rateLimit,
    expiresAt: expiresAt || null,
  });

  return { id: result.lastInsertRowid, name, rawKey, prefix, scopes, rateLimit, expiresAt };
}

/**
 * API Key 해시로 조회
 */
function findKeyByHash(hash) {
  const row = db.prepare(`
    SELECT * FROM api_keys
    WHERE key_hash = ? AND is_active = 1
      AND (expires_at IS NULL OR expires_at > datetime('now','localtime'))
  `).get(hash);
  if (row?.scopes) row.scopes = JSON.parse(row.scopes);
  return row;
}

/**
 * API Key 비활성화
 */
function revokeApiKey(id) {
  db.prepare("UPDATE api_keys SET is_active = 0 WHERE id = ?").run(id);
}

/**
 * API Key 목록
 */
function listApiKeys() {
  return db.prepare("SELECT id, name, key_prefix, scopes, rate_limit, is_active, last_used, expires_at, created_at FROM api_keys ORDER BY created_at DESC").all()
    .map(row => { if (row.scopes) row.scopes = JSON.parse(row.scopes); return row; });
}

/**
 * 사용 이력 기록
 */
function logUsage(keyId, { endpoint, method, status }) {
  db.prepare(`
    INSERT INTO api_key_usage (key_id, endpoint, method, status) VALUES (?, ?, ?, ?)
  `).run(keyId, endpoint, method, status);
  db.prepare("UPDATE api_keys SET last_used = datetime('now','localtime') WHERE id = ?").run(keyId);
}

/**
 * 분당 사용량 확인
 */
function getMinuteUsage(keyId) {
  const row = db.prepare(`
    SELECT COUNT(*) as cnt FROM api_key_usage
    WHERE key_id = ? AND created_at >= datetime('now','-1 minute','localtime')
  `).get(keyId);
  return row.cnt;
}

// ── Express 미들웨어 ──────────────────────────

/**
 * API Key 인증 미들웨어
 * Header: Authorization: Bearer nk_xxxx
 * 또는 Query:  ?api_key=nk_xxxx
 */
function requireApiKey(scopeRequired = null) {
  return (req, res, next) => {
    // 마스터 키 우회
    const authHeader = req.headers['authorization'] || '';
    const rawKey = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7)
      : req.query.api_key;

    if (!rawKey) {
      return res.status(401).json({
        success: false,
        message: 'API Key가 필요합니다. Authorization: Bearer <key> 헤더를 포함해주세요.',
      });
    }

    // 마스터 키
    if (rawKey === MASTER_KEY) {
      req.apiKey = { id: 0, name: 'master', scopes: ['all'], rateLimit: 9999 };
      return next();
    }

    const hash = crypto.createHash('sha256').update(rawKey).digest('hex');
    const keyRecord = findKeyByHash(hash);

    if (!keyRecord) {
      return res.status(403).json({ success: false, message: '유효하지 않거나 만료된 API Key입니다.' });
    }

    // 스코프 체크
    if (scopeRequired && !keyRecord.scopes.includes('all') && !keyRecord.scopes.includes(scopeRequired)) {
      return res.status(403).json({ success: false, message: `이 API Key는 '${scopeRequired}' 권한이 없습니다.` });
    }

    // Rate limit 체크
    const usage = getMinuteUsage(keyRecord.id);
    if (usage >= keyRecord.rate_limit) {
      return res.status(429).json({
        success: false,
        message: `API Key 분당 한도(${keyRecord.rate_limit}건)를 초과했습니다.`,
      });
    }

    req.apiKey = keyRecord;
    logUsage(keyRecord.id, { endpoint: req.path, method: req.method, status: 200 });
    next();
  };
}

module.exports = {
  requireApiKey, createApiKey, revokeApiKey,
  listApiKeys, generateApiKey, logUsage,
};
