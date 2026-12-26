// tests/security.test.js
// 인증·테넌트 경계·입력 처리에 대한 회귀 테스트.
// 2026-12 점검에서 실제로 발견된 문제들이 다시 생기지 않게 고정한다.
// 외부 발송만 목으로 대체한다 (DB·인증·라우팅은 실제 코드)
jest.mock('../src/services/smsService', () => ({
  sendSms: jest.fn().mockResolvedValue({ requestId: 'sms-1' }),
  sendSmsBulk: jest.fn().mockResolvedValue({ requestId: 'bulk-1' }),
  getSmsStatus: jest.fn(),
}));
jest.mock('../src/services/emailService', () => ({ sendEmail: jest.fn().mockResolvedValue({ messageId: 'mail-1' }) }));
jest.mock('../src/alerts/alertService', () => ({ recordFailure: jest.fn(), sendCriticalAlert: jest.fn() }));

const request = require('supertest');
const app = require('../src/index');

const MASTER = { Authorization: `Bearer ${process.env.MASTER_API_KEY}` };
const bearer = (key) => ({ Authorization: `Bearer ${key}` });

let keyA, keyB;        // 테넌트 A / B 전용 키
let tenantA, tenantB;  // 서버가 발급한 테넌트 id

beforeAll(async () => {
  const mkTenant = async (name) => {
    const t = await request(app).post('/api/tenants').set(MASTER).send({ name });
    expect(t.status).toBe(201);
    return t.body.data.id;
  };
  const mkKey = async (tenant) => {
    const r = await request(app).post('/api/keys').set(MASTER).set('X-Tenant-ID', tenant).send({ name: `${tenant}-key`, scopes: ['all'] });
    expect(r.status).toBe(201);
    expect(r.body.data.tenantId).toBe(tenant);
    return r.body.data.key;
  };
  tenantA = await mkTenant('acme');
  tenantB = await mkTenant('globex');
  keyA = await mkKey(tenantA);
  keyB = await mkKey(tenantB);
});

describe('인증', () => {
  test('키가 없으면 401, 틀린 키도 401', async () => {
    expect((await request(app).get('/api/templates')).status).toBe(401);
    expect((await request(app).get('/api/templates').set(bearer('nk_wrong'))).status).toBe(401);
  });

  test('권한(scope)이 부족하면 403', async () => {
    const r = await request(app).post('/api/keys').set(MASTER).send({ name: 'sms-only', scopes: ['sms'] });
    const res = await request(app).get('/api/templates').set(bearer(r.body.data.key));
    expect(res.status).toBe(403);
  });

  test.each([
    ['GET', '/api/sse/stats'],
    ['POST', '/api/sse/broadcast'],
    ['GET', '/api/webhooks'],
    ['POST', '/api/graphql'],
    ['GET', '/api/billing-v2/dashboard'],
    ['GET', '/api/gdpr/requests'],
    ['GET', '/api/logs'],
  ])('%s %s 는 인증 없이 쓸 수 없다', async (method, url) => {
    const r = await request(app)[method.toLowerCase()](url).send({ event: 'x', query: '{__typename}' });
    expect(r.status).toBe(401);
  });

  test('공개 경로는 인증 없이 열린다', async () => {
    for (const url of ['/health', '/healthz', '/', '/api/docs.json', '/api/graphql/playground']) {
      expect((await request(app).get(url)).status).toBe(200);
    }
  });

  test('발급 응답의 key 로 인증된다 (대시보드·CLI 가 읽는 필드)', async () => {
    const r = await request(app).post('/api/keys').set(MASTER).send({ name: 'field-check' });
    expect(r.body.data.key).toMatch(/^nk_/);
    expect(r.body.data.rawKey).toBe(r.body.data.key);
    expect((await request(app).get('/api/templates').set(bearer(r.body.data.key))).status).toBe(200);
  });
});

