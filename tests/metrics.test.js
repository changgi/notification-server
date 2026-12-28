// tests/metrics.test.js
// "집계 화면은 있는데 아무도 값을 넣지 않는" 수치들이 실제 발송·요청으로 채워지는지 확인한다.
//  - 발송사별 성공·실패·지연 (/api/providers/metrics, /health)
//  - API 게이트웨이 라우트별 호출 수·오류 수·응답 시간 (/api/gateway)
//  - SLA 평균 전송 시간과 위반 알림 메일
//  - 다이제스트·정기 내보내기의 기준 시간대
jest.mock('axios');
jest.mock('nodemailer');
const axios = require('axios');
const nodemailer = require('nodemailer');
const sendMail = jest.fn();
nodemailer.createTransport.mockReturnValue({ sendMail });

Object.assign(process.env, {
  NAVER_ACCESS_KEY: 'ak', NAVER_SECRET_KEY: 'sk', NAVER_SERVICE_ID: 'svc', NAVER_SENDER_PHONE: '01000000000',
  SMTP_HOST: 'smtp.test', SMTP_USER: 'u', SMTP_PASS: 'p', SMTP_FROM_NAME: 'T', SMTP_FROM_EMAIL: 'no-reply@test.com',
  BACKGROUND_JOBS: 'false',
});

const request = require('supertest');
const app = require('../src/index');
const db = require('../src/db/database');

const KEY = process.env.MASTER_API_KEY;
const AUTH = { Authorization: `Bearer ${KEY}` };
const post = (url, body) => request(app).post(url).set(AUTH).send(body);
const put = (url, body) => request(app).put(url).set(AUTH).send(body);
const get = (url) => request(app).get(url).set(AUTH);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const smsOk = () => ({ data: { requestId: 'req-1', statusCode: '202', statusName: 'success' } });
const sum = (rows, f) => rows.reduce((s, r) => s + (r[f] || 0), 0);

beforeEach(() => {
  axios.post.mockReset().mockResolvedValue(smsOk());
  sendMail.mockReset().mockResolvedValue({ messageId: '<m@test>' });
});

describe('발송사별 수치', () => {
  const metrics = async (channel, provider) =>
    (await get(`/api/providers/metrics?channel=${channel}`)).body.data.filter(r => r.provider === provider);

  test('이메일 발송 성공이 발송사(smtp)의 성공 건수와 지연 시간으로 집계된다', async () => {
    sendMail.mockImplementation(async () => { await sleep(30); return { messageId: '<slow@test>' }; });
    const before = await metrics('EMAIL', 'smtp');
    const r = await post('/api/email/send', { to: 'pm1@test.com', subject: '안내', text: '본문' });
    expect(r.status).toBe(200);
    const after = await metrics('EMAIL', 'smtp');
    expect(sum(after, 'sent') - sum(before, 'sent')).toBe(1);
    expect(sum(after, 'failed') - sum(before, 'failed')).toBe(0);
    expect(sum(after, 'total_ms') - sum(before, 'total_ms')).toBeGreaterThanOrEqual(25);
  });

  test('SMS 실패가 실패 건수로 집계되고, 연속 3번 실패하면 발송사 상태가 비정상이 된다', async () => {
    axios.post.mockRejectedValue(new Error('SENS 장애'));
    const before = await metrics('SMS', 'sens');
    for (let i = 0; i < 3; i++) await post('/api/sms/send', { to: `0104444000${i}`, content: '테스트' });
    const after = await metrics('SMS', 'sens');
    expect(sum(after, 'failed') - sum(before, 'failed')).toBe(3);
    expect(sum(after, 'sent') - sum(before, 'sent')).toBe(0);
    const health = (await get('/api/providers/health')).body.data.find(h => h.channel === 'SMS' && h.provider === 'sens');
    expect(health).toMatchObject({ healthy: false });
  });

  test('다시 성공하면 발송사 상태가 정상으로 돌아온다', async () => {
    const r = await post('/api/sms/send', { to: '01044440009', content: '복구' });
    expect(r.status).toBe(200);
    const health = (await get('/api/providers/health')).body.data.find(h => h.channel === 'SMS' && h.provider === 'sens');
    expect(health).toMatchObject({ healthy: true, failCount: 0 });
  });

  test('설정이 빠져 발송사에 닿지도 못한 요청은 발송사 실패로 세지 않는다', async () => {
    const before = await metrics('SMS', 'sens');
    const saved = process.env.NAVER_SERVICE_ID;
    delete process.env.NAVER_SERVICE_ID;
    try {
      const r = await post('/api/sms/send', { to: '01044440010', content: '설정 없음' });
      expect(r.status).toBe(503);
    } finally { process.env.NAVER_SERVICE_ID = saved; }
    const after = await metrics('SMS', 'sens');
    expect(sum(after, 'failed') - sum(before, 'failed')).toBe(0);
  });
});

