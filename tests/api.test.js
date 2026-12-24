// tests/api.test.js  (v10 완성판)
process.env.NODE_ENV = 'test';
process.env.MASTER_API_KEY = 'nk_test_master_key_12345';

jest.mock('../src/db/database', () => {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE IF NOT EXISTS send_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT, provider TEXT,
      status TEXT DEFAULT 'pending', recipient TEXT, subject TEXT, content TEXT,
      error_msg TEXT, retry_count INTEGER DEFAULT 0, tenant_id TEXT DEFAULT 'default',
      created_at DATETIME DEFAULT (datetime('now')),
      updated_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, type TEXT,
      subject TEXT, content TEXT, html TEXT, variables TEXT DEFAULT '[]',
      is_active INTEGER DEFAULT 1, tenant_id TEXT DEFAULT 'default',
      created_at DATETIME DEFAULT (datetime('now')),
      updated_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS blocklist (
      id INTEGER PRIMARY KEY AUTOINCREMENT, channel TEXT, address TEXT,
      reason TEXT, is_active INTEGER DEFAULT 1, blocked_by TEXT,
      tenant_id TEXT DEFAULT 'default', created_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS api_keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, key_hash TEXT,
      key_prefix TEXT, scopes TEXT DEFAULT 'all', rate_limit INTEGER DEFAULT 100,
      expires_at DATETIME, is_active INTEGER DEFAULT 1,
      tenant_id TEXT DEFAULT 'default', created_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS api_key_usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT, key_id INTEGER, endpoint TEXT,
      method TEXT, status_code INTEGER, response_ms INTEGER, tenant_id TEXT DEFAULT 'default',
      created_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS scheduled_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT, provider TEXT,
      recipient TEXT, subject TEXT, content TEXT, html TEXT, variables TEXT DEFAULT '{}',
      scheduled_at DATETIME, status TEXT DEFAULT 'pending',
      tenant_id TEXT DEFAULT 'default', created_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS webhook_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT, event TEXT,
      payload TEXT, status INTEGER, processed INTEGER DEFAULT 0,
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
    CREATE TABLE IF NOT EXISTS contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, tenant_id TEXT DEFAULT 'default',
      name TEXT, email TEXT, phone TEXT,
      tags TEXT DEFAULT '[]', variables TEXT DEFAULT '{}',
      email_subscribed INTEGER DEFAULT 1, sms_subscribed INTEGER DEFAULT 1,
      kakao_subscribed INTEGER DEFAULT 1, is_active INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT (datetime('now')),
      updated_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS contact_groups (
      id INTEGER PRIMARY KEY AUTOINCREMENT, tenant_id TEXT DEFAULT 'default',
      name TEXT NOT NULL, description TEXT, color TEXT DEFAULT '#6c63ff',
      is_active INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT (datetime('now')),
      updated_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS contact_group_members (
      group_id INTEGER NOT NULL, contact_id INTEGER NOT NULL,
      added_at DATETIME DEFAULT (datetime('now')),
      PRIMARY KEY (group_id, contact_id)
    );
    CREATE TABLE IF NOT EXISTS contact_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, contact_id INTEGER,
      tenant_id TEXT DEFAULT 'default', event TEXT NOT NULL,
      channel TEXT, log_id INTEGER, detail TEXT,
      created_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS email_tracking (
      id TEXT PRIMARY KEY, log_id INTEGER NOT NULL,
      tenant_id TEXT DEFAULT 'default', type TEXT NOT NULL,
      url TEXT, redirect_url TEXT, opened_at DATETIME, clicked_at DATETIME,
      open_count INTEGER DEFAULT 0, click_count INTEGER DEFAULT 0,
      user_agent TEXT, ip_address TEXT,
      created_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS ab_tests (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL,
      description TEXT, tenant_id TEXT DEFAULT 'default',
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
    CREATE TABLE IF NOT EXISTS tenants (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, is_active INTEGER DEFAULT 1,
      daily_limit_sms INTEGER DEFAULT 0, daily_limit_email INTEGER DEFAULT 0,
      daily_limit_kakao INTEGER DEFAULT 0,
      allowed_providers TEXT DEFAULT '["sens","smtp","sendgrid","ses"]',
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

jest.mock('../src/services/smsService',   () => ({ sendSms:      jest.fn().mockResolvedValue({ messageId:'sms-001',success:true }) }));
jest.mock('../src/services/emailService', () => ({ sendEmail:    jest.fn().mockResolvedValue({ messageId:'email-001',success:true }) }));
jest.mock('../src/kakao/kakaoService',    () => ({ sendAlimtalk: jest.fn().mockResolvedValue({ messageId:'kakao-001',success:true }) }));
jest.mock('../src/realtime/socketServer', () => ({
  initSocketServer:jest.fn(),emitSendLog:jest.fn(),emitStatsNow:jest.fn(),emitSendUpdate:jest.fn()
}));
jest.mock('../src/queue/queueConfig',     () => ({ isRedisAvailable:jest.fn().mockResolvedValue(false),closeAllQueues:jest.fn() }));
jest.mock('../src/queue/queueService',    () => ({ addToQueue:jest.fn(async(_,fn)=>fn()) }));
jest.mock('../src/scheduler/jobScheduler',() => ({ start:jest.fn(),stop:jest.fn() }));
jest.mock('../src/reports/reportService', () => ({ startReportScheduler:jest.fn() }));
jest.mock('../src/alerts/alertService',   () => ({ checkAndAlert:jest.fn() }));
jest.mock('../src/metrics/metricsService',() => ({
  httpMetricsMiddleware:(req,_,next)=>next(),recordSend:jest.fn(),updateGauges:jest.fn()
}));
jest.mock('../src/blocklist/blocklistService',()=>({ isBlocked:jest.fn().mockReturnValue(false) }));
jest.mock('../src/tenant/tenantService',()=>({
  checkDailyLimit:jest.fn(),
  tenantMiddleware:(req,_,next)=>{ req.tenantId=req.headers['x-tenant-id']||'default';next(); },
  initTenantTables:jest.fn(),
}));
jest.mock('../src/tracking/trackingService',()=>({ injectTracking:jest.fn(h=>({ html:h })) }));

const request = require('supertest');
const app     = require('../src/index');
const AUTH    = { Authorization:`Bearer ${process.env.MASTER_API_KEY}` };

// ── 헬스체크
describe('GET /health', () => {
  test('200 + ok', async () => {
    const r = await request(app).get('/health');
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('ok');
    expect(Array.isArray(r.body.features)).toBe(true);
  });
});

// ── SMS
describe('/api/sms/send', () => {
  test('정상 발송', async () => {
    const r = await request(app).post('/api/sms/send').set(AUTH)
      .send({ to:'01012345678', content:'테스트', type:'SMS' });
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
    expect(r.body.data.logId).toBeGreaterThan(0);
  });
  test('Dry Run', async () => {
    const r = await request(app).post('/api/sms/send?dry_run=true').set(AUTH)
      .send({ to:'01099999999', content:'드라이런' });
    expect(r.status).toBe(200);
    expect(r.body.dryRun).toBe(true);
  });
  test('인증 없음 → 401', async () => {
    const r = await request(app).post('/api/sms/send').send({ to:'01012345678',content:'내용' });
    expect(r.status).toBe(401);
  });
  test('수신번호 누락 → 400', async () => {
    const r = await request(app).post('/api/sms/send').set(AUTH).send({ content:'내용' });
    expect(r.status).toBe(400);
  });
  test('내용 누락 → 400', async () => {
    const r = await request(app).post('/api/sms/send').set(AUTH).send({ to:'01012345678' });
    expect(r.status).toBe(400);
  });
});

describe('/api/sms/send-bulk', () => {
  test('대량 5건 발송', async () => {
    const r = await request(app).post('/api/sms/send-bulk').set(AUTH)
      .send({ messages: Array.from({length:5},(_,i)=>({ to:`0101234000${i}`,content:`대량${i}` })) });
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
  });
  test('1001건 초과 → 400', async () => {
    const r = await request(app).post('/api/sms/send-bulk').set(AUTH)
      .send({ messages: Array.from({length:1001},(_,i)=>({ to:`0100000${i}`,content:'내용' })) });
    expect(r.status).toBe(400);
  });
});

// ── 이메일
describe('/api/email/send', () => {
  test('SMTP 발송', async () => {
    const r = await request(app).post('/api/email/send').set(AUTH)
      .send({ to:'test@example.com',subject:'테스트',text:'내용',provider:'smtp' });
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
  });
  test('수신자 없음 → 400', async () => {
    const r = await request(app).post('/api/email/send').set(AUTH).send({ subject:'제목',text:'내용' });
    expect(r.status).toBe(400);
  });
  test('제목 없음 → 400', async () => {
    const r = await request(app).post('/api/email/send').set(AUTH).send({ to:'a@b.com',text:'내용' });
    expect(r.status).toBe(400);
  });
});

// ── 카카오
describe('/api/kakao/alimtalk', () => {
  test('알림톡 발송', async () => {
    const r = await request(app).post('/api/kakao/alimtalk').set(AUTH)
      .send({ to:'01012345678',templateCode:'EDU_WELCOME',variables:{} });
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
  });
  test('수신번호 없음 → 400', async () => {
    const r = await request(app).post('/api/kakao/alimtalk').set(AUTH).send({ templateCode:'EDU' });
    expect(r.status).toBe(400);
  });
});

// ── 템플릿
describe('/api/templates', () => {
  let tplId;
  test('생성', async () => {
    const r = await request(app).post('/api/templates').set(AUTH)
      .send({ name:`tpl_${Date.now()}`,type:'SMS',content:'안녕 {{name}}님' });
    expect(r.status).toBe(201);
    tplId = r.body.data.id;
  });
  test('목록', async () => {
    const r = await request(app).get('/api/templates').set(AUTH);
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.data)).toBe(true);
  });
  test('단건', async () => {
    const r = await request(app).get(`/api/templates/${tplId}`).set(AUTH);
    expect(r.status).toBe(200);
    expect(r.body.data.id).toBe(tplId);
  });
  test('삭제', async () => {
    const r = await request(app).delete(`/api/templates/${tplId}`).set(AUTH);
    expect(r.status).toBe(200);
  });
  test('없는 ID 삭제 → 404', async () => {
    const r = await request(app).delete('/api/templates/999999').set(AUTH);
    expect(r.status).toBe(404);
  });
});

// ── 발송 이력
describe('GET /api/logs', () => {
  beforeAll(async () => {
    await request(app).post('/api/sms/send').set(AUTH).send({ to:'01011110000',content:'이력1' });
    await request(app).post('/api/sms/send').set(AUTH).send({ to:'01022220000',content:'이력2' });
  });
  test('목록', async () => {
    const r = await request(app).get('/api/logs').set(AUTH);
    expect(r.status).toBe(200);
    expect(r.body.data.length).toBeGreaterThan(0);
  });
  test('type 필터', async () => {
    const r = await request(app).get('/api/logs?type=SMS').set(AUTH);
    expect(r.body.data.every(l=>l.type==='SMS')).toBe(true);
  });
  test('페이지네이션', async () => {
    const r = await request(app).get('/api/logs?page=1&limit=2').set(AUTH);
    expect(r.body.pagination).toBeDefined();
    expect(r.body.data.length).toBeLessThanOrEqual(2);
  });
});

// ── 수신거부
describe('/api/blocklist', () => {
  test('등록', async () => {
    const r = await request(app).post('/api/blocklist').set(AUTH)
      .send({ address:'block@example.com',channel:'EMAIL',reason:'테스트' });
    expect(r.status).toBe(201);
  });
  test('목록', async () => {
    const r = await request(app).get('/api/blocklist').set(AUTH);
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.data)).toBe(true);
  });
  test('해제', async () => {
    const r = await request(app).delete('/api/blocklist').set(AUTH)
      .send({ address:'block@example.com',channel:'EMAIL' });
    expect(r.status).toBe(200);
  });
  test('address 없음 → 400', async () => {
    const r = await request(app).post('/api/blocklist').set(AUTH).send({ channel:'SMS' });
    expect(r.status).toBe(400);
  });
});

// ── API Keys
describe('/api/keys', () => {
  let keyId, keyValue;
  test('발급', async () => {
    const r = await request(app).post('/api/keys').set(AUTH)
      .send({ name:'test-key',scopes:'sms',rateLimit:60 });
    expect(r.status).toBe(201);
    expect(r.body.data.key).toMatch(/^nk_/);
    keyId = r.body.data.id; keyValue = r.body.data.key;
  });
  test('목록', async () => {
    const r = await request(app).get('/api/keys').set(AUTH);
    expect(r.body.data.some(k=>k.id===keyId)).toBe(true);
  });
  test('발급된 키로 SMS 발송', async () => {
    const r = await request(app).post('/api/sms/send')
      .set({ Authorization:`Bearer ${keyValue}` })
      .send({ to:'01099990000',content:'새키테스트' });
    expect(r.status).toBe(200);
  });
  test('폐기', async () => {
    const r = await request(app).delete(`/api/keys/${keyId}`).set(AUTH);
    expect(r.status).toBe(200);
  });
  test('폐기된 키 → 401', async () => {
    const r = await request(app).post('/api/sms/send')
      .set({ Authorization:`Bearer ${keyValue}` })
      .send({ to:'01099990000',content:'폐기키' });
    expect(r.status).toBe(401);
  });
});

// ── 브로드캐스트
describe('/api/broadcast', () => {
  let cid;
  test('생성', async () => {
    const r = await request(app).post('/api/broadcast').set(AUTH)
      .send({ name:'API 캠페인',type:'SMS',content:'안녕 {{name}}님' });
    expect(r.status).toBe(201);
    cid = r.body.data.id;
  });
  test('목록', async () => {
    const r = await request(app).get('/api/broadcast').set(AUTH);
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.data)).toBe(true);
  });
  test('수신자 등록', async () => {
    const r = await request(app).post(`/api/broadcast/${cid}/recipients`).set(AUTH)
      .send({ recipients:[{ recipient:'01011111111',variables:{name:'홍길동'} }] });
    expect(r.status).toBe(200);
  });
  test('수신자 통계', async () => {
    const r = await request(app).get(`/api/broadcast/${cid}/recipients/stats`).set(AUTH);
    expect(r.status).toBe(200);
    expect(r.body.data.total).toBeGreaterThan(0);
  });
  test('취소', async () => {
    const r = await request(app).delete(`/api/broadcast/${cid}`).set(AUTH);
    expect(r.status).toBe(200);
  });
  test('name 없음 → 400', async () => {
    const r = await request(app).post('/api/broadcast').set(AUTH).send({ type:'SMS',content:'내용' });
    expect(r.status).toBe(400);
  });
});

// ── 연락처
describe('/api/contacts', () => {
  let cid, gid;
  test('생성', async () => {
    const r = await request(app).post('/api/contacts').set(AUTH)
      .send({ email:`c${Date.now()}@test.com`,name:'API 테스터',tags:['테스트'] });
    expect(r.status).toBe(201);
    expect(r.body.data.tags).toContain('테스트');
    cid = r.body.data.id;
  });
  test('목록', async () => {
    const r = await request(app).get('/api/contacts').set(AUTH);
    expect(r.status).toBe(200);
    expect(r.body.total).toBeGreaterThan(0);
  });
  test('단건', async () => {
    const r = await request(app).get(`/api/contacts/${cid}`).set(AUTH);
    expect(r.body.data.id).toBe(cid);
  });
  test('수정', async () => {
    const r = await request(app).patch(`/api/contacts/${cid}`).set(AUTH)
      .send({ name:'수정완료',tags:['수정'] });
    expect(r.body.data.name).toBe('수정완료');
  });
  test('그룹 생성', async () => {
    const r = await request(app).post('/api/contacts/groups').set(AUTH)
      .send({ name:`그룹${Date.now()}`,color:'#ff0000' });
    expect(r.status).toBe(201);
    gid = r.body.data.id;
  });
  test('그룹 목록', async () => {
    const r = await request(app).get('/api/contacts/groups').set(AUTH);
    expect(r.body.data.some(g=>g.id===gid)).toBe(true);
  });
  test('그룹 멤버 추가', async () => {
    const r = await request(app).post(`/api/contacts/groups/${gid}/members`).set(AUTH)
      .send({ contactIds:[cid] });
    expect(r.status).toBe(200);
  });
  test('그룹 멤버 조회', async () => {
    const r = await request(app).get(`/api/contacts/groups/${gid}/members`).set(AUTH);
    expect(r.body.data.length).toBe(1);
  });
  test('그룹 멤버 제거', async () => {
    const r = await request(app).delete(`/api/contacts/groups/${gid}/members`).set(AUTH)
      .send({ contactIds:[cid] });
    expect(r.status).toBe(200);
  });
  test('구독 취소', async () => {
    const c = await request(app).get(`/api/contacts/${cid}`).set(AUTH);
    const r = await request(app).post('/api/contacts/unsubscribe').set(AUTH)
      .send({ address:c.body.data.email,channel:'EMAIL' });
    expect(r.status).toBe(200);
  });
  test('삭제', async () => {
    const r = await request(app).delete(`/api/contacts/${cid}`).set(AUTH);
    expect(r.status).toBe(200);
  });
  test('email/phone 없음 → 400', async () => {
    const r = await request(app).post('/api/contacts').set(AUTH).send({ name:'이름만' });
    expect(r.status).toBe(400);
  });
});

// ── A/B 테스트
describe('/api/ab', () => {
  let tid;
  test('생성', async () => {
    const r = await request(app).post('/api/ab').set(AUTH)
      .send({ name:'API AB',type:'SMS',testDurationMin:9999,
        variants:[{ name:'A',ratio:0.5,content:'A 내용' },{ name:'B',ratio:0.5,content:'B 내용' }] });
    expect(r.status).toBe(201);
    expect(r.body.data.variants.length).toBe(2);
    tid = r.body.data.id;
  });
  test('목록', async () => {
    const r = await request(app).get('/api/ab').set(AUTH);
    expect(r.body.data.some(t=>t.id===tid)).toBe(true);
  });
  test('단건', async () => {
    const r = await request(app).get(`/api/ab/${tid}`).set(AUTH);
    expect(r.body.data.id).toBe(tid);
  });
  test('결과', async () => {
    const r = await request(app).get(`/api/ab/${tid}/results`).set(AUTH);
    expect(r.status).toBe(200);
    expect(r.body.data.variants.length).toBe(2);
  });
  test('variants < 2 → 400', async () => {
    const r = await request(app).post('/api/ab').set(AUTH)
      .send({ name:'1개',type:'SMS',variants:[{ name:'A',ratio:1.0,content:'A' }] });
    expect(r.status).toBe(400);
  });
  test('ratio != 1.0 → 400', async () => {
    const r = await request(app).post('/api/ab').set(AUTH)
      .send({ name:'비율오류',type:'SMS',
        variants:[{ name:'A',ratio:0.3,content:'A' },{ name:'B',ratio:0.3,content:'B' }] });
    expect(r.status).toBe(400);
  });
});

// ── 예약
describe('/api/schedule', () => {
  let jid;
  const futureTime = new Date(Date.now()+86400000).toISOString();
  test('예약 생성', async () => {
    const r = await request(app).post('/api/schedule').set(AUTH)
      .send({ type:'SMS',to:'01012345678',content:'예약문자',scheduledAt:futureTime });
    expect(r.status).toBe(201);
    jid = r.body.data.id;
  });
  test('목록', async () => {
    const r = await request(app).get('/api/schedule').set(AUTH);
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.data)).toBe(true);
  });
  test('취소', async () => {
    const r = await request(app).delete(`/api/schedule/${jid}`).set(AUTH);
    expect(r.status).toBe(200);
  });
});

// ── 추적
describe('/track + /api/tracking', () => {
  test('GET /api/tracking 목록', async () => {
    const r = await request(app).get('/api/tracking').set(AUTH);
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
  });
  test('GET /track/open/:id → 1x1 GIF', async () => {
    const r = await request(app).get('/track/open/nonexistentid')
      .set('User-Agent','TestBrowser/1.0');
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toContain('image/gif');
  });
  test('GET /track/click/invalid → 404', async () => {
    const r = await request(app).get('/track/click/nonexistentid');
    expect(r.status).toBe(404);
  });
});

// ── 큐
describe('GET /api/queue/stats', () => {
  test('200 + available false', async () => {
    const r = await request(app).get('/api/queue/stats').set(AUTH);
    expect(r.status).toBe(200);
    expect(r.body.data.available).toBe(false);
  });
});

// ── 404
describe('404', () => {
  test('없는 경로', async () => {
    const r = await request(app).get('/api/nonexistent');
    expect(r.status).toBe(404);
    expect(r.body.success).toBe(false);
  });
});