describe('테넌트 경계', () => {
  test('테넌트 전용 키는 X-Tenant-ID 로 다른 테넌트를 고를 수 없다', async () => {
    const r = await request(app).get('/api/contacts').set(bearer(keyA)).set('X-Tenant-ID', tenantB);
    expect(r.status).toBe(403);
  });

  test('본문의 tenantId 로 다른 테넌트에 쓸 수 없다', async () => {
    const w = await request(app).post('/api/contacts').set(bearer(keyA))
      .send({ address: 'a-only@test.com', channel: 'EMAIL', tenantId: tenantB });
    expect(w.status).toBe(201);
    expect(w.body.data.tenant_id).toBe(tenantA);

    const seenByB = await request(app).get('/api/contacts').set(bearer(keyB));
    expect(seenByB.body.data.some(c => c.address === 'a-only@test.com')).toBe(false);
    const seenByA = await request(app).get('/api/contacts').set(bearer(keyA));
    expect(seenByA.body.data.some(c => c.address === 'a-only@test.com')).toBe(true);
  });

  test('쿼리의 tenantId 로 다른 테넌트를 읽을 수 없다', async () => {
    const r = await request(app).get(`/api/contacts?tenantId=${tenantA}`).set(bearer(keyB));
    expect(r.body.data.some(c => c.address === 'a-only@test.com')).toBe(false);
  });

  test('GraphQL 의 tenantId 인자는 무시된다', async () => {
    await request(app).post('/api/subscriptions/subscribe').set(bearer(keyA)).send({ address: 'gql-a@test.com', channel: 'EMAIL' });
    const q = { query: `{ templates(tenantId: "${tenantA}") { id name } }` };
    const r = await request(app).post('/api/graphql').set(bearer(keyB)).send(q);
    expect(r.status).toBe(200);
    expect(r.body.errors).toBeUndefined();
  });

  test('키 목록과 폐기는 자기 테넌트로 한정된다', async () => {
    const listA = await request(app).get('/api/keys').set(bearer(keyA));
    expect(listA.body.data.length).toBeGreaterThan(0);
    expect(listA.body.data.every(k => k.tenant_id === tenantA)).toBe(true);

    const listB = await request(app).get('/api/keys').set(bearer(keyB));
    const idOfB = listB.body.data[0].id;
    const del = await request(app).delete(`/api/keys/${idOfB}`).set(bearer(keyA));
    expect(del.status).toBe(404);
    expect((await request(app).get('/api/keys').set(bearer(keyB))).status).toBe(200);   // B 의 키는 살아 있다
  });

  test('운영자 키(마스터)는 X-Tenant-ID 로 테넌트를 고를 수 있다', async () => {
    const r = await request(app).get('/api/contacts').set(MASTER).set('X-Tenant-ID', tenantA);
    expect(r.status).toBe(200);
    expect(r.body.data.some(c => c.address === 'a-only@test.com')).toBe(true);
  });

  test('테넌트 전용 키로는 테넌트를 만들거나 조회·삭제할 수 없다', async () => {
    expect((await request(app).get('/api/tenants').set(bearer(keyA))).status).toBe(403);
    expect((await request(app).post('/api/tenants').set(bearer(keyA)).send({ name: 'x' })).status).toBe(403);
    expect((await request(app).delete(`/api/tenants/${tenantB}`).set(bearer(keyA))).status).toBe(403);
  });

  test('없는 테넌트를 지정하면 403', async () => {
    const r = await request(app).get('/api/contacts').set(MASTER).set('X-Tenant-ID', 'no-such-tenant');
    expect(r.status).toBe(403);
  });
});