describe('집계와 한도에서 빠져 있던 발송 경로', () => {
  const usage = async (ch) => (await get(`/api/quota/usage/${ch}`)).body.data.usage.daily;
  const KAKAO_ENV = { KAKAO_API_KEY: 'k', KAKAO_USER_ID: 'u', KAKAO_SENDER_KEY: 's', KAKAO_SENDER_PHONE: '0212345678' };
  const kakaoOk = () => axios.post.mockImplementation(async (url) =>
    (String(url).includes('/token/') ? { data: { code: 0, token: 'tok' } } : { data: { code: 0, message: 'ok', mid: 777 } }));
  beforeAll(() => Object.assign(process.env, KAKAO_ENV));

  test('대량 SMS 도 사용량에 건수만큼 집계된다', async () => {
    const before = await usage('SMS');
    const r = await post('/api/sms/send-bulk', { messages: [1, 2, 3].map(i => ({ to: `0107777000${i}`, content: '대량' })) });
    expect(r.status).toBe(200);
    await sleep(50);
    expect(await usage('SMS') - before).toBe(3);
  });

  test('알림톡 발송이 사용량(KAKAO)과 발송사 수치에 집계된다', async () => {
    kakaoOk();
    const before = await usage('KAKAO');
    const r = await post('/api/kakao/alimtalk', { to: '01077771000', templateCode: 'T1', variables: { name: '홍길동' } });
    expect(r.status).toBe(200);
    await sleep(50);
    expect(await usage('KAKAO') - before).toBe(1);
    const m = (await get('/api/providers/metrics?channel=KAKAO')).body.data.filter(x => x.provider === 'kakao_alimtalk');
    expect(sum(m, 'sent')).toBe(1);
  });

  test('알림톡 대량 발송은 수신자 수만큼 집계된다', async () => {
    kakaoOk();
    const before = await usage('KAKAO');
    const r = await post('/api/kakao/alimtalk/bulk', { templateCode: 'T1', messages: [{ to: '01077771001' }, { to: '01077771002' }] });
    expect(r.status).toBe(200);
    await sleep(50);
    expect(await usage('KAKAO') - before).toBe(2);
  });

  test('수신을 거부한(구독 해지) 번호로는 알림톡·친구톡을 보내지 않는다', async () => {
    kakaoOk();
    const un = await post('/api/subscriptions/unsubscribe', { address: '01077772000', channel: 'SMS' });
    expect(un.status).toBeLessThan(300);
    const calls = axios.post.mock.calls.length;
    const a = await post('/api/kakao/alimtalk', { to: '01077772000', templateCode: 'T1' });
    const f = await post('/api/kakao/friendtalk', { to: '01077772000', content: '안내' });
    expect([a.status, f.status]).toEqual([403, 403]);
    expect(axios.post.mock.calls.length).toBe(calls);
  });

  test('KAKAO 사용량 한도를 넘으면 알림톡이 429 로 거절된다', async () => {
    kakaoOk();
    const used = await usage('KAKAO');
    const plan = await put('/api/quota/plans', { channel: 'KAKAO', dailyLimit: used + 1 });
    expect(plan.status).toBeLessThan(300);
    try {
      const ok = await post('/api/kakao/alimtalk', { to: '01077773001', templateCode: 'T1' });
      expect(ok.status).toBe(200);
      await sleep(50);
      const over = await post('/api/kakao/alimtalk', { to: '01077773002', templateCode: 'T1' });
      expect(over.status).toBe(429);
      expect(over.body.code).toBe('QUOTA_EXCEEDED');
    } finally { await put('/api/quota/plans', { channel: 'KAKAO', dailyLimit: 0 }); }
  });

  test('테넌트의 알림톡 일간 한도(dailyLimitKakao)가 적용되고, 알림톡은 SMS 한도를 쓰지 않는다', async () => {
    const tenants = require('../src/tenant/tenantService');
    const count = (where) => db.prepare(`SELECT COUNT(*) AS c FROM send_logs WHERE tenant_id='default' AND date(created_at)=date('now') AND ${where}`).get().c;
    const kakaoToday = count("provider LIKE 'kakao%'");
    const smsToday = count("type='SMS' AND provider NOT LIKE 'kakao%'");
    expect(kakaoToday).toBeGreaterThan(0);
    // 알림톡 한도를 이미 쓴 만큼으로 두면 1건도 더 못 보낸다
    db.prepare("UPDATE tenants SET daily_limit_kakao=?, daily_limit_sms=? WHERE id='default'").run(kakaoToday, smsToday + 1);
    try {
      expect(() => tenants.checkDailyLimit('default', 'KAKAO', 1)).toThrow(/한도 초과/);
      // SMS 한도는 알림톡 건수를 빼고 센다 → 1건 여유가 있다
      expect(() => tenants.checkDailyLimit('default', 'SMS', 1)).not.toThrow();
      kakaoOk();
      const r = await post('/api/kakao/alimtalk', { to: '01077774001', templateCode: 'T1' });
      expect(r.status).toBe(429);
    } finally { db.prepare("UPDATE tenants SET daily_limit_kakao=0, daily_limit_sms=0 WHERE id='default'").run(); }
  });

  test('카카오 설정이 없으면 템플릿·결과 조회도 중계사를 부르지 않고 503 으로 답한다', async () => {
    const saved = process.env.KAKAO_API_KEY;
    delete process.env.KAKAO_API_KEY;
    axios.post.mockClear();
    try {
      const list = await get('/api/kakao/templates');
      const status = await get('/api/kakao/status/12345');
      expect([list.status, status.status]).toEqual([503, 503]);
      expect(list.body).toMatchObject({ code: 'NOT_CONFIGURED' });
      expect(list.body.message).toContain('KAKAO_API_KEY');
      expect(axios.post).not.toHaveBeenCalled();     // "undefined" 키로 외부에 요청을 보내지 않는다
    } finally { process.env.KAKAO_API_KEY = saved; }
  });

  test('카카오 설정이 없으면 503 NOT_CONFIGURED 로 무엇이 빠졌는지 알려 준다', async () => {
    delete process.env.KAKAO_SENDER_KEY;
    try {
      const r = await post('/api/kakao/alimtalk', { to: '01077775001', templateCode: 'T1' });
      expect(r.status).toBe(503);
      expect(r.body.code).toBe('NOT_CONFIGURED');
      expect(r.body.message).toContain('KAKAO_SENDER_KEY');
    } finally { Object.assign(process.env, KAKAO_ENV); }
  });
});

