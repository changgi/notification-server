// tests/tenantService.test.js
process.env.NODE_ENV = 'test';

jest.mock('../src/db/database', () => {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE IF NOT EXISTS send_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT, provider TEXT,
      status TEXT DEFAULT 'pending', recipient TEXT, subject TEXT,
      content TEXT, error_msg TEXT, retry_count INTEGER DEFAULT 0,
      tenant_id TEXT DEFAULT 'default',
      created_at DATETIME DEFAULT (datetime('now')),
      updated_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE,
      type TEXT, subject TEXT, content TEXT NOT NULL, html TEXT,
      variables TEXT, is_active INTEGER DEFAULT 1, tenant_id TEXT DEFAULT 'default',
      created_at DATETIME DEFAULT (datetime('now')),
      updated_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS scheduled_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, status TEXT DEFAULT 'pending',
      tenant_id TEXT DEFAULT 'default', created_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS blocklist (
      id INTEGER PRIMARY KEY AUTOINCREMENT, channel TEXT, address TEXT,
      reason TEXT, is_active INTEGER DEFAULT 1, tenant_id TEXT DEFAULT 'default',
      created_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS api_keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, key_hash TEXT UNIQUE,
      key_prefix TEXT, scopes TEXT DEFAULT 'all', rate_limit INTEGER DEFAULT 100,
      is_active INTEGER DEFAULT 1, tenant_id TEXT DEFAULT 'default',
      created_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS tenants (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT,
      is_active INTEGER DEFAULT 1,
      daily_limit_sms INTEGER DEFAULT 1000, daily_limit_email INTEGER DEFAULT 5000,
      daily_limit_kakao INTEGER DEFAULT 2000,
      allowed_providers TEXT DEFAULT '["sens","smtp"]',
      allowed_channels  TEXT DEFAULT '["SMS","EMAIL"]',
      settings TEXT DEFAULT '{}',
      created_at DATETIME DEFAULT (datetime('now')),
      updated_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS _tenant_migration (done INTEGER DEFAULT 1);
    INSERT INTO tenants (id, name) VALUES ('default', '기본 조직');
  `);
  return db;
});

const {
  createTenant, getTenant, listTenants, updateTenant, deleteTenant,
  checkDailyLimit, checkAllowedProvider, getTenantStats, initTenantTables,
} = require('../src/tenant/tenantService');

let testTenantId;

describe('tenantService - 기본 CRUD', () => {

  test('테넌트 생성', () => {
    const t = createTenant({
      name:             '교육센터 테스트',
      description:      '단위테스트용',
      dailyLimitSms:    500,
      dailyLimitEmail:  2000,
      dailyLimitKakao:  300,
      allowedProviders: ['sens', 'smtp'],
      allowedChannels:  ['SMS', 'EMAIL'],
    });
    expect(t.id).toMatch(/^t_/);
    expect(t.name).toBe('교육센터 테스트');
    expect(t.daily_limit_sms).toBe(500);
    expect(t.allowedProviders).toContain('sens');
    testTenantId = t.id;
  });

  test('테넌트 조회', () => {
    const t = getTenant(testTenantId);
    expect(t).not.toBeNull();
    expect(t.name).toBe('교육센터 테스트');
  });

  test('존재하지 않는 테넌트 → null', () => {
    expect(getTenant('nonexistent')).toBeNull();
  });

  test('테넌트 목록 조회', () => {
    const list = listTenants();
    expect(list.length).toBeGreaterThanOrEqual(2); // default + 생성한 것
    expect(list.map(t => t.id)).toContain(testTenantId);
  });

  test('테넌트 수정', () => {
    const updated = updateTenant(testTenantId, { name: '수정된 교육센터', daily_limit_sms: 1000 });
    expect(updated.name).toBe('수정된 교육센터');
    expect(updated.daily_limit_sms).toBe(1000);
  });

  test('기본 테넌트 삭제 시도 → 에러', () => {
    expect(() => deleteTenant('default')).toThrow('기본 테넌트는 삭제할 수 없습니다');
  });

  test('테넌트 비활성화', () => {
    deleteTenant(testTenantId);
    const t = getTenant(testTenantId);
    expect(t.is_active).toBe(0);
  });
});

describe('tenantService - 한도 체크', () => {
  let limitTenantId;

  beforeAll(() => {
    const t = createTenant({
      name: '한도테스트', dailyLimitSms: 3, dailyLimitEmail: 5,
      allowedProviders: ['sens','smtp'], allowedChannels: ['SMS','EMAIL'],
    });
    limitTenantId = t.id;

    // 오늘 발송 기록 2건 삽입
    const db = require('../src/db/database');
    db.prepare(`
      INSERT INTO send_logs (type, provider, status, recipient, tenant_id)
      VALUES ('SMS','sens','success','01011111111', @tid),
             ('SMS','sens','success','01022222222', @tid)
    `).run({ tid: limitTenantId });
  });

  test('한도 미초과 → 통과', () => {
    expect(() => checkDailyLimit(limitTenantId, 'SMS', 1)).not.toThrow();
  });

  test('한도 초과 → 에러', () => {
    expect(() => checkDailyLimit(limitTenantId, 'SMS', 2)).toThrow('일간 발송 한도 초과');
  });

  test('허용 Provider → 통과', () => {
    expect(() => checkAllowedProvider(limitTenantId, 'sens')).not.toThrow();
  });

  test('미허용 Provider → 에러', () => {
    expect(() => checkAllowedProvider(limitTenantId, 'kakao_alimtalk')).toThrow('허용되지 않은 발송수단');
  });
});

describe('tenantService - 통계', () => {
  let statTenantId;

  beforeAll(() => {
    const t = createTenant({ name: '통계테스트', allowedProviders: ['sens','smtp'], allowedChannels: ['SMS','EMAIL'] });
    statTenantId = t.id;

    const db = require('../src/db/database');
    db.prepare(`
      INSERT INTO send_logs (type, provider, status, recipient, tenant_id)
      VALUES
        ('SMS','sens','success','01011111111',@tid),
        ('SMS','sens','failed', '01022222222',@tid),
        ('EMAIL','smtp','success','a@test.com',@tid)
    `).run({ tid: statTenantId });
  });

  test('테넌트별 통계 조회', () => {
    const stats = getTenantStats(statTenantId);
    expect(stats.tenantId).toBe(statTenantId);
    const sms = stats.overall.find(r => r.type === 'SMS');
    expect(sms).toBeDefined();
    expect(sms.total).toBe(2);
    expect(sms.success).toBe(1);
    expect(sms.failed).toBe(1);
  });
});
