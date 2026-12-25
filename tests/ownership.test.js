// tests/ownership.test.js
// 다른 테넌트의 자원을 URL 의 번호로 지목해도 접근할 수 없어야 한다.
// ownershipGuard 의 경로 표 전체를 돌며 확인하므로, 표에 경로를 추가하면 자동으로 검사 대상이 된다.
jest.mock('../src/services/smsService', () => ({ sendSms: jest.fn().mockResolvedValue({ requestId: 's' }), sendSmsBulk: jest.fn(), getSmsStatus: jest.fn() }));
jest.mock('../src/services/emailService', () => ({ sendEmail: jest.fn().mockResolvedValue({ messageId: 'm' }) }));
jest.mock('../src/alerts/alertService', () => ({ recordFailure: jest.fn(), sendCriticalAlert: jest.fn() }));

const request = require('supertest');
const app = require('../src/index');
const db = require('../src/db/database');
const { RESOURCES } = require('../src/tenant/ownershipGuard');

const MASTER = { Authorization: `Bearer ${process.env.MASTER_API_KEY}` };
const GUARD_MESSAGE = '대상을 찾을 수 없습니다';
let tenantA, tenantB, keyA, keyB;

// 표의 각 테이블에 "테넌트 B 소유" 행을 하나씩 직접 넣는다. (필수 컬럼은 형식에 맞는 임의 값으로 채움)
function insertOwnedRow(table, idColumn, tenantId, seq) {
  const cols = db.prepare(`SELECT name, type, "notnull" AS nn, dflt_value AS dflt, pk, hidden FROM pragma_table_xinfo('${table}')`).all()
    .filter(c => c.hidden === 0);
  const values = {};
  for (const c of cols) {
    const numeric = /INT|REAL|NUM/i.test(c.type);
    if (c.name === 'tenant_id') values[c.name] = tenantId;
    else if (c.name === idColumn) values[c.name] = numeric ? 900000 + seq : `own_${seq}`;
    else if (c.nn && c.dflt === null && !c.pk) values[c.name] = c.name === 'type' ? 'EMAIL' : numeric ? 1000 + seq : (/json|config|nodes|rules|variables|fields|steps/i.test(c.name) ? '[]' : `v${seq}`);
  }
  const names = Object.keys(values);
  db.pragma('foreign_keys = OFF');
  try {
    db.prepare(`INSERT INTO ${table} (${names.join(',')}) VALUES (${names.map(() => '?').join(',')})`).run(...names.map(n => values[n]));
  } finally { db.pragma('foreign_keys = ON'); }
  return values[idColumn];
}

beforeAll(async () => {
  const mkTenant = async (name) => (await request(app).post('/api/tenants').set(MASTER).send({ name })).body.data.id;
  const mkKey = async (t) => (await request(app).post('/api/keys').set(MASTER).set('X-Tenant-ID', t).send({ name: `${t}-key`, scopes: ['all'] })).body.data.key;
  tenantA = await mkTenant('own-a'); tenantB = await mkTenant('own-b');
  keyA = await mkKey(tenantA); keyB = await mkKey(tenantB);
});

describe('경로 표 전체: 다른 테넌트의 자원은 404', () => {
  const entries = Object.entries(RESOURCES);

  test('표의 모든 테이블·컬럼이 실제 스키마에 있고 tenant_id 를 가진다', () => {
    for (const [prefix, [table, column]] of entries) {
      const cols = db.prepare(`SELECT name FROM pragma_table_xinfo('${table}')`).all().map(c => c.name);
      expect({ prefix, ok: cols.includes(column) && cols.includes('tenant_id') }).toEqual({ prefix, ok: true });
    }
  });

  test.each(entries.map(([prefix, [table, column]], i) => [prefix, table, column, i]))(
    '%s (%s.%s)', async (prefix, table, column, i) => {
      const id = insertOwnedRow(table, column, tenantB, i);

      // 테넌트 A 의 키: 조회·수정·삭제 모두 가드가 404 로 막는다
      for (const method of ['get', 'put', 'delete']) {
        const r = await request(app)[method](`${prefix}/${id}`).set({ Authorization: `Bearer ${keyA}` }).send({});
        expect({ method, status: r.status, message: r.body.message }).toEqual({ method, status: 404, message: GUARD_MESSAGE });
      }
      // 하위 경로도 같다
      const sub = await request(app).post(`${prefix}/${id}/anything`).set({ Authorization: `Bearer ${keyA}` }).send({});
      expect(sub.body.message).toBe(GUARD_MESSAGE);

      // 주인(테넌트 B)과, B 를 지정한 운영자 키는 가드에 걸리지 않는다
      const owner = await request(app).get(`${prefix}/${id}`).set({ Authorization: `Bearer ${keyB}` });
      expect(owner.body.message).not.toBe(GUARD_MESSAGE);
      const operator = await request(app).get(`${prefix}/${id}`).set(MASTER).set('X-Tenant-ID', tenantB);
      expect(operator.body.message).not.toBe(GUARD_MESSAGE);

      // 테넌트를 지정하지 않은 운영자 키는 default 테넌트로 동작하므로 막힌다
      const noTenant = await request(app).get(`${prefix}/${id}`).set(MASTER);
      expect(noTenant.body.message).toBe(GUARD_MESSAGE);

      // 행은 그대로 남아 있다
      expect(db.prepare(`SELECT tenant_id FROM ${table} WHERE ${column} = ?`).get(id).tenant_id).toBe(tenantB);
    });
});

