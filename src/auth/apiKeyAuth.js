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

// 키가 속한 테넌트. 'default' 는 운영자 키(테넌트를 X-Tenant-ID 로 고를 수 있음),
// 그 밖의 값은 그 테넌트 전용 키다.
if (!db.prepare("SELECT 1 FROM pragma_table_info('api_keys') WHERE name='tenant_id'").get()) {
  db.exec("ALTER TABLE api_keys ADD COLUMN tenant_id TEXT DEFAULT 'default'");
}

// ── 마스터 키 ─────────────────────────────────
// 환경 변수 MASTER_API_KEY 로만 정한다. 소스나 예시 파일에 적힌 값은 누구나 알 수 있으므로
// 마스터 키로 인정하지 않는다.
//   - 운영(NODE_ENV=production): 키가 없거나 예시 값이면 서버를 띄우지 않는다.
//   - 그 밖(개발·테스트)       : 이번 실행에서만 쓰는 무작위 키를 만들어 콘솔에 한 번 보여 준다.
const PLACEHOLDER_KEYS = new Set([
  'change-me-to-a-strong-random-secret',        // .env.example
  'dev-master-key-change-in-production',        // 이전 버전의 기본값
  'change-this-to-long-random-string-32chars',  // 문서 예시
]);
function resolveMasterKey() {
  const configured = (process.env.MASTER_API_KEY || '').trim();
  if (configured && !PLACEHOLDER_KEYS.has(configured)) return configured;

  const why = configured ? '예시 값 그대로입니다' : '설정되지 않았습니다';
  if (process.env.NODE_ENV === 'production') {
    throw new Error(`MASTER_API_KEY 가 ${why}. 운영 환경에서는 직접 만든 값이 필요합니다 (예: openssl rand -hex 32).`);
  }
  const generated = 'nk_dev_' + crypto.randomBytes(24).toString('hex');
  // 로그 파일에 남지 않도록 logger 가 아니라 콘솔에만 출력한다
  console.warn(`\n[보안] MASTER_API_KEY 가 ${why}. 이번 실행에서만 쓰는 임시 마스터 키를 만들었습니다:\n\n    ${generated}\n\n  고정된 키를 쓰려면 .env 에 MASTER_API_KEY 를 설정하세요.\n`);
  return generated;
}
const MASTER_KEY = resolveMasterKey();

