// tests/features.test.js
// 부가 기능이 "응답한다"가 아니라 결과가 맞는지 확인한다: 콘텐츠 캘린더, 스트리밍, 위젯, 예측, 감성 분석.
const request = require('supertest');
const app = require('../src/index');
const db = require('../src/db/database');

const AUTH = { Authorization: `Bearer ${process.env.MASTER_API_KEY}` };
const post = (url, body) => request(app).post(url).set(AUTH).send(body);
const patch = (url, body) => request(app).patch(url).set(AUTH).send(body);
const get = (url) => request(app).get(url).set(AUTH);
const del = (url) => request(app).delete(url).set(AUTH);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

describe('콘텐츠 캘린더', () => {
  const entry = async (title, scheduledAt, extra = {}) => {
    const r = await post('/api/calendar', { title, scheduledAt, ...extra });
    expect(r.status).toBe(201);
    return r.body.data;
  };
  const titles = (r) => r.body.data.map(e => e.title);
  const conflicts = async () => { await sleep(60); return (await get('/api/calendar/conflicts')).body.data; };

  test('월별 조회에 그 달의 마지막 날 일정이 들어간다', async () => {
    await entry('1월 말일', '2031-01-31T09:00:00.000Z');
    await entry('1월 첫날', '2031-01-01T00:00:00.000Z');
    await entry('2월 첫날', '2031-02-01T00:00:00.000Z');
    expect(titles(await get('/api/calendar?year=2031&month=1'))).toEqual(['1월 첫날', '1월 말일']);
    expect(titles(await get('/api/calendar?year=2031&month=2'))).toEqual(['2월 첫날']);
  });

  test('기간 조회(from~to)는 to 날짜의 일정까지 포함한다', async () => {
    await entry('기간 안', '2031-03-10T15:00:00.000Z');
    await entry('기간 끝날', '2031-03-12T23:00:00.000Z');
    await entry('기간 밖', '2031-03-13T00:30:00.000Z');
    expect(titles(await get('/api/calendar?from=2031-03-10&to=2031-03-12'))).toEqual(['기간 안', '기간 끝날']);
  });

  test('날짜가 아닌 값·없는 제목은 400', async () => {
    for (const body of [{ title: 'x', scheduledAt: '내일' }, { title: 'x', scheduledAt: '2031-13-40' }, { title: 'x' }, { scheduledAt: '2031-01-01T00:00:00Z' }]) {
      expect((await post('/api/calendar', body)).status).toBe(400);
    }
    const e = await entry('수정 대상', '2031-04-01T00:00:00.000Z');
    expect((await patch(`/api/calendar/${e.entry_id}`, { scheduledAt: '아무 때나' })).status).toBe(400);
  });

  test('같은 채널의 일정이 2시간 안에 있으면 충돌로 잡고, 2시간 밖이나 다른 채널은 잡지 않는다', async () => {
    const a = await entry('충돌 A', '2031-05-01T09:00:00.000Z', { channel: 'EMAIL' });
    const b = await entry('충돌 B', '2031-05-01T10:30:00.000Z', { channel: 'EMAIL' });
    await entry('다른 채널', '2031-05-01T09:30:00.000Z', { channel: 'SMS' });
    await entry('2시간 밖', '2031-05-01T12:30:00.000Z', { channel: 'EMAIL' });
    const mine = (await conflicts()).filter(c => [c.entry_id_a, c.entry_id_b].includes(a.entry_id));
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ entry_id_a: b.entry_id, entry_id_b: a.entry_id, conflict_type: 'time_overlap' });
  });

  test('일정을 옮기면 충돌이 다시 계산된다', async () => {
    const a = await entry('옮김 A', '2031-06-01T09:00:00.000Z');
    const b = await entry('옮김 B', '2031-06-01T09:30:00.000Z');
    const involving = async () => (await conflicts()).filter(c => [c.entry_id_a, c.entry_id_b].includes(b.entry_id));
    expect(await involving()).toHaveLength(1);
    // 멀리 옮기면 충돌이 사라진다
    await patch(`/api/calendar/${b.entry_id}`, { scheduledAt: '2031-06-02T09:30:00.000Z' });
    expect(await involving()).toHaveLength(0);
    // 다시 가까이 옮기면 생긴다
    await patch(`/api/calendar/${b.entry_id}`, { scheduledAt: '2031-06-01T10:00:00.000Z' });
    expect(await involving()).toHaveLength(1);
    // 취소한 일정과는 충돌하지 않는다
    await patch(`/api/calendar/${a.entry_id}`, { status: 'cancelled' });
    expect(await involving()).toHaveLength(0);
  });

  test('충돌 목록의 resolved=false 는 해결되지 않은 것만 돌려준다', async () => {
    const a = await entry('해결 A', '2031-07-01T09:00:00.000Z');
    await entry('해결 B', '2031-07-01T09:10:00.000Z');
    const c = (await conflicts()).find(x => x.entry_id_b === a.entry_id);
    expect(c).toBeTruthy();
    expect((await post(`/api/calendar/conflicts/${c.id}/resolve`, {})).status).toBe(200);
    const ids = (r) => r.body.data.map(x => x.id);
    expect(ids(await get('/api/calendar/conflicts?resolved=false'))).not.toContain(c.id);
    expect(ids(await get('/api/calendar/conflicts'))).not.toContain(c.id);
    expect(ids(await get('/api/calendar/conflicts?resolved=true'))).toContain(c.id);
  });

  test('매월 반복: 31일 일정은 짧은 달에서 말일로 맞추고 다음 달로 넘어가지 않는다', async () => {
    const base = await entry('월말 정산 안내', '2031-01-31T09:00:00.000Z');
    const r = await post(`/api/calendar/${base.entry_id}/recurrence`, { rule: 'monthly', maxOccurrences: 4 });
    expect(r.body.data.generated).toBe(4);
    const dates = r.body.data.instances.map(id => db.prepare('SELECT scheduled_at FROM cal_entries WHERE entry_id=?').get(id).scheduled_at.slice(0, 10));
    expect(dates).toEqual(['2031-02-28', '2031-03-31', '2031-04-30', '2031-05-31']);
  });

  test('매주 반복은 7일 간격이고 종료일을 넘기지 않는다. 모르는 규칙·없는 항목은 400/404', async () => {
    const base = await entry('주간 소식', '2031-08-04T01:00:00.000Z');
    const r = await post(`/api/calendar/${base.entry_id}/recurrence`, { rule: 'weekly', endDate: '2031-08-20', maxOccurrences: 10 });
    const dates = r.body.data.instances.map(id => db.prepare('SELECT scheduled_at FROM cal_entries WHERE entry_id=?').get(id).scheduled_at.slice(0, 10));
    expect(dates).toEqual(['2031-08-11', '2031-08-18']);
    expect((await post(`/api/calendar/${base.entry_id}/recurrence`, { rule: 'yearly' })).status).toBe(400);
    expect((await post('/api/calendar/cal_none/recurrence', { rule: 'weekly' })).status).toBe(404);
  });

  test('일정을 지우면 그 일정의 충돌 기록도 사라진다', async () => {
    const a = await entry('삭제 A', '2031-09-01T09:00:00.000Z');
    await entry('삭제 B', '2031-09-01T09:10:00.000Z');
    await sleep(60);
    expect(db.prepare('SELECT COUNT(*) AS c FROM cal_conflicts WHERE entry_id_a=? OR entry_id_b=?').get(a.entry_id, a.entry_id).c).toBe(1);
    await del(`/api/calendar/${a.entry_id}`);
    expect(db.prepare('SELECT COUNT(*) AS c FROM cal_conflicts WHERE entry_id_a=? OR entry_id_b=?').get(a.entry_id, a.entry_id).c).toBe(0);
  });
});

