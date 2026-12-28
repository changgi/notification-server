// tests/automation.test.js
// 자동화 기능이 "응답한다"가 아니라 "결과가 맞다"를 확인한다.
// 발송 서비스는 실제 코드를 쓰고 전송 계층(axios, nodemailer)만 바꾼다.
jest.mock('axios');
jest.mock('nodemailer');
const axios = require('axios');
const nodemailer = require('nodemailer');
const sendMail = jest.fn();
nodemailer.createTransport.mockReturnValue({ sendMail });

Object.assign(process.env, {
  NAVER_ACCESS_KEY: 'ak', NAVER_SECRET_KEY: 'sk', NAVER_SERVICE_ID: 'svc', NAVER_SENDER_PHONE: '01000000000',
  SMTP_HOST: 'smtp.test', SMTP_USER: 'u', SMTP_PASS: 'p', SMTP_FROM_NAME: 'T', SMTP_FROM_EMAIL: 'no-reply@test.com',
});

const request = require('supertest');
const app = require('../src/index');
const db = require('../src/db/database');

const AUTH = { Authorization: `Bearer ${process.env.MASTER_API_KEY}` };
const post = (url, body) => request(app).post(url).set(AUTH).send(body);
const get = (url) => request(app).get(url).set(AUTH);
const logs = (recipient) => db.prepare('SELECT type, status, error_msg FROM send_logs WHERE recipient = ? ORDER BY id').all(recipient);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const smsOk = () => ({ data: { requestId: 'req-1', statusCode: '202', statusName: 'success' } });

beforeEach(() => {
  axios.post.mockReset().mockResolvedValue(smsOk());
  sendMail.mockReset().mockResolvedValue({ messageId: '<m@test>' });
});

describe('대체 발송 체인 (failover)', () => {
  let chainId;
  beforeAll(async () => {
    const r = await post('/api/failover', { name: 'SMS 후 이메일', steps: [{ channel: 'SMS' }, { channel: 'EMAIL' }] });
    expect(r.status).toBe(201);
    chainId = r.body.data.id;
  });

  test('첫 단계가 성공하면 다음 단계는 실행하지 않는다', async () => {
    const r = await post(`/api/failover/${chainId}/execute`, { recipient: '01033330001', content: '인증번호 1234' });
    expect(r.body.data).toMatchObject({ finalStatus: 'success' });
    expect(r.body.data.steps.map(s => [s.channel, s.status])).toEqual([['SMS', 'success']]);
    expect(sendMail).not.toHaveBeenCalled();
    expect(logs('01033330001')).toEqual([{ type: 'SMS', status: 'success', error_msg: null }]);
  });

  test('첫 단계가 실패하면 다음 단계로 넘어가고, 단계마다 발송 이력이 남는다', async () => {
    axios.post.mockRejectedValueOnce(new Error('SENS 장애'));
    const r = await post(`/api/failover/${chainId}/execute`, { recipient: 'fallback@test.com', subject: '인증', content: '인증번호 1234' });
    expect(r.body.data.finalStatus).toBe('success');
    expect(r.body.data.steps.map(s => [s.channel, s.status])).toEqual([['SMS', 'failed'], ['EMAIL', 'success']]);
    expect(sendMail.mock.calls[0][0]).toMatchObject({ to: 'fallback@test.com', subject: '인증' });
    expect(logs('fallback@test.com')).toEqual([
      { type: 'SMS', status: 'failed', error_msg: 'SENS 장애' },
      { type: 'EMAIL', status: 'success', error_msg: null },
    ]);
  });

  test('모든 단계가 실패하면 all_failed 이고 실행 이력에 남는다', async () => {
    axios.post.mockRejectedValueOnce(new Error('SENS 장애'));
    sendMail.mockRejectedValueOnce(new Error('SMTP 장애'));
    const r = await post(`/api/failover/${chainId}/execute`, { recipient: 'allfail@test.com', content: 'x' });
    expect(r.body.data.finalStatus).toBe('all_failed');
    const ex = await get(`/api/failover/${chainId}/executions`);
    expect(JSON.stringify(ex.body)).toContain('allfail@test.com');
  });

  test('수신거부 대상에게는 어느 단계도 전송하지 않는다', async () => {
    await post('/api/blocklist', { address: 'optout-chain@test.com', channel: 'EMAIL' });
    await post('/api/blocklist', { address: 'optout-chain@test.com', channel: 'SMS' });
    const r = await post(`/api/failover/${chainId}/execute`, { recipient: 'optout-chain@test.com', content: 'x' });
    expect(r.body.data.finalStatus).toBe('all_failed');
    expect(axios.post).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
  });
});

