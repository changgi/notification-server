// tests/billing.test.js
// 과금 v2: "응답한다"가 아니라 청구 금액이 맞는지 확인한다.
//   - 플랜 요금 + 포함량을 넘긴 사용량 × 단가 × 초과 배수, 부가세 10%
//   - 실패했거나 아직 나가지 않은 발송은 청구하지 않는다
//   - 청구서의 항목 합계와 청구 금액이 일치한다
//   - 플랜 변경·크레딧 지급·사용량 수동 기록은 운영자만 할 수 있다
const request = require('supertest');
const app = require('../src/index');
const db = require('../src/db/database');

const MASTER = { Authorization: `Bearer ${process.env.MASTER_API_KEY}` };
const asTenant = (t) => ({ ...MASTER, 'X-Tenant-ID': t });
const PERIOD = '2026-03';
let seq = 0;

async function newTenant(plan) {
  const id = (await request(app).post('/api/tenants').set(MASTER).send({ name: `bill-${++seq}` })).body.data.id;
  if (plan) {
    const r = await request(app).put('/api/billing-v2/plan').set(asTenant(id)).send({ plan });
    expect(r.status).toBe(200);
  }
  return id;
}

// 발송 이력을 직접 넣는다 (그 달에 n건을 보냈다는 상황)
const insertLog = db.prepare("INSERT INTO send_logs (tenant_id, type, provider, recipient, content, status, created_at) VALUES (?,?,?,?,?,?,?)");
const addLogs = db.transaction((tenantId, type, provider, n, status = 'success', period = PERIOD) => {
  for (let i = 0; i < n; i++) insertLog.run(tenantId, type, provider, `r${i}`, 'c', status, `${period}-15 03:00:00`);
});
const invoice = async (tenantId, period = PERIOD) => {
  const r = await request(app).post('/api/billing-v2/invoice').set(asTenant(tenantId)).send({ period });
  expect(r.status).toBe(200);
  return r.body.data;
};
const sumAmounts = (inv) => inv.lineItems.reduce((s, l) => s + l.amount, 0);

describe('청구 금액', () => {
  test('스타터: 포함량까지는 플랜 요금에 들어 있고, 넘긴 만큼만 단가×1.2 로 청구한다', async () => {
    const t = await newTenant('starter');
    addLogs(t, 'SMS', 'sens', 1200);          // 포함 1,000 → 초과 200 × 7원 × 1.2 = 1,680
    addLogs(t, 'EMAIL', 'smtp', 500);         // 포함 10,000 이내 → 0
    const inv = await invoice(t);
    expect(inv).toMatchObject({ plan: 'starter', baseAmount: 29000, usageAmount: 1680, discount: 0, taxAmount: 3068, totalAmount: 33748 });
  });

  test('청구서 항목의 합계가 사용량 청구액과 같다', async () => {
    const t = await newTenant('starter');
    addLogs(t, 'SMS', 'sens', 1500);
    addLogs(t, 'EMAIL', 'smtp', 12000);
    const inv = await invoice(t);
    expect(inv.usageAmount).toBe(500 * 7 * 1.2 + 2000 * 2 * 1.2);
    expect(sumAmounts(inv)).toBe(inv.usageAmount);
    expect(inv.totalAmount).toBe(inv.baseAmount + inv.usageAmount - inv.discount + inv.taxAmount);
  });

  test('실패했거나 아직 나가지 않은(예약) 발송은 청구하지 않는다', async () => {
    const t = await newTenant('starter');
    addLogs(t, 'SMS', 'sens', 1000);
    addLogs(t, 'SMS', 'sens', 300, 'failed');
    addLogs(t, 'SMS', 'sens', 300, 'scheduled');
    const inv = await invoice(t);
    expect(inv.usageAmount).toBe(0);
    expect(inv.totalAmount).toBe(31900);   // 29,000 + 부가세 2,900
  });

  test('알림톡은 SMS 가 아니라 알림톡 단가와 포함량으로 계산한다', async () => {
    const t = await newTenant('starter');
    addLogs(t, 'SMS', 'kakao_alimtalk', 1100);   // 포함 1,000 → 초과 100 × 10원 × 1.2 = 1,200
    addLogs(t, 'SMS', 'sens', 900);              // SMS 포함 1,000 이내
    const inv = await invoice(t);
    expect(inv.usageAmount).toBe(1200);
    expect(inv.lineItems.filter(l => l.amount > 0).map(l => l.description)).toEqual(['KAKAO 초과 발송']);
  });

  test('엔터프라이즈(포함량 없음)는 보낸 만큼 단가×0.9 로 청구한다', async () => {
    const t = await newTenant('enterprise');
    addLogs(t, 'EMAIL', 'smtp', 1000);        // 1,000 × 1원 × 0.9 = 900
    addLogs(t, 'SMS', 'sens', 100);           // 100 × 5원 × 0.9 = 450
    const inv = await invoice(t);
    expect(inv).toMatchObject({ baseAmount: 0, usageAmount: 1350, taxAmount: 135, totalAmount: 1485 });
    expect(sumAmounts(inv)).toBe(1350);
  });

  test('무료 플랜은 포함량을 넘겨도 청구액이 0 이다', async () => {
    const t = await newTenant();
    addLogs(t, 'SMS', 'sens', 150);
    expect(await invoice(t)).toMatchObject({ plan: 'free', baseAmount: 0, usageAmount: 0, totalAmount: 0 });
  });

  test('할인율은 플랜 요금과 사용량 청구액 전체에 적용하고, 부가세는 할인 뒤 금액에 붙는다', async () => {
    const t = await newTenant('starter');
    addLogs(t, 'SMS', 'sens', 1200);
    db.prepare('UPDATE bv2_subscriptions SET discount_pct=10 WHERE tenant_id=?').run(t);
    expect(await invoice(t)).toMatchObject({ baseAmount: 29000, usageAmount: 1680, discount: 3068, taxAmount: 2761, totalAmount: 30373 });
  });

  test('원 단위 미만이 생기지 않는다 (프로 플랜의 1.5원 단가)', async () => {
    const t = await newTenant('pro');
    addLogs(t, 'SMS', 'sens', 10001);   // 초과 1건 × 6원
    db.transaction(() => { for (let i = 0; i < 3; i++) insertLog.run(t, 'EMAIL', 'smtp', 'x', 'c', 'success', `${PERIOD}-15 03:00:00`); })();
    db.prepare("INSERT INTO bv2_usage(tenant_id,period_key,channel,quantity) VALUES(?,?,?,?)").run(t, PERIOD, 'EMAIL', 100003);   // 초과 3건 × 1.5원 = 4.5원
    const inv = await invoice(t);
    for (const f of ['usageAmount', 'discount', 'taxAmount', 'totalAmount']) expect(Number.isInteger(inv[f])).toBe(true);
    expect(inv.totalAmount).toBe(inv.baseAmount + inv.usageAmount - inv.discount + inv.taxAmount);
  });

  test('다른 달의 발송은 그 달 청구서에 들어가지 않는다', async () => {
    const t = await newTenant('starter');
    addLogs(t, 'SMS', 'sens', 5000, 'success', '2026-02');
    expect((await invoice(t)).usageAmount).toBe(0);
    expect((await invoice(t, '2026-02')).usageAmount).toBe(4000 * 7 * 1.2);
  });
});

