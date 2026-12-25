// tests/delivery.test.js
// 실제 발송 서비스(smsService, emailService)와 그 위의 라우트·자동화를 함께 검증한다.
// 다른 테스트와 달리 발송 서비스를 목으로 바꾸지 않고, 바깥으로 나가는 전송 계층
// (HTTP 클라이언트 axios, SMTP 클라이언트 nodemailer, SendGrid SDK)만 바꾼다.
// 그래야 "전송은 됐는데 실패로 기록되는" 종류의 결함이 잡힌다.
jest.mock('axios');
jest.mock('nodemailer');
jest.mock('@sendgrid/mail');

const axios = require('axios');
const nodemailer = require('nodemailer');
const sgMail = require('@sendgrid/mail');

const sendMail = jest.fn();
nodemailer.createTransport.mockReturnValue({ sendMail });

Object.assign(process.env, {
  NAVER_ACCESS_KEY: 'ak', NAVER_SECRET_KEY: 'sk', NAVER_SERVICE_ID: 'svc', NAVER_SENDER_PHONE: '01000000000',
  SMTP_HOST: 'smtp.test', SMTP_USER: 'u', SMTP_PASS: 'p', SMTP_FROM_NAME: '테스트', SMTP_FROM_EMAIL: 'no-reply@test.com',
  SENDGRID_API_KEY: 'SG.test', SENDGRID_FROM_EMAIL: 'no-reply@test.com', SENDGRID_FROM_NAME: '테스트',
});

const request = require('supertest');
const app = require('../src/index');
const db = require('../src/db/database');
const { sendSms, sendSmsBulk } = require('../src/services/smsService');
const { sendEmail } = require('../src/services/emailService');
const { runAsTenant } = require('../src/tenant/tenantContext');

const AUTH = { Authorization: `Bearer ${process.env.MASTER_API_KEY}` };
const post = (url, body) => request(app).post(url).set(AUTH).send(body);
const logOf = (recipient) => db.prepare('SELECT * FROM send_logs WHERE recipient = ? ORDER BY id DESC').get(recipient);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

beforeEach(() => {
  axios.post.mockReset().mockResolvedValue({ data: { requestId: 'req-1', statusCode: '202', statusName: 'success' } });
  sendMail.mockReset().mockResolvedValue({ messageId: '<m-1@test>', accepted: ['x'], rejected: [] });
  sgMail.send.mockReset().mockResolvedValue([{ statusCode: 202, headers: { 'x-message-id': 'sg-1' } }]);
});

describe('발송 서비스: 성공 경로', () => {
  test('sendSms 는 SENS 에 서명된 요청을 보내고 결과를 돌려준다', async () => {
    const r = await sendSms({ to: '01012345678', content: '안녕하세요' });
    expect(r).toMatchObject({ provider: 'sens', requestId: 'req-1' });
    const [url, body, opts] = axios.post.mock.calls[0];
    expect(url).toContain('/sms/v2/services/svc/messages');
    expect(body).toMatchObject({ from: '01000000000', content: '안녕하세요', messages: [{ to: '01012345678' }] });
    expect(opts.headers['x-ncp-iam-access-key']).toBe('ak');
    expect(opts.headers['x-ncp-apigw-signature-v2']).toEqual(expect.any(String));
  });

  test('sendEmail(smtp) 는 메일을 넘기고 messageId 를 돌려준다', async () => {
    const r = await sendEmail({ to: ['a@test.com', 'b@test.com'], subject: '제목', text: '본문', cc: 'c@test.com' });
    expect(r).toMatchObject({ provider: 'smtp', messageId: '<m-1@test>' });
    expect(sendMail.mock.calls[0][0]).toMatchObject({ to: 'a@test.com, b@test.com', cc: 'c@test.com', subject: '제목', text: '본문' });
  });

  test('sendEmail(sendgrid) 도 성공을 돌려준다', async () => {
    const r = await sendEmail({ provider: 'sendgrid', to: 'a@test.com', subject: '제목', html: '<p>본문</p>' });
    expect(r).toMatchObject({ provider: 'sendgrid', messageId: 'sg-1' });
  });

  test('전송 계층이 실패하면 예외가 그대로 전달된다', async () => {
    axios.post.mockRejectedValueOnce(new Error('SENS 500'));
    await expect(sendSms({ to: '01012345678', content: 'x' })).rejects.toThrow('SENS 500');
  });
});