describe('플로우 (여러 단계 자동 발송)', () => {
  test('조건에 따라 갈라지고, 변수를 채워 발송하며, 실행 기록이 남는다', async () => {
    const flow = await post('/api/flows', {
      name: '가입 환영',
      steps: [
        { stepType: 'send', channel: 'EMAIL', subject: '{{name}}님 환영합니다', body: '<p>{{name}}님, 가입을 환영합니다.</p>' },
        { stepType: 'condition', conditionKey: 'plan', conditionOp: 'eq', conditionValue: 'pro', trueStep: 3, falseStep: 5 },
        { stepType: 'send', channel: 'SMS', body: '{{name}}님, 프로 요금제 안내입니다.' },
        { stepType: 'end' },
        { stepType: 'send', channel: 'SMS', body: '{{name}}님, 무료 요금제 안내입니다.' },
      ],
    });
    expect(flow.status).toBe(201);
    const id = flow.body.data.id;

    const run = await post(`/api/flows/${id}/start`, { recipient: 'flow-pro@test.com', context: { name: '홍길동', plan: 'pro' } });
    expect(run.status).toBe(202);
    await sleep(500);

    expect(sendMail.mock.calls[0][0]).toMatchObject({ to: 'flow-pro@test.com', subject: '홍길동님 환영합니다', html: '<p>홍길동님, 가입을 환영합니다.</p>' });
    const smsBodies = axios.post.mock.calls.map(c => c[1].content);
    expect(smsBodies).toEqual(['홍길동님, 프로 요금제 안내입니다.']);   // end 단계에서 멈추므로 무료 안내는 나가지 않는다
    expect(logs('flow-pro@test.com').map(l => [l.type, l.status])).toEqual(expect.arrayContaining([['EMAIL', 'success'], ['SMS', 'success']]));

    const runs = await get(`/api/flows/${id}/runs`);
    expect(JSON.stringify(runs.body)).toContain('flow-pro@test.com');

    axios.post.mockClear();
    await post(`/api/flows/${id}/start`, { recipient: 'flow-free@test.com', context: { name: '김무료', plan: 'free' } });
    await sleep(500);
    expect(axios.post.mock.calls.map(c => c[1].content)).toEqual(['김무료님, 무료 요금제 안내입니다.']);
  });
});

describe('세그먼트 (조건으로 대상 고르기)', () => {
  test('조건 계산, 비활성 연락처 제외, 수신거부 제외', async () => {
    const mk = async (name, address, variables) => (await post('/api/contacts', { name, channel: 'EMAIL', address, variables })).body.data.id;
    await mk('서울 VIP', 'seg-a@test.com', { city: 'seoul', grade: 'vip', spend: 500000 });
    await mk('서울 일반', 'seg-b@test.com', { city: 'seoul', grade: 'basic', spend: 20000 });
    await mk('부산 VIP', 'seg-c@test.com', { city: 'busan', grade: 'vip', spend: 900000 });
    const gone = await mk('탈퇴한 서울 VIP', 'seg-d@test.com', { city: 'seoul', grade: 'vip', spend: 700000 });
    await mk('수신거부 서울 VIP', 'seg-e@test.com', { city: 'seoul', grade: 'vip', spend: 800000 });
    await request(app).delete(`/api/contacts/${gone}`).set(AUTH);
    await post('/api/subscriptions/unsubscribe', { address: 'seg-e@test.com', channel: 'EMAIL' });

    const seg = await post('/api/segments', {
      name: '서울 VIP', type: 'dynamic',
      rules: [{ field: 'city', op: 'eq', value: 'seoul' }, { field: 'grade', op: 'eq', value: 'vip' }, { field: 'spend', op: 'gt', value: 100000 }],
    });
    expect(seg.status).toBe(201);
    const id = seg.body.data.id;

    const computed = await post(`/api/segments/${id}/compute`, {});
    expect(computed.status).toBe(200);
    const members = (await get(`/api/segments/${id}/members`)).body.data.map(m => m.address || m).sort();
    expect(members).toEqual(['seg-a@test.com', 'seg-e@test.com']);   // 탈퇴(비활성) 연락처는 빠진다

    const recipients = (await get(`/api/segments/${id}/recipients?channel=EMAIL`)).body.data;
    expect(recipients).toEqual(['seg-a@test.com']);                  // 수신거부는 발송 대상에서 빠진다
  });

  test('모르는 연산자가 섞인 조건은 아무도 고르지 않는다 (전원 일치로 처리하지 않는다)', async () => {
    const seg = await post('/api/segments', { name: '오타 조건', type: 'dynamic', rules: [{ field: 'city', op: 'equals', value: 'seoul' }] });
    await post(`/api/segments/${seg.body.data.id}/compute`, {});
    expect((await get(`/api/segments/${seg.body.data.id}/members`)).body.data).toEqual([]);
  });
});

