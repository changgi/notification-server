// tests/crossRef.test.js
// 요청 "본문"에 적은 ID 로 다른 테넌트의 자원을 가리키는 경우.
// 경로의 ID(/api/x/:id)는 인증 직후의 소유권 검사가 막지만, 본문의 groupIds·contactIds·templateId 는 그 검사를 거치지 않는다.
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

const MASTER = { Authorization: `Bearer ${process.env.MASTER_API_KEY}` };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const SECRET = 'victim-secret@a-corp.test';

let A, B;           // 요청 헤더: A = 피해자 테넌트, B = 공격자 테넌트 (둘 다 테넌트 전용 키)
let a = {};         // A 의 자원 ID
const as = (h) => ({
  post: (url, body) => request(app).post(url).set(h).send(body),
  patch: (url, body) => request(app).patch(url).set(h).send(body),
  get: (url) => request(app).get(url).set(h),
});
const sentTo = () => sendMail.mock.calls.map(c => c[0].to);
const dump = (...responses) => responses.map(r => JSON.stringify(r.body)).join('\n');

async function tenantKey(name) {
  const id = (await request(app).post('/api/tenants').set(MASTER).send({ name })).body.data.id;
  const key = (await request(app).post('/api/keys').set({ ...MASTER, 'X-Tenant-ID': id }).send({ name: `${name}-key`, scopes: ['all'], rateLimit: 1000000 })).body.data.key;
  return { Authorization: `Bearer ${key}` };
}

beforeAll(async () => {
  A = await tenantKey('cross-a');
  B = await tenantKey('cross-b');
  const A_ = as(A);
  a.contact = (await A_.post('/api/contacts', { address: SECRET, channel: 'EMAIL', name: '피해자 고객', variables: { grade: 'VIP-SECRET' } })).body.data.id;
  a.group = (await A_.post('/api/contacts/groups', { name: 'A 그룹' })).body.data.id;
  await A_.post(`/api/contacts/groups/${a.group}/members`, { contactIds: [a.contact] });
  a.template = (await A_.post('/api/templates', { name: 'a-secret-template', type: 'EMAIL', subject: 'A 전용 제목 TOPSECRET', content: 'A 전용 본문 TOPSECRET {{name}}' })).body.data.id;
  a.segment = (await A_.post('/api/segments', { name: 'A 세그먼트', type: 'static' })).body.data.id;
  await A_.post(`/api/segments/${a.segment}/members`, { addresses: [SECRET] });
  for (const [k, v] of Object.entries(a)) expect([k, Number.isInteger(v)]).toEqual([k, true]);
});

beforeEach(() => {
  axios.post.mockReset().mockResolvedValue({ data: { requestId: 'r', statusCode: '202', statusName: 'success' } });
  sendMail.mockReset().mockResolvedValue({ messageId: '<m@test>' });
});

describe('연락처 그룹', () => {
  test('다른 테넌트의 연락처를 자기 그룹에 넣어 주소를 읽어 낼 수 없다', async () => {
    const B_ = as(B);
    const g = (await B_.post('/api/contacts/groups', { name: 'B 그룹' })).body.data.id;
    const add = await B_.post(`/api/contacts/groups/${g}/members`, { contactIds: [a.contact] });
    const members = await B_.get(`/api/contacts/groups/${g}/members`);
    expect(dump(add, members)).not.toContain(SECRET);
    expect(dump(add, members)).not.toContain('VIP-SECRET');
    expect(members.body.data).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) AS c FROM contact_group_members WHERE group_id=?').get(g).c).toBe(0);
  });

  test('자기 연락처는 그대로 넣을 수 있고, 섞여 있으면 자기 것만 들어간다', async () => {
    const B_ = as(B);
    const g = (await B_.post('/api/contacts/groups', { name: 'B 그룹 2' })).body.data.id;
    const mine = (await B_.post('/api/contacts', { address: 'b-own@b-corp.test', channel: 'EMAIL', name: 'B 고객' })).body.data.id;
    const add = await B_.post(`/api/contacts/groups/${g}/members`, { contactIds: [mine, a.contact, 99999999] });
    expect(add.status).toBe(200);
    const members = (await B_.get(`/api/contacts/groups/${g}/members`)).body.data;
    expect(members.map(m => m.email)).toEqual(['b-own@b-corp.test']);
  });
});

