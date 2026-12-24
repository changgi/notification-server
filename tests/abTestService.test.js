// tests/abTestService.test.js
process.env.NODE_ENV = 'test';

jest.mock('../src/db/database', () => {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE IF NOT EXISTS ab_tests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL, description TEXT, tenant_id TEXT DEFAULT 'default',
      type TEXT NOT NULL, winner_metric TEXT DEFAULT 'success_rate',
      test_duration_min INTEGER DEFAULT 60, auto_send_winner INTEGER DEFAULT 1,
      status TEXT DEFAULT 'draft', winner_variant_id INTEGER,
      test_ratio REAL DEFAULT 1.0, tenant_id2 TEXT DEFAULT 'default',
      created_at DATETIME DEFAULT (datetime('now')),
      updated_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS ab_variants (
      id INTEGER PRIMARY KEY AUTOINCREMENT, test_id INTEGER NOT NULL,
      name TEXT NOT NULL, subject TEXT, content TEXT NOT NULL, html TEXT,
      provider TEXT, ratio REAL DEFAULT 0.5, campaign_id INTEGER,
      sent_count INTEGER DEFAULT 0, open_count INTEGER DEFAULT 0,
      click_count INTEGER DEFAULT 0, success_count INTEGER DEFAULT 0,
      fail_count INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS broadcast_campaigns (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, description TEXT,
      type TEXT NOT NULL, provider TEXT, subject TEXT, content TEXT NOT NULL,
      html TEXT, template_id INTEGER, variables TEXT DEFAULT '{}',
      status TEXT DEFAULT 'draft', total_count INTEGER DEFAULT 0,
      sent_count INTEGER DEFAULT 0, success_count INTEGER DEFAULT 0,
      fail_count INTEGER DEFAULT 0, tenant_id TEXT DEFAULT 'default',
      scheduled_at DATETIME, started_at DATETIME, finished_at DATETIME,
      created_by TEXT, created_at DATETIME DEFAULT (datetime('now')),
      updated_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS broadcast_recipients (
      id INTEGER PRIMARY KEY AUTOINCREMENT, campaign_id INTEGER NOT NULL,
      recipient TEXT NOT NULL, variables TEXT DEFAULT '{}',
      status TEXT DEFAULT 'pending', log_id INTEGER, error_msg TEXT, sent_at DATETIME
    );
    CREATE TABLE IF NOT EXISTS send_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT, provider TEXT,
      status TEXT DEFAULT 'pending', recipient TEXT, subject TEXT, content TEXT,
      error_msg TEXT, retry_count INTEGER DEFAULT 0, tenant_id TEXT DEFAULT 'default',
      created_at DATETIME DEFAULT (datetime('now')),
      updated_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, type TEXT, subject TEXT,
      content TEXT, html TEXT, variables TEXT, is_active INTEGER DEFAULT 1,
      tenant_id TEXT DEFAULT 'default',
      created_at DATETIME DEFAULT (datetime('now')),
      updated_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS blocklist (
      id INTEGER PRIMARY KEY AUTOINCREMENT, channel TEXT, address TEXT,
      reason TEXT, is_active INTEGER DEFAULT 1, blocked_by TEXT,
      tenant_id TEXT DEFAULT 'default', created_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS scheduled_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, status TEXT DEFAULT 'pending',
      tenant_id TEXT DEFAULT 'default', created_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS tenants (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, is_active INTEGER DEFAULT 1,
      daily_limit_sms INTEGER DEFAULT 0, daily_limit_email INTEGER DEFAULT 0,
      daily_limit_kakao INTEGER DEFAULT 0,
      allowed_providers TEXT DEFAULT '["sens"]', allowed_channels TEXT DEFAULT '["SMS"]',
      settings TEXT DEFAULT '{}', created_at DATETIME DEFAULT (datetime('now')),
      updated_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS _tenant_migration (done INTEGER DEFAULT 1);
    INSERT OR IGNORE INTO tenants (id, name) VALUES ('default', '기본');
  `);
  return db;
});

// 브로드캐스트 서비스 모킹 (실제 발송 방지)
jest.mock('../src/broadcast/broadcastService', () => ({
  createCampaign: jest.fn(({ name, type, content, tenantId }) => ({
    id: Math.floor(Math.random() * 10000) + 100,
    name, type, content, status: 'draft', total_count: 0,
  })),
  addRecipients: jest.fn(),
  executeCampaign: jest.fn().mockResolvedValue({ totalSent: 5, totalSuccess: 5, totalFail: 0 }),
}));

const {
  initAbTestTables, createAbTest, getAbTest, listAbTests,
  startAbTest, getAbTestResults, splitRecipients,
} = require('../src/ab/abTestService');

beforeAll(() => { try { initAbTestTables(); } catch {} });

// ── createAbTest ──────────────────────────────
describe('createAbTest', () => {
  test('정상 생성 (2개 변형)', () => {
    const test = createAbTest({
      name: '이메일 제목 테스트',
      type: 'EMAIL',
      winnerMetric: 'open_rate',
      testDurationMin: 30,
      variants: [
        { name: 'A', ratio: 0.5, subject: '안내', content: '본문A' },
        { name: 'B', ratio: 0.5, subject: '[중요] 안내', content: '본문B' },
      ],
    });
    expect(test.id).toBeGreaterThan(0);
    expect(test.variants.length).toBe(2);
    expect(test.status).toBe('draft');
    expect(test.winner_metric).toBe('open_rate');
  });

  test('3개 변형 생성', () => {
    const test = createAbTest({
      name: '3분할 테스트',
      type: 'SMS',
      variants: [
        { name: 'A', ratio: 0.34, content: 'SMS A' },
        { name: 'B', ratio: 0.33, content: 'SMS B' },
        { name: 'C', ratio: 0.33, content: 'SMS C' },
      ],
    });
    expect(test.variants.length).toBe(3);
  });

  test('변형 1개 → 에러', () => {
    expect(() => createAbTest({
      name: '1개짜리', type: 'SMS',
      variants: [{ name: 'A', ratio: 1.0, content: 'A만' }],
    })).toThrow('최소 2개');
  });

  test('변형 5개 → 에러', () => {
    expect(() => createAbTest({
      name: '5개짜리', type: 'SMS',
      variants: Array.from({length:5}, (_,i) => ({ name: String.fromCharCode(65+i), ratio: 0.2, content: `내용${i}` })),
    })).toThrow('최대 4개');
  });

  test('ratio 합계 != 1.0 → 에러', () => {
    expect(() => createAbTest({
      name: '비율오류', type: 'SMS',
      variants: [
        { name: 'A', ratio: 0.3, content: 'A' },
        { name: 'B', ratio: 0.3, content: 'B' },
      ],
    })).toThrow('ratio 합계');
  });

  test('content 없는 변형 → 에러', () => {
    expect(() => createAbTest({
      name: '내용없음', type: 'SMS',
      variants: [
        { name: 'A', ratio: 0.5, content: 'A' },
        { name: 'B', ratio: 0.5 },
      ],
    })).toThrow('content 필수');
  });
});

// ── getAbTest / listAbTests ───────────────────
describe('getAbTest & listAbTests', () => {
  test('getAbTest - 존재하는 ID', () => {
    const created = createAbTest({
      name: '조회테스트', type: 'SMS',
      variants: [{ name:'A',ratio:0.5,content:'A' }, { name:'B',ratio:0.5,content:'B' }],
    });
    const fetched = getAbTest(created.id);
    expect(fetched.name).toBe('조회테스트');
    expect(fetched.variants.length).toBe(2);
  });

  test('getAbTest - 존재하지 않는 ID → null', () => {
    expect(getAbTest(999999)).toBeNull();
  });

  test('listAbTests - 전체', () => {
    const list = listAbTests();
    expect(Array.isArray(list)).toBe(true);
    expect(list.length).toBeGreaterThan(0);
  });

  test('listAbTests - 상태 필터', () => {
    const list = listAbTests({ status: 'draft' });
    expect(list.every(t => t.status === 'draft')).toBe(true);
  });
});

// ── splitRecipients ───────────────────────────
describe('splitRecipients', () => {
  const recipients = Array.from({ length: 100 }, (_, i) => ({
    recipient: `r${i}@test.com`,
    variables: { name: `수신자${i}` },
  }));

  test('50:50 분배', () => {
    const variants = [{ id: 1, ratio: 0.5 }, { id: 2, ratio: 0.5 }];
    const result   = splitRecipients(recipients, variants);
    expect(result.get(1).length).toBe(50);
    expect(result.get(2).length).toBe(50);
    expect(result.get(1).length + result.get(2).length).toBe(100);
  });

  test('30:70 분배', () => {
    const variants = [{ id: 1, ratio: 0.3 }, { id: 2, ratio: 0.7 }];
    const result   = splitRecipients(recipients, variants);
    expect(result.get(1).length).toBe(30);
    expect(result.get(2).length).toBe(70);
  });

  test('3분할 분배 - 합계 = 전체', () => {
    const variants = [{ id: 1, ratio: 0.34 }, { id: 2, ratio: 0.33 }, { id: 3, ratio: 0.33 }];
    const result   = splitRecipients(recipients, variants);
    const total    = [...result.values()].reduce((s, arr) => s + arr.length, 0);
    expect(total).toBe(100);
  });

  test('셔플 - 매번 다른 순서', () => {
    const variants = [{ id: 1, ratio: 0.5 }, { id: 2, ratio: 0.5 }];
    const r1 = splitRecipients(recipients, variants).get(1).map(r => r.recipient);
    const r2 = splitRecipients(recipients, variants).get(1).map(r => r.recipient);
    // 셔플로 인해 동일할 확률은 매우 낮음
    const same = r1.every((r, i) => r === r2[i]);
    expect(same).toBe(false); // 거의 항상 통과
  });
});

// ── startAbTest ───────────────────────────────
describe('startAbTest', () => {
  test('정상 시작 → 상태 running', async () => {
    const test = createAbTest({
      name: '시작테스트', type: 'EMAIL', testDurationMin: 9999,
      variants: [
        { name:'A', ratio:0.5, subject:'제목A', content:'내용A' },
        { name:'B', ratio:0.5, subject:'제목B', content:'내용B' },
      ],
    });
    const recipients = Array.from({length:10}, (_,i) => ({
      recipient: `start${i}@test.com`, variables: {},
    }));
    await startAbTest(test.id, recipients);
    const updated = getAbTest(test.id);
    expect(updated.status).toBe('running');
  });

  test('수신자 없으면 에러', async () => {
    const test = createAbTest({
      name: '빈수신자', type: 'SMS', testDurationMin: 9999,
      variants: [{ name:'A',ratio:0.5,content:'A' }, { name:'B',ratio:0.5,content:'B' }],
    });
    await expect(startAbTest(test.id, [])).rejects.toThrow('수신자 없음');
  });

  test('draft 아닌 상태에서 시작 → 에러', async () => {
    const test = createAbTest({
      name: '상태오류', type: 'SMS', testDurationMin: 9999,
      variants: [{ name:'A',ratio:0.5,content:'A' }, { name:'B',ratio:0.5,content:'B' }],
    });
    const recipients = [{ recipient: '01011111111', variables: {} }];
    await startAbTest(test.id, recipients);
    await expect(startAbTest(test.id, recipients)).rejects.toThrow('실행 불가 상태');
  });
});

// ── getAbTestResults ──────────────────────────
describe('getAbTestResults', () => {
  test('결과 구조 검증', async () => {
    const test = createAbTest({
      name: '결과테스트', type: 'SMS', testDurationMin: 9999,
      variants: [{ name:'A',ratio:0.5,content:'A' }, { name:'B',ratio:0.5,content:'B' }],
    });
    await startAbTest(test.id, [{ recipient:'r@t.com', variables:{} }]);
    const results = getAbTestResults(test.id);
    expect(results.variants.length).toBe(2);
    expect(results.variants[0]).toHaveProperty('successRate');
    expect(results.variants[0]).toHaveProperty('isWinner');
  });

  test('존재하지 않는 ID → null', () => {
    expect(getAbTestResults(999999)).toBeNull();
  });
});
