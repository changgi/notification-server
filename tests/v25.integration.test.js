// tests/v25.integration.test.js  (v25)
// 전체 시스템 통합 테스트 — v1~v25 핵심 기능 커버
'use strict';

process.env.NODE_ENV = 'test';
process.env.PORT     = '3098';

const request = require('supertest');
const path    = require('path');
const fs      = require('fs');

const TEST_DB = path.join(__dirname, '../data/test_v25.db');
process.env.TEST_DB_PATH = TEST_DB;

let app, apiKey;

beforeAll(async () => {
  if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);
  app = require('../src/index');
  // API Key 생성
  // 키 발급은 admin 인증이 필요하므로 마스터 키로 발급받는다 (응답 필드: data.rawKey)
  const masterKey = process.env.MASTER_API_KEY || 'dev-master-key-change-in-production';
  const res = await request(app).post('/api/keys')
    .set({ Authorization: `Bearer ${masterKey}` })
    .send({ name: 'v25-test', scopes: ['all'] });
  apiKey = res.body?.data?.rawKey || masterKey;
}, 30_000);

afterAll(() => {
  if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);
});

const auth = () => ({ Authorization: `Bearer ${apiKey}` });

// ── 헬스체크 ──────────────────────────────────────────────────────
describe('Health & Server', () => {
  test('GET /healthz → alive', async () => {
    const r = await request(app).get('/healthz');
    expect(r.status).toBe(200);
    expect(r.body.alive).toBe(true);
  });
  test('GET /healthz/full → healthy', async () => {
    const r = await request(app).get('/healthz/full');
    expect(['healthy','degraded']).toContain(r.body.status);
    expect(r.body.checks.database.status).toBe('ok');
  });
  test('GET / → v25', async () => {
    const r = await request(app).get('/');
    expect(r.body.name).toContain('v25');
    expect(r.body.features).toContain('plugin-system');
    expect(r.body.features).toContain('unified-inbox');
  });
});

// ── 커스텀 메트릭 ─────────────────────────────────────────────────
describe('Custom Metrics', () => {
  let metricId;

  test('POST /api/custom-metrics/seed', async () => {
    const r = await request(app).post('/api/custom-metrics/seed').set(auth());
    expect(r.status).toBe(200);
    expect(r.body.data.inserted).toBeGreaterThanOrEqual(0);
  });

  test('GET /api/custom-metrics → 내장 메트릭', async () => {
    const r = await request(app).get('/api/custom-metrics').set(auth());
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.data)).toBe(true);
  });

  test('POST /api/custom-metrics → 커스텀 생성', async () => {
    const r = await request(app).post('/api/custom-metrics').set(auth()).send({
      name: '테스트 메트릭', metricType: 'active_subscriptions', unit: '명', color: '#10b981',
    });
    expect(r.status).toBe(201);
    metricId = r.body.data?.id;
  });

  test('GET /api/custom-metrics/evaluate', async () => {
    const r = await request(app).get('/api/custom-metrics/evaluate').set(auth());
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.data)).toBe(true);
  });

  test('GET /api/custom-metrics/:id/value', async () => {
    const r = await request(app).get(`/api/custom-metrics/${metricId}/value`).set(auth());
    expect(r.status).toBe(200);
    expect(r.body.data).toHaveProperty('value');
  });

  test('POST /api/custom-metrics/snapshot', async () => {
    const r = await request(app).post('/api/custom-metrics/snapshot').set(auth());
    expect(r.status).toBe(200);
    expect(r.body.data.saved).toBeGreaterThanOrEqual(0);
  });

  test('GET /api/custom-metrics/builtins', async () => {
    const r = await request(app).get('/api/custom-metrics/builtins').set(auth());
    expect(r.status).toBe(200);
    expect(r.body.data.length).toBeGreaterThan(0);
  });

  test('레이아웃 저장/조회', async () => {
    const save = await request(app).put('/api/custom-metrics/layout/default').set(auth())
      .send({ layout: [{ metricId, x: 0, y: 0, w: 3, h: 2 }] });
    expect(save.status).toBe(200);
    const get = await request(app).get('/api/custom-metrics/layout/default').set(auth());
    expect(get.status).toBe(200);
    expect(get.body.data.layout.length).toBe(1);
  });
});

