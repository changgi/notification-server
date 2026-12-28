// tests/queue.redis.test.js
// Redis 를 쓰는 큐 모드를 실제로 돌려 본다: redis-server 와 서버를 각각 프로세스로 띄우고,
// 큐에 들어간 발송을 워커가 꺼내 실제 SMTP 로 보내는지 확인한다.
// redis-server 가 설치되어 있지 않은 환경에서는 건너뛴다.
const { spawn, spawnSync } = require('child_process');
const { SMTPServer } = require('smtp-server');
const http = require('http');
const net = require('net');
const path = require('path');
const fs = require('fs');
const os = require('os');

const hasRedis = spawnSync('redis-server', ['--version']).status === 0;
const maybe = hasRedis ? describe : describe.skip;

maybe('큐 모드 (실제 Redis)', () => {
  const received = [];
  const KEY = 'queue-e2e-master-key';
  let smtp, redis, server, worker, port, redisPort, dir, logs = '';

  const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const waitFor = async (fn, ms = 10000) => { const end = Date.now() + ms; while (Date.now() < end) { try { if (await fn()) return true; } catch { /* 아직 */ } await sleep(100); } return false; };
  function call(method, url, body, headers = {}) {
    return new Promise((resolve, reject) => {
      const data = body ? JSON.stringify(body) : null;
      const req = http.request({ host: '127.0.0.1', port, path: url, method, headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', ...headers, ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
        let raw = ''; res.on('data', c => { raw += c; }); res.on('end', () => { try { resolve({ status: res.statusCode, body: JSON.parse(raw) }); } catch { resolve({ status: res.statusCode, body: raw }); } });
      });
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });
  }
  const env = () => ({
    PATH: process.env.PATH, NODE_ENV: 'development', DB_PATH: path.join(dir, 'q.db'), MASTER_API_KEY: KEY, LOG_LEVEL: 'info',
    REDIS_URL: `redis://127.0.0.1:${redisPort}`, BACKGROUND_JOBS: 'false',
    SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.server.address().port), SMTP_SECURE: 'false', SMTP_FROM_EMAIL: 'no-reply@queue.test',
  });

  beforeAll(async () => {
    smtp = new SMTPServer({ disabledCommands: ['STARTTLS'], authOptional: true,
      onData(stream, session, cb) { let raw = ''; stream.on('data', c => { raw += c; }); stream.on('end', () => { received.push({ to: session.envelope.rcptTo.map(r => r.address), raw }); cb(); }); } });
    await new Promise(r => smtp.listen(0, '127.0.0.1', r));
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notif-queue-'));
    redisPort = await freePort();
    redis = spawn('redis-server', ['--port', String(redisPort), '--save', '', '--appendonly', 'no', '--dir', dir], { stdio: 'ignore' });
    await waitFor(() => new Promise(resolve => { const s = net.connect(redisPort, '127.0.0.1', () => { s.end(); resolve(true); }); s.on('error', () => resolve(false)); }), 5000);

    port = await freePort();
    // 운영 구성과 같게: API 서버는 큐에 넣기만 하고(INLINE_WORKER=false), 워커는 별도 프로세스
    server = spawn(process.execPath, [path.join(__dirname, '../src/index.js')], { cwd: dir, env: { ...env(), PORT: String(port), INLINE_WORKER: 'false' } });
    server.stdout.on('data', d => { logs += d; }); server.stderr.on('data', d => { logs += d; });
    const up = await waitFor(async () => (await call('GET', '/healthz')).status === 200, 20000);
    if (!up) throw new Error('서버가 뜨지 않았습니다:\n' + logs.slice(-2000));
  }, 40000);

  afterAll(async () => {
    for (const p of [worker, server, redis]) if (p && p.exitCode === null) p.kill('SIGKILL');
    await new Promise(r => smtp.close(r));
  });

  test('서버가 Redis 를 인식한다', async () => {
    // 서버가 뜨기를 기다리며 보낸 요청들과 겹쳐도 판정이 올바라야 한다 (동시에 여러 번 묻는다)
    const [health] = await Promise.all([call('GET', '/health'), call('GET', '/health'), call('GET', '/health')]);
    expect(health.body.redis).toMatchObject({ available: true });
  });

  test('워커가 없으면 큐에 쌓이기만 하고, 워커가 뜨면 그 테넌트의 발송으로 처리된다', async () => {
    const tenant = (await call('POST', '/api/tenants', { name: 'queue-tenant' })).body.data.id;
    const tKey = (await call('POST', '/api/keys', { name: 'k', scopes: ['all'] }, { 'X-Tenant-ID': tenant })).body.data.key;
    const T = { Authorization: `Bearer ${tKey}` };
    await call('POST', '/api/templates', { name: 'welcome', type: 'EMAIL', subject: 'Welcome {{name}}', content: 'Hello {{name}}' }, T);

    const queued = await call('POST', '/api/i18n/email/send', { to: 'queued@rcpt.test', template: 'welcome', variables: { name: 'Kim' } }, T);
    expect(queued.status).toBe(200);
    expect(queued.body.data).toMatchObject({ queued: true });
    const logId = queued.body.data.logId;

    await sleep(1200);
    expect(received).toHaveLength(0);                                   // 아직 꺼내 갈 워커가 없다
    const pending = (await call('GET', `/api/logs/${logId}`, null, T)).body.data;
    expect(pending.status).toBe('pending');

    worker = spawn(process.execPath, [path.join(__dirname, '../src/queue/worker.js')], { cwd: dir, env: env() });
    worker.stdout.on('data', d => { logs += d; }); worker.stderr.on('data', d => { logs += d; });

    const delivered = await waitFor(() => received.length >= 1, 15000);
    if (!delivered) console.error('로그:\n' + logs.slice(-3000));
    expect(delivered).toBe(true);
    expect(received[0].to).toEqual(['queued@rcpt.test']);
    expect(received[0].raw).toMatch(/^Subject: Welcome Kim\r?$/m);

    expect(await waitFor(async () => (await call('GET', `/api/logs/${logId}`, null, T)).body.data.status === 'success', 5000)).toBe(true);
    // 다른 테넌트(default)에서는 이 발송 건이 보이지 않는다
    expect((await call('GET', `/api/logs/${logId}`)).status).toBe(404);
  }, 40000);

  test('수신거부 대상은 큐를 거쳐도 발송되지 않는다', async () => {
    await call('POST', '/api/templates', { name: 'promo', type: 'EMAIL', subject: 'Promo', content: 'Sale' });
    await call('POST', '/api/subscriptions/unsubscribe', { address: 'optout@rcpt.test', channel: 'EMAIL' });
    const before = received.length;
    const r = await call('POST', '/api/i18n/email/send', { to: 'optout@rcpt.test', template: 'promo' });
    await sleep(2500);
    expect(received.length).toBe(before);
    if (r.status === 200 && r.body.data && r.body.data.logId) {
      const log = (await call('GET', `/api/logs/${r.body.data.logId}`)).body.data;
      expect(log.status).not.toBe('success');
    }
  }, 20000);
});
