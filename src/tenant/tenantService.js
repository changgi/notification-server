// src/tenant/tenantService.js
/**
 * 멀티테넌트(조직별 격리) 지원
 *
 * 구조:
 * - 테넌트(조직)마다 고유 ID, API Key 스코프, 발송 한도, 허용 Provider 설정
 * - 모든 send_logs / templates / scheduled_jobs / blocklist 에 tenant_id 컬럼 추가
 * - 테넌트는 자신의 데이터만 조회/수정 가능
 * - 마스터 키: 모든 테넌트 데이터 접근 가능
 */

const db     = require('../db/database');
const crypto = require('crypto');
const logger = require('../utils/logger');

// ── DB 초기화 (테넌트 테이블 생성) ───────────
function initTenantTables() {
  db.exec(`
    -- 테넌트 테이블
    CREATE TABLE IF NOT EXISTS tenants (
      id            TEXT PRIMARY KEY,
      name          TEXT NOT NULL,
      description   TEXT,
      is_active     INTEGER DEFAULT 1,
      -- 발송 한도 (일간)
      daily_limit_sms   INTEGER DEFAULT 1000,
      daily_limit_email INTEGER DEFAULT 5000,
      daily_limit_kakao INTEGER DEFAULT 2000,
      -- 허용 Provider (JSON 배열)
      allowed_providers TEXT DEFAULT '["sens","smtp","sendgrid","ses","kakao_alimtalk"]',
      -- 허용 채널
      allowed_channels  TEXT DEFAULT '["SMS","EMAIL","KAKAO"]',
      -- 설정 (JSON)
      settings      TEXT DEFAULT '{}',
      created_at    DATETIME DEFAULT (datetime('now','localtime')),
      updated_at    DATETIME DEFAULT (datetime('now','localtime'))
    );

    -- 기존 테이블에 tenant_id 컬럼 추가 (이미 있으면 무시)
    -- SQLite는 ALTER TABLE ADD COLUMN만 지원
    -- send_logs
    CREATE TABLE IF NOT EXISTS _tenant_migration (done INTEGER DEFAULT 0);
  `);

  // 마이그레이션: 컬럼 추가 (멱등)
  const migrated = db.prepare('SELECT done FROM _tenant_migration').get();
  if (!migrated || !migrated.done) {
    try { db.exec(`ALTER TABLE send_logs      ADD COLUMN tenant_id TEXT DEFAULT 'default'`); } catch {}
    try { db.exec(`ALTER TABLE templates      ADD COLUMN tenant_id TEXT DEFAULT 'default'`); } catch {}
    try { db.exec(`ALTER TABLE scheduled_jobs ADD COLUMN tenant_id TEXT DEFAULT 'default'`); } catch {}
    try { db.exec(`ALTER TABLE blocklist      ADD COLUMN tenant_id TEXT DEFAULT 'default'`); } catch {}
    try { db.exec(`ALTER TABLE api_keys       ADD COLUMN tenant_id TEXT DEFAULT 'default'`); } catch {}

    // 인덱스
    try { db.exec(`CREATE INDEX IF NOT EXISTS idx_send_logs_tenant ON send_logs(tenant_id)`); } catch {}
    try { db.exec(`CREATE INDEX IF NOT EXISTS idx_templates_tenant ON templates(tenant_id)`); } catch {}

    // 기본 테넌트 등록
    db.prepare(`
      INSERT OR IGNORE INTO tenants (id, name, description)
      VALUES ('default', '기본 조직', '기본 테넌트 (마이그레이션 이전 데이터)')
    `).run();

    db.prepare(`INSERT OR REPLACE INTO _tenant_migration (done) VALUES (1)`).run();
    logger.info('[Tenant] 멀티테넌트 마이그레이션 완료');
  }
}

// ── CRUD ─────────────────────────────────────

