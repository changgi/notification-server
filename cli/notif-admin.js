#!/usr/bin/env node
// cli/notif-admin.js  (v24)
// Notification Server 운영 CLI
// 사용법: node cli/notif-admin.js <command> [options]
'use strict';

const path    = require('path');
const fs      = require('fs');
const http    = require('http');
const readline = require('readline');

// 프로젝트 루트
const ROOT = path.join(__dirname, '..');
process.chdir(ROOT);

// .env 로드
try {
  const envContent = fs.readFileSync(path.join(ROOT, '.env'), 'utf8');
  envContent.split('\n').forEach(line => {
    const m = line.match(/^([^#=]+)=(.*)$/);
    if (m && !process.env[m[1].trim()]) process.env[m[1].trim()] = m[2].trim().replace(/^["']|["']$/g, '');
  });
} catch {}

const BASE_URL = process.env.CLI_BASE_URL || `http://localhost:${process.env.PORT || 3000}`;
let API_KEY    = process.env.CLI_API_KEY  || '';

// ── 색상 출력 ─────────────────────────────────────────────────────
const C = {
  reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m',
  green: '\x1b[32m', yellow: '\x1b[33m', red: '\x1b[31m',
  cyan: '\x1b[36m', blue: '\x1b[34m', magenta: '\x1b[35m',
};
const color = (c, s) => `${C[c] || ''}${s}${C.reset}`;
const ok    = s => console.log(color('green', '✅ ') + s);
const warn  = s => console.log(color('yellow', '⚠️  ') + s);
const err   = s => console.error(color('red', '❌ ') + s);
const info  = s => console.log(color('cyan', 'ℹ️  ') + s);
const head  = s => console.log('\n' + color('bold', color('blue', s)));
const dim   = s => console.log(color('dim', s));

// ── HTTP 클라이언트 ────────────────────────────────────────────────
async function api(method, path, body = null) {
  return new Promise((resolve, reject) => {
    const url     = new URL(BASE_URL + path);
    const data    = body ? JSON.stringify(body) : null;
    const options = {
      hostname: url.hostname, port: url.port || 80,
      path    : url.pathname + url.search,
      method, headers: {
        'Authorization': `Bearer ${API_KEY}`,
        'Content-Type' : 'application/json',
        ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
      },
    };
    const req = http.request(options, res => {
      let raw = '';
      res.on('data', d => raw += d);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(raw) }); }
        catch { resolve({ status: res.statusCode, data: raw }); }
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

// ── 테이블 출력 ───────────────────────────────────────────────────
function printTable(rows, cols) {
  if (!rows?.length) { dim('  (결과 없음)'); return; }
  const widths = cols.map(c => Math.max(c.label.length,
    ...rows.map(r => String(r[c.key] ?? '').length)));
  const sep   = '+' + widths.map(w => '-'.repeat(w + 2)).join('+') + '+';
  const header= '|' + cols.map((c, i) => ` ${color('bold', c.label.padEnd(widths[i]))} `).join('|') + '|';
  console.log(sep); console.log(header); console.log(sep);
  rows.forEach(r => {
    console.log('|' + cols.map((c, i) => ` ${String(r[c.key] ?? '').slice(0,widths[i]).padEnd(widths[i])} `).join('|') + '|');
  });
  console.log(sep);
}

// ── 명령어 정의 ───────────────────────────────────────────────────
const commands = {

  // 서버 상태
  async status() {
    head('🩺 서버 상태');
    const { data } = await api('GET', '/healthz/full');
    const colors = { healthy: 'green', degraded: 'yellow', unhealthy: 'red' };
    console.log(`  상태: ${color(colors[data.status] || 'dim', data.status?.toUpperCase() || '?')}`);
    console.log(`  버전: ${data.version || '?'}  응답: ${data.responseMs}ms`);
    if (data.uptime) {
      const s = data.uptime.serverUptimeSec;
      console.log(`  업타임: ${Math.floor(s/3600)}h ${Math.floor(s%3600/60)}m  Node: ${data.uptime.nodeVersion}`);
    }
    if (data.checks) {
      console.log('');
      Object.entries(data.checks).forEach(([k, v]) => {
        const icon = v?.status === 'ok' ? '✅' : v?.status === 'skip' ? '➖' : '⚠️';
        console.log(`  ${icon} ${k.padEnd(12)} ${v?.status || '?'} ${v?.latencyMs != null ? `(${v.latencyMs}ms)` : ''}`);
      });
    }
  },

  // 로그 조회
  async logs(args) {
    const limit   = args[0] || 10;
    const channel = args[1] || '';
    head(`📋 최근 발송 로그 (${limit}건)`);
    const q = new URLSearchParams({ limit, ...(channel && { channel }) });
    const { data } = await api('GET', `/api/logs?${q}`);
    if (!data?.success) { err(data?.message); return; }
    printTable(data.data || [], [
      { key: 'id', label: 'ID' },
      { key: 'channel', label: '채널' },
      { key: 'recipient', label: '수신자' },
      { key: 'status', label: '상태' },
      { key: 'created_at', label: '시각' },
    ]);
    info(`총 ${data.pagination?.total || 0}건`);
  },

  // 발송 통계
  async stats() {
    head('📊 발송 통계');
    const { data } = await api('GET', '/api/analytics/summary');
    if (!data?.success) { err('통계 조회 실패'); return; }
    const s = data.data;
    console.log(`  총 발송: ${color('cyan', (s.total_sent||0).toLocaleString())}건`);
    console.log(`  오픈율: ${color('green', s.open_rate || 0)}%  클릭율: ${color('yellow', s.click_rate || 0)}%`);
    console.log(`  실패율: ${color('red', s.fail_rate || 0)}%  수신거부: ${s.total_unsubs || 0}건`);

    const { data: chData } = await api('GET', '/api/analytics/channels');
    if (chData?.success) {
      console.log('');
      printTable(chData.data || [], [
        { key: 'channel', label: '채널' },
        { key: 'sent', label: '발송' },
        { key: 'failed', label: '실패' },
        { key: 'open_rate', label: '오픈율' },
        { key: 'fail_rate', label: '실패율' },
      ]);
    }
  },

  // 템플릿 목록
  async templates() {
    head('📝 템플릿 목록');
    const { data } = await api('GET', '/api/templates');
    if (!data?.success) { err(data?.message); return; }
    printTable(data.data || [], [
      { key: 'id', label: 'ID' },
      { key: 'name', label: '이름' },
      { key: 'channel', label: '채널' },
      { key: 'subject', label: '제목' },
      { key: 'created_at', label: '생성일' },
    ]);
  },

  // API Key 목록
  async keys() {
    head('🔑 API Key 목록');
    const { data } = await api('GET', '/api/keys');
    if (!data?.success) { err(data?.message); return; }
    printTable(data.data || [], [
      { key: 'id', label: 'ID' },
      { key: 'name', label: '이름' },
      { key: 'key_prefix', label: 'Prefix' },
      { key: 'role', label: '권한' },
      { key: 'is_active', label: '활성' },
    ]);
  },

  // 새 API Key 생성
  async 'keys:create'(args) {
    const name = args[0];
    if (!name) { err('사용법: keys:create <이름> [role]'); return; }
    const role = args[1] || 'admin';
    const { data } = await api('POST', '/api/keys', { name, role });
    if (!data?.success) { err(data?.message); return; }
    ok(`API Key 생성됨: ${data.data.name}`);
    console.log(`  Key: ${color('yellow', data.data.key)}`);
    warn('이 키는 다시 표시되지 않습니다. 안전한 곳에 보관하세요.');
  },

  // 구독 통계
  async subs() {
    head('📨 구독 통계');
    const { data } = await api('GET', '/api/subscriptions/stats');
    if (!data?.success) { err(data?.message); return; }
    const s = data.data;
    console.log(`  전체: ${s.total}  활성: ${color('green', s.active)}  수신거부: ${color('red', s.unsubscribed)}`);
    console.log(`  반송: ${s.bounced}  불만: ${s.complained}`);
    if (s.byChannel?.length) {
      console.log('');
      printTable(s.byChannel, [
        { key: 'channel', label: '채널' },
        { key: 'cnt', label: '전체' },
        { key: 'active_cnt', label: '활성' },
      ]);
    }
  },

  // 할당량 현황
  async quota() {
    head('📊 발송 할당량');
    const { data } = await api('GET', '/api/quota/usage');
    if (!data?.success) { err(data?.message); return; }
    printTable(data.data || [], [
      { key: 'channel', label: '채널' },
      { key: 'hourly_count', label: '시간' },
      { key: 'daily_count', label: '일간' },
      { key: 'monthly_count', label: '월간' },
      { key: 'daily_limit', label: '일 한도' },
      { key: 'daily_pct', label: '사용률%' },
    ]);
  },

  // 감사 로그
  async audit(args) {
    const limit = args[0] || 10;
    head(`📋 감사 로그 (${limit}건)`);
    const { data } = await api('GET', `/api/audit?limit=${limit}`);
    if (!data?.success) { err(data?.message); return; }
    printTable(data.data || [], [
      { key: 'created_at', label: '시각' },
      { key: 'action', label: '액션' },
      { key: 'resource', label: '리소스' },
      { key: 'actor', label: '행위자' },
      { key: 'status_code', label: '상태코드' },
    ]);
  },

  // SLA 상태
  async sla() {
    head('📡 SLA 모니터링');
    const { data } = await api('GET', '/api/sla/status');
    if (!data?.success) { err(data?.message); return; }
    data.data?.forEach(s => {
      const c = s.compliant ? 'green' : 'red';
      console.log(`  ${color(c, s.channel.padEnd(8))} 성공률: ${color(c, s.successRate + '%')} (목표 ${s.slaTarget}%)  인시던트: ${s.incidentCount}`);
    });
  },

  // 플러그인 목록
  async plugins() {
    head('🧩 플러그인');
    const { data } = await api('GET', '/api/plugins');
    if (!data?.success) { err(data?.message); return; }
    printTable(data.data || [], [
      { key: 'plugin_id', label: 'ID' },
      { key: 'name', label: '이름' },
      { key: 'version', label: '버전' },
      { key: 'is_active', label: '활성' },
      { key: 'last_loaded', label: '마지막 로드' },
    ]);
  },

  // DB 백업
  async 'db:backup'() {
    const Database = require('better-sqlite3');
    const src  = path.join(ROOT, 'data/notifications.db');
    const dest = path.join(ROOT, `data/backup-${Date.now()}.db`);
    if (!fs.existsSync(src)) { err('DB 파일 없음'); return; }
    const db = new Database(src);
    await db.backup(dest);
    db.close();
    ok(`백업 완료: ${path.basename(dest)}`);
    const size = (fs.statSync(dest).size / 1024 / 1024).toFixed(2);
    info(`크기: ${size}MB`);
  },

  // 분석 백필
  async 'analytics:backfill'() {
    head('🔄 분석 데이터 백필');
    const { data } = await api('POST', '/api/analytics/backfill');
    if (!data?.success) { err(data?.message); return; }
    ok(`백필 완료: ${data.data.migrated}일`);
  },

  // 도움말
  help() {
    head('📖 Notification Admin CLI v24');
    console.log(`  사용법: ${color('cyan', 'node cli/notif-admin.js <command> [args...]')}\n`);
    const cmds = [
      ['status',             '서버 헬스체크 및 상태'],
      ['logs [n] [channel]', '발송 로그 조회'],
      ['stats',              '채널별 발송 통계'],
      ['templates',          '템플릿 목록'],
      ['keys',               'API Key 목록'],
      ['keys:create <name>', 'API Key 생성'],
      ['subs',               '구독 통계'],
      ['quota',              '할당량 현황'],
      ['audit [n]',          '감사 로그'],
      ['sla',                'SLA 모니터링 현황'],
      ['plugins',            '플러그인 목록'],
      ['db:backup',          'DB 백업'],
      ['analytics:backfill', '분석 데이터 백필'],
    ];
    cmds.forEach(([cmd, desc]) => {
      console.log(`  ${color('cyan', cmd.padEnd(30))} ${color('dim', desc)}`);
    });
    console.log(`\n  ${color('dim', `서버: ${BASE_URL}`)}`);
  },
};

// ── 실행 ─────────────────────────────────────────────────────────
async function main() {
  const [,, cmd, ...args] = process.argv;

  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    commands.help();
    return;
  }

  const fn = commands[cmd];
  if (!fn) { err(`알 수 없는 명령: ${cmd}`); commands.help(); process.exit(1); }

  // API Key 없으면 대화형 입력
  if (!API_KEY && cmd !== 'help') {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    API_KEY = await new Promise(res => rl.question(color('yellow', 'API Key: '), ans => { rl.close(); res(ans.trim()); }));
  }

  try {
    await fn.call(commands, args);
  } catch (e) {
    if (e.code === 'ECONNREFUSED') {
      err(`서버에 연결할 수 없습니다 (${BASE_URL})`);
      info('서버가 실행 중인지 확인하세요: npm run dev');
    } else {
      err(e.message);
    }
    process.exit(1);
  }
}

main();
