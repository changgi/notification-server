// tests/broadcastService.test.js
process.env.NODE_ENV = 'test';

jest.mock('../src/db/database', () => {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE IF NOT EXISTS broadcast_campaigns (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, description TEXT,
      type TEXT NOT NULL, provider TEXT, subject TEXT, content TEXT NOT NULL,
      html TEXT, template_id INTEGER, variables TEXT DEFAULT '{}',
      status TEXT DEFAULT 'draft', total_count INTEGER DEFAULT 0,
      sent_count INTEGER DEFAULT 0, success_count INTEGER DEFAULT 0,
      fail_count INTEGER DEFAULT 0, tenant_id TEXT DEFAULT 'default',
      scheduled_at DATETIME, started_at DATETIME, finished_at DATETIME,
      created_by TEXT,
      created_at DATETIME DEFAULT (datetime('now')),
      updated_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS broadcast_recipients (
      id INTEGER PRIMARY KEY AUTOINCREMENT, campaign_id INTEGER NOT NULL,
      recipient TEXT NOT NULL, variables TEXT DEFAULT '{}',
      status TEXT DEFAULT 'pending', log_id INTEGER,
      error_msg TEXT, sent_at DATETIME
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
    CREATE TABLE IF NOT EXISTS tenants (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, is_active INTEGER DEFAULT 1,
      daily_limit_sms INTEGER DEFAULT 0, daily_limit_email INTEGER DEFAULT 0,
      daily_limit_kakao INTEGER DEFAULT 0,
      allowed_providers TEXT DEFAULT '["sens","smtp"]',
      allowed_channels TEXT DEFAULT '["SMS","EMAIL","KAKAO"]',
      settings TEXT DEFAULT '{}',
      created_at DATETIME DEFAULT (datetime('now')),
      updated_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS _tenant_migration (done INTEGER DEFAULT 1);
    INSERT OR IGNORE INTO tenants (id,name) VALUES ('default','기본');
  `);
  return db;
});

// 실제 발송 모킹
jest.mock('../src/services/smsService',   () => ({ sendSms:   jest.fn().mockResolvedValue({ success: true }) }));
jest.mock('../src/services/emailService', () => ({ sendEmail: jest.fn().mockResolvedValue({ success: true }) }));
jest.mock('../src/kakao/kakaoService',    () => ({ sendAlimtalk: jest.fn().mockResolvedValue({ success: true }) }));
jest.mock('../src/realtime/socketServer', () => ({ emitSendLog: jest.fn(), emitStatsNow: jest.fn() }));
jest.mock('../src/tracking/trackingService', () => ({ injectTracking: jest.fn(h => ({ html: h })) }));
jest.mock('../src/blocklist/blocklistService', () => ({ isBlocked: jest.fn().mockReturnValue(false) }));
jest.mock('../src/templates/templateEngine',  () => ({ renderTemplate: jest.fn() }));
jest.mock('../src/tenant/tenantService', () => ({
  checkDailyLimit: jest.fn(),
  tenantMiddleware: (req,_,next) => { req.tenantId='default'; next(); },
  initTenantTables: jest.fn(),
}));

const {
  createCampaign, getCampaign, listCampaigns,
  updateCampaignStatus, addRecipients, getRecipientStats,
  parseRecipientsCsv, executeCampaign,
} = require('../src/broadcast/broadcastService');

// ── createCampaign ────────────────────────────
describe('createCampaign', () => {
  test('필수 필드로 생성', () => {
    const c = createCampaign({ name: '테스트 캠페인', type: 'SMS', content: '안내 문자' });
    expect(c.id).toBeGreaterThan(0);
    expect(c.name).toBe('테스트 캠페인');
    expect(c.status).toBe('draft');
    expect(c.total_count).toBe(0);
  });

  test('이메일 캠페인 생성', () => {
    const c = createCampaign({
      name: '이메일 캠페인', type: 'EMAIL', provider: 'smtp',
      subject: '{{name}}님 안내', content: '본문 내용',
      html: '<p>HTML</p>',
    });
    expect(c.type).toBe('EMAIL');
    expect(c.provider).toBe('smtp');
  });

  test('name 없으면 에러', () => {
    expect(() => createCampaign({ type: 'SMS', content: '내용' })).toThrow();
  });

  test('content 없으면 에러', () => {
    expect(() => createCampaign({ name: '이름만', type: 'SMS' })).toThrow();
  });
});

// ── getCampaign / listCampaigns ───────────────
describe('getCampaign & listCampaigns', () => {
  let id;
  beforeAll(() => { id = createCampaign({ name: '조회 캠페인', type: 'SMS', content: '내용' }).id; });

  test('getCampaign 정상 조회', () => {
    const c = getCampaign(id);
    expect(c.name).toBe('조회 캠페인');
    expect(c.variables).toEqual({});
  });

  test('getCampaign 존재하지 않는 ID → null', () => {
    expect(getCampaign(999999)).toBeNull();
  });

  test('listCampaigns 기본', () => {
    const { data } = listCampaigns();
    expect(data.length).toBeGreaterThan(0);
  });

  test('listCampaigns 상태 필터', () => {
    const { data } = listCampaigns({ status: 'draft' });
    expect(data.every(c => c.status === 'draft')).toBe(true);
  });
});

// ── addRecipients / getRecipientStats ─────────
describe('addRecipients & getRecipientStats', () => {
  let campaignId;
  beforeAll(() => {
    campaignId = createCampaign({ name: '수신자 테스트', type: 'SMS', content: '안녕' }).id;
  });

  test('수신자 일괄 등록', () => {
    addRecipients(campaignId, [
      { recipient: '01011111111', variables: { name: '홍길동' } },
      { recipient: '01022222222', variables: { name: '이순신' } },
      { recipient: '01033333333' },
    ]);
    const c = getCampaign(campaignId);
    expect(c.total_count).toBe(3);
  });

  test('getRecipientStats 상태 집계', () => {
    const stats = getRecipientStats(campaignId);
    const pending = stats.find(s => s.status === 'pending');
    expect(pending.cnt).toBe(3);
  });

  test('추가 등록 누적', () => {
    addRecipients(campaignId, [{ recipient: '01044444444' }]);
    const c = getCampaign(campaignId);
    expect(c.total_count).toBe(4);
  });
});

// ── updateCampaignStatus ──────────────────────
describe('updateCampaignStatus', () => {
  let id;
  beforeAll(() => { id = createCampaign({ name: '상태 테스트', type: 'SMS', content: '내용' }).id; });

  test('draft → sending', () => {
    updateCampaignStatus(id, 'sending', { startedAt: new Date().toISOString() });
    expect(getCampaign(id).status).toBe('sending');
  });

  test('sending → done', () => {
    updateCampaignStatus(id, 'done', { finishedAt: new Date().toISOString() });
    expect(getCampaign(id).status).toBe('done');
  });
});

// ── parseRecipientsCsv ────────────────────────
describe('parseRecipientsCsv', () => {
  test('정상 CSV 파싱', () => {
    const csv = `recipient,name,date
01012345678,홍길동,2025-04-01
user@test.com,이순신,2025-04-02`;
    const result = parseRecipientsCsv(csv);
    expect(result.length).toBe(2);
    expect(result[0].recipient).toBe('01012345678');
    expect(result[0].variables.name).toBe('홍길동');
    expect(result[0].variables.date).toBe('2025-04-01');
    expect(result[1].recipient).toBe('user@test.com');
  });

  test('recipient 컬럼 없으면 에러', () => {
    const csv = `name,email\n홍길동,test@test.com`;
    expect(() => parseRecipientsCsv(csv)).toThrow("'recipient' 컬럼");
  });

  test('행이 1개 미만이면 에러', () => {
    expect(() => parseRecipientsCsv('recipient,name')).toThrow('최소 1개');
  });

  test('빈 recipient 행 처리', () => {
    const csv = `recipient,name\n,이름만`;
    expect(() => parseRecipientsCsv(csv)).toThrow('recipient 값 없음');
  });

  test('변수 없는 단순 CSV', () => {
    const csv = `recipient\n01099999999\n01088888888`;
    const result = parseRecipientsCsv(csv);
    expect(result.length).toBe(2);
    expect(result[0].variables).toEqual({});
  });
});

// ── executeCampaign ───────────────────────────
describe('executeCampaign', () => {
  const { sendSms }   = require('../src/services/smsService');
  const { sendEmail } = require('../src/services/emailService');

  beforeEach(() => {
    jest.clearAllMocks();
    sendSms.mockResolvedValue({ success: true });
    sendEmail.mockResolvedValue({ success: true });
  });

  test('SMS 캠페인 실행', async () => {
    const campaign = createCampaign({ name: 'SMS 실행', type: 'SMS', content: '안녕 {{name}}' });
    addRecipients(campaign.id, [
      { recipient: '01011112222', variables: { name: '홍길동' } },
      { recipient: '01022223333', variables: { name: '이순신' } },
    ]);
    const result = await executeCampaign(campaign.id, { delayMs: 0 });
    expect(result.totalSent).toBe(2);
    expect(result.totalSuccess).toBe(2);
    expect(sendSms).toHaveBeenCalledTimes(2);
    expect(getCampaign(campaign.id).status).toBe('done');
  });

  test('이메일 캠페인 실행', async () => {
    const campaign = createCampaign({
      name: 'EMAIL 실행', type: 'EMAIL', provider: 'smtp',
      subject: '안내', content: '본문', html: '<p>HTML</p>',
    });
    addRecipients(campaign.id, [
      { recipient: 'a@test.com', variables: { name: '갑' } },
      { recipient: 'b@test.com', variables: { name: '을' } },
      { recipient: 'c@test.com', variables: { name: '병' } },
    ]);
    const result = await executeCampaign(campaign.id, { delayMs: 0 });
    expect(result.totalSent).toBe(3);
    expect(sendEmail).toHaveBeenCalledTimes(3);
  });

  test('발송 실패 건 fail_count 증가', async () => {
    sendSms.mockRejectedValueOnce(new Error('SENS 오류'));
    const campaign = createCampaign({ name: '실패포함', type: 'SMS', content: '내용' });
    addRecipients(campaign.id, [
      { recipient: '01011110000' },
      { recipient: '01022220000' },
    ]);
    const result = await executeCampaign(campaign.id, { delayMs: 0 });
    expect(result.totalFail).toBe(1);
    expect(result.totalSuccess).toBe(1);
  });

  test('수신거부 대상 skip', async () => {
    const { isBlocked } = require('../src/blocklist/blocklistService');
    isBlocked.mockReturnValueOnce(true); // 첫 번째 수신자 차단
    const campaign = createCampaign({ name: '수신거부테스트', type: 'SMS', content: '내용' });
    addRecipients(campaign.id, [
      { recipient: '01011119999' },
      { recipient: '01022229999' },
    ]);
    const result = await executeCampaign(campaign.id, { delayMs: 0 });
    expect(sendSms).toHaveBeenCalledTimes(1); // 1명만 발송
    expect(result.totalSent).toBe(1);
  });

  test('draft 아닌 상태 실행 → 에러', async () => {
    const campaign = createCampaign({ name: '상태오류', type: 'SMS', content: '내용' });
    updateCampaignStatus(campaign.id, 'done');
    await expect(executeCampaign(campaign.id)).rejects.toThrow('실행 불가 상태');
  });
});
