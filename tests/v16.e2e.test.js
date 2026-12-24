// tests/v16.e2e.test.js  (v16)
// 종합 E2E 테스트 — 주요 API 엔드포인트 전체 커버
'use strict';

process.env.NODE_ENV = 'test';
process.env.PORT     = '3099';

const request  = require('supertest');
const path     = require('path');
const fs       = require('fs');

// 테스트 DB 격리
const TEST_DB = path.join(__dirname, '../data/test_v16.db');
process.env.TEST_DB_PATH = TEST_DB;

let app, apiKey;

// ── 셋업 ──────────────────────────────────────────────────────────
beforeAll(async () => {
  // 기존 테스트 DB 삭제
  if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);

  // DB 경로 오버라이드
  jest.mock('better-sqlite3', () => {
    const orig = jest.requireActual('better-sqlite3');
    return function(dbPath, opts) {
      const testPath = process.env.TEST_DB_PATH || dbPath;
      return new orig(testPath, opts);
    };
  });

  app = require('../src/index');

  // API Key 생성
  // 키 발급은 admin 인증이 필요하므로 마스터 키로 발급받는다 (응답 필드: data.rawKey)
  const masterKey = process.env.MASTER_API_KEY || 'dev-master-key-change-in-production';
  const res = await request(app)
    .post('/api/keys')
    .set({ Authorization: `Bearer ${masterKey}` })
    .send({ name: 'test-key', scopes: ['all'] });
  apiKey = res.body?.data?.rawKey || masterKey;
}, 30_000);

afterAll(() => {
  if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);
});

const auth = () => ({ Authorization: `Bearer ${apiKey}` });

// ── 헬스체크 ──────────────────────────────────────────────────────
describe('Health Check', () => {
  test('GET /healthz → alive', async () => {
    const res = await request(app).get('/healthz');
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('alive');
  });

  test('GET /healthz/ready → ready', async () => {
    const res = await request(app).get('/healthz/ready');
    expect([200, 503]).toContain(res.status);
    expect(res.body).toHaveProperty('ready');
  });

  test('GET /healthz/full → comprehensive', async () => {
    const res = await request(app).get('/healthz/full');
    expect([200, 503]).toContain(res.status);
    expect(res.body).toHaveProperty('status');
    expect(res.body).toHaveProperty('checks');
    expect(res.body.checks).toHaveProperty('database');
  });
});

// ── 템플릿 ────────────────────────────────────────────────────────
describe('Templates', () => {
  let templateId;

  test('POST /api/templates — 생성', async () => {
    const res = await request(app)
      .post('/api/templates')
      .set(auth())
      .send({ name: 'test-tpl', channel: 'EMAIL', subject: '{{title}}', body: '안녕하세요 {{name}}님' });
    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    templateId = res.body.data?.id;
  });

  test('GET /api/templates — 목록', async () => {
    const res = await request(app).get('/api/templates').set(auth());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
  });

  test('GET /api/templates/:id — 단건', async () => {
    const res = await request(app).get(`/api/templates/${templateId}`).set(auth());
    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(templateId);
  });

  test('PATCH /api/templates/:id — 수정', async () => {
    const res = await request(app)
      .patch(`/api/templates/${templateId}`)
      .set(auth())
      .send({ name: 'updated-tpl' });
    expect(res.status).toBe(200);
    expect(res.body.data.name).toBe('updated-tpl');
  });
});

