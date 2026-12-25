// tests/ssrf.test.js
// 사용자가 지정한 주소로 서버가 요청을 보내는 기능이 내부망을 향하지 않는지 확인한다.
jest.mock('axios');
const axios = require('axios');
const request = require('supertest');
const { assertPublicUrl, isPrivateAddress, safeFetch } = require('../src/utils/safeFetch');
const app = require('../src/index');

const AUTH = { Authorization: `Bearer ${process.env.MASTER_API_KEY}` };
const realFetch = global.fetch;
afterEach(() => { global.fetch = realFetch; delete process.env.WEBHOOK_ALLOWED_HOSTS; delete process.env.WEBHOOK_ALLOW_PRIVATE; });

describe('주소 판정', () => {
  test.each([
    '127.0.0.1', '127.8.8.8', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.10', '169.254.169.254',
    '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', '::ffff:10.0.0.1', '::ffff:7f00:1',
  ])('%s 는 내부 주소', (ip) => expect(isPrivateAddress(ip)).toBe(true));

  test.each(['8.8.8.8', '1.1.1.1', '172.32.0.1', '192.167.1.1', '100.63.0.1', '2606:4700:4700::1111'])(
    '%s 는 공개 주소', (ip) => expect(isPrivateAddress(ip)).toBe(false));

  test.each([
    'http://127.0.0.1:6379/', 'http://localhost/admin', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]:3000/',
    'http://10.0.0.5/hook', 'http://2130706433/', 'http://0x7f.1/', 'http://017700000001/',
    'file:///etc/passwd', 'gopher://127.0.0.1:25/', 'ftp://example.com/', 'not a url', '',
  ])('%s 는 거부', async (url) => {
    await expect(assertPublicUrl(url)).rejects.toMatchObject({ code: 'UNSAFE_URL' });
  });

  test('공개 IP 주소는 통과', async () => {
    await expect(assertPublicUrl('https://8.8.8.8/hook')).resolves.toBeInstanceOf(URL);
  });

  test('허용 목록과 전체 허용 설정', async () => {
    process.env.WEBHOOK_ALLOWED_HOSTS = 'hooks.internal.example, 10.0.5.20';
    await expect(assertPublicUrl('http://10.0.5.20/hook')).resolves.toBeInstanceOf(URL);
    await expect(assertPublicUrl('http://hooks.internal.example/x')).resolves.toBeInstanceOf(URL);
    await expect(assertPublicUrl('http://10.0.5.21/hook')).rejects.toMatchObject({ code: 'UNSAFE_URL' });
    process.env.WEBHOOK_ALLOW_PRIVATE = 'true';
    await expect(assertPublicUrl('http://10.0.5.21/hook')).resolves.toBeInstanceOf(URL);
  });

  test('safeFetch 는 리다이렉트를 따라가지 않고, 내부 주소면 요청 자체를 하지 않는다', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200 });
    await safeFetch('https://8.8.8.8/hook', { method: 'POST' });
    expect(global.fetch.mock.calls[0][1]).toMatchObject({ method: 'POST', redirect: 'manual' });
    await expect(safeFetch('http://127.0.0.1/')).rejects.toMatchObject({ code: 'UNSAFE_URL' });
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });
});

describe('기능별 적용', () => {
  test('규칙(DSL)의 webhook 동작: 내부 주소면 요청하지 않고 실패로 보고', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200 });
    const dslText = 'WHEN probe.fired\nTHEN call http://169.254.169.254/latest/meta-data/';
    const created = await request(app).post('/api/dsl/rules').set(AUTH).send({ name: 'ssrf', dslText });
    expect(created.status).toBe(201);
    const r = await request(app).post('/api/dsl/trigger').set(AUTH).send({ eventType: 'probe.fired', context: {} });
    expect(r.body.data[0].actions[0]).toMatchObject({ type: 'webhook', ok: false });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('아웃바운드 웹훅 테스트 발송: 내부 주소면 요청하지 않는다', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, text: async () => 'ok' });
    const wh = await request(app).post('/api/outbound-webhooks').set(AUTH).send({ name: 'in', url: 'http://127.0.0.1:6379/', events: ['send.success'] });
    expect(wh.status).toBeLessThan(300);
    await request(app).post(`/api/outbound-webhooks/${wh.body.data.id}/test`).set(AUTH).send({});
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('SNS 구독 확인: AWS SNS 주소만 호출한다 (인증 없는 경로)', async () => {
    axios.get.mockResolvedValue({ data: 'ok' });
    const post = (SubscribeURL) => request(app).post('/api/webhooks/ses')
      .set('x-amz-sns-message-type', 'SubscriptionConfirmation').send({ SubscribeURL, TopicArn: 'arn:aws:sns:ap-northeast-2:1:t' });

    for (const bad of ['http://169.254.169.254/latest/meta-data/', 'http://127.0.0.1:3000/api/keys',
      'https://sns.ap-northeast-2.amazonaws.com.evil.test/', 'https://evil.test/?sns.us-east-1.amazonaws.com',
      'http://sns.us-east-1.amazonaws.com/', 'https://user@sns.us-east-1.amazonaws.com/', undefined]) {
      expect((await post(bad)).status).toBe(400);
    }
    expect(axios.get).not.toHaveBeenCalled();

    const ok = await post('https://sns.ap-northeast-2.amazonaws.com/?Action=ConfirmSubscription&Token=abc');
    expect(ok.status).toBe(200);
    expect(axios.get).toHaveBeenCalledTimes(1);
  });
});
