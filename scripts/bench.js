#!/usr/bin/env node
// scripts/bench.js — 간이 부하 측정 (npm run bench)
//
// 서버를 별도 프로세스로 띄우고(임시 DB, 테스트용 SMTP 수신 서버), 대표 경로에 동시 요청을 걸어
// 초당 처리량과 응답 시간(p50·p95·p99)을 잰다. 외부로는 아무것도 보내지 않는다.
//
//   npm run bench                          # 동시 20, 경로마다 5초
//   BENCH_CONCURRENCY=50 BENCH_SECONDS=10 npm run bench
//   BENCH_SEED=20000 npm run bench         # 발송 이력 2만 건을 넣어 두고 측정
//
// 숫자는 이 스크립트를 돌린 기계에서의 값이다. 측정 프로그램과 서버가 같은 기계에서 CPU 를 나눠 쓰므로
// 실제 서버의 한계치가 아니라 "변경 전후 비교"와 "어느 경로가 느린지"를 보는 용도다.
'use strict';
const { spawn } = require('child_process');
const http = require('http');
const net = require('net');
const path = require('path');
const fs = require('fs');
const os = require('os');

const CONCURRENCY = parseInt(process.env.BENCH_CONCURRENCY, 10) || 20;
const SECONDS     = parseFloat(process.env.BENCH_SECONDS) || 5;
const SEED        = parseInt(process.env.BENCH_SEED, 10) || 2000;
const ONLY        = process.env.BENCH_ONLY || '';
const ROUNDS      = parseInt(process.env.BENCH_ROUNDS, 10) || 1;   // 같은 경로들을 몇 번 되풀이할지 (메모리가 계속 느는지 볼 때)
const KEY         = 'bench-master-key-0123456789abcdef';

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function makeClient(port) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: CONCURRENCY * 2 });
  return function call(method, url, body, auth = true) {
    return new Promise((resolve) => {
      const data = body ? JSON.stringify(body) : null;
      const headers = { 'Content-Type': 'application/json' };
      if (auth) headers.Authorization = `Bearer ${KEY}`;
      if (data) headers['Content-Length'] = Buffer.byteLength(data);
      const started = process.hrtime.bigint();
      const req = http.request({ host: '127.0.0.1', port, path: url, method, headers, agent }, (res) => {
        res.on('data', () => {});
        res.on('end', () => resolve({ status: res.statusCode, ms: Number(process.hrtime.bigint() - started) / 1e6 }));
      });
      req.on('error', () => resolve({ status: 0, ms: Number(process.hrtime.bigint() - started) / 1e6 }));
      if (data) req.write(data);
      req.end();
    });
  };
}