// ── 워크스페이스 ──────────────────────────────────────────────────
describe('Workspaces', () => {
  let wsId;

  test('POST /api/workspaces → 생성', async () => {
    const r = await request(app).post('/api/workspaces').set(auth()).send({
      name: '테스트 워크스페이스', slug: 'test-ws-v25', plan: 'starter',
    });
    expect(r.status).toBe(201);
    expect(r.body.data.workspace_id).toMatch(/^ws_/);
    wsId = r.body.data.workspace_id;
  });

  test('GET /api/workspaces → 목록', async () => {
    const r = await request(app).get('/api/workspaces').set(auth());
    expect(r.status).toBe(200);
    expect(r.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test('GET /api/workspaces/:id → 단건', async () => {
    const r = await request(app).get(`/api/workspaces/${wsId}`).set(auth());
    expect(r.status).toBe(200);
    expect(r.body.data.name).toBe('테스트 워크스페이스');
  });

  test('POST /api/workspaces/:id/members → 멤버 추가', async () => {
    const r = await request(app).post(`/api/workspaces/${wsId}/members`).set(auth())
      .send({ email: 'member@test.com', role: 'member' });
    expect(r.status).toBe(200);
    expect(r.body.data.email).toBe('member@test.com');
  });

  test('POST /api/workspaces/:id/invite → 초대', async () => {
    const r = await request(app).post(`/api/workspaces/${wsId}/invite`).set(auth())
      .send({ email: 'invite@test.com', role: 'viewer' });
    expect(r.status).toBe(201);
    expect(r.body.data.token).toBeTruthy();
    // 초대 수락
    const accept = await request(app).post('/api/workspaces/accept-invite').set(auth())
      .send({ token: r.body.data.token });
    expect(accept.status).toBe(200);
    expect(accept.body.data.email).toBe('invite@test.com');
  });

  test('GET /api/workspaces/:id/usage', async () => {
    const r = await request(app).get(`/api/workspaces/${wsId}/usage`).set(auth());
    expect(r.status).toBe(200);
    expect(r.body.data).toHaveProperty('plan');
    expect(r.body.data).toHaveProperty('limits');
  });

  test('GET /api/workspaces/stats', async () => {
    const r = await request(app).get('/api/workspaces/stats').set(auth());
    expect(r.status).toBe(200);
    expect(r.body.data.active).toBeGreaterThanOrEqual(1);
  });

  test('PATCH /api/workspaces/:id → 수정', async () => {
    const r = await request(app).patch(`/api/workspaces/${wsId}`).set(auth())
      .send({ plan: 'pro', color: '#10b981' });
    expect(r.status).toBe(200);
    expect(r.body.data.plan).toBe('pro');
  });
});

// ── 플러그인 ──────────────────────────────────────────────────────
describe('Plugin System', () => {
  test('GET /api/plugins → 목록', async () => {
    const r = await request(app).get('/api/plugins').set(auth());
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.data)).toBe(true);
  });

  test('POST /api/plugins/sample → 샘플 생성', async () => {
    const r = await request(app).post('/api/plugins/sample').set(auth());
    expect(r.status).toBe(200);
    expect(r.body.data.pluginId).toBe('sample-plugin');
  });
});

// ── 수신 파이프라인 ───────────────────────────────────────────────
describe('Inbound Pipeline', () => {
  let pipelineId, slug;

  test('POST /api/pipeline → 생성', async () => {
    const r = await request(app).post('/api/pipeline').set(auth()).send({
      name: 'v25-test-pipeline',
      slug: 'v25-test',
      source: 'generic',
      actions: [{ type: 'log', params: {} }],
    });
    expect(r.status).toBe(201);
    pipelineId = r.body.data?.id;
    slug = r.body.data?.slug;
  });

  test('POST /api/pipeline/in/:slug → 이벤트 수신', async () => {
    const r = await request(app).post(`/api/pipeline/in/${slug}`)
      .set('Content-Type', 'application/json')
      .send({ event: 'test', data: { value: 42 } });
    expect(r.status).toBe(200);
    expect(['processed','filtered']).toContain(r.body.status);
  });

  test('GET /api/pipeline/stats', async () => {
    const r = await request(app).get('/api/pipeline/stats').set(auth());
    expect(r.status).toBe(200);
    expect(r.body.data.total_endpoints).toBeGreaterThanOrEqual(1);
  });
});

// ── 발송 시각 최적화 ──────────────────────────────────────────────
describe('Send Time Optimization', () => {
  test('GET /api/send-time/recommend', async () => {
    const r = await request(app).get('/api/send-time/recommend?recipient=test@test.com&channel=EMAIL').set(auth());
    expect(r.status).toBe(200);
    expect(r.body.data).toHaveProperty('nextSendAt');
    expect(r.body.data).toHaveProperty('confidence');
  });

  test('GET /api/send-time/global-best', async () => {
    const r = await request(app).get('/api/send-time/global-best').set(auth());
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.data)).toBe(true);
  });

  test('POST /api/send-time/schedule-buckets', async () => {
    const r = await request(app).post('/api/send-time/schedule-buckets').set(auth())
      .send({ recipients: ['a@test.com', 'b@test.com', 'c@test.com'] });
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.data)).toBe(true);
    expect(r.body.data.length).toBeGreaterThan(0);
  });
});

