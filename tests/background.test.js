// tests/background.test.js
// 시간이 되면 스스로 실행되어야 하는 기능들. 타이머 대신 runJob() 을 직접 불러 결과를 확인한다.
jest.mock('axios');
jest.mock('nodemailer');
const axios = require('axios');
const nodemailer = require('nodemailer');
const sendMail = jest.fn();
nodemailer.createTransport.mockReturnValue({ sendMail });

Object.assign(process.env, {
  NAVER_ACCESS_KEY: 'ak', NAVER_SECRET_KEY: 'sk', NAVER_SERVICE_ID: 'svc', NAVER_SENDER_PHONE: '01000000000',
  SMTP_HOST: 'smtp.test', SMTP_USER: 'u', SMTP_PASS: 'p', SMTP_FROM_NAME: 'T', SMTP_FROM_EMAIL: 'no-reply@test.com',
});

const request = require('supertest');
const app = require('../src/index');
const db = require('../src/db/database');
const { runJob, JOBS } = require('../src/background/backgroundJobs');
const { nextCron, parseCron } = require('../src/advschedule/cron');

const AUTH = { Authorization: `Bearer ${process.env.MASTER_API_KEY}` };
const post = (url, body) => request(app).post(url).set(AUTH).send(body);
const get = (url) => request(app).get(url).set(AUTH);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const logs = (recipient) => db.prepare('SELECT type, status FROM send_logs WHERE recipient = ? ORDER BY id').all(recipient);

beforeEach(() => {
  axios.post.mockReset().mockResolvedValue({ data: { requestId: 'r', statusCode: '202', statusName: 'success' } });
  sendMail.mockReset().mockResolvedValue({ messageId: '<m@test>' });
});