describe('이벤트 스트리밍', () => {
  const http = require('http');
  const streaming = require('../src/streaming/streamingService');
  let server, hookUrl, received;
  let failNext = false;

  beforeAll(async () => {
    received = [];
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', c => { body += c; });
      req.on('end', () => {
        if (failNext) { failNext = false; res.statusCode = 500; return res.end('no'); }
        received.push({ path: req.url, body: JSON.parse(body || '{}') });
        res.end('ok');
      });
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    hookUrl = `http://127.0.0.1:${server.address().port}`;
    process.env.WEBHOOK_ALLOWED_HOSTS = '127.0.0.1';
  });
  afterAll(async () => { delete process.env.WEBHOOK_ALLOWED_HOSTS; await new Promise(r => server.close(r)); });
  const waitFor = async (fn, ms = 2000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(20); } return false; };
  const publish = (topic, payload) => post('/api/streaming/publish', { topic, payload });

  test('발행한 순서대로 번호가 붙고, fromSeq 뒤의 이벤트만 조회된다', async () => {
    for (const n of [1, 2, 3]) expect((await publish('order.created', { n })).body.data.sequence).toBe(n);
    const all = (await get('/api/streaming/events/order.created')).body.data;
    expect(all.map(e => [e.sequence, e.payload.n])).toEqual([[1, 1], [2, 2], [3, 3]]);
    const after = (await get('/api/streaming/events/order.created?fromSeq=2&limit=5')).body.data;
    expect(after.map(e => e.sequence)).toEqual([3]);
  });

  test('웹훅 구독자에게 이벤트가 실제로 전달된다 (조건에 맞는 것만)', async () => {
    const sub = await post('/api/streaming/subscribe/webhook', { topic: 'pay.done', name: '정산', endpointUrl: `${hookUrl}/pay`, filterExpr: { status: 'paid' } });
    expect(sub.status).toBe(201);
    await publish('pay.done', { status: 'pending', id: 1 });
    await publish('pay.done', { status: 'paid', id: 2 });
    await publish('other.topic', { status: 'paid', id: 3 });
    expect(await waitFor(() => received.some(r => r.path === '/pay'))).toBe(true);
    await sleep(100);
    const got = received.filter(r => r.path === '/pay');
    expect(got).toHaveLength(1);
    expect(got[0].body).toMatchObject({ topic: 'pay.done', sequence: 2, payload: { status: 'paid', id: 2 } });
  });

  test('전달에 실패하면 실패 목록(DLQ)에 남는다', async () => {
    await post('/api/streaming/subscribe/webhook', { topic: 'dlq.case', name: '실패', endpointUrl: `${hookUrl}/dlq` });
    failNext = true;
    const ev = (await publish('dlq.case', { x: 1 })).body.data;
    let rows = [];
    expect(await waitFor(() => { rows = db.prepare('SELECT * FROM stream_dlq WHERE event_id=?').all(ev.eventId); return rows.length > 0; })).toBe(true);
    expect(rows[0]).toMatchObject({ topic: 'dlq.case' });
    expect(rows[0].error).toContain('500');
    const list = (await get('/api/streaming/dlq')).body.data;
    expect(list.map(r => r.event_id)).toContain(ev.eventId);
  });

  test('내부망 주소는 웹훅 구독으로 등록할 수 없다', async () => {
    delete process.env.WEBHOOK_ALLOWED_HOSTS;
    try {
      for (const endpointUrl of ['http://127.0.0.1:6379/', 'http://169.254.169.254/latest/meta-data/', 'file:///etc/passwd', 'not-a-url']) {
        expect((await post('/api/streaming/subscribe/webhook', { topic: 't', name: 'n', endpointUrl })).status).toBe(400);
      }
      expect((await post('/api/streaming/subscribe/webhook', { topic: 't', name: 'n' })).status).toBe(400);
    } finally { process.env.WEBHOOK_ALLOWED_HOSTS = '127.0.0.1'; }
  });

  test('다른 테넌트의 실패 목록과 이벤트는 보이지 않는다', async () => {
    const t = (await post('/api/tenants', { name: 'stream-other' })).body.data.id;
    const T = { ...AUTH, 'X-Tenant-ID': t };
    await request(app).post('/api/streaming/publish').set(T).send({ topic: 'dlq.case', payload: { secret: 'other-tenant' } });
    await sleep(100);
    expect((await request(app).get('/api/streaming/dlq').set(T)).body.data).toEqual([]);
    expect((await request(app).get('/api/streaming/events/dlq.case').set(T)).body.data.map(e => e.payload)).toEqual([{ secret: 'other-tenant' }]);
    // 다른 테넌트의 발행은 default 테넌트의 구독자에게 가지 않는다
    expect(received.filter(r => r.path === '/dlq' && r.body.payload && r.body.payload.secret)).toEqual([]);
  });

  test('재생은 저장된 이벤트를 구독자에게 다시 보낼 뿐, 이벤트를 새로 쌓지 않는다', async () => {
    await post('/api/streaming/subscribe/webhook', { topic: 'replay.case', name: '재생', endpointUrl: `${hookUrl}/replay` });
    for (const n of [1, 2, 3]) await publish('replay.case', { n });
    await waitFor(() => received.filter(r => r.path === '/replay').length === 3);
    const before = received.filter(r => r.path === '/replay').length;
    const r = await post('/api/streaming/replay', { topic: 'replay.case', fromSeq: 1 });
    expect(r.body.data).toMatchObject({ replayed: 2 });
    await waitFor(() => received.filter(x => x.path === '/replay').length === before + 2);
    const again = received.filter(x => x.path === '/replay').slice(before);
    expect(again.map(x => [x.body.sequence, x.body.payload.n, x.body.replay])).toEqual([[2, 2, true], [3, 3, true]]);
    expect((await get('/api/streaming/events/replay.case')).body.data).toHaveLength(3);
  });

  test('응답하지 않는 수신 서버에는 시간 제한이 걸린다', async () => {
    const hang = http.createServer(() => { /* 응답하지 않는다 */ });
    await new Promise(r => hang.listen(0, '127.0.0.1', r));
    process.env.WEBHOOK_TIMEOUT_MS = '300';
    try {
      const { safeFetch } = require('../src/utils/safeFetch');
      const started = Date.now();
      await expect(safeFetch(`http://127.0.0.1:${hang.address().port}/slow`, { method: 'POST', body: '{}' })).rejects.toThrow();
      expect(Date.now() - started).toBeLessThan(3000);
    } finally {
      delete process.env.WEBHOOK_TIMEOUT_MS;
      hang.closeAllConnections();
      await new Promise(r => hang.close(r));
    }
  }, 15000);

  test('토픽 목록의 이벤트 수·구독 수가 실제 개수와 같다', async () => {
    await post('/api/streaming/topics', { name: 'count.case', retentionH: 1 });
    await post('/api/streaming/subscribe/webhook', { topic: 'count.case', name: 'a', endpointUrl: `${hookUrl}/c1` });
    await post('/api/streaming/subscribe/webhook', { topic: 'count.case', name: 'b', endpointUrl: `${hookUrl}/c2` });
    for (const n of [1, 2, 3]) await publish('count.case', { n });
    const topic = (await get('/api/streaming/topics')).body.data.find(t => t.name === 'count.case');
    expect(topic).toMatchObject({ event_count: 3, subscription_count: 2 });
  });

  test('보존 시간이 지난 이벤트만 정리된다', async () => {
    const ev = await streaming.publish('purge.case', { old: true });
    const keep = await streaming.publish('purge.case', { old: false });
    // 같은 날 1분 전에 만료된 이벤트
    db.prepare('UPDATE stream_events SET expires_at=? WHERE event_id=?').run(new Date(Date.now() - 60000).toISOString(), ev.eventId);
    expect(streaming.purgeExpired()).toBeGreaterThanOrEqual(1);
    const left = db.prepare("SELECT event_id FROM stream_events WHERE topic='purge.case'").all().map(r => r.event_id);
    expect(left).toEqual([keep.eventId]);
  });
});