describe('외부 이벤트 수신 파이프라인', () => {
  test('JSON 으로 들어온 이벤트의 값으로 메일을 보내고, 그 테넌트의 발송 이력으로 남는다', async () => {
    const ep = await post('/api/pipeline', {
      name: '주문 알림', slug: 'orders-in',
      actions: [{ type: 'send_email', params: { subject: '주문 접수', template: '<p>{{customer.name}}님 주문 {{order_id}} 접수</p>' } }],
    });
    expect(ep.status).toBeLessThan(300);

    // 외부 시스템은 API Key 없이 호출한다
    const r = await request(app).post('/api/pipeline/in/orders-in').send({ order_id: 'A-100', email: 'buyer@test.com', customer: { name: '김구매' } });
    expect(r.status).toBe(200);
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0][0]).toMatchObject({ to: 'buyer@test.com', subject: '주문 접수' });
    expect(sendMail.mock.calls[0][0].html).toContain('A-100');
    expect(logs('buyer@test.com')).toEqual([{ type: 'EMAIL', status: 'success', error_msg: null }]);
  });
});

describe('옴니채널 · GraphQL 발송도 이력을 남긴다', () => {
  test('옴니채널: 첫 채널 성공', async () => {
    const r = await post('/api/omnichannel/send', { recipient: 'omni@test.com', channels: ['EMAIL', 'SMS'], subject: '안내', content: '본문', strategy: 'first_success' });
    expect(r.status).toBeLessThan(300);
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(axios.post).not.toHaveBeenCalled();
    expect(logs('omni@test.com')).toEqual([{ type: 'EMAIL', status: 'success', error_msg: null }]);
  });

  test('GraphQL sendSms 변이', async () => {
    const r = await post('/api/graphql', { query: 'mutation { sendSms(to: "01077770001", content: "GQL 문자") { success messageId } }' });
    expect(r.body.data.sendSms.success).toBe(true);
    expect(logs('01077770001')).toEqual([{ type: 'SMS', status: 'success', error_msg: null }]);
  });
});

describe('수신자가 직접 한 수신거부·반송·스팸 신고는 발송을 막는다', () => {
  test('구독 기록이 없던 주소의 수신거부도 기록되고, 이후 그 채널로는 발송되지 않는다', async () => {
    const un = await post('/api/subscriptions/unsubscribe', { address: 'never-subscribed@test.com', channel: 'EMAIL', reason: 'user_request' });
    expect(un.status).toBe(200);
    expect(un.body.data.status).toBe('unsubscribed');

    const r = await post('/api/email/send', { to: 'never-subscribed@test.com', subject: '광고', text: '할인' });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('BLOCKED_RECIPIENT');
    expect(sendMail).not.toHaveBeenCalled();
    // 대소문자만 다른 주소도 같은 사람이다
    expect((await post('/api/email/send', { to: 'Never-Subscribed@Test.com', subject: '광고', text: '할인' })).status).toBe(403);
  });

  test('다시 구독하면 발송된다', async () => {
    await post('/api/subscriptions/subscribe', { address: 'never-subscribed@test.com', channel: 'EMAIL' });
    expect((await post('/api/email/send', { to: 'never-subscribed@test.com', subject: '소식', text: '본문' })).status).toBe(200);
  });

  test('수신거부 링크(토큰)로 거부한 사람', async () => {
    const sub = await post('/api/subscriptions/subscribe', { address: 'link-user@test.com', channel: 'EMAIL' });
    const link = await request(app).get(`/api/subscriptions/unsubscribe/${sub.body.data.token}`);   // 메일 속 링크: 인증 없음
    expect(link.status).toBe(200);
    expect((await post('/api/email/send', { to: 'link-user@test.com', subject: '광고', text: 'x' })).status).toBe(403);
  });

  test('반송·스팸 신고된 주소', async () => {
    await post('/api/subscriptions/bounce', { address: 'bounced@test.com', channel: 'EMAIL', reason: 'mailbox full' });
    await post('/api/subscriptions/complaint', { address: 'complained@test.com', channel: 'EMAIL' });
    expect((await post('/api/email/send', { to: 'bounced@test.com', subject: 's', text: 't' })).status).toBe(403);
    expect((await post('/api/email/send', { to: 'complained@test.com', subject: 's', text: 't' })).status).toBe(403);
    expect(sendMail).not.toHaveBeenCalled();
  });

  test('문자 수신거부: 하이픈 표기가 달라도 같은 번호로 본다', async () => {
    await post('/api/subscriptions/unsubscribe', { address: '010-8888-0001', channel: 'SMS' });
    expect((await post('/api/sms/send', { to: '01088880001', content: '광고' })).status).toBe(403);
    expect(axios.post).not.toHaveBeenCalled();
    expect((await post('/api/sms/send', { to: '01088880002', content: '안내' })).status).toBe(200);
  });

  test('특정 분류만 거부한 경우에는 전체 발송을 막지 않는다', async () => {
    await post('/api/subscriptions/subscribe', { address: 'partial@test.com', channel: 'EMAIL', category: 'marketing' });
    await post('/api/subscriptions/unsubscribe', { address: 'partial@test.com', channel: 'EMAIL', category: 'marketing' });
    expect((await post('/api/email/send', { to: 'partial@test.com', subject: '결제 영수증', text: 't' })).status).toBe(200);
  });
});