describe('외부 호출의 시간 제한', () => {
  test('SENS·카카오 호출에 시간 제한이 걸려 있다 (응답 없는 발송사에 요청이 끝없이 매달리지 않는다)', async () => {
    axios.post.mockClear();
    await post('/api/sms/send', { to: '01088880001', content: '시간 제한' });
    const smsConfig = axios.post.mock.calls[0][2];
    expect(smsConfig.timeout).toBeGreaterThanOrEqual(1000);
    expect(smsConfig.timeout).toBeLessThanOrEqual(60000);

    axios.post.mockClear();
    axios.post.mockImplementation(async (url) => (String(url).includes('/token/') ? { data: { code: 0, token: 'tok' } } : { data: { code: 0, message: 'ok', mid: 1 } }));
    await post('/api/kakao/alimtalk', { to: '01088880002', templateCode: 'T1' });
    expect(axios.post.mock.calls.length).toBeGreaterThanOrEqual(2);
    for (const call of axios.post.mock.calls) expect(call[2].timeout).toBeGreaterThanOrEqual(1000);
  });
});

describe('API 게이트웨이 수치', () => {
  const route = async (id) => (await get(`/api/gateway/routes/${id}`)).body.data;

  test('라우트에 해당하는 요청이 호출 수·응답 시간·요청 기록으로 남는다', async () => {
    const before = await route('rt_sms');
    const r = await post('/api/sms/send', { to: '01055550001', content: '게이트웨이' });
    expect(r.status).toBe(200);
    const after = await route('rt_sms');
    expect(after.hit_count - before.hit_count).toBe(1);
    expect(after.error_count - before.error_count).toBe(0);
    const log = db.prepare("SELECT * FROM gateway_logs WHERE route_id='rt_sms' ORDER BY id DESC LIMIT 1").get();
    expect(log).toMatchObject({ method: 'POST', path: '/api/sms/send', status_code: 200, tenant_id: 'default' });
    expect(log.resp_ms).toBeGreaterThanOrEqual(0);
  });

  test('4xx·5xx 응답은 오류 수로도 집계된다', async () => {
    const before = await route('rt_sms');
    const r = await post('/api/sms/send', { content: '수신자 없음' });
    expect(r.status).toBe(400);
    const after = await route('rt_sms');
    expect(after.hit_count - before.hit_count).toBe(1);
    expect(after.error_count - before.error_count).toBe(1);
  });

  test('요청 기록에 API 키 원문을 남기지 않는다', async () => {
    await post('/api/sms/send', { to: '01055550002', content: '키 확인' });
    const rows = db.prepare('SELECT api_key FROM gateway_logs').all();
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(String(row.api_key || '')).not.toContain(KEY);
  });

  test('라우트에 해당하지 않는 요청은 기록하지 않는다', async () => {
    const before = db.prepare('SELECT COUNT(*) AS c FROM gateway_logs').get().c;
    await get('/healthz');
    await get('/api/sla/status');
    expect(db.prepare('SELECT COUNT(*) AS c FROM gateway_logs').get().c).toBe(before);
  });

  test('통계 화면의 전체 호출 수가 라우트별 호출 수의 합과 같다', async () => {
    const stats = (await get('/api/gateway/stats')).body.data;
    const routes = (await get('/api/gateway/routes')).body.data;
    expect(stats.total_hits).toBe(sum(routes, 'hit_count'));
    expect(stats.total_errors).toBe(sum(routes, 'error_count'));
    expect(stats.total_hits).toBeGreaterThanOrEqual(4);
  });
});