describe('대시보드 위젯', () => {
  let tenant, key;
  const mine = () => ({ Authorization: `Bearer ${key}` });
  const insertLog = db.prepare("INSERT INTO send_logs (tenant_id, type, provider, recipient, content, status, created_at) VALUES (?,?,?,?,?,?,datetime('now'))");
  const widget = async (headers, body) => request(app).post('/api/widgets/widgets').set(headers).send({ name: 'w', widgetType: 'kpi_card', ...body });
  const data = async (headers, id) => (await request(app).get(`/api/widgets/widgets/${id}/data`).set(headers)).body.data.data;

  beforeAll(async () => {
    tenant = (await post('/api/tenants', { name: 'widget-tenant' })).body.data.id;
    key = (await request(app).post('/api/keys').set({ ...AUTH, 'X-Tenant-ID': tenant }).send({ name: 'wk', scopes: ['all'] })).body.data.key;
    for (let i = 0; i < 3; i++) insertLog.run(tenant, 'SMS', 'sens', `w${i}`, 'c', 'success');
    insertLog.run(tenant, 'EMAIL', 'smtp', 'w@test.com', 'c', 'failed');
    insertLog.run('default', 'EMAIL', 'smtp', 'default-only@test.com', 'c', 'success');
  });

  test('내장 지표가 그 테넌트의 실제 값과 같다', async () => {
    const mk = async (dataSource, params) => (await widget(mine(), { dataSource, params })).body.data.widget_id;
    expect(await data(mine(), await mk('sends_today'))).toBe(4);
    expect(await data(mine(), await mk('success_rate'))).toBe(75);
    expect(await data(mine(), await mk('channel_breakdown'))).toEqual(expect.arrayContaining([{ label: 'SMS', value: 3 }, { label: 'EMAIL', value: 1 }]));
    const trend = await data(mine(), await mk('daily_trend', { days: 7 }));
    expect(trend.reduce((s, d) => s + d.value, 0)).toBe(4);
  });

  test('없는 데이터 소스로는 위젯을 만들 수 없다', async () => {
    expect((await widget(mine(), { dataSource: 'no_such_source' })).status).toBe(400);
    expect((await widget(mine(), {})).status).toBe(400);
  });

  test('테넌트 키로는 임의 SQL 위젯을 만들 수 없다', async () => {
    const r = await widget(mine(), { dataSource: 'SELECT recipient FROM send_logs WHERE ? IS NOT NULL' });
    expect(r.status).toBe(403);
  });

  test('테넌트에 이미 들어 있는 임의 SQL 위젯은 실행되지 않는다 (다른 테넌트의 데이터가 나오지 않는다)', async () => {
    db.prepare("INSERT INTO dashboard_widgets(tenant_id,dashboard_id,widget_id,name,widget_type,data_source,params) VALUES(?,?,?,?,?,?,?)")
      .run(tenant, 'main', 'wgt_legacy_sql', 'legacy', 'table', 'SELECT recipient FROM send_logs WHERE ? IS NOT NULL', '{}');
    const one = await request(app).get('/api/widgets/widgets/wgt_legacy_sql/data').set(mine());
    const all = await request(app).get('/api/widgets/dashboard').set(mine());
    expect(JSON.stringify(one.body) + JSON.stringify(all.body)).not.toContain('default-only@test.com');
    expect(one.body.data.data).toBeNull();
  });

  test('운영자(default 테넌트)의 SQL 위젯은 읽기 전용으로 실행된다', async () => {
    const ok = await widget(AUTH, { widgetType: 'table', dataSource: "SELECT COUNT(*) AS n FROM send_logs WHERE tenant_id = ?" });
    expect(ok.status).toBe(201);
    expect((await data(AUTH, ok.body.data.widget_id))[0].n).toBeGreaterThanOrEqual(1);

    // SELECT 로 시작하지만 데이터를 바꾸는 문장은 실행되지 않는다
    const before = db.prepare('SELECT COUNT(*) AS c FROM send_logs').get().c;
    db.prepare("INSERT INTO dashboard_widgets(tenant_id,dashboard_id,widget_id,name,widget_type,data_source,params) VALUES('default','main','wgt_evil','evil','table',?,'{}')")
      .run("select 1 from (select ? as x); delete from send_logs");
    await request(app).get('/api/widgets/widgets/wgt_evil/data').set(AUTH);
    db.prepare("UPDATE dashboard_widgets SET data_source=? WHERE widget_id='wgt_evil'").run("SELECT 1 WHERE ? IS NOT NULL; DROP TABLE send_logs");
    await request(app).get('/api/widgets/widgets/wgt_evil/data').set(AUTH);
    expect(db.prepare('SELECT COUNT(*) AS c FROM send_logs').get().c).toBe(before);
    db.prepare("DELETE FROM dashboard_widgets WHERE widget_id='wgt_evil'").run();
  });
});

