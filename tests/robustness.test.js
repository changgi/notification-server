// tests/robustness.test.js
// 잘못된 입력에 서버 오류(5xx)로 답하는 경로가 없는지 전수 확인한다.
// 빠진 필드·엉뚱한 형식·없는 번호는 요청한 쪽의 잘못이므로 4xx 여야 하고,
// DB 제약 오류나 TypeError 문구가 그대로 새어 나가면 안 된다.
// 서버의 라우트 표에서 경로를 뽑으므로 새 경로는 자동으로 검사 대상이 된다.
jest.mock('../src/services/smsService', () => ({ sendSms: jest.fn().mockResolvedValue({ requestId: 's' }), sendSmsBulk: jest.fn().mockResolvedValue({ requestId: 's' }), getSmsStatus: jest.fn().mockResolvedValue({}) }));
jest.mock('../src/services/emailService', () => ({ sendEmail: jest.fn().mockResolvedValue({ messageId: 'm' }) }));
jest.mock('../src/alerts/alertService', () => ({ recordFailure: jest.fn(), sendCriticalAlert: jest.fn() }));
jest.mock('axios');

const request = require('supertest');
const app = require('../src/index');

const AUTH = { Authorization: `Bearer ${process.env.MASTER_API_KEY}` };

function allRoutes() {
  const out = [];
  const prefixOf = (re) => {
    const p = re.source.replace('^\\/', '/').replace('\\/?(?=\\/|$)', '').replace(/\\\//g, '/').replace(/\$$/, '').replace('(?:/(?=$))?', '');
    return (p === '/' || p === '^') ? '' : p;
  };
  (function walk(stack, prefix) {
    for (const layer of stack) {
      if (layer.route) for (const m of Object.keys(layer.route.methods)) out.push([m, (prefix + layer.route.path).replace(/\/$/, '') || '/']);
      else if (layer.name === 'router' && layer.handle.stack) walk(layer.handle.stack, prefix + prefixOf(layer.regexp));
    }
  })(app._router.stack, '');
  // SSE 는 응답이 끝나지 않는 스트림이라 제외
  return out.filter(([m, p]) => p.startsWith('/api/') && m !== '_all' && !/^\/api\/sse\/(stream|events)/.test(p) && !/\/stream$/.test(p));
}

const fill = (p, v) => p.replace(/:\w+\??/g, v);

// 형식이 틀린 본문들
const BODIES = [
  {},
  { name: 12345, type: {}, channel: [], recipients: 'not-an-array', to: null, content: 999, variables: 'x', nodes: 'x', rules: 7, items: {}, id: 'x', ids: 'x', days: 'abc', limit: -1 },
  { name: 'x'.repeat(300), to: '0', recipient: '', address: '', email: 'nope', scheduledAt: 'never', from: 'zzz', to_date: 'zzz', templateId: 'abc', campaignId: 'abc', contactIds: 'x', messages: 'x', events: 'x', url: 'x', dslText: '???', query: 5 },
];
const QUERY = '?limit=abc&offset=-5&page=0&days=zzz&from=not-a-date&to=not-a-date&status[]=x&sort=;drop';

test('어떤 경로도 잘못된 입력에 5xx 로 답하지 않는다', async () => {
  const failures = [];
  let calls = 0;
  for (const [method, route] of allRoutes()) {
    const targets = route.includes(':') ? [fill(route, '999999'), fill(route, 'no-such-thing')] : [route];
    for (const url of targets) {
      const attempts = method === 'get' || method === 'delete'
        ? [request(app)[method](url).set(AUTH), request(app)[method](url + QUERY).set(AUTH)]
        : BODIES.map(b => request(app)[method](url).set(AUTH).send(b));
      for (const attempt of attempts) {
        const r = await attempt;
        calls++;
        // 502·503 은 외부 발송사 호출 실패·미설정을 뜻하므로 서버 결함으로 세지 않는다
        if (r.status >= 500 && r.status !== 502 && r.status !== 503) {
          const msg = (r.body && (r.body.message || r.body.error)) || (r.text || '').slice(0, 80);
          failures.push(`${r.status} ${method.toUpperCase()} ${url}  ${String(msg).slice(0, 90)}`);
        }
      }
    }
  }
  expect(calls).toBeGreaterThan(1500);
  expect([...new Set(failures)]).toEqual([]);
}, 300000);

describe('잘못된 요청은 이유를 알려 주는 4xx 로 답한다', () => {
  const post = (url, body) => request(app).post(url).set(AUTH).send(body);

  test('깨진 JSON 본문 → 400', async () => {
    const r = await request(app).post('/api/templates').set(AUTH).set('Content-Type', 'application/json').send('{"name": ');
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/JSON/);
  });

  test('형식이 틀린 항목 → 400 과 항목 이름', async () => {
    expect((await post('/api/inbox/someone@test.com/read', { ids: 'all' })).body).toMatchObject({ success: false, message: 'ids 는 배열이어야 합니다' });
    expect((await post('/api/prediction/bulk', { recipients: 'a@test.com' })).status).toBe(400);
    expect((await post('/api/billing-v2/usage', { channel: 5 })).body.message).toBe('channel 는 문자열이어야 합니다');
    expect((await post('/api/tenants', { name: 123 })).status).toBe(400);
  });

  test('빠진 필수 값 → 400, 없는 대상 → 404 (DB 제약 문구는 노출하지 않는다)', async () => {
    const sub = await post('/api/collab/subscribe', {});
    expect(sub.status).toBe(400);
    expect(JSON.stringify(sub.body)).not.toMatch(/constraint|NOT NULL|collab_subscriptions/i);
    expect((await post('/api/smart-retry/enqueue', {})).status).toBe(400);
    expect((await post('/api/template-versions/version/424242/submit', {})).status).toBe(404);
    expect((await post('/api/template-versions/version/424242/reject', {})).status).toBe(404);
  });

  test('숫자가 아닌 limit·days, 배열로 들어온 쿼리 값은 무시하고 기본값으로 동작한다', async () => {
    for (const url of ['/api/logs?limit=abc&offset=-5', '/api/contacts?limit=zzz&page=0', '/api/audit?days=zzz', '/api/logs?status[]=success&status[]=failed', '/api/broadcast?limit[a]=1']) {
      const r = await request(app).get(url).set(AUTH);
      expect({ url, status: r.status }).toEqual({ url, status: 200 });
    }
  });

  test('API Key·엔드포인트 사용 통계가 동작한다 (없는 컬럼을 조회하던 쿼리)', async () => {
    await request(app).get('/api/logs').set(AUTH);
    const key = (await post('/api/keys', { name: 'stats-key', scopes: ['admin'] })).body.data.key;
    await request(app).get('/api/logs').set({ Authorization: `Bearer ${key}` });
    await request(app).get('/api/logs').set({ Authorization: `Bearer ${key}` });

    const keys = await request(app).get('/api/analytics/api-keys?from=2020-01-01').set(AUTH);
    expect(keys.status).toBe(200);
    expect(keys.body.data.find(k => k.key_name === 'stats-key').total_calls).toBeGreaterThanOrEqual(2);

    const endpoints = await request(app).get('/api/analytics/endpoints?from=2020-01-01').set(AUTH);
    expect(endpoints.status).toBe(200);
    expect(endpoints.body.data.length).toBeGreaterThan(0);
    expect(endpoints.body.data[0]).toEqual(expect.objectContaining({ endpoint: expect.any(String), total_calls: expect.any(Number), success_calls: expect.any(Number) }));
  });
});