describe('SLA', () => {
  test('평균 전송 시간이 실제 전송에 걸린 시간으로 집계된다', async () => {
    sendMail.mockImplementation(async () => { await sleep(40); return { messageId: '<sla@test>' }; });
    await post('/api/email/send', { to: 'sla1@test.com', subject: 's', text: 't' });
    await sleep(50);
    const email = (await get('/api/sla/status')).body.data.find(s => s.channel === 'EMAIL');
    expect(email.avgDeliveryMs).toBeGreaterThan(0);
  });

  test('성공률이 목표에 못 미치면 설정한 수신자에게 알림 메일을 한 번 보낸다', async () => {
    // 앞선 테스트들이 이미 열어 둔 인시던트를 닫고 시작한다 (열려 있는 동안에는 새로 만들지 않는다)
    for (const inc of (await get('/api/sla/incidents?channel=SMS&status=open')).body.data) await post(`/api/sla/incidents/${inc.id}/resolve`, {});
    const cfg = await put('/api/sla/configs', { channel: 'SMS', successRateTarget: 99, alertRecipient: 'ops@test.com' });
    expect(cfg.status).toBe(200);
    axios.post.mockRejectedValue(new Error('SENS 장애'));
    for (let i = 0; i < 12; i++) await post('/api/sms/send', { to: `010666600${String(i).padStart(2, '0')}`, content: 'x' });
    await sleep(300);

    const incidents = (await get('/api/sla/incidents?channel=SMS&status=open')).body.data;
    expect(incidents).toHaveLength(1);
    const alerts = sendMail.mock.calls.map(c => c[0]).filter(m => m.to === 'ops@test.com');
    expect(alerts).toHaveLength(1);
    expect(alerts[0].subject).toContain('SLA');
    expect(alerts[0].subject).toContain('SMS');
  });

  test('알림 수신자를 설정하지 않은 채널은 인시던트만 남기고 메일은 보내지 않는다', async () => {
    sendMail.mockRejectedValue(new Error('SMTP 장애'));
    for (let i = 0; i < 12; i++) await post('/api/email/send', { to: `slaf${i}@test.com`, subject: 's', text: 't' });
    await sleep(300);
    const incidents = (await get('/api/sla/incidents?channel=EMAIL&status=open')).body.data;
    expect(incidents).toHaveLength(1);
    expect(sendMail.mock.calls.map(c => c[0].to)).not.toContain('ops@test.com');
  });
});

