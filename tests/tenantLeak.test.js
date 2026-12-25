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
      else if (JSONISH.test(c.name)) values[c.name] = JSON.stringify([MARK]);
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

function getRoutes() {
  const out = [];
  const prefixOf = (re) => {
    const p = re.source.replace('^\\/', '/').replace('\\/?(?=\\/|$)', '').replace(/\\\//g, '/').replace(/\$$/, '').replace('(?:/(?=$))?', '');
    return (p === '/' || p === '^') ? '' : p;
  };
  (function walk(stack, prefix) {
    for (const layer of stack) {
      if (layer.route) { if (layer.route.methods.get) out.push((prefix + layer.route.path).replace(/\/$/, '') || '/'); }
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
  keyA = (await request(app).post('/api/keys').set(MASTER).set('X-Tenant-ID', a).send({ name: 'a', scopes: ['all'] })).body.data.key;
  // 모든 기능 모듈의 테이블이 만들어진 뒤에 심는다
  seedInfo = seedEverything(b);
});

test('표식 데이터가 거의 모든 테넌트 테이블에 심어졌다', () => {
  expect(seedInfo.seeded.length).toBeGreaterThan(100);
  expect(seedInfo.failed).toEqual([]);
});

test('테넌트 A 의 어떤 GET 응답에도 테넌트 B 의 데이터가 나오지 않는다', async () => {
  const leaks = [];
  let calls = 0;
  for (const route of getRoutes()) {
    const urls = route.includes(':')
      ? [fill(route, NUM_ID), fill(route, TEXT_ID), fill(route, RECIPIENT)]
      : [route, `${route}?limit=500`, `${route}?q=${MARK}&search=${MARK}&recipient=${encodeURIComponent(RECIPIENT)}`];
    for (const url of urls) {
      const r = await request(app).get(url).set({ Authorization: `Bearer ${keyA}` });
      calls++;
      const text = r.text || JSON.stringify(r.body) || '';
      if (text.toUpperCase().includes(MARK)) {
        // 요청에 넣은 값을 그대로 되돌려 준 것(echo)은 누출이 아니다: B 의 다른 컬럼 표식이 있는지로 판단
        const echoed = text.split(RECIPIENT).join('').split(TEXT_ID).join('').toUpperCase().split(`Q=${MARK}`).join('');
        if (echoed.includes(MARK)) leaks.push(`${r.status} GET ${url}`);
      }
    }
  }
  expect(calls).toBeGreaterThan(500);
  expect(leaks).toEqual([]);
}, 120000);