// ── 감성 분석 ─────────────────────────────────────────────────────
describe('Sentiment Analysis', () => {
  test('POST /api/sentiment/analyze → 긍정', async () => {
    const r = await request(app).post('/api/sentiment/analyze').set(auth())
      .send({ text: '감사합니다! 훌륭한 서비스입니다. 최고에요!' });
    expect(r.status).toBe(200);
    expect(['positive','neutral']).toContain(r.body.data.sentiment);
    expect(r.body.data.language).toBe('ko');
  });

  test('POST /api/sentiment/analyze → 부정', async () => {
    const r = await request(app).post('/api/sentiment/analyze').set(auth())
      .send({ text: '오류가 발생했습니다. 긴급 경고: 취소 처리 실패.' });
    expect(r.status).toBe(200);
    expect(['negative','neutral']).toContain(r.body.data.sentiment);
  });

  test('POST /api/sentiment/detect-language → 한국어', async () => {
    const r = await request(app).post('/api/sentiment/detect-language').set(auth())
      .send({ text: '안녕하세요 반갑습니다 국가기록원' });
    expect(r.status).toBe(200);
    expect(r.body.data.language).toBe('ko');
    expect(r.body.data.confidence).toBeGreaterThan(0.5);
  });

  test('POST /api/sentiment/check-spam', async () => {
    const r = await request(app).post('/api/sentiment/check-spam').set(auth())
      .send({ text: '지금 바로 클릭!!! 무조건 100% 보장!!! 무료!!!' });
    expect(r.status).toBe(200);
    expect(r.body.data.spamScore).toBeGreaterThan(0.3);
  });

  test('POST /api/sentiment/analyze-batch', async () => {
    const r = await request(app).post('/api/sentiment/analyze-batch').set(auth())
      .send({ messages: ['감사합니다', 'Thank you', 'ありがとう', '谢谢'] });
    expect(r.status).toBe(200);
    expect(r.body.count).toBe(4);
  });
});

// ── 통합 수신함 ───────────────────────────────────────────────────
describe('Unified Inbox', () => {
  const recipient = 'inbox-test@test.com';

  test('POST /api/inbox → 메시지 추가', async () => {
    const r = await request(app).post('/api/inbox').set(auth()).send({
      recipient, channel: 'EMAIL', direction: 'inbound',
      sender: 'noreply@test.com', subject: '테스트 메일', body: '안녕하세요!',
    });
    expect(r.status).toBe(201);
    expect(r.body.data.channel).toBe('EMAIL');
    expect(r.body.data.isRead).toBe(false);
  });

  test('GET /api/inbox/:recipient → 목록', async () => {
    const r = await request(app).get(`/api/inbox/${encodeURIComponent(recipient)}`).set(auth());
    expect(r.status).toBe(200);
    expect(r.body.data.length).toBeGreaterThanOrEqual(1);
    expect(r.body.unreadCount).toBeGreaterThanOrEqual(1);
  });

  test('GET /api/inbox/:recipient/badge', async () => {
    const r = await request(app).get(`/api/inbox/${encodeURIComponent(recipient)}/badge`).set(auth());
    expect(r.status).toBe(200);
    expect(r.body.data.unreadCount).toBeGreaterThanOrEqual(1);
  });

  test('POST /api/inbox/:recipient/read → 읽음', async () => {
    const r = await request(app).post(`/api/inbox/${encodeURIComponent(recipient)}/read`).set(auth()).send({});
    expect(r.status).toBe(200);
    expect(r.body.unreadCount).toBe(0);
  });
});