describe('핵심 데이터(발송 이력·템플릿·수신거부·예약)의 테넌트 분리', () => {
  const A = () => bearer(keyA);
  const B = () => bearer(keyB);

  test('발송 이력은 보낸 테넌트에게만 보인다', async () => {
    const sent = await request(app).post('/api/sms/send').set(A()).send({ to: '01077770001', content: 'A 의 문자' });
    expect(sent.status).toBe(200);
    const logId = sent.body.data.logId;

    const listA = await request(app).get('/api/logs').set(A());
    expect(listA.body.data.some(l => l.id === logId)).toBe(true);
    expect(listA.body.data.every(l => l.tenant_id === tenantA)).toBe(true);

    const listB = await request(app).get('/api/logs').set(B());
    expect(listB.body.data.some(l => l.recipient === '01077770001')).toBe(false);
    expect((await request(app).get(`/api/logs/${logId}`).set(B())).status).toBe(404);
    expect((await request(app).get(`/api/logs/${logId}`).set(A())).status).toBe(200);
  });

  test('템플릿은 테넌트별로 따로이고, 같은 이름을 각자 쓸 수 있다', async () => {
    const body = { name: '환영 안내', type: 'SMS', content: '{{name}}님 환영합니다' };
    const a = await request(app).post('/api/templates').set(A()).send(body);
    const b = await request(app).post('/api/templates').set(B()).send({ ...body, content: 'B 의 다른 본문' });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect((await request(app).post('/api/templates').set(A()).send(body)).status).toBe(409);   // 같은 테넌트 안에서는 중복 불가

    expect((await request(app).get(`/api/templates/${a.body.data.id}`).set(B())).status).toBe(404);
    const listB = await request(app).get('/api/templates').set(B());
    expect(listB.body.data.map(t => t.id)).toEqual([b.body.data.id]);

    // 남의 템플릿은 고치거나 지울 수 없다
    expect((await request(app).patch(`/api/templates/${a.body.data.id}`).set(B()).send({ content: '변조' })).status).toBe(404);
    expect((await request(app).delete(`/api/templates/${a.body.data.id}`).set(B())).status).toBe(404);
    const still = await request(app).get(`/api/templates/${a.body.data.id}`).set(A());
    expect(still.body.data.content).toBe('{{name}}님 환영합니다');
  });

  test('수신거부는 등록한 테넌트의 발송만 막는다', async () => {
    const block = await request(app).post('/api/blocklist').set(A()).send({ address: '01077770009', channel: 'SMS', reason: '요청' });
    expect(block.status).toBe(201);

    const fromA = await request(app).post('/api/sms/send').set(A()).send({ to: '01077770009', content: '막혀야 함' });
    expect(fromA.status).toBe(403);
    const fromB = await request(app).post('/api/sms/send').set(B()).send({ to: '01077770009', content: 'B 는 보낼 수 있음' });
    expect(fromB.status).toBe(200);

    expect((await request(app).get('/api/blocklist').set(B())).body.data.length).toBe(0);
    // B 가 해제를 시도해도 A 의 수신거부는 그대로다
    await request(app).delete('/api/blocklist').set(B()).send({ address: '01077770009', channel: 'SMS' });
    expect((await request(app).post('/api/sms/send').set(A()).send({ to: '01077770009', content: '여전히 막힘' })).status).toBe(403);
  });

  test('예약 발송은 등록한 테넌트만 보고 취소할 수 있다', async () => {
    const at = new Date(Date.now() + 3600_000).toISOString();
    const job = await request(app).post('/api/schedule').set(A()).send({ type: 'SMS', recipient: '01077770002', content: '예약', scheduledAt: at });
    expect(job.status).toBe(201);
    const id = job.body.data.jobId;

    expect((await request(app).get('/api/schedule').set(B())).body.data.length).toBe(0);
    expect((await request(app).delete(`/api/schedule/${id}`).set(B())).status).toBe(404);
    expect((await request(app).delete(`/api/schedule/${id}`).set(A())).status).toBe(200);
  });

  test('테넌트를 지정하지 않은 운영자 요청은 default 테넌트만 본다', async () => {
    const r = await request(app).get('/api/logs').set(MASTER);
    expect(r.body.data.every(l => l.tenant_id === 'default')).toBe(true);
  });
});