// ── 구독 관리 ─────────────────────────────────────────────────────
describe('Subscriptions', () => {
  const testEmail = 'test@example.com';

  test('POST /api/subscriptions/subscribe', async () => {
    const res = await request(app)
      .post('/api/subscriptions/subscribe')
      .set(auth())
      .send({ address: testEmail, channel: 'EMAIL', category: 'marketing' });
    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe('active');
  });

  test('GET /api/subscriptions/stats', async () => {
    const res = await request(app).get('/api/subscriptions/stats').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveProperty('total');
    expect(res.body.data.active).toBeGreaterThanOrEqual(1);
  });

  test('GET /api/subscriptions — 목록', async () => {
    const res = await request(app).get('/api/subscriptions?channel=EMAIL').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test('POST /api/subscriptions/unsubscribe', async () => {
    const res = await request(app)
      .post('/api/subscriptions/unsubscribe')
      .set(auth())
      .send({ address: testEmail, channel: 'EMAIL', category: 'marketing' });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('unsubscribed');
  });
});

// ── 할당량 ────────────────────────────────────────────────────────
describe('Quota', () => {
  test('PUT /api/quota/plans — 플랜 설정', async () => {
    const res = await request(app)
      .put('/api/quota/plans')
      .set(auth())
      .send({ channel: 'EMAIL', dailyLimit: 1000, monthlyLimit: 10000, alertPct: 80 });
    expect(res.status).toBe(200);
    expect(res.body.data.daily_limit).toBe(1000);
  });

  test('GET /api/quota/check — 발송 전 확인', async () => {
    const res = await request(app).get('/api/quota/check?channel=EMAIL&count=1').set(auth());
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('allowed');
    expect(res.body.allowed).toBe(true);
  });

  test('GET /api/quota/usage — 사용량', async () => {
    const res = await request(app).get('/api/quota/usage').set(auth());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
  });
});

// ── 개인화 ────────────────────────────────────────────────────────
describe('Personalization', () => {
  test('PUT /api/personalization/:id — 프로필 upsert', async () => {
    const res = await request(app)
      .put('/api/personalization/test%40example.com')
      .set(auth())
      .send({ variables: { name: '카일', grade: 'VIP' }, locale: 'ko' });
    expect(res.status).toBe(200);
    expect(res.body.data.variables.name).toBe('카일');
  });

  test('POST /api/personalization/render — 렌더링', async () => {
    const res = await request(app)
      .post('/api/personalization/render')
      .set(auth())
      .send({ template: '안녕하세요 {{name}}님!', variables: { name: '카일' } });
    expect(res.status).toBe(200);
    expect(res.body.data.rendered).toBe('안녕하세요 카일님!');
  });

  test('POST /api/personalization/render — 조건 블록', async () => {
    const res = await request(app)
      .post('/api/personalization/render')
      .set(auth())
      .send({
        template: '{{#if grade}}등급: {{grade}}{{else}}일반 회원{{/if}}',
        variables: { grade: 'VIP' },
      });
    expect(res.status).toBe(200);
    expect(res.body.data.rendered).toContain('VIP');
  });

  test('POST /api/personalization/render — 기본값', async () => {
    const res = await request(app)
      .post('/api/personalization/render')
      .set(auth())
      .send({ template: '{{name|고객}}님 안녕하세요', variables: {} });
    expect(res.status).toBe(200);
    expect(res.body.data.rendered).toBe('고객님 안녕하세요');
  });

  test('POST /api/personalization/extract-variables', async () => {
    const res = await request(app)
      .post('/api/personalization/extract-variables')
      .set(auth())
      .send({ template: '{{name}}, {{grade}}, {{#if vip}}VIP{{/if}}' });
    expect(res.status).toBe(200);
    expect(res.body.data.variables).toContain('name');
    expect(res.body.data.variables).toContain('grade');
  });
});

// ── 딜리버리 리포트 ───────────────────────────────────────────────
describe('Delivery Reports', () => {
  let messageId;

  test('POST /api/delivery — 생성', async () => {
    const res = await request(app)
      .post('/api/delivery')
      .set(auth())
      .send({ channel: 'EMAIL', recipient: 'test@example.com', provider: 'smtp' });
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('sent');
    messageId = res.body.data.message_id;
  });

  test('GET /api/delivery/:messageId — 단건', async () => {
    const res = await request(app).get(`/api/delivery/${messageId}`).set(auth());
    expect(res.status).toBe(200);
    expect(res.body.data.message_id).toBe(messageId);
    expect(Array.isArray(res.body.data.events)).toBe(true);
  });

  test('PATCH /api/delivery/:messageId/status — delivered', async () => {
    const res = await request(app)
      .patch(`/api/delivery/${messageId}/status`)
      .set(auth())
      .send({ status: 'delivered' });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('delivered');
    expect(res.body.data.delivered_at).toBeTruthy();
  });

  test('POST /api/delivery/dlr/sendgrid — DLR 수신', async () => {
    const res = await request(app)
      .post('/api/delivery/dlr/sendgrid')
      .send({ sg_message_id: `${messageId}.test`, event: 'open' });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  test('GET /api/delivery/stats — 통계', async () => {
    const res = await request(app).get('/api/delivery/stats').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveProperty('total');
    expect(res.body.data).toHaveProperty('delivery_rate');
  });
});

// ── 빌링 ──────────────────────────────────────────────────────────
describe('Billing', () => {
  test('PUT /api/billing/plans — 단가 설정', async () => {
    const res = await request(app)
      .put('/api/billing/plans')
      .set(auth())
      .send({ channel: 'EMAIL', unitPrice: 2, freeTier: 100 });
    expect(res.status).toBe(200);
    expect(res.body.data.unit_price).toBe(2);
  });

  test('GET /api/billing/plans — 목록', async () => {
    const res = await request(app).get('/api/billing/plans').set(auth());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
  });

  test('GET /api/billing/preview — 미리보기', async () => {
    const today = new Date().toISOString().slice(0,10);
    const start = '2026-01-01';
    const res = await request(app)
      .get(`/api/billing/preview?periodStart=${start}&periodEnd=${today}`)
      .set(auth());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
  });

  test('POST /api/billing/invoices/generate — 인보이스 생성', async () => {
    const res = await request(app)
      .post('/api/billing/invoices/generate')
      .set(auth())
      .send({ periodStart: '2026-01-01', periodEnd: '2026-01-31', notes: '테스트 인보이스' });
    expect(res.status).toBe(201);
    expect(res.body.data).toHaveProperty('invoice_no');
    expect(res.body.data.invoice_no).toMatch(/^INV-/);
  });

  test('GET /api/billing/invoices — 목록', async () => {
    const res = await request(app).get('/api/billing/invoices').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test('GET /api/billing/summary — 요약', async () => {
    const res = await request(app).get('/api/billing/summary').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveProperty('total_invoices');
    expect(res.body.data).toHaveProperty('outstanding');
  });
});

// ── 감사 로그 ─────────────────────────────────────────────────────
describe('Audit Logs', () => {
  test('GET /api/audit — 로그 목록', async () => {
    const res = await request(app).get('/api/audit?limit=10').set(auth());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
  });

  test('GET /api/audit/stats — 통계', async () => {
    const res = await request(app).get('/api/audit/stats').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveProperty('total');
  });

  test('GET /api/audit/ratelimit — Rate Limit 현황', async () => {
    const res = await request(app).get('/api/audit/ratelimit').set(auth());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
  });

  test('PATCH /api/audit/settings — 보관 설정', async () => {
    const res = await request(app)
      .patch('/api/audit/settings')
      .set(auth())
      .send({ retainDays: 60, logReads: false });
    expect(res.status).toBe(200);
    expect(res.body.data.retain_days).toBe(60);
  });
});

// ── 플로우 자동화 ─────────────────────────────────────────────────
describe('Flow Automation', () => {
  let flowId;

  test('POST /api/flows — 생성', async () => {
    const res = await request(app)
      .post('/api/flows')
      .set(auth())
      .send({
        name: 'test-flow',
        trigger: 'manual',
        steps: [
          { stepType: 'send', channel: 'EMAIL', subject: '테스트', body: '{{name}}님 안녕하세요', stepOrder: 1 },
        ],
      });
    expect(res.status).toBe(201);
    expect(res.body.data.name).toBe('test-flow');
    flowId = res.body.data.id;
  });

  test('GET /api/flows — 목록', async () => {
    const res = await request(app).get('/api/flows').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test('GET /api/flows/stats — 통계', async () => {
    const res = await request(app).get('/api/flows/stats').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveProperty('total_flows');
  });
});

// ── 장애조치 체인 ─────────────────────────────────────────────────
describe('Failover Chain', () => {
  let chainId;

  test('POST /api/failover — 생성', async () => {
    const res = await request(app)
      .post('/api/failover')
      .set(auth())
      .send({
        name: 'email-sms-chain',
        steps: [
          { channel: 'EMAIL', stepOrder: 1, timeoutSec: 5 },
          { channel: 'SMS',   stepOrder: 2, delaySec: 3 },
        ],
      });
    expect(res.status).toBe(201);
    expect(res.body.data.steps.length).toBe(2);
    chainId = res.body.data.id;
  });

  test('GET /api/failover/stats', async () => {
    const res = await request(app).get('/api/failover/stats').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveProperty('total_chains');
  });

  test('GET /api/failover/:id', async () => {
    const res = await request(app).get(`/api/failover/${chainId}`).set(auth());
    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(chainId);
  });
});

// ── 분석 ──────────────────────────────────────────────────────────
describe('Analytics', () => {
  test('POST /api/analytics/backfill', async () => {
    const res = await request(app).post('/api/analytics/backfill').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveProperty('migrated');
  });

  test('GET /api/analytics/summary', async () => {
    const res = await request(app).get('/api/analytics/summary').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveProperty('total_sent');
  });

  test('GET /api/analytics/heatmap', async () => {
    const res = await request(app).get('/api/analytics/heatmap').set(auth());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.data.length).toBe(24); // 24시간
  });

  test('GET /api/analytics/eventbus', async () => {
    const res = await request(app).get('/api/analytics/eventbus').set(auth());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.data.length).toBeGreaterThan(0);
  });
});

// ── Server Info ────────────────────────────────────────────────────
describe('Server Info', () => {
  test('GET / — 서버 정보', async () => {
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.body.name).toContain('Notification Server');
    expect(res.body.features).toContain('audit-log');
  });

  test('GET /api/docs — Swagger UI', async () => {
    const res = await request(app).get('/api/docs/');
    expect([200, 301, 302]).toContain(res.status);
  });

  test('GET /unknown — 404', async () => {
    const res = await request(app).get('/api/unknown-route').set(auth());
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
  });
});