// 비밀 키 비교는 길이·앞자리에 따라 걸리는 시간이 달라지지 않게 상수 시간으로 한다
function safeEqual(a, b) {
  const ba = Buffer.from(String(a == null ? '' : a));
  const bb = Buffer.from(String(b == null ? '' : b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/**
 * 키 문자열을 검증한다 (HTTP 가 아닌 곳 — 예: WebSocket — 에서 쓴다).
 * @returns {{ isOperator: boolean, tenantId: string, scopes: string[] } | null}
 */
function authenticateKey(rawKey) {
  if (!rawKey) return null;
  if (safeEqual(rawKey, MASTER_KEY)) return { isOperator: true, tenantId: 'default', scopes: ['all'] };
  const record = findKeyByHash(crypto.createHash('sha256').update(rawKey).digest('hex'));
  if (!record) return null;
  const tenantId = record.tenant_id || 'default';
  return { isOperator: tenantId === 'default', tenantId, scopes: record.scopes };
}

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

// DB 의 scopes 값(JSON 배열 또는 예전 형식의 일반 문자열)을 항상 배열로 돌려준다
function parseScopes(value) {
  if (Array.isArray(value)) return value;
  if (!value) return ['all'];
  try { const v = JSON.parse(value); return Array.isArray(v) ? v : [String(v)]; }
  catch { return String(value).split(',').map(x => x.trim()).filter(Boolean); }
}

/**
 * API Key 등록
 */
function createApiKey({ name, scopes = ['all'], rateLimit = 100, expiresAt = null, tenantId = 'default' }) {
  // scopes 는 'sms' / 'sms,email' / ['sms','email'] 모두 받아 배열로 저장한다
  if (typeof scopes === 'string') scopes = scopes.split(',').map(s => s.trim()).filter(Boolean);
  if (!Array.isArray(scopes) || !scopes.length) scopes = ['all'];
  const { rawKey, prefix, keyHash } = generateApiKey();

  const stmt = db.prepare(`
    INSERT INTO api_keys (name, key_hash, key_prefix, scopes, rate_limit, expires_at, tenant_id)
    VALUES (@name, @keyHash, @prefix, @scopes, @rateLimit, @expiresAt, @tenantId)
  `);
  const result = stmt.run({
    name, keyHash, prefix,
    scopes: JSON.stringify(scopes),
    rateLimit,
    expiresAt: expiresAt || null,
    tenantId: tenantId || 'default',
  });

  // key 가 정식 필드. rawKey 는 이전 응답과의 호환용 별칭.
  return { id: result.lastInsertRowid, name, key: rawKey, rawKey, prefix, scopes, rateLimit, expiresAt, tenantId: tenantId || 'default' };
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
  if (row) row.scopes = parseScopes(row.scopes);
  return row;
}

/**
 * API Key 비활성화
 */
// tenantId 를 주면 그 테넌트의 키만 폐기한다. 폐기했으면 true.
function revokeApiKey(id, tenantId = null) {
  const r = tenantId
    ? db.prepare("UPDATE api_keys SET is_active = 0 WHERE id = ? AND tenant_id = ?").run(id, tenantId)
    : db.prepare("UPDATE api_keys SET is_active = 0 WHERE id = ?").run(id);
  return r.changes > 0;
}

/**
 * API Key 목록
 */
// tenantId 를 주면 그 테넌트의 키만 돌려준다
function listApiKeys(tenantId = null) {
  const sql = "SELECT id, name, key_prefix, scopes, rate_limit, is_active, last_used, expires_at, created_at, tenant_id FROM api_keys";
  return (tenantId
    ? db.prepare(sql + " WHERE tenant_id = ? ORDER BY created_at DESC").all(tenantId)
    : db.prepare(sql + " ORDER BY created_at DESC").all())
    .map(row => { row.scopes = parseScopes(row.scopes); return row; });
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
const { ownsResource } = require('../tenant/ownershipGuard');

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
    if (safeEqual(rawKey, MASTER_KEY)) {
      req.apiKey = { id: 0, name: 'master', scopes: ['all'], rateLimit: 9999, tenant_id: 'default', isOperator: true };
      if (!ownsResource(req)) return res.status(404).json({ success: false, message: '대상을 찾을 수 없습니다' });
      return next();
    }

    const hash = crypto.createHash('sha256').update(rawKey).digest('hex');
    const keyRecord = findKeyByHash(hash);

    if (!keyRecord) {
      return res.status(401).json({ success: false, message: '유효하지 않거나 만료된 API Key입니다.' });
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

    // 테넌트 전용 키는 자기 테넌트 밖으로 나갈 수 없다.
    // (tenantMiddleware 가 X-Tenant-ID 헤더로 먼저 정해 둔 값을 키의 테넌트로 덮어쓴다.)
    const boundTenant = keyRecord.tenant_id || 'default';
    keyRecord.isOperator = boundTenant === 'default';
    if (!keyRecord.isOperator) {
      const asked = req.headers['x-tenant-id'];
      if (asked && asked !== boundTenant) {
        return res.status(403).json({ success: false, message: `이 API Key는 테넌트 '${boundTenant}' 전용입니다.` });
      }
      const tenant = require('../tenant/tenantService').getTenant(boundTenant);
      if (!tenant || !tenant.is_active) {
        return res.status(403).json({ success: false, message: '비활성화되었거나 없는 테넌트의 API Key입니다.' });
      }
      req.tenantId = boundTenant;
      req.tenant = tenant;
      require('../tenant/tenantContext').setCurrentTenantId(boundTenant);
    }

    // URL 로 지목한 자원이 다른 테넌트의 것이면 없는 것으로 답한다.
    if (!ownsResource(req)) return res.status(404).json({ success: false, message: '대상을 찾을 수 없습니다' });

    req.apiKey = keyRecord;
    logUsage(keyRecord.id, { endpoint: req.path, method: req.method, status: 200 });
    next();
  };
}

/**
 * 운영자 전용 미들웨어 (requireApiKey 뒤에 둔다).
 * 테넌트 전용 키로는 테넌트 자체를 만들거나 지우는 등의 전역 관리 작업을 할 수 없다.
 */
function requireOperator(req, res, next) {
  if (req.apiKey && req.apiKey.isOperator) return next();
  return res.status(403).json({ success: false, message: '운영자 키(마스터 키 또는 default 테넌트 키)가 필요합니다.' });
}

module.exports = {
  requireApiKey, requireOperator, authenticateKey, createApiKey, revokeApiKey,
  listApiKeys, generateApiKey, logUsage,
};