describe('수신거부·발송 한도', () => {
  const { sendSms, sendSmsBulk } = require('../src/services/smsService');
  const { sendEmail } = require('../src/services/emailService');

  test('수신거부한 번호로는 SMS 가 나가지 않는다 (표기가 달라도)', async () => {
    await request(app).post('/api/blocklist').set(MASTER).send({ address: '010-8888-0001', channel: 'SMS' });
    sendSms.mockClear();
    const r = await request(app).post('/api/sms/send').set(MASTER).send({ to: '01088880001', content: '광고' });
    expect(r.status).toBe(403);
    expect(r.body.errorCode).toBe('BLOCKED_RECIPIENT');
    expect(r.body.blocked).toEqual(['01088880001']);
    expect(sendSms).not.toHaveBeenCalled();
  });

  test('대량 SMS 에 수신거부 번호가 섞여 있으면 전체를 보내지 않고 알려 준다', async () => {
    sendSmsBulk.mockClear();
    const r = await request(app).post('/api/sms/send-bulk').set(MASTER)
      .send({ messages: [{ to: '01088880002', content: '정상' }, { to: '01088880001', content: '거부' }] });
    expect(r.status).toBe(403);
    expect(r.body.blocked).toEqual(['01088880001']);
    expect(sendSmsBulk).not.toHaveBeenCalled();
  });

  test('수신거부한 이메일은 to·cc·bcc 어디에 있어도 막힌다 (대소문자 무시)', async () => {
    await request(app).post('/api/blocklist').set(MASTER).send({ address: 'Stop@Test.com', channel: 'EMAIL' });
    sendEmail.mockClear();
    for (const body of [
      { to: 'stop@test.com', subject: 's', text: 't' },
      { to: 'ok@test.com', cc: 'STOP@test.com', subject: 's', text: 't' },
      { to: 'ok@test.com', bcc: 'stop@test.com', subject: 's', text: 't' },
    ]) {
      const r = await request(app).post('/api/email/send').set(MASTER).send(body);
      expect(r.status).toBe(403);
    }
    expect(sendEmail).not.toHaveBeenCalled();
    expect((await request(app).post('/api/email/send').set(MASTER).send({ to: 'ok@test.com', subject: 's', text: 't' })).status).toBe(200);
  });

  test('수신거부를 해제하면 다시 보낼 수 있다', async () => {
    await request(app).delete('/api/blocklist').set(MASTER).send({ address: '01088880001', channel: 'SMS' });
    const r = await request(app).post('/api/sms/send').set(MASTER).send({ to: '01088880001', content: '재개' });
    expect(r.status).toBe(200);
  });

  test('테넌트의 일간 한도를 넘는 발송은 429', async () => {
    const t = await request(app).post('/api/tenants').set(MASTER).send({ name: 'limited', dailyLimitSms: 2 });
    const tenant = { 'X-Tenant-ID': t.body.data.id };
    const send = (to) => request(app).post('/api/sms/send').set(MASTER).set(tenant).send({ to, content: '한도' });
    expect((await send('01066660001')).status).toBe(200);
    expect((await send('01066660002')).status).toBe(200);
    const third = await send('01066660003');
    expect(third.status).toBe(429);
    expect(third.body.errorCode).toBe('QUOTA_EXCEEDED');
  });
});

describe('입력 처리', () => {
  test.each([
    "/api/broadcast?limit=1%20UNION%20SELECT%201",
    "/api/tracking?limit=1%20UNION%20SELECT%201",
    "/api/audit/stats?from=2026-01-01'%20OR%20'1'='1",
    "/api/export/logs/csv?limit=5;DROP%20TABLE%20send_logs",
  ])('SQL 조각이 섞인 입력도 오류 없이 처리된다: %s', async (url) => {
    const r = await request(app).get(url).set(MASTER);
    expect(r.status).toBe(200);
  });

  test('Dry Run 은 응답을 돌려주고 발송 기록을 남기지 않는다', async () => {
    const before = (await request(app).get('/api/logs').set(MASTER)).body.pagination.total;
    const r = await request(app).post('/api/sms/send?dry_run=true').set(MASTER).send({ to: '01012345678', content: '드라이런' });
    expect(r.status).toBe(200);
    expect(r.body.dry_run).toBe(true);
    const after = (await request(app).get('/api/logs').set(MASTER)).body.pagination.total;
    expect(after).toBe(before);
  });
});