describe('다른 테넌트의 그룹을 수신자로 지정', () => {
  test('고급 예약: 다른 테넌트의 그룹으로는 아무에게도 발송되지 않는다', async () => {
    const B_ = as(B);
    const sch = await B_.post('/api/adv-schedule', {
      name: '남의 그룹', scheduleType: 'once', runAt: new Date(Date.now() + 3600e3).toISOString(),
      channel: 'EMAIL', subject: '광고', content: '광고 본문', recipientsType: 'group', recipients: [a.group],
    });
    expect(sch.status).toBe(201);
    const run = await B_.post(`/api/adv-schedule/${sch.body.data.id}/run`, {});
    await sleep(100);
    expect(sentTo()).not.toContain(SECRET);
    expect(dump(sch, run)).not.toContain(SECRET);
  });

  test('A/B 테스트: 다른 테넌트의 그룹으로는 시작할 수 없다', async () => {
    const B_ = as(B);
    const t = await B_.post('/api/ab', {
      name: '남의 그룹 AB', channel: 'EMAIL',
      variants: [{ name: 'A', subject: 's1', content: 'c1' }, { name: 'B', subject: 's2', content: 'c2' }],
    });
    expect(t.status).toBe(201);
    const start = await B_.post(`/api/ab/${t.body.data.id}/start`, { groupIds: [a.group], channel: 'EMAIL' });
    await sleep(100);
    expect(start.status).toBe(400);
    expect(sentTo()).not.toContain(SECRET);
    expect(dump(start)).not.toContain(SECRET);
  });

  test('자기 그룹으로는 고급 예약이 발송된다 (막기만 하는 것이 아님을 확인)', async () => {
    const A_ = as(A);
    const sch = await A_.post('/api/adv-schedule', {
      name: '내 그룹', scheduleType: 'once', runAt: new Date(Date.now() + 3600e3).toISOString(),
      channel: 'EMAIL', subject: '안내', content: '안내 본문', recipientsType: 'group', recipients: [a.group],
    });
    await A_.post(`/api/adv-schedule/${sch.body.data.id}/run`, {});
    await sleep(100);
    expect(sentTo()).toEqual([SECRET]);
  });
});

describe('다른 테넌트의 템플릿·세그먼트를 본문에 지정', () => {
  test('다른 테넌트의 템플릿으로 발송하거나 미리 볼 수 없다', async () => {
    const B_ = as(B);
    const byId = await B_.post('/api/email/send-template', { to: 'b-self@b-corp.test', template: a.template, variables: { name: 'x' } });
    const byName = await B_.post('/api/email/send-template', { to: 'b-self@b-corp.test', template: 'a-secret-template', variables: { name: 'x' } });
    // 같은 요청을 템플릿 주인이 보내면 발송된다 (위 요청이 다른 이유로 거절된 것이 아님을 확인)
    const owner = await as(A).post('/api/email/send-template', { to: 'a-self@a-corp.test', template: a.template, variables: { name: 'x' } });
    expect(owner.status).toBe(200);
    sendMail.mockClear();
    const sim = await B_.post('/api/simulator/run', { name: 's', channel: 'EMAIL', templateId: a.template, recipients: ['b-self@b-corp.test'] });
    const sch = await B_.post('/api/adv-schedule', {
      name: '남의 템플릿', scheduleType: 'once', runAt: new Date(Date.now() + 3600e3).toISOString(),
      channel: 'EMAIL', templateId: a.template, recipientsType: 'list', recipients: ['b-self@b-corp.test'],
    });
    const run = sch.body.data ? await B_.post(`/api/adv-schedule/${sch.body.data.id}/run`, {}) : sch;
    await sleep(100);
    expect(dump(byId, byName, sim, sch, run)).not.toContain('TOPSECRET');
    expect(JSON.stringify(sendMail.mock.calls)).not.toContain('TOPSECRET');
    expect([byId.status, byName.status]).toEqual([400, 400]);
    expect(byId.body.message + byName.body.message).toMatch(/템플릿.*(없|찾을 수)/);
  });

  test('다른 테넌트의 세그먼트로는 수신자가 나오지 않고, 그 세그먼트의 인원 수도 바뀌지 않는다', async () => {
    const B_ = as(B);
    const before = db.prepare('SELECT member_count FROM segments WHERE id=?').get(a.segment).member_count;
    const sim = await B_.post('/api/simulator/run', { name: 's2', channel: 'EMAIL', content: 'x', segmentId: a.segment });
    const rawData = JSON.stringify([{ address: 'b-imp@b-corp.test', channel: 'EMAIL' }]);
    const control = await B_.post('/api/contact-import/run', { name: 'imp0', sourceType: 'json', rawData });
    expect(control.status).toBe(201);   // 세그먼트 지정이 없으면 같은 요청이 통과한다
    const imp = await B_.post('/api/contact-import/run', { name: 'imp', sourceType: 'json', rawData, segmentId: a.segment });
    await sleep(300);
    expect(dump(sim, imp)).not.toContain(SECRET);
    expect(db.prepare('SELECT member_count FROM segments WHERE id=?').get(a.segment).member_count).toBe(before);
    expect(db.prepare('SELECT COUNT(*) AS c FROM segment_members WHERE segment_id=?').get(a.segment).c).toBe(before);
    expect(imp.status).toBe(400);
    expect(imp.body.message).toContain('segmentId');
  });
});