describe('오류가 서버를 멈추거나 내부 정보를 흘리지 않는다', () => {
  const post = (url, body) => request(app).post(url).set(AUTH).send(body);

  test('async 핸들러에서 난 오류도 응답으로 돌아온다 (응답 없이 멈추거나 프로세스가 죽지 않는다)', async () => {
    const express = require('express');
    const mini = express();
    mini.get('/boom', async () => { throw new Error('비동기 오류'); });
    mini.get('/ok', async (req, res) => res.json({ ok: true }));
    mini.use((err, req, res, next) => res.status(500).json({ caught: err.message }));   // eslint-disable-line no-unused-vars
    const r = await request(mini).get('/boom').timeout(3000);
    expect(r.status).toBe(500);
    expect(r.body.caught).toBe('비동기 오류');
    expect((await request(mini).get('/ok')).body.ok).toBe(true);
  });

  test('협업 알림: 댓글 작성과 자동 에스컬레이션', async () => {
    const db = require('../src/db/database');
    const alert = await post('/api/collab/alerts', { title: '발송 실패 급증', body: 'SMS 실패율 30%', severity: 'critical' });
    expect(alert.status).toBeLessThan(300);
    const id = alert.body.data.id;

    const comment = await post(`/api/collab/alerts/${id}/comments`, { author: 'kim', body: '확인 중입니다' });
    expect(comment.status).toBeLessThan(300);
    const detail = await request(app).get(`/api/collab/alerts/${id}`).set(AUTH);
    expect(JSON.stringify(detail.body)).toContain('확인 중입니다');

    // 기준 시간을 넘긴 미처리 알림은 한 단계 올라가고, 그 사실이 시스템 댓글로 남는다
    const rule = await post('/api/collab/escalation-rules', { name: '긴급 15분', severity: 'critical', delayMin: 1, maxLevel: 3, notifyChannel: 'EMAIL', notifyTargets: ['oncall@test.com'] });
    expect(rule.status).toBeLessThan(300);
    db.prepare("UPDATE collab_alerts SET created_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(id);
    const check = await post('/api/collab/escalation-rules/check', {});
    expect(check.status).toBe(200);
    expect(check.body.data.escalated).toContain(id);
    expect(db.prepare('SELECT escalation_level FROM collab_alerts WHERE id = ?').get(id).escalation_level).toBe(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM collab_comments WHERE alert_id = ? AND is_system = 1').get(id).n).toBe(1);
  });

  test('DB 제약 문구는 응답에 나오지 않는다', async () => {
    for (const url of ['/api/streaming/subscribe/webhook', '/api/adv-export/schedules']) {
      const r = await post(url, { name: 'x' });
      expect(r.status).toBe(400);
      expect(JSON.stringify(r.body)).not.toMatch(/constraint|NOT NULL|SQLITE|stream_subscriptions|export_schedules/i);
    }
  });
});

describe('발송사 설정이 없을 때', () => {
  test('무엇을 설정해야 하는지 알려 주는 503 으로 답한다', async () => {
    const KEYS = ['SMTP_HOST', 'SMTP_FROM_EMAIL', 'NAVER_ACCESS_KEY', 'NAVER_SECRET_KEY', 'NAVER_SERVICE_ID', 'NAVER_SENDER_PHONE'];
    const saved = Object.fromEntries(KEYS.map(k => [k, process.env[k]]));
    KEYS.forEach(k => delete process.env[k]);
    try {
      const email = jest.requireActual('../src/services/emailService');
      const sms = jest.requireActual('../src/services/smsService');
      await expect(email.sendEmail({ system: true, to: 'a@test.com', subject: 's', text: 't' }))
        .rejects.toMatchObject({ code: 'NOT_CONFIGURED', status: 503, message: 'SMTP 설정이 없습니다: SMTP_HOST, SMTP_FROM_EMAIL' });
      await expect(sms.sendSms({ to: '01012345678', content: 'x' }))
        .rejects.toMatchObject({ code: 'NOT_CONFIGURED', message: expect.stringContaining('NAVER_ACCESS_KEY') });
    } finally {
      for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
    }
  });
});

test('발송 API: 발송사 설정이 없으면 503 과 빠진 항목', async () => {
  const email = require('../src/services/emailService');
  const { NotConfiguredError } = require('../src/services/configError');
  email.sendEmail.mockRejectedValueOnce(new NotConfiguredError('SMTP', ['SMTP_HOST', 'SMTP_FROM_EMAIL']));
  const r = await request(app).post('/api/email/send').set(AUTH).send({ to: 'cfg@test.com', subject: 's', text: 't' });
  expect(r.status).toBe(503);
  expect(r.body).toMatchObject({ success: false, code: 'NOT_CONFIGURED', message: 'SMTP 설정이 없습니다: SMTP_HOST, SMTP_FROM_EMAIL' });
});
