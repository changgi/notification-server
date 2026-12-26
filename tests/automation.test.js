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