describe('사용량 집계와 한도 (/api/quota)', () => {
  const usage = async (headers, channel) => (await request(app).get(`/api/quota/usage/${channel}`).set(headers)).body.data.usage;

  test('발송 한 건은 한 번만 집계되고, 발송한 테넌트의 사용량으로 잡힌다', async () => {
    const t = (await post('/api/tenants', { name: 'quota-tenant' })).body.data.id;
    const key = (await request(app).post('/api/keys').set(AUTH).set('X-Tenant-ID', t).send({ name: 'k', scopes: ['all'] })).body.data.key;
    const T = { Authorization: `Bearer ${key}` };

    const before = { mine: (await usage(T, 'EMAIL')).daily, def: (await usage(AUTH, 'EMAIL')).daily };
    expect((await request(app).post('/api/email/send').set(T).send({ to: 'q1@test.com', subject: 's', text: 't' })).status).toBe(200);
    expect((await request(app).post('/api/omnichannel/send').set(T).send({ recipient: 'q2@test.com', channels: ['EMAIL'], subject: 's', content: 'c' })).status).toBeLessThan(300);
    await sleep(100);

    expect((await usage(T, 'EMAIL')).daily - before.mine).toBe(2);   // 직접 1 + 옴니채널 1 (중복 집계 없음)
    expect((await usage(AUTH, 'EMAIL')).daily - before.def).toBe(0); // default 테넌트로 새지 않는다
  });

  test('시간당 한도를 정하면 직접 발송도 그 한도에서 멈춘다', async () => {
    const t = (await post('/api/tenants', { name: 'quota-limit' })).body.data.id;
    const key = (await request(app).post('/api/keys').set(AUTH).set('X-Tenant-ID', t).send({ name: 'k', scopes: ['all'] })).body.data.key;
    const T = { Authorization: `Bearer ${key}` };
    expect((await request(app).put('/api/quota/plans').set(T).send({ channel: 'SMS', hourlyLimit: 2 })).status).toBeLessThan(300);

    const send = async (to) => { const r = await request(app).post('/api/sms/send').set(T).send({ to, content: 'x' }); await sleep(50); return r; };
    expect((await send('01066660001')).status).toBe(200);
    expect((await send('01066660002')).status).toBe(200);
    const third = await send('01066660003');
    expect(third.status).toBe(429);
    expect(third.body.code).toBe('QUOTA_EXCEEDED');
    expect(axios.post).toHaveBeenCalledTimes(2);
  });
});