describe('청구서 관리', () => {
  test('같은 달 청구서를 다시 만들면 같은 번호의 초안이 갱신되고, 돌려준 번호가 저장된 번호와 같다', async () => {
    const t = await newTenant('starter');
    const first = await invoice(t);
    addLogs(t, 'SMS', 'sens', 1100);
    const second = await invoice(t);
    expect(second.invoiceId).toBe(first.invoiceId);
    const list = (await request(app).get('/api/billing-v2/invoices').set(asTenant(t))).body.data;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ invoice_id: first.invoiceId, usage_amount: 840, total_amount: second.totalAmount });
  });

  test('기간 형식이 잘못되면 400', async () => {
    const t = await newTenant('starter');
    for (const period of ['2026-13', '202603', "2026-03'; DROP", 2026]) {
      const r = await request(app).post('/api/billing-v2/invoice').set(asTenant(t)).send({ period });
      expect(r.status).toBe(400);
    }
  });
});

describe('권한: 요금에 영향을 주는 변경은 운영자만', () => {
  let tenant, key;
  beforeAll(async () => {
    tenant = await newTenant('starter');
    key = (await request(app).post('/api/keys').set(asTenant(tenant)).send({ name: 'bill-key', scopes: ['all'] })).body.data.key;
  });
  const mine = () => ({ Authorization: `Bearer ${key}` });

  test('테넌트 키로는 자기 플랜을 바꿀 수 없다', async () => {
    const r = await request(app).put('/api/billing-v2/plan').set(mine()).send({ plan: 'enterprise' });
    expect(r.status).toBe(403);
    expect((await request(app).get('/api/billing-v2/subscription').set(mine())).body.data.plan).toBe('starter');
  });

  test('테넌트 키로는 자기에게 크레딧을 줄 수 없다', async () => {
    const r = await request(app).post('/api/billing-v2/credit').set(mine()).send({ amount: 1000000, reason: 'self' });
    expect(r.status).toBe(403);
    expect((await request(app).get('/api/billing-v2/credit').set(mine())).body.data.balance).toBe(0);
  });

  test('테넌트 키로는 사용량을 직접 고칠 수 없다', async () => {
    const r = await request(app).post('/api/billing-v2/usage').set(mine()).send({ channel: 'SMS', quantity: -99999 });
    expect(r.status).toBe(403);
  });

  test('테넌트 키로 자기 청구 현황은 볼 수 있다', async () => {
    const r = await request(app).get('/api/billing-v2/dashboard').set(mine());
    expect(r.status).toBe(200);
    expect(r.body.data.plan.id).toBe('starter');
  });

  test('운영자는 크레딧을 줄 수 있고, 잔액에 반영된다', async () => {
    const r = await request(app).post('/api/billing-v2/credit').set(asTenant(tenant)).send({ amount: 5000, reason: '보상' });
    expect(r.status).toBe(200);
    expect((await request(app).get('/api/billing-v2/credit').set(mine())).body.data.balance).toBe(5000);
  });

  test('수량·금액이 양수가 아니면 400', async () => {
    for (const quantity of [-1, 0, 'abc', 1.5]) {
      expect((await request(app).post('/api/billing-v2/usage').set(asTenant(tenant)).send({ channel: 'SMS', quantity })).status).toBe(400);
    }
    for (const amount of [-100, 'abc']) {
      expect((await request(app).post('/api/billing-v2/credit').set(asTenant(tenant)).send({ amount })).status).toBe(400);
    }
    expect((await request(app).post('/api/billing-v2/usage').set(asTenant(tenant)).send({ channel: 'FAX', quantity: 1 })).status).toBe(400);
  });
});