describe('서버 전체에 걸친 기능은 운영자 키만 쓸 수 있다', () => {
  let tenantKey;
  beforeAll(async () => {
    const t = (await request(app).post('/api/tenants').set(MASTER).send({ name: 'ops-check' })).body.data.id;
    tenantKey = (await request(app).post('/api/keys').set(MASTER).set('X-Tenant-ID', t).send({ name: 'k', scopes: ['all'] })).body.data.key;
  });
  const asTenant = (method, url, body) => request(app)[method](url).set({ Authorization: `Bearer ${tenantKey}` }).send(body);

  test.each([
    ['get', '/api/workspaces'], ['post', '/api/workspaces'], ['get', '/api/plugins'], ['post', '/api/plugins/register'],
    ['post', '/api/plugins/sample'], ['get', '/api/sys-monitor/current'], ['get', '/api/sys-monitor/alerts'], ['get', '/api/webhooks'], ['get', '/api/tenants'],
  ])('테넌트 키: %s %s → 403', async (method, url) => {
    expect((await asTenant(method, url, { name: 'x', pluginId: 'p', entryPoint: 'plugins/x.js' })).status).toBe(403);
  });

  test('운영자 키로는 접근된다', async () => {
    for (const url of ['/api/workspaces', '/api/plugins', '/api/sys-monitor/current', '/api/webhooks']) {
      expect({ url, status: (await request(app).get(url).set(MASTER)).status }).toEqual({ url, status: 200 });
    }
  });

  test('플러그인 등록: plugins/ 밖의 파일이나 .js 가 아닌 파일은 거절한다', async () => {
    const reg = (entryPoint) => request(app).post('/api/plugins/register').set(MASTER).send({ pluginId: 'evil', name: 'evil', entryPoint });
    for (const bad of ['/etc/passwd', '../../../../tmp/x.js', 'plugins/../src/index.js', 'uploads/attachment.js', 'plugins/readme.txt', '/tmp/x.js', 'plugins']) {
      const r = await reg(bad);
      expect({ bad, status: r.status }).toEqual({ bad, status: 400 });
    }
    expect((await reg('plugins/my-plugin.js')).status).toBe(201);
  });
});

describe('없는 대상의 수정·삭제는 성공이라고 답하지 않는다', () => {
  test.each(['/api/ab/424242', '/api/segments/424242', '/api/contacts/424242', '/api/flows/424242', '/api/forms/no-such-form',
    '/api/dsl/rules/no-such-rule', '/api/calendar/no-such-entry', '/api/outbound-webhooks/424242', '/api/tenants/no-such-tenant', '/api/workspaces/ws_none'])(
    'DELETE %s → 404', async (url) => {
      expect((await request(app).delete(url).set(MASTER)).status).toBe(404);
    });

  test('워크스페이스: 삭제하면 조회·목록에서 사라지고, 다시 삭제하면 404', async () => {
    const ws = (await request(app).post('/api/workspaces').set(MASTER).send({ name: '삭제 대상' })).body.data.workspace_id;
    expect((await request(app).get(`/api/workspaces/${ws}`).set(MASTER)).status).toBe(200);
    expect((await request(app).delete(`/api/workspaces/${ws}`).set(MASTER)).status).toBe(200);
    expect((await request(app).get(`/api/workspaces/${ws}`).set(MASTER)).status).toBe(404);
    expect(JSON.stringify((await request(app).get('/api/workspaces').set(MASTER)).body)).not.toContain(ws);
    expect((await request(app).delete(`/api/workspaces/${ws}`).set(MASTER)).status).toBe(404);
  });
});
