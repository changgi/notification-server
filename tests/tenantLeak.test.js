// tests/tenantLeak.test.js
// 테넌트 간 조회 누출 전수 검사.
//   1) tenant_id 컬럼이 있는 모든 테이블에 "테넌트 B 소유" 행을 넣고, 글자 컬럼에 표식 문자열을 심는다.
//   2) 테넌트 A 의 키로 서버의 모든 GET 경로를 호출한다. (경로 변수에는 심어 둔 번호·수신자 주소를 넣는다)
//   3) 어떤 응답에도 표식이 나오면 안 된다.
// 새 테이블이나 새 GET 경로가 생기면 자동으로 검사 대상이 된다.
jest.mock('../src/services/smsService', () => ({ sendSms: jest.fn().mockResolvedValue({ requestId: 's' }), sendSmsBulk: jest.fn(), getSmsStatus: jest.fn().mockResolvedValue({}) }));
jest.mock('../src/services/emailService', () => ({ sendEmail: jest.fn().mockResolvedValue({ messageId: 'm' }) }));
jest.mock('../src/alerts/alertService', () => ({ recordFailure: jest.fn(), sendCriticalAlert: jest.fn() }));

const request = require('supertest');
const app = require('../src/index');
const db = require('../src/db/database');

const MASTER = { Authorization: `Bearer ${process.env.MASTER_API_KEY}` };
const MARK = 'LEAKMARK7Q';
const RECIPIENT = `${MARK.toLowerCase()}@leak.test`;
const NUM_ID = 987654;
const TEXT_ID = `id_${MARK}`;

// 설계상 테넌트 사이에 공유되거나 테넌트와 무관한 경로
const SHARED = [
  /^\/api\/marketplace/,        // 공개 마켓플레이스 목록
  /^\/api\/tenants/,            // 운영자 전용 (테넌트 키는 403)
  /^\/api\/openapi/, /^\/api\/docs/, /^\/api\/playground/,
  /^\/api\/sse\/stream$/,          // 끝나지 않는 이벤트 스트림 (테넌트별 채널 분리는 sse 테스트 대상)
  /^\/api\/metrics$/,             // Prometheus 수집용. 테넌트 키가 아니라 IP·토큰으로 제한되는 운영자 경로
  /^\/api\/forms\/:formId\/render$/, // 외부에 붙여 넣는 공개 폼 (폼 id 를 아는 누구나 볼 수 있는 것이 기능)
];

const JSONISH = /json|config|nodes|edges|variables|payload|meta|rules|fields|steps|tags|labels|channels|scopes|filters|conditions|options|settings|data$|params|headers|schema|result|context|actions|items|recipients|providers|events/i;

function seedEverything(tenantId) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(r => r.name);
  const seeded = [], failed = [];
  db.pragma('foreign_keys = OFF');
  for (const table of tables) {
    const cols = db.prepare(`SELECT name, type, "notnull" AS nn, dflt_value AS dflt, pk, hidden FROM pragma_table_xinfo('${table}')`).all().filter(c => c.hidden === 0);
    if (!cols.some(c => c.name === 'tenant_id')) continue;
    const values = {};
    for (const c of cols) {
      const numeric = /INT|REAL|NUM|BOOL/i.test(c.type);
      const idLike = c.pk || /(^|_)id$/.test(c.name);
      if (c.name === 'tenant_id') values[c.name] = tenantId;
      else if (idLike) values[c.name] = numeric ? NUM_ID : TEXT_ID;
      else if (/recipient|address|identifier|subject_id|^subject$|email|phone|^to$/.test(c.name) && !numeric) values[c.name] = RECIPIENT;
      else if (c.name === 'channel') values[c.name] = 'EMAIL';
      else if (numeric) { if (c.nn && c.dflt === null) values[c.name] = 1; }
      else if (JSONISH.test(c.name)) values[c.name] = JSON.stringify([`${MARK}_json`]);
      else if (c.dflt === null) values[c.name] = c.name === 'type' ? 'EMAIL' : `${MARK}_${c.name}`;
    }
    const names = Object.keys(values);
    try {
      db.prepare(`INSERT INTO ${table} (${names.join(',')}) VALUES (${names.map(() => '?').join(',')})`).run(...names.map(n => values[n]));
      seeded.push(table);
    } catch (e) { failed.push(`${table}: ${e.message}`); }
  }
  db.pragma('foreign_keys = ON');
  return { seeded, failed };
}