describe('커스텀 지표', () => {
  let tenant, key;
  const mine = () => ({ Authorization: `Bearer ${key}` });
  const insertLog = db.prepare("INSERT INTO send_logs (tenant_id, type, provider, recipient, content, status, created_at) VALUES (?,?,?,?,?,?,datetime('now'))");

  beforeAll(async () => {
    tenant = (await post('/api/tenants', { name: 'metric-tenant' })).body.data.id;
    key = (await request(app).post('/api/keys').set({ ...AUTH, 'X-Tenant-ID': tenant }).send({ name: 'mk', scopes: ['all'] })).body.data.key;
    for (let i = 0; i < 4; i++) insertLog.run(tenant, 'SMS', 'sens', `m${i}`, 'c', i < 3 ? 'success' : 'failed');
  });

  test('내장 지표가 그 테넌트의 실제 값을 계산한다', async () => {
    const mk = async (metricType) => (await request(app).post('/api/custom-metrics').set(mine()).send({ name: metricType, metricType })).body.data.id;
    const value = async (id) => (await request(app).get(`/api/custom-metrics/${id}/value`).set(mine())).body.data.value;
    expect(await value(await mk('total_sent_today'))).toBe(4);
    expect(await value(await mk('success_rate_today'))).toBe(75);
  });

  test('테넌트 키로는 SQL 을 넣은 지표를 만들거나, 기존 지표에 SQL 을 넣을 수 없다', async () => {
    const created = await request(app).post('/api/custom-metrics').set(mine()).send({ name: 'steal', querySql: 'SELECT recipient FROM send_logs LIMIT 1' });
    expect(created.status).toBe(403);
    const plain = (await request(app).post('/api/custom-metrics').set(mine()).send({ name: 'plain', metricType: 'total_sent_today' })).body.data.id;
    const patched = await request(app).patch(`/api/custom-metrics/${plain}`).set(mine()).send({ querySql: 'SELECT key_hash FROM api_keys LIMIT 1' });
    expect(patched.status).toBe(403);
    expect(db.prepare('SELECT query_sql FROM custom_metrics WHERE id=?').get(plain).query_sql).toBeNull();
  });

  test('테넌트에 이미 들어 있는 SQL 지표는 실행되지 않는다 (다른 테넌트의 값을 읽지 못한다)', async () => {
    insertLog.run('default', 'EMAIL', 'smtp', 'metric-secret@test.com', 'c', 'success');
    const id = db.prepare("INSERT INTO custom_metrics(tenant_id,name,metric_type,query_sql,params) VALUES(?,?,?,?,'{}')")
      .run(tenant, 'legacy-sql', 'count', "SELECT recipient FROM send_logs WHERE recipient LIKE 'metric-secret%'").lastInsertRowid;
    const one = await request(app).get(`/api/custom-metrics/${id}/value`).set(mine());
    const all = await request(app).get('/api/custom-metrics/evaluate').set(mine());
    expect(JSON.stringify(one.body) + JSON.stringify(all.body)).not.toContain('metric-secret@test.com');
    expect(one.body.data.value).toBeNull();
  });

  test('운영자의 SQL 지표는 읽기 전용으로 실행된다 (데이터를 바꾸는 문장은 동작하지 않는다)', async () => {
    const ok = await post('/api/custom-metrics', { name: 'op-count', querySql: "SELECT COUNT(*) FROM send_logs WHERE tenant_id='{tenantId}'" });
    expect(ok.status).toBe(201);
    expect((await get(`/api/custom-metrics/${ok.body.data.id}/value`)).body.data.value).toBeGreaterThanOrEqual(1);

    const before = db.prepare('SELECT COUNT(*) AS c FROM send_logs').get().c;
    const evil = await post('/api/custom-metrics', { name: 'op-evil', querySql: 'DELETE FROM send_logs RETURNING id' });
    if (evil.status === 201) await get(`/api/custom-metrics/${evil.body.data.id}/value`);
    expect(db.prepare('SELECT COUNT(*) AS c FROM send_logs').get().c).toBe(before);
  });
});

