// tests/jobScheduler.test.js
// 예약 발송: 시각 비교가 올바른지, 등록한 테넌트의 문맥에서 실행되는지 확인한다.
jest.mock('../src/services/smsService', () => ({ sendSms: jest.fn().mockResolvedValue({ requestId: 'r-1' }) }));
jest.mock('../src/services/emailService', () => ({ sendEmail: jest.fn().mockResolvedValue({ messageId: 'm-1' }) }));

const { initBaseSchema } = require('./helpers/schema');
const { runAsTenant } = require('../src/tenant/tenantContext');
const { sendSms } = require('../src/services/smsService');

let db, scheduler, blocklist;
beforeAll(() => {
  db = initBaseSchema();
  scheduler = require('../src/scheduler/jobScheduler');
  blocklist = require('../src/blocklist/blocklistService');
});
beforeEach(() => sendSms.mockClear());

const job = (id) => db.prepare('SELECT * FROM scheduled_jobs WHERE id = ?').get(id);
const sms = (extra) => ({ type: 'SMS', provider: 'sens', recipient: '01012340000', content: '예약 문자', ...extra });

describe('실행 시각', () => {
  test('예약 시각은 어떤 형식으로 넣어도 UTC ISO 로 저장된다', () => {
    const id = scheduler.scheduleJob(sms({ scheduledAt: '2030-01-01T09:00:00+09:00' }));
    expect(job(id).scheduled_at).toBe('2030-01-01T00:00:00.000Z');
  });

  test('시각이 지난 잡은 바로 실행된다 (같은 날짜여도)', async () => {
    const oneMinuteAgo = new Date(Date.now() - 60_000).toISOString();
    const id = scheduler.scheduleJob(sms({ scheduledAt: oneMinuteAgo }));
    await scheduler.pollJobs();
    expect(job(id).status).toBe('done');
    expect(sendSms).toHaveBeenCalledTimes(1);
  });

  test('아직 시각이 안 된 잡은 실행되지 않는다 (몇 분 뒤라도)', async () => {
    const inFiveMinutes = new Date(Date.now() + 5 * 60_000).toISOString();
    const id = scheduler.scheduleJob(sms({ scheduledAt: inFiveMinutes }));
    await scheduler.pollJobs();
    expect(job(id).status).toBe('pending');
    expect(sendSms).not.toHaveBeenCalled();
  });

  test('발송에 실패하면 5분 뒤로 다시 예약된다', async () => {
    sendSms.mockRejectedValueOnce(new Error('일시 오류'));
    const id = scheduler.scheduleJob(sms({ scheduledAt: new Date(Date.now() - 1000).toISOString() }));
    await scheduler.pollJobs();
    const j = job(id);
    expect(j.status).toBe('pending');
    expect(j.retry_count).toBe(1);
    const delayMin = (new Date(j.scheduled_at) - Date.now()) / 60_000;
    expect(delayMin).toBeGreaterThan(4);
    expect(delayMin).toBeLessThan(6);
  });

  test('재시도 횟수를 넘기면 failed', async () => {
    sendSms.mockRejectedValueOnce(new Error('계속 실패'));
    const id = scheduler.scheduleJob(sms({ scheduledAt: new Date(Date.now() - 1000).toISOString(), retryMax: 0 }));
    await scheduler.pollJobs();
    expect(job(id).status).toBe('failed');
  });
});

describe('테넌트 문맥', () => {
  test('잡은 등록한 테넌트의 것으로 실행되고 발송 이력도 그 테넌트에 남는다', async () => {
    const id = runAsTenant('t-alpha', () => scheduler.scheduleJob(sms({ recipient: '01055550001', scheduledAt: new Date(Date.now() - 1000).toISOString() })));
    expect(job(id).tenant_id).toBe('t-alpha');
    await scheduler.pollJobs();
    const log = db.prepare("SELECT tenant_id FROM send_logs WHERE recipient = '01055550001'").get();
    expect(log.tenant_id).toBe('t-alpha');
  });

  test('수신거부는 잡을 등록한 테넌트의 목록으로 판단한다', async () => {
    runAsTenant('t-beta', () => blocklist.block({ address: '01055550002', channel: 'SMS' }));
    const past = new Date(Date.now() - 1000).toISOString();
    const blocked = runAsTenant('t-beta', () => scheduler.scheduleJob(sms({ recipient: '01055550002', scheduledAt: past })));
    const allowed = runAsTenant('t-gamma', () => scheduler.scheduleJob(sms({ recipient: '01055550002', scheduledAt: past })));
    await scheduler.pollJobs();
    expect(job(blocked).status).toBe('failed');     // beta 가 수신거부한 번호
    expect(job(allowed).status).toBe('done');       // gamma 는 수신거부하지 않았다
  });

  test('목록과 취소는 현재 테넌트로 한정된다', () => {
    const at = new Date(Date.now() + 3600_000).toISOString();
    const id = runAsTenant('t-delta', () => scheduler.scheduleJob(sms({ scheduledAt: at })));
    expect(runAsTenant('t-other', () => scheduler.listJobs().data.some(j => j.id === id))).toBe(false);
    expect(runAsTenant('t-other', () => scheduler.cancelJob(id))).toBe(false);
    expect(runAsTenant('t-delta', () => scheduler.cancelJob(id))).toBe(true);
  });
});