/** 준비 단계용: 응답 본문(JSON)을 돌려준다 */
function callJson(port, method, url, body) {
  return new Promise((resolve) => {
    const data = JSON.stringify(body || {});
    const req = http.request({ host: '127.0.0.1', port, path: url, method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}`, 'Content-Length': Buffer.byteLength(data) } }, (res) => {
      let raw = ''; res.on('data', c => { raw += c; }); res.on('end', () => { try { resolve(JSON.parse(raw)); } catch { resolve(null); } });
    });
    req.on('error', () => resolve(null));
    req.end(data);
  });
}

async function run(name, fn) {
  const times = [];
  const statuses = {};
  const until = Date.now() + SECONDS * 1000;
  let n = 0;
  const started = Date.now();
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (Date.now() < until) {
      const r = await fn(n++);
      times.push(r.ms);
      statuses[r.status] = (statuses[r.status] || 0) + 1;
    }
  }));
  const elapsed = (Date.now() - started) / 1000;
  times.sort((a, b) => a - b);
  const pct = (p) => times[Math.min(times.length - 1, Math.floor(times.length * p))] || 0;
  const ok = Object.entries(statuses).filter(([s]) => s >= 200 && s < 300).reduce((a, [, c]) => a + c, 0);
  return { name, rps: times.length / elapsed, p50: pct(0.5), p95: pct(0.95), p99: pct(0.99), total: times.length, ok, statuses };
}

async function main() {
  let SMTPServer;
  try { ({ SMTPServer } = require('smtp-server')); } catch { console.error('smtp-server 가 필요합니다: npm install (개발 의존성 포함)'); process.exit(1); }
  let mails = 0;
  const smtp = new SMTPServer({ disabledCommands: ['STARTTLS'], authOptional: true,
    onData(stream, session, cb) { stream.on('data', () => {}); stream.on('end', () => { mails++; cb(); }); } });
  await new Promise(r => smtp.listen(0, '127.0.0.1', r));

  const port = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notif-bench-'));
  let logs = '';
  const server = spawn(process.execPath, [path.join(__dirname, '../src/index.js')], {
    cwd: dir,
    env: { PATH: process.env.PATH, NODE_ENV: 'production', PORT: String(port), DB_PATH: path.join(dir, 'bench.db'), MASTER_API_KEY: KEY,
      LOG_LEVEL: 'warn', RATE_LIMIT_PER_MINUTE: '100000000', BACKGROUND_JOBS: 'false',
      SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.server.address().port), SMTP_SECURE: 'false',
      SMTP_FROM_NAME: 'Bench', SMTP_FROM_EMAIL: 'no-reply@bench.test', ...(process.env.BENCH_ENV ? JSON.parse(process.env.BENCH_ENV) : {}) },
  });
  server.stdout.on('data', d => { logs += d; });
  server.stderr.on('data', d => { logs += d; });
  const stop = async () => {
    if (server.exitCode === null) {
      const exited = new Promise(r => server.once('exit', r));
      server.kill('SIGTERM');
      await Promise.race([exited, sleep(3000)]);
      if (server.exitCode === null) { server.kill('SIGKILL'); await exited; }
    }
    await new Promise(r => smtp.close(r));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };

  try {
    const call = makeClient(port);
    let up = false;
    for (let i = 0; i < 200 && !up; i++) { up = (await call('GET', '/healthz', null, false)).status === 200; if (!up) await sleep(100); }
    if (!up) throw new Error('서버가 뜨지 않았습니다:\n' + logs.slice(-2000));

    // 준비: 템플릿 1개, 연락처, 발송 이력 SEED 건 (DB 에 직접 넣는다 — 조회 경로가 빈 표를 읽지 않게)
    const Database = require('better-sqlite3');
    const db = new Database(path.join(dir, 'bench.db'));
    const ins = db.prepare("INSERT INTO send_logs (tenant_id, type, provider, recipient, subject, content, status, created_at) VALUES ('default',?,?,?,?,?,?,datetime('now', ?))");
    db.transaction(() => {
      for (let i = 0; i < SEED; i++) ins.run(i % 3 ? 'EMAIL' : 'SMS', i % 3 ? 'smtp' : 'sens', `user${i % 500}@bench.test`, '제목', '본문 '.repeat(20), i % 10 ? 'success' : 'failed', `-${i % 720} hours`);
    })();
    db.prepare("UPDATE tenants SET daily_limit_sms=0, daily_limit_email=0, daily_limit_kakao=0 WHERE id='default'").run();   // 일간 한도에 걸리지 않게
    db.close();
    const tpl = await callJson(port, 'POST', '/api/templates', { name: 'bench-tpl', type: 'EMAIL', subject: '안녕하세요 {{name}}', content: '<p>{{name}} 님, 주문 {{orderId}} 이 접수되었습니다.</p>' });
    if (!tpl || !tpl.data || !tpl.data.id) throw new Error('템플릿을 만들지 못했습니다');
    for (let i = 0; i < 200; i++) await call('POST', '/api/contacts', { address: `c${i}@bench.test`, channel: 'EMAIL', name: `고객${i}` });

    const scenarios = [
      ['GET /healthz (인증 없음)',                (i) => call('GET', '/healthz', null, false)],
      ['GET /api/templates',                      (i) => call('GET', '/api/templates')],
      ['GET /api/logs?limit=20',                  (i) => call('GET', `/api/logs?limit=20&page=${1 + (i % 20)}`)],
      ['GET /api/contacts?limit=50',              (i) => call('GET', '/api/contacts?limit=50')],
      ['GET /api/analytics/summary',              (i) => call('GET', '/api/analytics/summary')],
      ['GET /api/sla/status',                     (i) => call('GET', '/api/sla/status')],
      ['POST /api/email/send (본문 직접)',        (i) => call('POST', '/api/email/send', { to: `rcpt${i}@bench.test`, subject: `측정 ${i}`, text: '본문' })],
      ['POST /api/email/send-template',           (i) => call('POST', '/api/email/send-template', { to: `tpl${i}@bench.test`, template: tpl.data.id, variables: { name: '홍길동', orderId: i } })],
    ].filter(([name]) => !ONLY || name.includes(ONLY));
    const rounds = Array.from({ length: ROUNDS }, () => scenarios).flat();

    console.log(`\n부하 측정 — 동시 ${CONCURRENCY}, 경로마다 ${SECONDS}초, 발송 이력 ${SEED}건, Node ${process.version}, CPU ${os.cpus().length}개\n`);
    console.log('경로'.padEnd(36) + '초당 처리'.padStart(8) + '   p50'.padStart(9) + '   p95'.padStart(9) + '   p99'.padStart(9) + '   성공/전체');
    const results = [];
    // 서버 프로세스의 메모리(RSS, MB). 리눅스에서만 읽는다 — 경로를 돌 때마다 계속 늘기만 하는지 본다.
    const rssMb = () => { try { return Math.round(parseInt(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${server.pid}/status`, 'utf8'))[1], 10) / 1024); } catch { return null; } };
    const rssStart = rssMb();
    for (const [name, fn] of rounds) {
      const r = await run(name, fn);
      r.rssMb = rssMb();
      results.push(r);
      const bad = Object.entries(r.statuses).filter(([s]) => !(s >= 200 && s < 300)).map(([s, c]) => `${s}×${c}`).join(' ');
      console.log(name.padEnd(36) + r.rps.toFixed(0).padStart(8) + `${r.p50.toFixed(1)}ms`.padStart(10) + `${r.p95.toFixed(1)}ms`.padStart(10) + `${r.p99.toFixed(1)}ms`.padStart(10) + `   ${r.ok}/${r.total}` + (bad ? `  (${bad})` : ''));
    }
    console.log(`\n테스트용 SMTP 서버가 받은 메일: ${mails}통`);
    if (rssStart !== null) console.log(`서버 메모리(RSS): 시작 ${rssStart}MB → ${results.map(r => r.rssMb).join(' → ')}MB`);
    if (process.env.BENCH_JSON) fs.writeFileSync(process.env.BENCH_JSON, JSON.stringify(results, null, 2));
    const failed = results.filter(r => r.ok !== r.total);
    if (failed.length) { console.log(`\n실패한 요청이 있는 경로: ${failed.map(r => r.name).join(', ')}`); process.exitCode = 1; }
  } finally {
    await stop();
  }
}

main().catch(err => { console.error(err); process.exit(1); });