function createTenant({ name, description, dailyLimitSms, dailyLimitEmail, dailyLimitKakao, allowedProviders, allowedChannels, settings }) {
  const id = `t_${crypto.randomBytes(6).toString('hex')}`;

  db.prepare(`
    INSERT INTO tenants (id, name, description, daily_limit_sms, daily_limit_email, daily_limit_kakao,
                         allowed_providers, allowed_channels, settings)
    VALUES (@id, @name, @description, @dailyLimitSms, @dailyLimitEmail, @dailyLimitKakao,
            @allowedProviders, @allowedChannels, @settings)
  `).run({
    id, name,
    description:      description      || null,
    dailyLimitSms:    dailyLimitSms    || 1000,
    dailyLimitEmail:  dailyLimitEmail  || 5000,
    dailyLimitKakao:  dailyLimitKakao  || 2000,
    allowedProviders: JSON.stringify(allowedProviders || ['sens','smtp','sendgrid','ses','kakao_alimtalk']),
    allowedChannels:  JSON.stringify(allowedChannels  || ['SMS','EMAIL','KAKAO']),
    settings:         JSON.stringify(settings         || {}),
  });

  logger.info('[Tenant] 테넌트 생성', { id, name });
  return getTenant(id);
}

function getTenant(id) {
  const row = db.prepare('SELECT * FROM tenants WHERE id = ?').get(id);
  if (!row) return null;
  return parseTenant(row);
}

function listTenants({ includeInactive = false } = {}) {
  const rows = db.prepare(
    `SELECT * FROM tenants ${includeInactive ? '' : 'WHERE is_active = 1'} ORDER BY created_at DESC`
  ).all();
  return rows.map(parseTenant);
}

function updateTenant(id, updates) {
  const fields = [];
  const params = { id };

  const allowed = ['name','description','daily_limit_sms','daily_limit_email','daily_limit_kakao',
                   'allowed_providers','allowed_channels','settings','is_active'];
  for (const [k, v] of Object.entries(updates)) {
    if (!allowed.includes(k)) continue;
    fields.push(`${k} = @${k}`);
    params[k] = (typeof v === 'object') ? JSON.stringify(v) : v;
  }
  if (!fields.length) return getTenant(id);

  fields.push(`updated_at = datetime('now','localtime')`);
  db.prepare(`UPDATE tenants SET ${fields.join(', ')} WHERE id = @id`).run(params);
  logger.info('[Tenant] 테넌트 업데이트', { id });
  return getTenant(id);
}

function deleteTenant(id) {
  if (id === 'default') throw new Error('기본 테넌트는 삭제할 수 없습니다');
  const r = db.prepare(`UPDATE tenants SET is_active = 0, updated_at = datetime('now','localtime') WHERE id = ?`).run(id);
  if (!r.changes) throw new Error('테넌트 없음');
  logger.info('[Tenant] 테넌트 비활성화', { id });
}

function parseTenant(row) {
  return {
    ...row,
    allowedProviders: JSON.parse(row.allowed_providers || '[]'),
    allowedChannels:  JSON.parse(row.allowed_channels  || '[]'),
    settings:         JSON.parse(row.settings          || '{}'),
  };
}

// ── 일간 한도 체크 ────────────────────────────

/**
 * 발송 전 일간 한도 초과 여부 확인
 * @param {string} tenantId
 * @param {'SMS'|'EMAIL'|'KAKAO'} type
 * @param {number} [count=1]  - 발송 예정 건수
 * @throws {Error} 한도 초과 시
 */
// 발송 이력 한 줄이 어느 한도(SMS·EMAIL·KAKAO)에 속하는지
const LOG_CHANNEL_SQL = "CASE WHEN provider LIKE 'kakao%' THEN 'KAKAO' ELSE type END";

// 오늘 그 채널로 나간 건수.
//  - 알림톡·친구톡은 발송 이력에 type='SMS', provider='kakao_*' 로 남는다. type 만 보면 KAKAO 한도는 항상 0건으로
//    계산되고(=한도가 없는 것과 같았다) SMS 한도에는 알림톡이 섞였다.
//  - "오늘"은 created_at 과 같은 기준(서버 현지 날짜)이다. 날짜를 범위로 비교해야 (tenant_id, created_at) 색인을 탄다.
//    이전의 date(created_at) = ? 는 그 테넌트의 발송 이력 전체를 발송할 때마다 훑었다 (3만 건에서 3ms, 이력에 비례해 증가).
const DAILY_USAGE_SQL = `
  SELECT COUNT(*) as cnt FROM send_logs
  WHERE tenant_id = ?
    AND created_at >= date('now','localtime') AND created_at < date('now','localtime','+1 day')
    AND ${LOG_CHANNEL_SQL} = ?
`;

