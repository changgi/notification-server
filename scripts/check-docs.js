#!/usr/bin/env node
// scripts/check-docs.js
// 문서가 코드와 어긋나지 않았는지 두 가지를 기계적으로 대조한다.
//   1) 문서·SDK·CLI·대시보드에 적힌 "METHOD /경로" 가 서버에 실제로 있는 라우트인가
//   2) 문서·.env.example 에 적힌 환경 변수를 코드가 실제로 읽는가
// 요청·응답 본문의 필드까지는 보지 않는다. (그 기준은 /api/openapi/spec.json)
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'error';
process.env.MASTER_API_KEY = process.env.MASTER_API_KEY || 'docs-check-key';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'notif-docs-'));
process.env.DB_PATH = path.join(tmp, 'docs.db');

require(path.join(ROOT, 'src/utils/logger')).transports.forEach(t => { t.silent = true; });
const app = require(path.join(ROOT, 'src/index.js'));

// ── 서버의 실제 라우트 수집
const routes = [];
const prefixOf = (re) => {
  const p = re.source.replace('^\\/', '/').replace('\\/?(?=\\/|$)', '').replace(/\\\//g, '/').replace(/\$$/, '').replace('(?:/(?=$))?', '');
  return (p === '/' || p === '^') ? '' : p;
};
(function walk(stack, prefix) {
  for (const layer of stack) {
    if (layer.route) {
      for (const m of Object.keys(layer.route.methods)) routes.push({ method: m.toUpperCase(), path: (prefix + layer.route.path).replace(/\/$/, '') || '/' });
    } else if (layer.name === 'router' && layer.handle.stack) {
      walk(layer.handle.stack, prefix + prefixOf(layer.regexp));
    }
  }
})(app._router.stack, '');
const matchers = routes.map(r => ({
  method: r.method,
  re: new RegExp('^' + r.path.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/:\w+\??/g, '[^/]+').replace(/\*/g, '.*') + '/?$'),
}));
// 라우터가 아니라 미들웨어로 붙은 경로 (Swagger UI)
const MOUNTED = ['/api/docs'];
const exists = (method, p) => {
  const clean = p.split('?')[0].replace(/\/$/, '') || '/';
  if (MOUNTED.some(m => clean === m || clean.startsWith(m + '/'))) return true;
  return matchers.some(m => (m.method === method || m.method === '_ALL') && m.re.test(clean));
};

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const placeholder = (p) => p.replace(/\$\{[^}]*\}|\{[^}]*\}|<[^>]*>|:[A-Za-z_]\w*/g, 'X');
const problems = [];
let checkedPaths = 0, checkedEnvs = 0;

// ── 1-a) 문서의 "METHOD /경로" 와 curl 예시
const DOCS = ['README.md', 'docs/README.md', 'docs/01-DESIGN.md', 'docs/02-PLANNING.md', 'docs/03-INFRASTRUCTURE.md',
  'docs/04-INSTALLATION.md', 'docs/05-USAGE.md', 'docs/06-API-REFERENCE.md', 'docs/KNOWN-ISSUES.md', 'CONTRIBUTING.md', 'SECURITY.md'];
for (const f of DOCS.filter(d => fs.existsSync(path.join(ROOT, d)))) {
  read(f).split('\n').forEach((line, i) => {
    const found = [];
    for (const m of line.matchAll(/\b(GET|POST|PUT|PATCH|DELETE)\s+(?:https?:\/\/[^/\s]+)?(\/(?:api|healthz|health|track|metrics|admin)[^\s`"'|)\\]*)/g)) found.push([m[1], m[2]]);
    for (const m of line.matchAll(/curl[^\n]*?-X\s+(GET|POST|PUT|PATCH|DELETE)[^\n]*?(?:localhost:\d+|https?:\/\/[^/\s]+)(\/[^\s"'\\]+)/g)) found.push([m[1], m[2]]);
    for (const [method, p] of found) {
      checkedPaths++;
      if (!exists(method, placeholder(p))) problems.push(`${f}:${i + 1}  서버에 없는 경로: ${method} ${p}`);
    }
  });
}

// ── 1-b) SDK·CLI·관리 화면이 호출하는 경로
const callers = [
  ['sdk/NotificationClient.js',   /\.(get|post|put|patch|delete)\(\s*[`'"](\/[^`'"]*)/g],
  ['cli/notif-admin.js',          /\.(get|post|put|patch|delete)\(\s*[`'"](\/[^`'"]*)/g],
  ['sdk/NotificationClientV2.js', /\.(GET|POST|PUT|PATCH|DELETE)\(\s*[`'"](\/[^`'"]*)/g],
  ['sdk/NotificationClientV3.js', /this\._(get|post|put|patch|del|delete)\(\s*[`'"](\/[^`'"]*)/g],
  ['src/admin/dashboard.html',    /\b(GET|POST|PUT|PATCH|DEL|DELETE)\(\s*[`'"](\/api[^`'"]*)/g],
];
for (const [f, re] of callers) {
  if (!fs.existsSync(path.join(ROOT, f))) continue;
  const src = read(f);
  for (const m of src.matchAll(re)) {
    const method = m[1].toUpperCase().replace(/^DEL$/, 'DELETE');
    // 경로 끝에 쿼리 문자열을 이어 붙이는 템플릿(`/api/x${qs}`)은 경로까지만 본다
    const p = placeholder(m[2].replace(/([^/])\$\{.*$/, '$1').replace(/\?.*$/, ''));
    checkedPaths++;
    if (!exists(method, p)) problems.push(`${f}:${src.slice(0, m.index).split('\n').length}  서버에 없는 경로: ${method} ${m[2]}`);
  }
}

// ── 2) 환경 변수
const codeEnv = new Set();
(function collect(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') collect(p); continue; }
    if (!e.name.endsWith('.js')) continue;
    for (const m of fs.readFileSync(p, 'utf8').matchAll(/process\.env(?:\.|\[['"])([A-Z][A-Z0-9_]+)/g)) codeEnv.add(m[1]);
  }
})(path.join(ROOT, 'src'));
['cli', 'scripts'].forEach(d => fs.readdirSync(path.join(ROOT, d)).filter(n => n.endsWith('.js')).forEach(n => {
  for (const m of read(`${d}/${n}`).matchAll(/process\.env(?:\.|\[['"])([A-Z][A-Z0-9_]+)/g)) codeEnv.add(m[1]);
}));
// 서버 코드가 아니라 docker-compose·셸이 쓰는 값
const NOT_SERVER = new Set(['GRAFANA_PASSWORD', 'TZ', 'API_KEY', 'BASE_URL', 'BACKUP_DIR', 'DATE', 'MASTER_API_KEY_FILE']);
for (const f of ['.env.example', 'docs/04-INSTALLATION.md']) {
  read(f).split('\n').forEach((line, i) => {
    const m = /^\s*#?\s*([A-Z][A-Z0-9_]{2,})=/.exec(line);
    if (!m || NOT_SERVER.has(m[1])) return;
    checkedEnvs++;
    if (!codeEnv.has(m[1])) problems.push(`${f}:${i + 1}  코드가 읽지 않는 환경 변수: ${m[1]}`);
  });
}

fs.rmSync(tmp, { recursive: true, force: true });
if (problems.length) {
  console.error(`문서 점검 실패: ${problems.length}건`);
  problems.forEach(p => console.error('  ✗ ' + p));
  process.exit(1);
}
console.log(`문서 점검: 경로 ${checkedPaths}건 · 환경 변수 ${checkedEnvs}건 모두 일치 (서버 라우트 ${routes.length}개 기준)`);
process.exit(0);
