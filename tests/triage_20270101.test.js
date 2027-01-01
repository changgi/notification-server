// tests/triage_20270101.test.js
// 2027-01-01 NextSAST 15회차 분류에서 "실제 결함"으로 확인한 것들의 회귀 테스트.
//  - 수신거부 안내 페이지가 구독 주소·채널을 HTML 로 해석한다 (XSS sink)
//  - 폼 렌더 HTML: 라벨·설정 이스케이프, 리디렉션 스킴 제한, Host 헤더 주입 차단
//  - 자동 생성 메시지 ID 가 Math.random 대신 난수
//  - SendGrid 웹훅: application/json 배열 본문을 받고, 서명이 다르면 거절한다
//  - SENS 웹훅: application/json 본문도 읽는다
// 외부 발송만 목으로 대체한다 (DB·인증·라우팅은 실제 코드)
jest.mock('../src/services/smsService', () => ({ sendSms: jest.fn(), sendSmsBulk: jest.fn(), getSmsStatus: jest.fn() }));
jest.mock('../src/services/emailService', () => ({ sendEmail: jest.fn(), sendEmailMultiProvider: jest.fn() }));
jest.mock('../src/alerts/alertService', () => ({ recordFailure: jest.fn(), sendCriticalAlert: jest.fn() }));

const crypto  = require('crypto');
const request = require('supertest');
const app     = require('../src/index');

const MASTER = { Authorization: `Bearer ${process.env.MASTER_API_KEY}` };

describe('수신거부 안내 페이지 — 구독 주소·채널을 HTML 로 해석하지 않는다', () => {
  test('태그가 든 주소·채널은 이스케이프해서 보여 준다', async () => {
    const sub = await request(app).post('/api/subscriptions/subscribe').set(MASTER)
      .send({ address: '<img src=x onerror=alert(1)>', channel: '<i>email</i>' });
    expect(sub.status).toBe(201);

    const page = await request(app).get(`/api/subscriptions/unsubscribe/${sub.body.data.token}`);
    expect(page.status).toBe(200);
    expect(page.text).not.toContain('<img src=x');
    expect(page.text).not.toContain('<I>EMAIL</I>');
    expect(page.text).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(page.text).toContain('&lt;I&gt;EMAIL&lt;/I&gt;');
  });
});

describe('폼 렌더 HTML — 입력값을 HTML·스크립트로 해석하지 않는다', () => {
  let formId;

  beforeAll(async () => {
    const r = await request(app).post('/api/forms').set(MASTER).send({
      name: '<script>alert("name")</script>폼',
      description: '<img src=x onerror=alert(2)>',
      fields: [{ id: 'q', type: 'text', label: '<b onmouseover=alert(3)>질문</b>', placeholder: '"><script>alert(4)</script>' }],
      settings: { submitLabel: '<i>보내기</i>', successMsg: '<u>완료</u>', redirect: 'javascript:alert(5)' },
      styles: { primaryColor: '#6c63ff;}</style><script>alert(6)</script>' },
    });
    expect(r.status).toBe(201);
    formId = r.body.data.form_id;
  });

  test('폼 이름·설명·필드·설정의 태그는 이스케이프되고, javascript: 리디렉션은 버린다', async () => {
    const page = await request(app).get(`/api/forms/${formId}/render`);
    expect(page.status).toBe(200);
    expect(page.text).not.toContain('<script>alert("name")</script>');
    expect(page.text).not.toContain('<img src=x onerror=alert(2)>');
    expect(page.text).not.toContain('<b onmouseover=alert(3)>');
    expect(page.text).not.toContain('<script>alert(4)</script>');
    expect(page.text).not.toContain('<i>보내기</i>');
    expect(page.text).not.toContain('javascript:alert(5)');
    expect(page.text).not.toContain('<script>alert(6)');
    expect(page.text).toContain('&lt;script&gt;alert(&quot;name&quot;)&lt;/script&gt;폼');
    expect(page.text).toContain('&lt;b onmouseover=alert(3)&gt;질문&lt;/b&gt;');
    expect(page.text).toContain('&lt;i&gt;보내기&lt;/i&gt;');
  });

  test('https 리디렉션은 문자열 리터럴로 넣는다', async () => {
    await request(app).patch(`/api/forms/${formId}`).set(MASTER)
      .send({ settings: { submitLabel: '제출', successMsg: '완료', redirect: 'https://example.com/ok?x=1' } });
    const page = await request(app).get(`/api/forms/${formId}/render`);
    expect(page.text).toContain('window.location="https://example.com/ok?x=1"');
  });

  test('Host 헤더에 따옴표를 섞어도 스크립트로 빠져나가지 않는다', async () => {
    const evil = "evil';alert(1);//";
    const page = await request(app).get(`/api/forms/${formId}/render`).set('Host', evil);
    expect(page.status).toBe(200);
    expect(page.text).not.toContain(evil);
    // 호스트 형식이 아니면 상대 경로로 렌더한다
    expect(page.text).toContain(`fetch("/api/forms/${formId}/submit"`);
  });
});

describe('자동 생성 메시지 ID — 추측할 수 있는 Math.random 을 쓰지 않는다', () => {
  test('messageId 없이 만든 리포트 ID 는 매번 다른 hex 난수', async () => {
    const a = await request(app).post('/api/delivery').set(MASTER).send({ channel: 'SMS', recipient: '01012340001' });
    const b = await request(app).post('/api/delivery').set(MASTER).send({ channel: 'SMS', recipient: '01012340002' });
    expect(a.status).toBe(201);
    expect(a.body.data.message_id).toMatch(/^msg_\d+_[0-9a-f]{12}$/);
    expect(b.body.data.message_id).not.toBe(a.body.data.message_id);
  });
});

describe('웹훅 본문·서명', () => {
  const KEY = 'sendgrid-webhook-key-for-test';
  afterEach(() => { delete process.env.SENDGRID_WEBHOOK_KEY; });

  test('SENS: application/json 본문을 읽는다', async () => {
    const res = await request(app).post('/api/webhooks/sens')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ requestId: 'req-json-1', statusName: 'success' }));
    expect(res.status).toBe(200);
  });

  test('SendGrid: application/json 배열 본문을 받고, 서명이 다르면 403 · 맞으면 200', async () => {
    process.env.SENDGRID_WEBHOOK_KEY = KEY;
    const body = JSON.stringify([{ event: 'delivered', sg_message_id: 'none.1', email: 'a@b.test' }]);
    const ts   = String(Date.now());
    const sig  = crypto.createHmac('sha256', KEY).update(ts + body).digest('base64');

    const bad = await request(app).post('/api/webhooks/sendgrid')
      .set('Content-Type', 'application/json')
      .set('x-twilio-email-event-webhook-signature', 'not-a-valid-signature')
      .set('x-twilio-email-event-webhook-timestamp', ts)
      .send(body);
    expect(bad.status).toBe(403);

    const ok = await request(app).post('/api/webhooks/sendgrid')
      .set('Content-Type', 'application/json')
      .set('x-twilio-email-event-webhook-signature', sig)
      .set('x-twilio-email-event-webhook-timestamp', ts)
      .send(body);
    expect(ok.status).toBe(200);
  });
});