/** 위 조회의 실행 계획 (색인을 타는지 테스트에서 확인한다) */
function dailyUsagePlan() {
  return db.prepare(`EXPLAIN QUERY PLAN ${DAILY_USAGE_SQL}`).all('default', 'EMAIL');
}

function checkDailyLimit(tenantId, type, count = 1) {
  const tenant = getTenant(tenantId);
  if (!tenant || !tenant.is_active) throw new Error('유효하지 않은 테넌트입니다');

  const limitMap = {
    SMS:   tenant.daily_limit_sms,
    EMAIL: tenant.daily_limit_email,
    KAKAO: tenant.daily_limit_kakao,
  };
  const limit = limitMap[type] || 0;
  if (limit === 0) return; // 0 = 무제한

  const used = db.prepare(DAILY_USAGE_SQL).get(tenantId, type);

  if (used.cnt + count > limit) {
    throw new Error(`일간 발송 한도 초과: ${type} ${used.cnt}/${limit}건 (요청 ${count}건)`);
  }
}

/**
 * Provider 허용 여부 확인
 */
function checkAllowedProvider(tenantId, provider) {
  const tenant = getTenant(tenantId);
  if (!tenant) throw new Error('유효하지 않은 테넌트입니다');
  if (!tenant.allowedProviders.includes(provider)) {
    throw new Error(`허용되지 않은 발송수단: ${provider} (테넌트: ${tenantId})`);
  }
}

// ── 테넌트별 통계 ────────────────────────────

function getTenantStats(tenantId, { from, to } = {}) {
  const today = new Date().toISOString().slice(0, 10);
  from = from || new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  to   = to   || today;

  const overall = db.prepare(`
    SELECT
      type,
      COUNT(*)     as total,
      SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) as success,
      SUM(CASE WHEN status = 'failed'  THEN 1 ELSE 0 END) as failed
    FROM send_logs
    WHERE tenant_id = ? AND created_at >= ? AND created_at < date(?, '+1 day')
    GROUP BY type
  `).all(tenantId, from, to);

  const todayUsage = db.prepare(`
    SELECT ${LOG_CHANNEL_SQL} AS type, COUNT(*) as used FROM send_logs
    WHERE tenant_id = ? AND created_at >= ? AND created_at < date(?, '+1 day')
    GROUP BY 1
  `).all(tenantId, today, today);

  const tenant = getTenant(tenantId);
  const limits = {
    SMS:   tenant?.daily_limit_sms   || 0,
    EMAIL: tenant?.daily_limit_email || 0,
    KAKAO: tenant?.daily_limit_kakao || 0,
  };

  return {
    tenantId, from, to,
    overall,
    todayUsage: todayUsage.map(r => ({
      type: r.type, used: r.used, limit: limits[r.type] || 0,
      remaining: limits[r.type] ? limits[r.type] - r.used : null,
    })),
  };
}

// ── Express 미들웨어 ─────────────────────────

/**
 * 요청에서 테넌트 ID 추출 및 req.tenantId 설정
 * 여기서는 X-Tenant-ID 헤더(없으면 'default')로 먼저 정한다.
 * 테넌트 전용 API Key 라면 이후 requireApiKey 가 키의 테넌트로 확정한다
 * (헤더가 다른 테넌트를 가리키면 403).
 */
function tenantMiddleware(req, res, next) {
  req.tenantId = req.headers['x-tenant-id'] || 'default';

  // 테넌트 유효성 확인 (라우트별로 선택적 적용)
  if (req.tenantId !== 'default') {
    const tenant = getTenant(req.tenantId);
    if (!tenant || !tenant.is_active) {
      return res.status(403).json({ success: false, message: '유효하지 않은 테넌트입니다' });
    }
    req.tenant = tenant;
  }

  next();
}

module.exports = {
  initTenantTables,
  createTenant, getTenant, listTenants, updateTenant, deleteTenant,
  checkDailyLimit, dailyUsagePlan, checkAllowedProvider,
  getTenantStats, tenantMiddleware,
};