describe('cron 식', () => {
  const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi, 30);
  const fmt = (d) => d && `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  const from = at(2026, 12, 27, 10, 7);   // 일요일

  test.each([
    ['* * * * *', '2026-12-27 10:08'],
    ['*/5 * * * *', '2026-12-27 10:10'],
    ['15,45 * * * *', '2026-12-27 10:15'],
    ['0 9 * * *', '2026-12-28 9:00'],
    ['30 8 * * 1-5', '2026-12-28 8:30'],        // 평일
    ['0 9 * * 7', '2027-1-3 9:00'],             // 7 도 일요일
    ['0 9 1 * *', '2027-1-1 9:00'],             // 매월 1일
    ['0 0 29 2 *', '2028-2-29 0:00'],           // 윤년
    ['0 9 15 * 1', '2026-12-28 9:00'],          // 일·요일을 둘 다 주면 둘 중 하나
    ['10-40/10 14 * * *', '2026-12-27 14:10'],
  ])('%s → %s', (expr, expected) => expect(fmt(nextCron(expr, from))).toBe(expected));

  test.each(['61 * * * *', '* * *', 'a b c d e', '*/0 * * * *', '5-1 * * * *', '* 24 * * *', ''])('잘못된 식 %j 은 거절', (expr) => {
    expect(parseCron(expr)).toBeNull();
    expect(nextCron(expr, from)).toBeNull();
  });

  test('있을 수 없는 날짜(2월 31일)는 null', () => expect(nextCron('0 9 31 2 *', from)).toBeNull());

  describe('시간대', () => {
    const utc = (iso) => new Date(iso);
    test.each([
      ['0 9 * * *', 'Asia/Seoul', '2026-12-27T01:07:30Z', '2026-12-28T00:00:00.000Z'],        // 서울 오전 9시 = UTC 0시
      ['0 9 * * *', 'America/New_York', '2026-12-27T01:07:30Z', '2026-12-27T14:00:00.000Z'],  // 겨울: UTC-5
      ['0 9 * * *', 'America/New_York', '2027-07-01T00:00:00Z', '2027-07-01T13:00:00.000Z'],  // 여름: UTC-4
      ['30 8 * * 1-5', 'Asia/Seoul', '2026-12-27T01:07:30Z', '2026-12-27T23:30:00.000Z'],     // 서울 월요일 8:30
      ['0 0 1 * *', 'Asia/Seoul', '2026-12-31T14:00:00Z', '2026-12-31T15:00:00.000Z'],        // 서울의 1월 1일 0시는 UTC 로 전날
      ['30 2 * * *', 'America/New_York', '2027-03-13T12:00:00Z', '2027-03-15T06:30:00.000Z'], // 서머타임 전환일의 없는 시각(2:30)은 건너뛴다
    ])('%s (%s)', (expr, tz, from, expected) => {
      expect(nextCron(expr, utc(from), tz).toISOString()).toBe(expected);
    });
    test('모르는 시간대는 null', () => expect(nextCron('0 9 * * *', new Date(), 'Mars/Olympus')).toBeNull());
  });
});

describe('고급 예약', () => {
  test('잘못된 cron 식은 등록 단계에서 거절한다', async () => {
    const r = await post('/api/adv-schedule', { name: 'x', scheduleType: 'cron', cronExpr: '*/0 * * * *', channel: 'EMAIL', recipients: ['a@test.com'], content: 'c' });
    expect(r.status).toBe(400);
  });

  test('예약의 timezone 으로 해석하고, 식·시간대를 바꾸면 다음 실행 시각을 다시 계산한다', async () => {
    const mk = (timezone) => post('/api/adv-schedule', { name: 'tz', scheduleType: 'cron', cronExpr: '0 9 * * *', timezone, channel: 'EMAIL', recipients: ['tz@test.com'], content: 'c' });
    const hourUtc = (iso) => new Date(iso).getUTCHours();
    const seoul = (await mk('Asia/Seoul')).body.data;
    expect(hourUtc(seoul.next_run_at)).toBe(0);                                   // 서울 9시
    expect(hourUtc((await mk('UTC')).body.data.next_run_at)).toBe(9);
    expect((await mk('Mars/Olympus')).status).toBe(400);

    const patch = (body) => request(app).patch(`/api/adv-schedule/${seoul.id}`).set(AUTH).send(body);
    expect(hourUtc((await patch({ timezone: 'UTC' })).body.data.next_run_at)).toBe(9);
    expect(hourUtc((await patch({ cronExpr: '0 18 * * *' })).body.data.next_run_at)).toBe(18);
    expect((await patch({ cronExpr: 'every day' })).status).toBe(400);            // 틀린 식은 저장하지 않는다
    expect((await get(`/api/adv-schedule/${seoul.id}`)).body.data.cron_expr).toBe('0 18 * * *');
  });

  test('일시정지했다 재개해도 멈춰 있던 동안의 실행을 몰아서 하지 않는다', async () => {
    const id = (await post('/api/adv-schedule', { name: 'pause', scheduleType: 'cron', cronExpr: '*/5 * * * *', channel: 'EMAIL', recipients: ['pause@test.com'], content: 'c' })).body.data.id;
    await post(`/api/adv-schedule/${id}/pause`, {});
    db.prepare("UPDATE adv_schedules SET next_run_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(id);
    await runJob('advSchedules');
    expect(sendMail).not.toHaveBeenCalled();                                      // 멈춘 동안에는 실행하지 않는다
    await post(`/api/adv-schedule/${id}/resume`, {});
    await runJob('advSchedules');
    expect(sendMail).not.toHaveBeenCalled();                                      // 재개 직후에 지난 것을 보내지 않는다
    expect(new Date((await get(`/api/adv-schedule/${id}`)).body.data.next_run_at).getTime()).toBeGreaterThan(Date.now());
  });

  test('시각이 된 예약을 스스로 실행하고, 변수를 채워 보내며, 다음 실행 시각을 잡는다', async () => {
    const r = await post('/api/adv-schedule', {
      name: '5분마다 상태 알림', scheduleType: 'cron', cronExpr: '*/5 * * * *', channel: 'EMAIL',
      recipients: ['adv-a@test.com', 'adv-b@test.com'], subject: '{{service}} 상태', content: '<p>{{service}} 정상</p>', variables: { service: '결제' },
    });
    expect(r.status).toBe(201);
    const id = r.body.data.id;
    expect(new Date(r.body.data.next_run_at).getTime()).toBeGreaterThan(Date.now());

    // 아직 시각이 안 됐으면 아무것도 보내지 않는다
    await runJob('advSchedules');
    expect(sendMail).not.toHaveBeenCalled();

    db.prepare("UPDATE adv_schedules SET next_run_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(id);
    expect(await runJob('advSchedules')).toMatchObject({ processed: 1 });
    expect(sendMail.mock.calls.map(c => c[0].to).sort()).toEqual(['adv-a@test.com', 'adv-b@test.com']);
    expect(sendMail.mock.calls[0][0]).toMatchObject({ subject: '결제 상태', html: '<p>결제 정상</p>' });
    expect(logs('adv-a@test.com')).toEqual([{ type: 'EMAIL', status: 'success' }]);

    const after = (await get(`/api/adv-schedule/${id}`)).body.data;
    expect(after.status).toBe('active');
    expect(after.run_count).toBe(1);
    expect(new Date(after.next_run_at).getTime()).toBeGreaterThan(Date.now());

    // 같은 주기에 다시 돌려도 중복 발송하지 않는다
    await runJob('advSchedules');
    expect(sendMail).toHaveBeenCalledTimes(2);
  });

  test('한 번짜리 예약은 실행 후 완료되고, 전부 실패하면 실행 기록에 이유가 남는다', async () => {
    const r = await post('/api/adv-schedule', { name: '한 번', scheduleType: 'once', runAt: '2020-01-01T00:00:00.000Z', channel: 'SMS', recipients: ['01030001000'], content: '점검 안내' });
    const id = r.body.data.id;
    axios.post.mockRejectedValueOnce(new Error('SENS 장애'));
    await runJob('advSchedules');
    expect((await get(`/api/adv-schedule/${id}`)).body.data.status).toBe('completed');
    const runs = (await get(`/api/adv-schedule/${id}/runs`)).body.data;
    expect(runs[0]).toMatchObject({ status: 'failed', success_count: 0, fail_count: 1, error: 'SENS 장애' });
  });

  test('다른 테넌트의 예약도 그 테넌트의 발송으로 실행된다', async () => {
    const t = (await post('/api/tenants', { name: 'bg-tenant' })).body.data.id;
    const key = (await request(app).post('/api/keys').set(AUTH).set('X-Tenant-ID', t).send({ name: 'k', scopes: ['all'] })).body.data.key;
    const r = await request(app).post('/api/adv-schedule').set({ Authorization: `Bearer ${key}` })
      .send({ name: 't', scheduleType: 'once', runAt: '2020-01-01T00:00:00.000Z', channel: 'EMAIL', recipients: ['bg-t@test.com'], content: 'x' });
    expect(r.status).toBe(201);
    await runJob('advSchedules');
    expect(db.prepare("SELECT tenant_id FROM send_logs WHERE recipient = 'bg-t@test.com'").get().tenant_id).toBe(t);
  });
});

describe('다이제스트 (모아 보내기)', () => {
  test('쌓인 항목을 한 통으로 보내고, 실패하면 항목을 잃지 않는다', async () => {
    const cfg = await post('/api/digest', { name: '시간별 요약', frequency: 'hourly', subjectTpl: '{{count}}건 요약' });
    expect(cfg.status).toBe(201);
    const id = cfg.body.data.id;
    for (const title of ['주문 3건', '문의 1건']) await post(`/api/digest/${id}/queue`, { recipient: 'digest@test.com', title, body: '상세' });

    sendMail.mockRejectedValueOnce(new Error('SMTP 장애'));
    await runJob('digests');
    expect(db.prepare("SELECT COUNT(*) AS n FROM digest_items WHERE recipient = 'digest@test.com' AND status = 'pending'").get().n).toBe(2);   // 다음 주기에 다시

    await runJob('digests');
    expect(sendMail).toHaveBeenCalledTimes(2);
    const mail = sendMail.mock.calls[1][0];
    expect(mail).toMatchObject({ to: 'digest@test.com', subject: '2건 요약' });
    expect(mail.html).toContain('주문 3건');
    expect(mail.html).toContain('문의 1건');

    // 보낸 항목은 다시 보내지 않는다
    await runJob('digests');
    expect(sendMail).toHaveBeenCalledTimes(2);
  });
});

describe('채널 전환 (같은 사람의 다른 채널 주소를 연락처에서 찾는다)', () => {
  test('재발송 규칙의 대체 채널: 이메일 실패 → 문자', async () => {
    await post('/api/contacts', { name: '전환 대상', channel: 'EMAIL', address: 'switch@test.com', variables: { phone: '01091110001' } });
    await post('/api/retry-rules', { name: '이메일 실패 시 문자', triggerChannel: 'EMAIL', action: 'fallback', fallbackChannel: 'SMS', maxAttempts: 1 });

    sendMail.mockRejectedValueOnce(new Error('mailbox unavailable'));
    const failed = await post('/api/email/send', { to: 'switch@test.com', subject: '안내', text: '중요 안내입니다' });
    expect(failed.status).toBeGreaterThanOrEqual(400);
    await sleep(100);
    await runJob('retryRules');

    expect(axios.post).toHaveBeenCalledTimes(1);
    expect(axios.post.mock.calls[0][1]).toMatchObject({ content: '중요 안내입니다', messages: [{ to: '01091110001' }] });
    expect(logs('01091110001')).toEqual([{ type: 'SMS', status: 'success' }]);
  });

  test('대체 주소를 찾지 못하면 엉뚱한 곳에 보내지 않고 실패로 남긴다', async () => {
    sendMail.mockRejectedValueOnce(new Error('mailbox unavailable'));
    const failed = await post('/api/email/send', { to: 'no-contact@test.com', subject: 's', text: 't' });
    await sleep(100);
    await runJob('retryRules');
    expect(axios.post).not.toHaveBeenCalled();
    const ex = db.prepare('SELECT status, error_msg FROM retry_executions WHERE log_id = ?').get(failed.body.logId);
    expect(ex.status).toBe('failed');
    expect(ex.error_msg).toMatch(/연락처에서 찾지 못/);
  });
});

describe('스마트 재시도 · 에스컬레이션', () => {
  test('일시적 실패는 다시 보내고, 영구 실패는 큐에 넣지 않는다', async () => {
    const perm = await post('/api/smart-retry/enqueue', { channel: 'EMAIL', recipient: 'sr-perm@test.com', subject: 's', content: 'c', errorMsg: 'invalid email address' });
    expect(perm.body.data.queued).toBe(false);

    const temp = await post('/api/smart-retry/enqueue', { channel: 'EMAIL', recipient: 'sr-temp@test.com', subject: '재시도 제목', content: '<p>본문</p>', errorMsg: 'connection timeout' });
    expect(temp.body.data.queued).toBe(true);
    db.prepare("UPDATE smart_retry_queue SET next_retry_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(temp.body.data.retryId);

    expect(await runJob('smartRetries')).toMatchObject({ processed: 1 });
    expect(sendMail.mock.calls[0][0]).toMatchObject({ to: 'sr-temp@test.com', subject: '재시도 제목', html: '<p>본문</p>' });
    expect(db.prepare('SELECT status FROM smart_retry_queue WHERE id = ?').get(temp.body.data.retryId).status).toBe('success');
    await runJob('smartRetries');
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  test('기한을 넘긴 알림은 주기 점검마다가 아니라 단계별 대기 시간이 지날 때 한 단계씩 오른다', async () => {
    await post('/api/collab/escalation-rules', { name: '긴급', severity: 'critical', delayMin: 10, maxLevel: 3, notifyChannel: 'EMAIL', notifyTargets: ['oncall@test.com'] });
    const id = (await post('/api/collab/alerts', { title: '장애', body: 'b', severity: 'critical' })).body.data.id;
    const level = () => db.prepare('SELECT escalation_level FROM collab_alerts WHERE id = ?').get(id).escalation_level;
    const age = (min) => db.prepare('UPDATE collab_alerts SET created_at = ? WHERE id = ?').run(new Date(Date.now() - min * 60000).toISOString(), id);

    await runJob('escalations'); expect(level()).toBe(0);              // 방금 만든 알림
    age(11); await runJob('escalations'); expect(level()).toBe(1);     // 10분 경과 → 1단계
    await runJob('escalations'); await runJob('escalations'); expect(level()).toBe(1);   // 점검을 반복해도 그대로
    age(21); await runJob('escalations'); expect(level()).toBe(2);     // 20분 경과 → 2단계
  });

  test('작업 하나가 실패해도 예외를 던지지 않고 결과로 알린다', async () => {
    expect(Object.keys(JOBS).sort()).toEqual(['advSchedules', 'cleanup', 'digests', 'escalations', 'exports', 'retryRules', 'smartRetries']);
    for (const name of Object.keys(JOBS)) expect(await runJob(name)).toMatchObject({ name });
    await expect(runJob('nope')).rejects.toThrow();
  });
});