describe('정시 작업의 기준 시간대', () => {
  // 2026-01-05 00:30 UTC = 한국 시간 월요일 09:30 (UTC 기준으로는 0시, 미국 동부로는 일요일 19시)
  const MON_0930_KST = new Date('2026-01-05T00:30:00Z');
  const clockParts = (d) => require('../src/utils/scheduleClock').clockParts(d);
  const digest = require('../src/digest/digestService');
  const exporter = require('../src/advexport/advExportService');

  test('기본 시간대는 Asia/Seoul 이고 SCHEDULE_TIMEZONE 으로 바꿀 수 있다', () => {
    expect(clockParts(MON_0930_KST)).toMatchObject({ hour: 9, dow: 1, day: 5 });
    process.env.SCHEDULE_TIMEZONE = 'America/New_York';
    try { expect(clockParts(MON_0930_KST)).toMatchObject({ hour: 19, dow: 0, day: 4 }); }
    finally { delete process.env.SCHEDULE_TIMEZONE; }
  });

  test('일간 다이제스트는 기준 시간대의 발송 시각에만 나간다', async () => {
    const at9 = digest.createConfig({ name: '9시 요약', frequency: 'daily', sendHour: 9 });
    const at0 = digest.createConfig({ name: '0시 요약', frequency: 'daily', sendHour: 0 });
    await digest.queueItem({ configId: at9.id, recipient: 'd9@test.com', title: 'a', body: 'b' });
    await digest.queueItem({ configId: at0.id, recipient: 'd0@test.com', title: 'a', body: 'b' });

    const results = await digest.runScheduledDigests('default', MON_0930_KST);
    expect(results.map(r => r.recipient)).toEqual(['d9@test.com']);
    expect(sendMail.mock.calls.map(c => c[0].to)).toEqual(['d9@test.com']);
  });

  test('주간 다이제스트는 기준 시간대의 요일을 따른다', async () => {
    const mon = digest.createConfig({ name: '월요일 요약', frequency: 'weekly', sendHour: 9, sendDow: 1 });
    const sun = digest.createConfig({ name: '일요일 요약', frequency: 'weekly', sendHour: 9, sendDow: 0 });
    await digest.queueItem({ configId: mon.id, recipient: 'wmon@test.com', title: 'a', body: 'b' });
    await digest.queueItem({ configId: sun.id, recipient: 'wsun@test.com', title: 'a', body: 'b' });
    const results = await digest.runScheduledDigests('default', MON_0930_KST);
    expect(results.map(r => r.recipient)).toEqual(['wmon@test.com']);
  });

  test('정기 내보내기는 주기(매일·매주·매월)를 지키고 같은 시간대에 두 번 돌지 않는다', async () => {
    const names = (rs) => rs.map(r => exporter.getJob(r.jobId).name).sort();
    exporter.createSchedule({ name: '매일', reportType: 'logs', frequency: 'daily', sendHour: 9 });
    exporter.createSchedule({ name: '매주', reportType: 'logs', frequency: 'weekly', sendHour: 9 });
    exporter.createSchedule({ name: '매월', reportType: 'logs', frequency: 'monthly', sendHour: 9 });
    exporter.createSchedule({ name: '다른 시각', reportType: 'logs', frequency: 'daily', sendHour: 0 });

    // 월요일(5일) 09시: 매일·매주만
    expect(names(await exporter.runScheduledExports('default', MON_0930_KST))).toEqual(['[스케줄] 매일', '[스케줄] 매주']);
    // 같은 시(時)에 다시 불려도(서버 재시작 등) 또 만들지 않는다
    expect(await exporter.runScheduledExports('default', new Date('2026-01-05T00:45:00Z'))).toEqual([]);
    // 화요일 09시: 매일만
    expect(names(await exporter.runScheduledExports('default', new Date('2026-01-06T00:30:00Z')))).toEqual(['[스케줄] 매일']);
    // 2월 1일(일요일) 09시: 매일·매월
    expect(names(await exporter.runScheduledExports('default', new Date('2026-02-01T00:30:00Z')))).toEqual(['[스케줄] 매월', '[스케줄] 매일'].sort());
    await sleep(300);   // 비동기로 만드는 파일이 끝나기를 기다린다
  });
});