// ── 스레드 ────────────────────────────────────────────────────────
describe('Message Threads', () => {
  let threadId;

  test('POST /api/threads → 생성', async () => {
    const r = await request(app).post('/api/threads').set(auth()).send({
      recipient: 'thread@test.com', subject: '[v25] 테스트 스레드', channel: 'EMAIL',
    });
    expect(r.status).toBe(201);
    threadId = r.body.data.id;
  });

  test('GET /api/threads/thread/:id', async () => {
    const r = await request(app).get(`/api/threads/thread/${threadId}`).set(auth());
    expect(r.status).toBe(200);
    expect(r.body.data.subject).toContain('v25');
  });

  test('GET /api/threads/stats', async () => {
    const r = await request(app).get('/api/threads/stats').set(auth());
    expect(r.status).toBe(200);
    expect(r.body.data.total_threads).toBeGreaterThanOrEqual(1);
  });
});

// ── SLA & GDPR ───────────────────────────────────────────────────
describe('SLA & GDPR', () => {
  test('GET /api/sla/status', async () => {
    const r = await request(app).get('/api/sla/status').set(auth());
    expect(r.status).toBe(200);
    expect(r.body.data.length).toBe(3); // EMAIL, SMS, KAKAO
  });

  test('POST /api/gdpr/requests → delete', async () => {
    const r = await request(app).post('/api/gdpr/requests').set(auth())
      .send({ requestType: 'delete', subject: 'delete-me@test.com', reason: 'v25 테스트' });
    expect(r.status).toBe(201);
    expect(r.body.data.request_type).toBe('delete');
    expect(r.body.data.due_date).toBeTruthy();
  });

  test('POST /api/gdpr/consents → 동의 기록', async () => {
    const r = await request(app).post('/api/gdpr/consents').set(auth())
      .send({ subject: 'consent@test.com', purpose: 'marketing', granted: true });
    expect(r.status).toBe(200);
    expect(r.body.data.granted).toBe(1);
  });
});

// ── 분석 & 감사 ───────────────────────────────────────────────────
describe('Analytics & Audit', () => {
  test('GET /api/analytics/heatmap → 24행', async () => {
    const r = await request(app).get('/api/analytics/heatmap').set(auth());
    expect(r.status).toBe(200);
    expect(r.body.data.length).toBe(24);
  });

  test('GET /api/audit → 로그 목록', async () => {
    const r = await request(app).get('/api/audit?limit=5').set(auth());
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.data)).toBe(true);
  });
});

// ── SSE 스트림 ────────────────────────────────────────────────────
describe('SSE & Realtime', () => {
  test('GET /api/sse/stats', async () => {
    const r = await request(app).get('/api/sse/stats');
    expect(r.status).toBe(200);
    expect(r.body.data).toHaveProperty('totalConnections');
  });

  test('POST /api/sse/broadcast', async () => {
    const r = await request(app).post('/api/sse/broadcast').send({
      event: 'test.event', data: { hello: 'v25' },
    });
    expect(r.status).toBe(200);
    expect(r.body.data.sent).toBe(0); // 연결된 클라이언트 없음
  });
});

// ── GraphQL ───────────────────────────────────────────────────────
describe('GraphQL', () => {
  test('POST /api/graphql → analyticsSummary', async () => {
    const r = await request(app).post('/api/graphql').set(auth())
      .send({ query: '{ analyticsSummary { totalSent openRate } serverInfo }' });
    expect(r.status).toBe(200);
    expect(r.body.data.serverInfo).toContain('v');
  });

  test('POST /api/graphql → subscriptionStats', async () => {
    const r = await request(app).post('/api/graphql').set(auth())
      .send({ query: '{ subscriptionStats { total active } }' });
    expect(r.status).toBe(200);
    expect(r.body.data.subscriptionStats).toHaveProperty('total');
  });
});