function getRoutes(method = 'get') {
  const out = [];
  const prefixOf = (re) => {
    const p = re.source.replace('^\\/', '/').replace('\\/?(?=\\/|$)', '').replace(/\\\//g, '/').replace(/\$$/, '').replace('(?:/(?=$))?', '');
    return (p === '/' || p === '^') ? '' : p;
  };
  (function walk(stack, prefix) {
    for (const layer of stack) {
      if (layer.route) { if (layer.route.methods[method]) out.push((prefix + layer.route.path).replace(/\/$/, '') || '/'); }
      else if (layer.name === 'router' && layer.handle.stack) walk(layer.handle.stack, prefix + prefixOf(layer.regexp));
    }
  })(app._router.stack, '');
  return [...new Set(out)].filter(p => p.startsWith('/api/') && !SHARED.some(re => re.test(p)));
}

// 경로 변수에 넣어 볼 값들: 심어 둔 숫자 번호, 글자 번호, 수신자 주소
const fill = (p, v) => p.replace(/:\w+\??/g, encodeURIComponent(v));

let keyA, seedInfo;
beforeAll(async () => {
  const a = (await request(app).post('/api/tenants').set(MASTER).send({ name: 'leak-a' })).body.data.id;
  const b = (await request(app).post('/api/tenants').set(MASTER).send({ name: 'leak-b' })).body.data.id;
  keyA = (await request(app).post('/api/keys').set(MASTER).set('X-Tenant-ID', a).send({ name: 'a', scopes: ['all'], rateLimit: 10000000 })).body.data.key;
  // 모든 기능 모듈의 테이블이 만들어진 뒤에 심는다
  seedInfo = seedEverything(b);
});

test('표식 데이터가 거의 모든 테넌트 테이블에 심어졌다', () => {
  expect(seedInfo.seeded.length).toBeGreaterThan(100);
  expect(seedInfo.failed).toEqual([]);
});

test('테넌트 A 의 어떤 GET 응답에도 테넌트 B 의 데이터가 나오지 않는다', async () => {
  const leaks = [];
  let calls = 0, throttled = 0;
  const hangs = [];
  for (const route of getRoutes()) {
    const urls = route.includes(':')
      ? [fill(route, NUM_ID), fill(route, TEXT_ID), fill(route, RECIPIENT)]
      : [route, `${route}?limit=500`, `${route}?q=${MARK}&search=${MARK}&recipient=${encodeURIComponent(RECIPIENT)}`];
    for (const url of urls) {
      let r;
      try { r = await request(app).get(url).set({ Authorization: `Bearer ${keyA}` }).timeout(4000); }
      catch (e) { hangs.push(`GET ${url} (${e.code || e.message})`); continue; }
      calls++;
      if (r.status === 429) throttled++;
      // 요청에 넣은 값을 그대로(또는 대소문자만 바꿔) 되돌려 준 것은 누출이 아니다.
      // B 의 데이터는 `LEAKMARK7Q_컬럼이름` 꼴이라, 되돌려 준 값을 지우고도 표식이 남으면 누출이다.
      const text = (r.text || JSON.stringify(r.body) || '').toUpperCase()
        .split(RECIPIENT.toUpperCase()).join('').split(encodeURIComponent(RECIPIENT).toUpperCase()).join('')
        .split(TEXT_ID.toUpperCase()).join('').split(`"${MARK}"`).join('').split(`=${MARK}`).join('');
      if (text.includes(MARK)) leaks.push(`${r.status} GET ${url}`);
    }
  }
  expect(calls).toBeGreaterThan(500);
  expect(throttled).toBe(0);   // 요청 한도에 걸리면 검사가 빈 껍데기가 된다
  expect(hangs).toEqual([]);   // 응답이 오지 않는 경로
  expect(leaks).toEqual([]);
}, 300000);

// ── 쓰기 쪽: 테넌트 A 가 무엇을 호출해도 테넌트 B 의 행은 한 글자도 바뀌지 않아야 한다 ──────────
function snapshot(tenantId) {
  const out = {};
  for (const table of seedInfo.seeded) {
    out[table] = JSON.stringify(db.prepare(`SELECT * FROM ${table} WHERE tenant_id = ? ORDER BY 1`).all(tenantId));
  }
  return out;
}

test('테넌트 A 의 어떤 쓰기 요청도 테넌트 B 의 데이터를 바꾸거나 지우거나 읽어 내지 못한다', async () => {
  const tenantB = db.prepare("SELECT id FROM tenants WHERE name = 'leak-b'").get().id;
  const before = snapshot(tenantB);

  // B 의 자원 번호를 가리키는 본문: 경로뿐 아니라 본문으로 넘기는 번호도 막혀야 한다
  const refs = {};
  for (const k of ['id', 'templateId', 'template', 'segmentId', 'groupId', 'campaignId', 'contactId', 'flowId', 'testId', 'chainId', 'ruleId',
    'webhookId', 'scheduleId', 'jobId', 'formId', 'alertId', 'logId', 'originalLogId', 'versionId', 'workspaceId', 'listingId', 'widgetId', 'entryId', 'topicId', 'planId', 'invoiceId', 'parentId', 'threadId', 'notificationId']) {
    refs[k] = NUM_ID;
  }
  const bodies = [
    { ...refs, ids: [NUM_ID, TEXT_ID], contactIds: [NUM_ID], recipient: RECIPIENT, address: RECIPIENT, to: RECIPIENT, subject: RECIPIENT,
      name: 'from-a', title: 'from-a', content: 'x', body: 'x', channel: 'EMAIL', type: 'EMAIL', status: 'archived', folder: 'trash', isActive: false, enabled: false },
    Object.fromEntries(Object.keys(refs).map(k => [k, TEXT_ID]).concat([['ids', [TEXT_ID]], ['recipient', RECIPIENT], ['name', 'from-a']])),
  ];

  const leaks = [];
  let calls = 0, throttled = 0;
  for (const method of ['post', 'put', 'patch', 'delete']) {
    for (const route of getRoutes(method)) {
      // 인증 없이 바깥에서 들어오는 경로는 테넌트 키와 무관하게 동작하는 것이 기능이다:
      // 발송사 수신 웹훅·배달 결과(DLR), 파이프라인 수신, 수신거부 링크, 추적, 공개 폼 제출
      if (/^\/api\/(webhooks|pipeline\/in|unsubscribe|track|delivery\/dlr)/.test(route) || /^\/api\/forms\/:formId\/submit$/.test(route)) continue;
      const urls = route.includes(':') ? [fill(route, NUM_ID), fill(route, TEXT_ID), fill(route, RECIPIENT)] : [route];
      for (const url of urls) {
        for (const body of bodies) {
          const r = await request(app)[method](url).set({ Authorization: `Bearer ${keyA}` }).send(body);
          calls++;
          if (process.env.LEAK_DEBUG) { const now = snapshot(tenantB); for (const t of Object.keys(before)) if (now[t] !== before[t]) { process.stderr.write(`CHG ${t} ${method.toUpperCase()} ${url} ${r.status}\n`); before[t] = now[t]; } }
          if (r.status === 429) throttled++;
          // 요청에 넣은 값을 되돌려 준 것(대소문자가 바뀐 것 포함)은 누출이 아니다
          const text = (r.text || '').toUpperCase().split(RECIPIENT.toUpperCase()).join('').split(TEXT_ID.toUpperCase()).join('');
          if (text.includes(MARK)) leaks.push(`${r.status} ${method.toUpperCase()} ${url}`);
        }
      }
    }
  }
  const after = snapshot(tenantB);
  const changed = Object.keys(before).filter(t => before[t] !== after[t]);
  expect(calls).toBeGreaterThan(1000);
  expect(throttled).toBe(0);
  expect({ leaks: [...new Set(leaks)], changed }).toEqual({ leaks: [], changed: [] });
}, 300000);

test('배달 결과(DLR) 수신 경로는 DLR_WEBHOOK_TOKEN 을 설정하면 토큰을 요구한다', async () => {
  const open = await request(app).post('/api/delivery/dlr/sens').send({ messageId: 'none', statusCode: '2000' });
  expect(open.status).toBe(200);
  process.env.DLR_WEBHOOK_TOKEN = 's3cret-token';
  try {
    expect((await request(app).post('/api/delivery/dlr/sens').send({ messageId: 'none' })).status).toBe(401);
    expect((await request(app).post('/api/delivery/dlr/sens?token=wrong-token-x').send({ messageId: 'none' })).status).toBe(401);
    expect((await request(app).post('/api/delivery/dlr/sens?token=s3cret-token').send({ messageId: 'none' })).status).toBe(200);
    expect((await request(app).post('/api/delivery/dlr/sens').set('X-Webhook-Token', 's3cret-token').send({ messageId: 'none' })).status).toBe(200);
  } finally { delete process.env.DLR_WEBHOOK_TOKEN; }
});