describe('본문 값이 경로의 ID 를 덮어쓰는 경우', () => {
  test('다이제스트: 본문의 configId 로 다른 테넌트의 설정에 항목을 끼워 넣을 수 없다', async () => {
    const A_ = as(A), B_ = as(B);
    const cfgA = (await A_.post('/api/digest', { name: 'A 요약', frequency: 'daily', sendHour: 9 })).body.data.id;
    const cfgB = (await B_.post('/api/digest', { name: 'B 요약', frequency: 'daily', sendHour: 9 })).body.data.id;
    expect([Number.isInteger(cfgA), Number.isInteger(cfgB)]).toEqual([true, true]);

    // 경로는 자기 설정(소유권 검사 통과), 본문에는 남의 설정 번호
    const r = await B_.post(`/api/digest/${cfgB}/queue`, { configId: cfgA, recipient: 'x@b-corp.test', title: '끼워넣기', body: '피싱 본문' });
    const rows = db.prepare("SELECT config_id FROM digest_items WHERE title='끼워넣기'").all();
    expect(rows.every(row => row.config_id === cfgB)).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS c FROM digest_items WHERE config_id=?').get(cfgA).c).toBe(0);
    expect(r.status).toBeLessThan(500);
  });

  test('다이제스트: 서비스 함수도 다른 테넌트의 설정을 거절한다', async () => {
    const A_ = as(A);
    const cfgA = (await A_.post('/api/digest', { name: 'A 요약 2', frequency: 'daily', sendHour: 9 })).body.data.id;
    const digest = require('../src/digest/digestService');
    await expect(digest.queueItem({ tenantId: 'someone-else', configId: cfgA, recipient: 'x@test.com', title: 't', body: 'b' })).rejects.toThrow(/없음/);
  });
});

describe('마켓플레이스: 비공개로 돌린 목록', () => {
  let listing;
  beforeAll(async () => {
    const A_ = as(A);
    const pub = await A_.post('/api/marketplace/publish', { name: 'A 비공개 템플릿', category: 'general', channel: 'EMAIL', subject: '비공개 제목', body: 'A 내부용 본문 PRIVATE-LISTING' });
    expect(pub.status).toBe(201);
    listing = pub.body.data.id;
    const hide = await A_.patch(`/api/marketplace/${listing}`, { isPublic: false });
    expect(hide.status).toBe(200);
    expect(hide.body.data.is_public).toBe(false);
  });

  test('다른 테넌트는 비공개 목록을 조회·복제·설치·평가할 수 없다', async () => {
    const B_ = as(B);
    const one = await B_.get(`/api/marketplace/${listing}`);
    const fork = await B_.post(`/api/marketplace/${listing}/fork`, { name: '훔친 사본' });
    const inst = await B_.post(`/api/marketplace/${listing}/install`, {});
    const rate = await B_.post(`/api/marketplace/${listing}/rate`, { rating: 1 });
    const list = await B_.get('/api/marketplace');
    expect(dump(one, fork, inst, rate, list)).not.toContain('PRIVATE-LISTING');
    expect([one.status, fork.status, inst.status, rate.status]).toEqual([404, 400, 400, 400]);
    expect(db.prepare("SELECT COUNT(*) AS c FROM marketplace_listings WHERE name='훔친 사본'").get().c).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS c FROM marketplace_ratings WHERE listing_id=?').get(listing).c).toBe(0);
  });

  test('만든 테넌트는 자기 비공개 목록을 볼 수 있고, 다시 공개하면 다른 테넌트도 볼 수 있다', async () => {
    const A_ = as(A), B_ = as(B);
    expect((await A_.get(`/api/marketplace/${listing}`)).body.data.body).toContain('PRIVATE-LISTING');
    await A_.patch(`/api/marketplace/${listing}`, { isPublic: true });
    expect((await B_.get(`/api/marketplace/${listing}`)).status).toBe(200);
    expect((await B_.post(`/api/marketplace/${listing}/rate`, { rating: 5 })).status).toBe(200);
  });
});

describe('배달 보고서: 본문의 messageId', () => {
  test('다른 테넌트의 메시지 ID 로 보고서를 만들어 그 보고서를 읽거나 덮어쓸 수 없다', async () => {
    const A_ = as(A), B_ = as(B);
    const made = await A_.post('/api/delivery', { messageId: 'msg-a-secret-1', channel: 'SMS', recipient: '01099990001', provider: 'sens' });
    expect(made.status).toBeLessThan(300);
    await A_.patch('/api/delivery/msg-a-secret-1/status', { status: 'delivered' });
    const before = db.prepare("SELECT * FROM delivery_reports WHERE message_id='msg-a-secret-1'").get();
    expect(before.status).toBe('delivered');

    const r = await B_.post('/api/delivery', { messageId: 'msg-a-secret-1', channel: 'EMAIL', recipient: 'x@b-corp.test' });
    expect(dump(r)).not.toContain('01099990001');
    expect(r.status).toBe(409);
    expect(db.prepare("SELECT * FROM delivery_reports WHERE message_id='msg-a-secret-1'").get()).toEqual(before);
  });

  test('자기 메시지 ID 로 다시 보내면 같은 보고서가 갱신된다', async () => {
    const A_ = as(A);
    const again = await A_.post('/api/delivery', { messageId: 'msg-a-secret-1', channel: 'SMS', recipient: '01099990001' });
    expect(again.status).toBeLessThan(300);
    expect(db.prepare("SELECT COUNT(*) AS c FROM delivery_reports WHERE message_id='msg-a-secret-1'").get().c).toBe(1);
  });
});
