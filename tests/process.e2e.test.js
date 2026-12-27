// tests/process.e2e.test.js
// 서버를 실제 프로세스로 띄워, 테스트용 훅 없이 "타이머가 스스로 돌아 발송이 나가는지"를 확인한다.
// 다른 테스트는 작업 함수를 직접 부르므로, 타이머 연결이 끊겨 있어도 통과한다. 이 테스트만 그 연결을 본다.
const { spawn } = require('child_process');
const { SMTPServer } = require('smtp-server');
const http = require('http');
const net = require('net');
const path = require('path');
const fs = require('fs');
const os = require('os');

const received = [];
let smtp, server, port, logs = '';
const KEY = 'process-e2e-master-key';

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function call(method, url, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({ host: '127.0.0.1', port, path: url, method, headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let raw = ''; res.on('data', c => { raw += c; }); res.on('end', () => { try { resolve({ status: res.statusCode, body: JSON.parse(raw) }); } catch { resolve({ status: res.statusCode, body: raw }); } });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}
async function waitFor(fn, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(100); } return false; }

beforeAll(async () => {
  smtp = new SMTPServer({ disabledCommands: ['STARTTLS'], authOptional: true,
    onData(stream, session, cb) { let raw = ''; stream.on('data', c => { raw += c; }); stream.on('end', () => { received.push({ to: session.envelope.rcptTo.map(r => r.address), raw }); cb(); }); } });
  await new Promise(r => smtp.listen(0, '127.0.0.1', r));
  port = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notif-proc-'));
  server = spawn(process.execPath, [path.join(__dirname, '../src/index.js')], {
    cwd: dir,
    env: { PATH: process.env.PATH, NODE_ENV: 'development', PORT: String(port), DB_PATH: path.join(dir, 'e2e.db'), MASTER_API_KEY: KEY, LOG_LEVEL: 'info',
      BACKGROUND_INTERVAL_MS: '300', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.server.address().port), SMTP_SECURE: 'false',
      SMTP_FROM_NAME: 'E2E', SMTP_FROM_EMAIL: 'no-reply@e2e.test' },
  });
  server.stdout.on('data', d => { logs += d; });
  server.stderr.on('data', d => { logs += d; });
  const up = await waitFor(async () => { try { return (await call('GET', '/healthz')).status === 200; } catch { return false; } }, 20000);
  if (!up) throw new Error('서버가 뜨지 않았습니다:\n' + logs.slice(-2000));
}, 30000);

afterAll(async () => {
  if (server && server.exitCode === null) server.kill('SIGKILL');
  await new Promise(r => smtp.close(r));
});

test('예약 시각이 된 고급 예약을 서버가 스스로 발송한다', async () => {
  const r = await call('POST', '/api/adv-schedule', {
    name: '프로세스 e2e', scheduleType: 'once', runAt: new Date(Date.now() - 1000).toISOString(),
    channel: 'EMAIL', recipients: ['timer@rcpt.test'], subject: '{{what}} alert', content: '<p>{{what}} time</p>', variables: { what: 'Scheduled' },
  });
  expect(r.status).toBe(201);

  const sent = await waitFor(() => received.length >= 1);   // 아무도 실행 API 를 부르지 않았다
  if (!sent) console.error('서버 로그:\n' + logs.slice(-3000));
  expect(sent).toBe(true);
  expect(received[0].to).toEqual(['timer@rcpt.test']);
  expect(received[0].raw).toMatch(/^Subject: Scheduled alert\r?$/m);   // 변수가 채워졌다
  expect(received[0].raw).toContain('Scheduled time');

  const after = (await call('GET', `/api/adv-schedule/${r.body.data.id}`)).body.data;
  expect(after).toMatchObject({ status: 'completed', run_count: 1 });
  await sleep(700);
  expect(received.length).toBe(1);   // 다음 주기에 또 보내지 않는다
}, 20000);

test('실패한 발송을 재발송 규칙이 스스로 다시 보낸다', async () => {
  await call('POST', '/api/retry-rules', { name: '이메일 재시도', triggerChannel: 'EMAIL', action: 'retry_same', maxAttempts: 2 });
  // SMTP 서버를 잠깐 내려 첫 발송을 실패시킨다
  const smtpPort = smtp.server.address().port;
  await new Promise(r => smtp.close(r));
  const failed = await call('POST', '/api/email/send', { to: 'retry@rcpt.test', subject: 'Retry me', text: 'body' });
  expect(failed.status).toBeGreaterThanOrEqual(400);

  smtp = new SMTPServer({ disabledCommands: ['STARTTLS'], authOptional: true,
    onData(stream, session, cb) { let raw = ''; stream.on('data', c => { raw += c; }); stream.on('end', () => { received.push({ to: session.envelope.rcptTo.map(x => x.address), raw }); cb(); }); } });
  await new Promise(r => smtp.listen(smtpPort, '127.0.0.1', r));

  expect(await waitFor(() => received.some(m => m.to.includes('retry@rcpt.test')), 10000)).toBe(true);
  const mail = received.find(m => m.to.includes('retry@rcpt.test'));
  expect(mail.raw).toMatch(/^Subject: Retry me\r?$/m);
}, 30000);

test('SIGTERM 을 받으면 오류 없이 종료한다', async () => {
  const exited = new Promise(resolve => server.on('exit', (code, signal) => resolve({ code, signal })));
  server.kill('SIGTERM');
  const result = await Promise.race([exited, sleep(8000).then(() => 'timeout')]);
  expect(result).toEqual({ code: 0, signal: null });
  expect(logs).not.toMatch(/UnhandledPromiseRejection|TypeError|ReferenceError/);
}, 15000);