describe('개인정보 삭제·열람 요청 (GDPR)', () => {
  const WHO = 'erase-me@test.com';
  test('삭제: 이 사람의 주소가 든 모든 표에서 지우고, 예약 발송도 없애며, 수신거부 기록은 남긴다', async () => {
    await post('/api/contacts', { name: '지울 사람', channel: 'EMAIL', address: WHO, variables: { city: 'seoul' } });
    await post('/api/email/send', { to: WHO, subject: '홍길동님 주문 내역', text: '주소: 서울시 …' });
    await post('/api/email/send', { to: ['other@test.com', WHO], subject: '공동 수신', text: 't' });
    await post('/api/schedule', { type: 'EMAIL', recipient: WHO, subject: '예약', content: '예약 본문', scheduledAt: new Date(Date.now() + 864e5).toISOString() });
    await post('/api/gdpr/consents', { subject: WHO, purpose: 'marketing', granted: true });
    await post('/api/subscriptions/unsubscribe', { address: WHO, channel: 'EMAIL' });
    await post('/api/inbox/' + encodeURIComponent(WHO), { subject: '인박스', body: '본문' }).catch(() => {});

    const reqId = (await post('/api/gdpr/requests', { requestType: 'delete', subject: 'Erase-Me@Test.com' })).body.data.id;   // 대소문자가 달라도 같은 사람
    const done = await post(`/api/gdpr/requests/${reqId}/process`, {});
    expect(done.status).toBe(200);
    expect(done.body.data.status).toBe('completed');

    // 주소가 남아 있는 표가 없어야 한다 (수신거부·처리 기록 제외)
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'search_%'").all().map(r => r.name);
    const remaining = [];
    for (const t of tables) {
      const cols = db.prepare(`SELECT name FROM pragma_table_xinfo('${t}') WHERE hidden=0`).all().map(c => c.name);
      for (const c of cols.filter(c => ['recipient', 'address', 'identifier', 'subject', 'content'].includes(c))) {
        const n = db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE lower(${c}) LIKE '%erase-me@test.com%'`).get().n;
        if (n) remaining.push(`${t}.${c}`);
      }
    }
    expect(remaining.sort()).toEqual(['gdpr_audit_trail.subject', 'gdpr_requests.subject', 'subscriptions.address']);

    // 이력 행은 통계를 위해 남되 내용은 지워진다
    const log = db.prepare("SELECT recipient, subject, content FROM send_logs WHERE recipient = '[DELETED]' LIMIT 1").get();
    expect(log).toEqual({ recipient: '[DELETED]', subject: null, content: '[DELETED]' });
    expect(db.prepare("SELECT COUNT(*) AS n FROM send_logs WHERE content LIKE '%서울시%'").get().n).toBe(0);

    // 삭제 뒤에도 수신거부는 유효하다 (다시 발송되지 않는다)
    expect((await post('/api/email/send', { to: WHO, subject: '광고', text: 'x' })).status).toBe(403);
  });

  test('열람: 이 사람에 대해 가진 데이터를 모아 돌려준다', async () => {
    const who = 'export-me@test.com';
    await post('/api/contacts', { name: '열람 요청자', channel: 'EMAIL', address: who, variables: { grade: 'vip' } });
    await post('/api/email/send', { to: who, subject: '영수증', text: 't' });
    await post('/api/gdpr/consents', { subject: who, purpose: 'marketing', granted: true });
    const reqId = (await post('/api/gdpr/requests', { requestType: 'access', subject: who })).body.data.id;
    const r = await post(`/api/gdpr/requests/${reqId}/process`, {});
    expect(r.body.data.contacts).toEqual([expect.objectContaining({ name: '열람 요청자', address: who })]);
    expect(r.body.data.sendLogs).toEqual([expect.objectContaining({ channel: 'EMAIL', subject: '영수증', status: 'success' })]);
    expect(r.body.data.consents).toHaveLength(1);
  });
});

describe('발송 규칙·청구', () => {
  test('발송 규칙: 조건이 맞을 때만, 쿨다운 안에서는 한 번만', async () => {
    const rule = await post('/api/send-rules', {
      name: '고액 결제 알림', triggerEvent: 'payment.completed', conditions: [{ key: 'amount', op: 'gte', value: 100000 }],
      channels: ['EMAIL'], subject: '{{name}}님 결제 완료', content: '{{amount}}원 결제되었습니다.', cooldownSec: 3600,
    });
    expect(rule.status).toBeLessThan(300);
    const fire = (recipient, context) => post('/api/send-rules/trigger', { event: 'payment.completed', recipient, context });

    await fire('rule-low@test.com', { name: '김소액', amount: 5000 });
    await fire('rule-high@test.com', { name: '박고액', amount: 250000 });
    await sleep(200);
    await fire('rule-high@test.com', { name: '박고액', amount: 300000 });   // 쿨다운 중
    await sleep(200);

    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0][0]).toMatchObject({ to: 'rule-high@test.com', subject: '박고액님 결제 완료' });
    expect(sendMail.mock.calls[0][0].html).toContain('250000원');
  });

  test('청구서: 무료 구간을 뺀 수량 × 단가, 부가세 10%', async () => {
    const t = (await post('/api/tenants', { name: 'billing-tenant' })).body.data.id;
    const key = (await request(app).post('/api/keys').set(AUTH).set('X-Tenant-ID', t).send({ name: 'k', scopes: ['all'], rateLimit: 100000 })).body.data.key;
    const T = { Authorization: `Bearer ${key}` };
    const OP = { ...AUTH, 'X-Tenant-ID': t };   // 단가·인보이스는 운영자가 테넌트를 지정해서 다룬다
    await request(app).put('/api/billing/plans').set(OP).send({ channel: 'SMS', unitPrice: 20, freeTier: 2 });
    for (let i = 0; i < 5; i++) await request(app).post('/api/sms/send').set(T).send({ to: `0105555000${i}`, content: 'x' });
    axios.post.mockRejectedValueOnce(new Error('fail'));
    await request(app).post('/api/sms/send').set(T).send({ to: '01055550009', content: 'x' });   // 실패 건은 청구하지 않는다

    const today = new Date().toISOString().slice(0, 10);
    const first = today.slice(0, 8) + '01';
    const inv = await request(app).post('/api/billing/invoices/generate').set(OP).send({ periodStart: first, periodEnd: '2099-12-31' });
    expect(inv.status).toBeLessThan(300);
    const sms = inv.body.data.line_items.find(l => l.channel === 'SMS');
    expect(sms).toMatchObject({ count: 5, freeTier: 2, billable: 3, unitPrice: 20, amount: 60 });
    expect(inv.body.data).toMatchObject({ subtotal: 60, tax_amount: 6, total_amount: 66 });
  });
});

describe('재발송 규칙', () => {
  const { runPendingRetries } = require('../src/retry/retryRunner');
  const execs = (logId) => db.prepare('SELECT attempt, status, channel FROM retry_executions WHERE log_id = ? ORDER BY id').all(logId);

  test('실패한 발송을 규칙에 따라 다시 보내고, 성공하면 멈춘다', async () => {
    const rule = await post('/api/retry-rules', { name: 'SMS 재시도', triggerChannel: 'SMS', action: 'retry_same', maxAttempts: 3 });
    expect(rule.status).toBe(201);

    axios.post.mockRejectedValueOnce(new Error('SENS 일시 장애'));
    const failed = await post('/api/sms/send', { to: '01044440001', content: '인증번호 9876' });
    expect(failed.status).toBeGreaterThanOrEqual(400);
    const logId = failed.body.logId;
    await sleep(100);
    expect(execs(logId)).toEqual([{ attempt: 1, status: 'pending', channel: 'SMS' }]);

    // 1차 재발송도 실패 → 원래 건 기준으로 2차가 등록된다
    axios.post.mockRejectedValueOnce(new Error('SENS 일시 장애'));
    await runPendingRetries();
    expect(execs(logId).map(e => e.status)).toEqual(['failed', 'pending']);

    // 2차 재발송 성공 → 같은 내용으로 나가고, 더 등록되지 않는다
    axios.post.mockClear();
    await runPendingRetries();
    expect(axios.post).toHaveBeenCalledTimes(1);
    expect(axios.post.mock.calls[0][1]).toMatchObject({ content: '인증번호 9876', messages: [{ to: '01044440001' }] });
    expect(execs(logId).map(e => e.status)).toEqual(['failed', 'sent']);
    await runPendingRetries();
    expect(axios.post).toHaveBeenCalledTimes(1);
    expect(logs('01044440001').map(l => l.status)).toEqual(['failed', 'failed', 'success']);
  });

  test('계속 실패해도 최대 시도 횟수에서 멈춘다', async () => {
    axios.post.mockRejectedValue(new Error('SENS 장애'));
    const failed = await post('/api/sms/send', { to: '01044440002', content: 'x' });
    await sleep(100);
    for (let i = 0; i < 6; i++) await runPendingRetries();
    expect(execs(failed.body.logId).map(e => e.status)).toEqual(['failed', 'failed', 'failed']);   // maxAttempts: 3
    expect(axios.post).toHaveBeenCalledTimes(4);   // 원래 1 + 재발송 3
  });
});

describe('대량 발송 · 추적 · 템플릿 버전', () => {
  test('대량 발송: 변수 치환, 수신거부 제외, 열람·클릭 추적', async () => {
    process.env.TRACKING_ENABLED = 'true';
    process.env.TRACKING_BASE_URL = 'https://notify.example.com';
    await post('/api/blocklist', { address: 'bc-optout@test.com', channel: 'EMAIL' });

    const camp = await post('/api/broadcast', { name: '봄 세일', type: 'EMAIL', subject: '{{name}}님 봄 세일', content: '{{name}}님, 봄 세일 안내',
      html: '<html><body><p>{{name}}님</p><a href="https://shop.example.com/sale">세일 보기</a></body></html>' });
    const id = camp.body.data.id;
    const add = await post(`/api/broadcast/${id}/recipients`, { recipients: [
      { recipient: 'bc-a@test.com', variables: { name: '가나' } },
      { recipient: 'bc-b@test.com', variables: { name: '다라' } },
      { recipient: 'bc-optout@test.com', variables: { name: '거부' } },
    ] });
    expect(add.status).toBeLessThan(300);
    expect((await post(`/api/broadcast/${id}/send`, { batchSize: 10, delayMs: 0 })).status).toBeLessThan(300);
    for (let i = 0; i < 40 && sendMail.mock.calls.length < 2; i++) await sleep(50);
    await sleep(150);

    const sent = sendMail.mock.calls.map(c => c[0]);
    expect(sent.map(m => m.to).sort()).toEqual(['bc-a@test.com', 'bc-b@test.com']);   // 수신거부 대상은 빠진다
    const a = sent.find(m => m.to === 'bc-a@test.com');
    expect(a.subject).toBe('가나님 봄 세일');
    expect(a.html).toContain('<p>가나님</p>');

    // 링크는 추적 주소로 바뀌고 열람 픽셀이 붙는다
    const click = /href="https:\/\/notify\.example\.com(\/track\/click\/[^"]+)"/.exec(a.html);
    const open = /src="https:\/\/notify\.example\.com(\/track\/open\/[^"]+)"/.exec(a.html);
    expect(click && open).toBeTruthy();
    expect(a.html).not.toContain('href="https://shop.example.com/sale"');

    // 수신자가 메일을 열고 링크를 누른다 (인증 없음)
    expect((await request(app).get(open[1])).status).toBe(200);
    const redirect = await request(app).get(click[1]);
    expect(redirect.status).toBe(301);
    expect(redirect.headers.location).toBe('https://shop.example.com/sale');

    const logId = db.prepare("SELECT id FROM send_logs WHERE recipient = 'bc-a@test.com' ORDER BY id DESC").get().id;
    const stats = (await get(`/api/tracking/${logId}`)).body.data;
    expect(JSON.stringify(stats)).toMatch(/"(opens?|open_count|opened|totalOpens)":\s*1|"opened":\s*true/);

    const detail = (await get(`/api/broadcast/${id}`)).body.data;
    expect(detail).toMatchObject({ status: 'done', success_count: 2 });
    delete process.env.TRACKING_ENABLED;
  });

  test('템플릿 버전: 승인하면 현재 버전이 되고, 롤백하면 이전 내용으로 돌아간다', async () => {
    const created = await post('/api/templates', { name: '버전 관리 대상', type: 'SMS', content: 'v0 내용' });
    expect(created.body).toMatchObject({ success: true });
    const tpl = created.body.data.id;
    const v1 = (await post(`/api/template-versions/${tpl}`, { content: 'v1 내용 {{name}}', changeLog: '첫 개정' })).body.data;
    await post(`/api/template-versions/version/${v1.id}/submit`, {});
    expect((await post(`/api/template-versions/version/${v1.id}/approve`, {})).status).toBe(200);
    expect((await get(`/api/template-versions/${tpl}/current`)).body.data.body).toBe('v1 내용 {{name}}');

    const v2 = (await post(`/api/template-versions/${tpl}`, { content: 'v2 내용', changeLog: '둘째 개정' })).body.data;
    await post(`/api/template-versions/version/${v2.id}/submit`, {});
    await post(`/api/template-versions/version/${v2.id}/approve`, {});
    expect((await get(`/api/template-versions/${tpl}/current`)).body.data.body).toBe('v2 내용');
    // 실제 발송에 쓰이는 템플릿 본문도 바뀐다
    expect(db.prepare('SELECT content FROM templates WHERE id = ?').get(tpl).content).toBe('v2 내용');

    expect((await post(`/api/template-versions/${tpl}/rollback/${v1.id}`, {})).status).toBe(200);
    expect(db.prepare('SELECT content FROM templates WHERE id = ?').get(tpl).content).toBe('v1 내용 {{name}}');
    const r = await post('/api/sms/send-template', { to: '01012340000', template: tpl, variables: { name: '홍길동' } });
    expect(r.status).toBe(200);
    expect(axios.post.mock.calls[0][1].content).toBe('v1 내용 홍길동');
  });
});

describe('연락처 가져오기', () => {
  test('형식이 틀린 행은 넣지 않고 이유를 남기며, 중복·수신거부를 건드리지 않는다', async () => {
    await post('/api/contacts', { name: '기존 사람', channel: 'EMAIL', address: 'imp-existing@test.com' });
    await post('/api/subscriptions/unsubscribe', { address: 'imp-optout@test.com', channel: 'EMAIL' });

    const csv = '\uFEFFname,email,grade\r\n'           // 엑셀 CSV (BOM, CRLF)
      + '새 사람,imp-new@test.com,vip\r\n'
      + '기존 사람,imp-existing@test.com,basic\r\n'
      + '틀린 주소,not-an-email,basic\r\n'
      + '"쉼표, 있는 이름",imp-comma@test.com,vip\r\n'
      + '거부한 사람,imp-optout@test.com,vip\r\n'
      + '전화 가입,010-7777-1234,basic\r\n'
      + ',,\r\n';
    const run = await post('/api/contact-import/run', { name: '12월 명단', rawData: csv, sourceType: 'csv' });
    expect(run.status).toBe(201);
    await sleep(200);

    const job = (await get('/api/contact-import/jobs')).body.data.find(j => j.job_id === run.body.data.jobId);
    expect(job).toMatchObject({ status: 'done', total_rows: 7, imported: 4, skipped: 1, failed: 2 });

    const errors = (await get(`/api/contact-import/jobs/${run.body.data.jobId}/errors`)).body.data;
    expect(errors.map(e => [e.row_num, e.error])).toEqual([[4, '이메일 형식이 아님'], [8, 'address 없음']]);

    const row = (addr) => db.prepare('SELECT name, channel, variables FROM contacts WHERE address = ?').get(addr);
    expect(row('imp-new@test.com')).toMatchObject({ name: '새 사람', channel: 'EMAIL', variables: '{"grade":"vip"}' });
    expect(row('imp-comma@test.com').name).toBe('쉼표, 있는 이름');
    expect(row('010-7777-1234').channel).toBe('SMS');          // 전화번호는 문자 채널로
    expect(row('not-an-email')).toBeUndefined();

    // 가져오기가 수신거부를 되살리지 않는다
    expect((await post('/api/email/send', { to: 'imp-optout@test.com', subject: 's', text: 't' })).status).toBe(403);
  });
});

describe('A/B 테스트', () => {
  test('변형별로 실제 발송하고, 열람·클릭이 변형별로 집계되어 승자가 정해진다', async () => {
    process.env.TRACKING_ENABLED = 'true';
    process.env.TRACKING_BASE_URL = 'https://notify.example.com';
    await post('/api/blocklist', { address: 'ab-optout@test.com', channel: 'EMAIL' });

    const created = await post('/api/ab', {
      name: '제목 실험', splitMethod: 'sequential', winnerMetric: 'click',
      variants: [
        { name: 'A', subject: '지금 할인 중', html: '<html><body><p>A안</p><a href="https://shop.example.com/a">보기</a></body></html>', splitPct: 50 },
        { name: 'B', subject: '{{name}}님만을 위한 할인', html: '<html><body><p>B안 {{name}}</p><a href="https://shop.example.com/b">보기</a></body></html>', splitPct: 50 },
      ],
    });
    expect(created.status).toBeLessThan(300);
    const id = created.body.data.id;

    const recipients = [
      { recipient: 'ab-1@test.com', variables: { name: '일' } }, { recipient: 'ab-2@test.com', variables: { name: '이' } }, { recipient: 'ab-optout@test.com' },
      { recipient: 'ab-4@test.com', variables: { name: '사' } }, { recipient: 'ab-5@test.com', variables: { name: '오' } }, { recipient: 'ab-6@test.com', variables: { name: '육' } },
    ];
    const started = await post(`/api/ab/${id}/start`, { recipients });
    expect(started.status).toBe(200);

    // 실제로 나갔다: A 는 3명 중 수신거부 1명을 뺀 2통, B 는 3통
    const mails = sendMail.mock.calls.map(c => c[0]);
    expect(mails.filter(m => m.subject === '지금 할인 중').map(m => m.to).sort()).toEqual(['ab-1@test.com', 'ab-2@test.com']);
    expect(mails.filter(m => /님만을 위한 할인$/.test(m.subject)).map(m => m.to).sort()).toEqual(['ab-4@test.com', 'ab-5@test.com', 'ab-6@test.com']);
    expect(mails.find(m => m.to === 'ab-4@test.com')).toMatchObject({ subject: '사님만을 위한 할인' });

    const variants = () => db.prepare('SELECT name, sent_count, open_count, click_count FROM ab_variants WHERE test_id = ? ORDER BY name').all(id);
    expect(variants()).toEqual([
      { name: 'A', sent_count: 2, open_count: 0, click_count: 0 },   // 보내지 못한 수신거부 대상은 세지 않는다
      { name: 'B', sent_count: 3, open_count: 0, click_count: 0 },
    ]);

    // 수신자의 행동: A 는 1명이 열기만, B 는 2명이 열고 그중 1명이 두 번 클릭
    const link = (to, kind) => new RegExp(`https://notify\\.example\\.com(/track/${kind}/[^"]+)"`).exec(mails.find(m => m.to === to).html)[1];
    await request(app).get(link('ab-1@test.com', 'open'));
    await request(app).get(link('ab-1@test.com', 'open'));      // 같은 사람이 다시 열어도 1회
    await request(app).get(link('ab-4@test.com', 'open'));
    await request(app).get(link('ab-5@test.com', 'open'));
    await request(app).get(link('ab-5@test.com', 'click'));
    await request(app).get(link('ab-5@test.com', 'click'));
    await sleep(150);

    expect(variants()).toEqual([
      { name: 'A', sent_count: 2, open_count: 1, click_count: 0 },
      { name: 'B', sent_count: 3, open_count: 2, click_count: 1 },
    ]);
    const winner = await get(`/api/ab/${id}/winner`);
    expect(winner.body.data.name).toBe('B');
    delete process.env.TRACKING_ENABLED;
  });
});

describe('SLA', () => {
  test('발송 결과가 집계되고, 목표 성공률에 못 미치면 인시던트가 한 번 열린다', async () => {
    const t = (await post('/api/tenants', { name: 'sla-tenant' })).body.data.id;
    const key = (await request(app).post('/api/keys').set(AUTH).set('X-Tenant-ID', t).send({ name: 'k', scopes: ['all'], rateLimit: 100000 })).body.data.key;
    const T = { Authorization: `Bearer ${key}` };
    await request(app).put('/api/sla/configs').set(T).send({ channel: 'SMS', successRateTarget: 95 });

    for (let i = 0; i < 12; i++) {
      if (i % 3 === 0) axios.post.mockRejectedValueOnce(new Error('SENS 장애'));     // 12건 중 4건 실패 → 66.67%
      await request(app).post('/api/sms/send').set(T).send({ to: `0103300${String(i).padStart(4, '0')}`, content: 'x' });
    }
    await sleep(300);

    const sms = (await request(app).get('/api/sla/status').set(T)).body.data.find(s => s.channel === 'SMS');
    expect(sms).toMatchObject({ totalSent: 12, successRate: 66.67, slaTarget: 95, compliant: false });

    const incidents = (await request(app).get('/api/sla/incidents?status=open').set(T)).body.data;
    expect(incidents).toHaveLength(1);    // 실패할 때마다 새로 열지 않는다
    expect(incidents[0]).toMatchObject({ channel: 'SMS', incident_type: 'high_fail_rate' });

    // 다른 테넌트의 집계에는 섞이지 않는다
    const mine = (await get('/api/sla/status')).body.data.find(s => s.channel === 'SMS');
    expect(mine.totalSent).not.toBe(12);
  });
});