describe('참여 예측', () => {
  const bus = require('../src/eventbus/eventBus');
  const insertLog = db.prepare("INSERT INTO send_logs (tenant_id, type, provider, recipient, content, status, created_at) VALUES ('default','EMAIL','smtp',?,?,?,datetime('now', ?))");
  const sends = (recipient, n, status = 'success', ago = '-1 days') => { for (let i = 0; i < n; i++) insertLog.run(recipient, 'c', status, ago); };
  const engage = async (recipient, opens, clicks) => {
    for (let i = 0; i < opens; i++) bus.publish('email.open', { tenantId: 'default', recipient, channel: 'EMAIL' });
    for (let i = 0; i < clicks; i++) bus.publish('email.click', { tenantId: 'default', recipient, channel: 'EMAIL' });
    await sleep(150);
  };
  const predict = async (recipient) => (await get(`/api/prediction/recipient?recipient=${encodeURIComponent(recipient)}`)).body.data;

  test('열람·클릭 이력이 예측에 반영된다: 자주 여는 사람은 champion', async () => {
    sends('fan@test.com', 10);
    await engage('fan@test.com', 6, 2);
    const p = await predict('fan@test.com');
    expect(p.features).toMatchObject({ sent90: 10, opens: 6, clicks: 2, openRate: 0.6, clickRate: 0.2, daysSinceOpen: 0 });
    expect(p.openProb).toBeCloseTo(0.6 * 0.7 + 0.3, 2);
    expect(p.clickProb).toBeCloseTo(0.2 * 0.6 + 0.2, 2);
    expect(p.segmentLabel).toBe('champion');
    expect(p.churnRisk).toBe(0);
  });

  test('많이 받았지만 한 번도 열지 않은 사람은 이탈 위험이 가장 높다', async () => {
    sends('silent@test.com', 25);
    const p = await predict('silent@test.com');
    expect(p.features).toMatchObject({ sent90: 25, opens: 0 });
    expect(p).toMatchObject({ openProb: 0, churnRisk: 1, segmentLabel: 'at_risk' });
  });

  test('실패한 발송은 받은 것으로 세지 않는다', async () => {
    sends('bounced@test.com', 4);
    sends('bounced@test.com', 30, 'failed');
    expect((await predict('bounced@test.com')).features.sent90).toBe(4);
  });

  test('다른 사람의 열람은 섞이지 않는다', async () => {
    sends('other@test.com', 5);
    expect((await predict('other@test.com')).features.opens).toBe(0);
  });

  test('이력이 없으면 new, 수신거부했으면 lost', async () => {
    expect(await predict('nobody@test.com')).toMatchObject({ segmentLabel: 'new', openProb: 0.25 });
    sends('left@test.com', 3);
    await post('/api/subscriptions/unsubscribe', { address: 'left@test.com', channel: 'EMAIL' });
    expect(await predict('left@test.com')).toMatchObject({ segmentLabel: 'lost', openProb: 0, churnRisk: 1 });
  });

  test('일괄 예측은 점수가 높은 순으로 돌려준다', async () => {
    const r = await post('/api/prediction/bulk', { recipients: ['silent@test.com', 'fan@test.com', 'nobody@test.com'] });
    expect(r.body.data.map(p => p.recipient)).toEqual(['fan@test.com', 'nobody@test.com', 'silent@test.com']);
    const risky = (await get('/api/prediction/churn-risk?threshold=0.9')).body.data.map(x => x.recipient);
    expect(risky).toContain('silent@test.com');
    expect(risky).not.toContain('fan@test.com');
  });
});