describe('번호를 변형해도 우회되지 않는다', () => {
  test('"12abc", " 12", "0x…", "12.0" 처럼 핸들러가 12 로 읽을 수 있는 표기', async () => {
    const id = insertOwnedRow('ab_tests', 'id', tenantB, 77);   // 900077
    for (const form of [`${id}abc`, `%20${id}`, `0x${id.toString(16)}`, `${id}.0`, `+${id}`]) {
      const r = await request(app).get(`/api/ab/${form}`).set({ Authorization: `Bearer ${keyA}` });
      expect({ form, message: r.body.message }).toEqual({ form, message: GUARD_MESSAGE });
    }
  });

  test('없는 번호·고정 경로(/stats 등)는 가드가 관여하지 않는다', async () => {
    const r = await request(app).get('/api/ab/424242').set({ Authorization: `Bearer ${keyA}` });
    expect(r.body.message).not.toBe(GUARD_MESSAGE);
    const list = await request(app).get('/api/ab').set({ Authorization: `Bearer ${keyA}` });
    expect(list.status).toBe(200);
  });
});

describe('연락처 그룹 → 대량발송 캠페인 연동', () => {
  const A = () => ({ Authorization: `Bearer ${keyA}` });
  test('그룹 멤버 조회, 캠페인 수신자 등록, 다른 테넌트 캠페인은 거부', async () => {
    const c1 = await request(app).post('/api/contacts').set(A()).send({ name: '김하나', channel: 'EMAIL', address: 'hana@test.com' });
    const c2 = await request(app).post('/api/contacts').set(A()).send({ name: '이둘', channel: 'SMS', address: '01022223333' });
    const g = await request(app).post('/api/contacts/groups').set(A()).send({ name: 'VIP' });
    const gid = g.body.data.id;
    await request(app).post(`/api/contacts/groups/${gid}/members`).set(A()).send({ contactIds: [c1.body.data.id, c2.body.data.id] });

    const members = await request(app).get(`/api/contacts/groups/${gid}/members`).set(A());
    expect(members.body.total).toBe(2);
    expect(members.body.data.find(m => m.name === '김하나')).toMatchObject({ email: 'hana@test.com', phone: null });

    const camp = await request(app).post('/api/broadcast').set(A()).send({ name: '공지', type: 'EMAIL', subject: '공지', content: '내용' });
    const cid = camp.body.data.id;
    const link = await request(app).post(`/api/contacts/groups/${gid}/broadcast`).set(A()).send({ campaignId: cid });
    expect(link.body).toMatchObject({ success: true, count: 1 });   // EMAIL 연락처만
    expect(db.prepare('SELECT recipient FROM broadcast_recipients WHERE campaign_id = ?').all(cid)).toEqual([{ recipient: 'hana@test.com' }]);

    const other = insertOwnedRow('broadcast_campaigns', 'id', tenantB, 88);
    const denied = await request(app).post(`/api/contacts/groups/${gid}/broadcast`).set(A()).send({ campaignId: other });
    expect(denied.status).toBe(404);
    expect(db.prepare('SELECT COUNT(*) AS n FROM broadcast_recipients WHERE campaign_id = ?').get(other).n).toBe(0);
  });
});