describe('일간 한도 계산', () => {
  const tenants = require('../src/tenant/tenantService');
  const insertAt = db.prepare("INSERT INTO send_logs (tenant_id, type, provider, recipient, content, status, created_at) VALUES (?,?,?,?,?,?,?)");
  const local = (expr) => db.prepare(`SELECT datetime('now','localtime',${expr}) AS t`).get().t;

  test('오늘(서버 현지 날짜) 0시부터의 발송만 센다', async () => {
    const t = (await post('/api/tenants', { name: 'limit-boundary' })).body.data.id;
    db.prepare('UPDATE tenants SET daily_limit_email=3 WHERE id=?').run(t);
    const today = db.prepare("SELECT date('now','localtime') AS d").get().d;
    insertAt.run(t, 'EMAIL', 'smtp', 'a', 'c', 'success', `${today} 00:00:00`);                 // 오늘 첫 순간 → 센다
    insertAt.run(t, 'EMAIL', 'smtp', 'b', 'c', 'success', local("'start of day','-1 second'")); // 어제 마지막 순간 → 안 센다
    insertAt.run(t, 'EMAIL', 'smtp', 'c', 'c', 'success', local("'-2 days'"));
    insertAt.run(t, 'SMS', 'sens', 'd', 'c', 'success', `${today} 00:00:01`);                   // 다른 채널
    expect(() => tenants.checkDailyLimit(t, 'EMAIL', 2)).not.toThrow();     // 1건 사용 + 2건 = 3
    expect(() => tenants.checkDailyLimit(t, 'EMAIL', 3)).toThrow(/한도 초과: EMAIL 1\/3/);
  });

  test('발송 이력 전체를 훑지 않고 날짜 색인으로 센다 (이력이 쌓여도 발송마다 느려지지 않는다)', () => {
    const plan = tenants.dailyUsagePlan().map(r => r.detail).join(' | ');
    expect(plan).toMatch(/USING (COVERING )?INDEX idx_send_logs_tenant/);
    expect(plan).not.toMatch(/SCAN send_logs(?! USING)/);
    expect(plan).toMatch(/created_at>\? AND created_at<\?/);
  });
});

describe('발송 이력 목록의 조회 비용', () => {
  const plan = (sql, params) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(params).map(r => r.detail).join(' | ');

  test('상태·유형으로 거른 건수는 색인만 읽고 센다 (이력 행을 하나씩 열어 보지 않는다)', () => {
    const byStatus = plan('SELECT COUNT(*) AS total FROM send_logs WHERE status = @s AND tenant_id = @t', { s: 'failed', t: 'default' });
    const byType   = plan('SELECT COUNT(*) AS total FROM send_logs WHERE type = @y AND tenant_id = @t', { y: 'SMS', t: 'default' });
    expect(byStatus).toMatch(/USING COVERING INDEX idx_send_logs_tenant_status \(tenant_id=\? AND status=\?\)/);
    expect(byType).toMatch(/USING COVERING INDEX idx_send_logs_tenant_type \(tenant_id=\? AND type=\?\)/);
  });

  test('상태로 거른 목록도 정렬을 따로 하지 않고 색인 순서대로 읽는다', () => {
    const p = plan('SELECT * FROM send_logs WHERE status = @s AND tenant_id = @t ORDER BY created_at DESC LIMIT 20 OFFSET 0', { s: 'failed', t: 'default' });
    expect(p).toMatch(/USING INDEX idx_send_logs_tenant_status/);
    expect(p).not.toMatch(/TEMP B-TREE/);
  });

  test('거른 목록의 결과와 건수가 맞다', async () => {
    const t = (await post('/api/tenants', { name: 'log-list' })).body.data.id;
    const T = { ...AUTH, 'X-Tenant-ID': t };
    const ins = db.prepare("INSERT INTO send_logs (tenant_id, type, provider, recipient, content, status, created_at) VALUES (?,?,?,?,?,?,datetime('now', ?))");
    for (let i = 0; i < 30; i++) ins.run(t, i % 3 ? 'EMAIL' : 'SMS', 'smtp', `l${i}`, 'c', i % 5 ? 'success' : 'failed', `-${i} minutes`);
    const failed = (await request(app).get('/api/logs?status=failed&limit=4').set(T)).body;
    expect(failed.pagination.total).toBe(6);
    expect(failed.data.map(r => r.recipient)).toEqual(['l0', 'l5', 'l10', 'l15']);   // 최신 순
    const sms = (await request(app).get('/api/logs?type=SMS&limit=100').set(T)).body;
    expect(sms.pagination.total).toBe(10);
    expect(sms.data.every(r => r.type === 'SMS')).toBe(true);
  });
});