describe('문안 분석 (규칙 기반)', () => {
  const analyze = (text) => require('../src/sentiment/sentimentService').analyzeSentiment(text);
  const lang = (text) => require('../src/sentiment/sentimentService').detectLanguage(text).language;

  test('긍정·부정·중립을 구분한다', () => {
    expect(analyze('가입을 환영합니다. 감사의 마음으로 특별 할인 쿠폰을 드립니다').sentiment).toBe('positive');
    expect(analyze('결제 오류로 주문이 취소되었습니다. 불편을 드려 사과드립니다').sentiment).toBe('negative');
    expect(analyze('내일 오후 3시에 회의가 있습니다').sentiment).toBe('neutral');
  });

  test('한글 문안에 영문 약어가 있다고 대문자 과다로 보지 않는다', () => {
    const r = analyze('[KTX] 승차권 예매가 완료되었습니다. SMS 로 안내드립니다');
    expect(r.issues).not.toContain('과도한 대문자');
    expect(r.spamScore).toBe(0);
  });

  test('영문 문안 전체가 대문자면 대문자 과다로 본다', () => {
    expect(analyze('BUY NOW AND SAVE BIG ON EVERYTHING TODAY').issues).toContain('과도한 대문자');
  });

  test('같은 스팸 신호를 두 번 세지 않는다', () => {
    expect(analyze('수익 100% 달성 사례를 소개합니다').spamScore).toBe(0.2);
  });

  test('스팸 신호가 많으면 부적절로 판정한다', () => {
    const r = analyze('무조건 100% 보장!!! 지금 바로 클릭하세요!!! 한정 마감임박');
    expect(r.spamScore).toBeGreaterThanOrEqual(0.7);
    expect(r.isAppropriate).toBe(false);
    expect(r.issues).toContain('스팸 가능성');
  });

  test('언어를 구분한다', () => {
    expect([lang('안녕하세요. 주문하신 상품이 발송되었습니다'), lang('Your order has been shipped today'), lang('ご注文の商品を発送しました。ありがとうございます'), lang('12345 67890')])
      .toEqual(['ko', 'en', 'ja', 'unknown']);
  });
});