describe('직접 발송 API: 전송 결과가 응답과 이력에 그대로 반영된다', () => {
  test('SMS 성공 → 200, 이력 success, 전송 1회', async () => {
    const r = await post('/api/sms/send', { to: '01011110001', content: '성공 문자' });
    expect(r.status).toBe(200);
    expect(r.body.data.requestId).toBe('req-1');
    expect(logOf('01011110001')).toMatchObject({ status: 'success', request_id: 'req-1', type: 'SMS' });
    expect(axios.post).toHaveBeenCalledTimes(1);
  });

  test('이메일 성공 → 200, 이력 success, 전송 1회', async () => {
    const r = await post('/api/email/send', { to: 'ok1@test.com', subject: '안내', text: '본문' });
    expect(r.status).toBe(200);
    expect(logOf('ok1@test.com')).toMatchObject({ status: 'success', message_id: '<m-1@test>', type: 'EMAIL' });
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  test('SMS 실패 → 오류 응답, 이력 failed', async () => {
    axios.post.mockRejectedValueOnce(Object.assign(new Error('한도 초과'), { response: { status: 429 } }));
    const r = await post('/api/sms/send', { to: '01011110002', content: '실패 문자' });
    expect(r.status).toBe(429);
    expect(logOf('01011110002')).toMatchObject({ status: 'failed', error_msg: '한도 초과' });
  });

  test('대량 SMS 성공 → 건별 이력이 모두 success', async () => {
    const r = await post('/api/sms/send-bulk', { messages: [{ to: '01011110003', content: 'a' }, { to: '01011110004', content: 'b' }] });
    expect(r.status).toBe(200);
    expect(logOf('01011110003').status).toBe('success');
    expect(logOf('01011110004').status).toBe('success');
    expect(axios.post).toHaveBeenCalledTimes(1);
  });

  test('템플릿 SMS: 변수를 채워 전송한다', async () => {
    const t = await post('/api/templates', { name: '입금 안내', type: 'SMS', content: '{{name}}님 {{amount}}원 입금 확인' });
    const r = await post('/api/sms/send-template', { to: '01011110005', template: t.body.data.id, variables: { name: '홍길동', amount: '10,000' } });
    expect(r.status).toBe(200);
    expect(axios.post.mock.calls[0][1].content).toBe('홍길동님 10,000원 입금 확인');
  });
});

describe('카카오 알림톡', () => {
  beforeAll(() => Object.assign(process.env, { KAKAO_API_KEY: 'k', KAKAO_USER_ID: 'u', KAKAO_SENDER_KEY: 'sender', KAKAO_SENDER_PHONE: '01000000000' }));

  test('토큰 발급 후 발송하고, 이력에 success 로 남는다', async () => {
    axios.post
      .mockResolvedValueOnce({ data: { code: 0, token: 'tok' } })              // 토큰
      .mockResolvedValueOnce({ data: { code: 0, mid: 777, message: 'ok' } });  // 발송
    const r = await post('/api/kakao/alimtalk', { to: '01011110009', templateCode: 'EDU_WELCOME', variables: { name: '홍길동' } });
    expect(r.status).toBe(200);
    expect(r.body.data.requestId).toBe('777');
    expect(axios.post.mock.calls[1][0]).toContain('/alimtalk/send/');
    expect(logOf('01011110009')).toMatchObject({ status: 'success', provider: 'kakao_alimtalk' });
  });

  test('발송사가 오류 코드를 돌려주면 실패로 기록한다', async () => {
    axios.post
      .mockResolvedValueOnce({ data: { code: 0, token: 'tok' } })
      .mockResolvedValueOnce({ data: { code: -99, message: '템플릿 미승인' } });
    const r = await post('/api/kakao/alimtalk', { to: '01011110010', templateCode: 'NOPE' });
    expect(r.status).toBe(500);
    expect(logOf('01011110010').status).toBe('failed');
  });
});

describe('수신거부는 서비스 계층에서 막힌다 (어떤 경로로 호출해도)', () => {
  beforeAll(async () => {
    await post('/api/blocklist', { address: '01099990001', channel: 'SMS' });
    await post('/api/blocklist', { address: 'optout@test.com', channel: 'EMAIL' });
  });

  test('서비스를 직접 불러도 전송되지 않는다', async () => {
    await expect(sendSms({ to: '01099990001', content: 'x' })).rejects.toMatchObject({ code: 'BLOCKED_RECIPIENT' });
    await expect(sendSmsBulk({ messages: [{ to: '01011110006', content: 'x' }, { to: '01099990001', content: 'x' }] })).rejects.toMatchObject({ code: 'BLOCKED_RECIPIENT' });
    await expect(sendEmail({ to: 'ok@test.com', bcc: 'optout@test.com', subject: 's', text: 't' })).rejects.toMatchObject({ code: 'BLOCKED_RECIPIENT' });
    expect(axios.post).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
  });

  test('운영자용 시스템 메일(system: true)은 수신거부와 무관하게 나간다', async () => {
    await sendEmail({ system: true, to: 'optout@test.com', subject: '장애 알림', text: 't' });
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  test('다른 테넌트의 수신거부는 적용되지 않는다', async () => {
    await runAsTenant('another-tenant', () => sendSms({ to: '01099990001', content: 'x' }));
    expect(axios.post).toHaveBeenCalledTimes(1);
  });

  test('캠페인 빌더의 발송 노드도 수신거부를 지키고, 정상 수신자에게는 발송 이력을 남긴다', async () => {
    const c = await post('/api/campaigns', {
      name: '환영 캠페인',
      nodes: [
        { id: 'n1', type: 'send_email', config: { subject: '{{name}}님 환영합니다', content: '<p>{{name}}님, 가입을 환영합니다.</p>' }, next: 'n2' },
        { id: 'n2', type: 'exit', config: {} },
      ],
    });
    const id = c.body.data.campaign_id;
    await post(`/api/campaigns/${id}/activate`, {});
    await post(`/api/campaigns/${id}/enroll`, { recipient: 'optout@test.com', variables: { name: '거부' } });
    await post(`/api/campaigns/${id}/enroll`, { recipient: 'welcome@test.com', variables: { name: '홍길동' } });
    await sleep(600);

    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0][0]).toMatchObject({ to: 'welcome@test.com', subject: '홍길동님 환영합니다', html: '<p>홍길동님, 가입을 환영합니다.</p>' });
    expect(logOf('welcome@test.com')).toMatchObject({ status: 'success', type: 'EMAIL' });
    expect(logOf('optout@test.com')).toBeUndefined();
  });

  test('규칙 DSL 의 send EMAIL 은 실제로 메일을 보내고, 수신거부 대상이면 실패로 보고한다', async () => {
    const dslText = 'WHEN order.created\nAND order.amount > 100000\nTHEN send EMAIL to {{customer.email}} WITH content "프리미엄 혜택 안내"';
    expect((await post('/api/dsl/rules', { name: '고액 주문', dslText })).status).toBe(201);

    const hit = await post('/api/dsl/trigger', { eventType: 'order.created', context: { order: { amount: 150000 }, customer: { email: 'vip@test.com' } } });
    expect(hit.body.triggered).toBe(1);
    expect(hit.body.data[0].actions[0]).toMatchObject({ channel: 'EMAIL', recipient: 'vip@test.com', ok: true });
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0][0]).toMatchObject({ to: 'vip@test.com', text: '프리미엄 혜택 안내' });
    expect(logOf('vip@test.com').status).toBe('success');

    const blocked = await post('/api/dsl/trigger', { eventType: 'order.created', context: { order: { amount: 150000 }, customer: { email: 'optout@test.com' } } });
    expect(blocked.body.data[0].actions[0]).toMatchObject({ ok: false });
    expect(sendMail).toHaveBeenCalledTimes(1);   // 추가 전송 없음

    const miss = await post('/api/dsl/trigger', { eventType: 'order.created', context: { order: { amount: 500 }, customer: { email: 'vip@test.com' } } });
    expect(miss.body.triggered).toBe(0);
  });
});
