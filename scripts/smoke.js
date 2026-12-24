#!/usr/bin/env node
// 스모크 테스트: 서버를 실제로 띄운 뒤 주요 경로가 응답하는지 확인한다.
//  - 404  → 라우터가 index.js에 연결되지 않았다는 뜻 (실패)
//  - 5xx  → 서버 내부 오류 (실패)
//  - 400  → 필수 파라미터 누락. 라우터는 살아 있으므로 통과로 본다.
// 사용: npm run smoke   (Redis 없이도 동작한다)
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

const PORT = process.env.SMOKE_PORT || '3987';
const KEY = 'smoke-master-key';
const BASE = `http://127.0.0.1:${PORT}`;

// 인증 없이 열려 있어야 하는 경로
const PUBLIC = ['/health', '/healthz', '/healthz/ready', '/healthz/full', '/admin', '/api/docs/', '/api/graphql/playground'];

// 마스터 키로 호출하는 경로 — API 그룹마다 하나씩
const AUTHED = [
  '/api/templates', '/api/logs', '/api/keys', '/api/blocklist', '/api/contacts',
  '/api/ab', '/api/tenants', '/api/broadcast', '/api/subscriptions/stats', '/api/analytics/summary',
  '/api/failover', '/api/flows', '/api/audit', '/api/delivery', '/api/billing/plans',
  '/api/center/stats', '/api/providers', '/api/search/stats', '/api/omnichannel/stats', '/api/send-rules/stats',
  '/api/digest/stats', '/api/segments/stats', '/api/template-versions/stats', '/api/adv-schedule/stats', '/api/quota/plans',
  '/api/retry-rules', '/api/schedule', '/api/queue/stats', '/api/gdpr/stats', '/api/sla/stats',
  '/api/send-time/stats', '/api/sentiment/stats', '/api/inbox/stats', '/api/threads/stats', '/api/plugins',
  '/api/pipeline/stats', '/api/custom-metrics', '/api/workspaces/stats', '/api/collab/stats', '/api/marketplace',
  '/api/webhook-debug/stats', '/api/ai-composer/stats', '/api/prediction/stats', '/api/smart-retry/stats', '/api/streaming/stats',
  '/api/adv-export/stats', '/api/sys-monitor/current', '/api/contact-import/stats', '/api/forms/stats', '/api/ncv2/stats',
  '/api/gateway/stats', '/api/rl/stats', '/api/campaigns/stats', '/api/journey/stats', '/api/ab-analytics/stats',
  '/api/calendar/stats', '/api/simulator/stats', '/api/widgets/stats', '/api/billing-v2/dashboard', '/api/dsl/stats',
  '/api/openapi/spec.json',
];

// 인증이 반드시 걸려 있어야 하는 경로 (키 없이 호출하면 401)
const MUST_REQUIRE_AUTH = ['/api/keys', '/api/billing-v2/dashboard', '/api/gdpr/stats', '/api/dsl/rules', '/api/logs'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`${BASE}/health`); if (r.ok) return; } catch { /* 아직 기동 중 */ }
    await sleep(500);
  }
  throw new Error('서버가 30초 안에 기동하지 않았습니다');
}

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notif-smoke-'));
  const server = spawn(process.execPath, ['src/index.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT, MASTER_API_KEY: KEY, NODE_ENV: 'development', DB_PATH: path.join(dataDir, 'smoke.db'), LOG_LEVEL: 'error' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });

  const failures = [];
  try {
    await waitForServer();

    for (const p of PUBLIC) {
      const r = await fetch(BASE + p);
      if (r.status !== 200 && r.status !== 503) failures.push(`${p} → ${r.status} (공개 경로)`);
    }
    for (const p of AUTHED) {
      const r = await fetch(BASE + p, { headers: { Authorization: `Bearer ${KEY}` } });
      if (r.status === 404) failures.push(`${p} → 404 (라우터 미연결 의심)`);
      else if (r.status >= 500) failures.push(`${p} → ${r.status} (서버 오류)`);
      else if (r.status === 401 || r.status === 403) failures.push(`${p} → ${r.status} (마스터 키 거부)`);
    }
    for (const p of MUST_REQUIRE_AUTH) {
      const r = await fetch(BASE + p);
      if (r.status !== 401) failures.push(`${p} → ${r.status} (인증 없이 401이어야 함)`);
    }
  } catch (err) {
    failures.push(err.message);
  } finally {
    server.kill('SIGTERM');
    await sleep(300);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  const total = PUBLIC.length + AUTHED.length + MUST_REQUIRE_AUTH.length;
  if (failures.length) {
    console.error(`스모크 테스트 실패 ${failures.length}/${total}`);
    failures.forEach((f) => console.error('  ✗ ' + f));
    process.exit(1);
  }
  console.log(`스모크 테스트 통과: ${total}/${total} (공개 ${PUBLIC.length} · 인증 ${AUTHED.length} · 인증 강제 ${MUST_REQUIRE_AUTH.length})`);
  process.exit(0);
})();