describe('수정 요청의 참/거짓 값', () => {
  // SQLite 는 true/false 를 받지 못한다. 수정 API 에 { isActive: false } 처럼 JSON 불리언을 보내면 500 이 났다.
  test('JSON 불리언으로 켜고 끌 수 있다 (500 이 아니라 0/1 로 저장)', async () => {
    const route = (await post('/api/gateway/routes', { name: 'bool-route', matchPath: '/api/bool-test', targetPath: '/api/bool-test' })).body.data;
    const r1 = await patch(`/api/gateway/routes/${route.route_id}`, { isActive: false });
    expect(r1.status).toBe(200);
    expect(db.prepare('SELECT is_active FROM gateway_routes WHERE route_id=?').get(route.route_id).is_active).toBe(0);
    const r2 = await patch(`/api/gateway/routes/${route.route_id}`, { isActive: true });
    expect(r2.status).toBe(200);
    expect(db.prepare('SELECT is_active FROM gateway_routes WHERE route_id=?').get(route.route_id).is_active).toBe(1);

    const metric = (await post('/api/custom-metrics', { name: 'bool-metric', metricType: 'total_sent_today' })).body.data;
    const m = await patch(`/api/custom-metrics/${metric.id}`, { isActive: false });
    expect(m.status).toBe(200);
    expect(db.prepare('SELECT is_active FROM custom_metrics WHERE id=?').get(metric.id).is_active).toBe(0);
  });

  test('직접 SQL 을 쓰는 코드에서도 불리언이 0/1 로 들어간다', () => {
    db.exec('CREATE TABLE IF NOT EXISTS _bool_probe (a INTEGER, b INTEGER, c TEXT)');
    db.prepare('INSERT INTO _bool_probe(a,b,c) VALUES(?,?,?)').run(true, false, 'x');
    db.prepare('INSERT INTO _bool_probe(a,b,c) VALUES(@a,@b,@c)').run({ a: false, b: true, c: 'y' });
    db.prepare('INSERT INTO _bool_probe(a,b,c) VALUES(?,?,?)').run([true, true, 'z']);
    expect(db.prepare('SELECT a,b,c FROM _bool_probe ORDER BY c').all()).toEqual([{ a: 1, b: 0, c: 'x' }, { a: 0, b: 1, c: 'y' }, { a: 1, b: 1, c: 'z' }]);
    expect(db.prepare('SELECT c FROM _bool_probe WHERE a=?').all(true).map(r => r.c)).toEqual(['x', 'z']);
    db.exec('DROP TABLE _bool_probe');
  });
});
