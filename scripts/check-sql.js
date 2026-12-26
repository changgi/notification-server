#!/usr/bin/env node
// SQL 전수 점검: 소스의 모든 db.prepare(...) 문을 뽑아, 서버가 실제로 만든 스키마에
// 대고 준비(prepare)해 본다. 없는 테이블·컬럼을 참조하면 SQLite 가 바로 오류를 낸다.
// 실행하지 않고 준비만 하므로 데이터는 바뀌지 않는다.
//
//   npm run check:sql
//
// 한계: ${...} 로 조립되는 부분은 자리표시자로 바꿔 넣어 검사한다. 그래서 조립 결과에
// 따라 달라지는 오류는 놓칠 수 있고, 조립부 때문에 검사할 수 없는 문장은 '건너뜀'으로 센다.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'notif-sql-'));
process.env.DB_PATH = path.join(tmp, 'schema.db');
process.env.NODE_ENV = 'test';              // 서버를 listen 하지 않고 스키마만 만든다
process.env.LOG_LEVEL = 'error';
process.env.MASTER_API_KEY = process.env.MASTER_API_KEY || 'check-sql-only';
const logger = require(path.join(ROOT, 'src/utils/logger'));
logger.transports.forEach((t) => { t.silent = true; });
require(path.join(ROOT, 'src/index.js'));
const Database = require('better-sqlite3');
const db = new Database(process.env.DB_PATH);

// prepare( 뒤의 문자열 리터럴 하나를 읽는다. 템플릿의 ${...} 는 '\u0000' 로 표시해 둔다.
function readLiteral(src, i) {
  while (/\s/.test(src[i])) i++;
  const q = src[i];
  if (q !== '`' && q !== "'" && q !== '"') return null;
  let out = '';
  for (i++; i < src.length; i++) {
    const c = src[i];
    if (c === '\\') { out += src[i + 1] === 'n' ? '\n' : src[i + 1]; i++; continue; }
    if (c === q) return { sql: out, end: i + 1 };
    if (q === '`' && c === '$' && src[i + 1] === '{') {
      let depth = 1; i += 2;
      for (; i < src.length && depth; i++) { if (src[i] === '{') depth++; else if (src[i] === '}') depth--; }
      i--; out += '\u0000'; continue;
    }
    out += c;
  }
  return null;
}

function walk(dir, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc); else if (e.name.endsWith('.js')) acc.push(p);
  }
  return acc;
}

// 조립부(${...})를 문맥에 맞는 자리표시자로 바꾼 후보들을 차례로 시도한다
const FILLERS = ['1=1', '', 'id', "'x'", '1', 'id=1', 'WHERE 1=1'];
function tryPrepare(sql) {
  if (!sql.includes('\u0000')) { db.prepare(sql); return 'ok'; }
  let last;
  for (const f of FILLERS) {
    try { db.prepare(sql.split('\u0000').join(f)); return 'ok'; } catch (e) { last = e; }
  }
  // 자리표시자에 따라 문법 오류가 먼저 나기도 한다. 한 번이라도 "없는 컬럼/테이블"이 나왔고
  // 그 이름이 자리표시자(id)에서 온 것이 아니면 조립부와 무관한 진짜 오류로 본다.
  for (const f of FILLERS) {
    try { db.prepare(sql.split('\u0000').join(f)); } catch (e) {
      const m = /no such (?:column|table): (\S+)/.exec(e.message);
      if (m && m[1] !== 'id' && m[1] !== 'x') throw e;
    }
  }
  return 'skipped';
}

let ok = 0, skipped = 0;
const failures = [];
for (const file of walk(path.join(ROOT, 'src'))) {
  const src = fs.readFileSync(file, 'utf8');
  const re = /\.prepare\(/g;
  let m;
  while ((m = re.exec(src))) {
    const lit = readLiteral(src, m.index + m[0].length);
    if (!lit || !/^\s*(SELECT|INSERT|UPDATE|DELETE|WITH|REPLACE)\b/i.test(lit.sql)) continue;
    const line = src.slice(0, m.index).split('\n').length;
    try { (tryPrepare(lit.sql) === 'ok') ? ok++ : skipped++; }
    catch (e) { failures.push({ where: `${path.relative(ROOT, file)}:${line}`, error: e.message, sql: lit.sql.replace(/\s+/g, ' ').replace(/\u0000/g, '${…}').slice(0, 110) }); }
  }
}
db.close();
fs.rmSync(tmp, { recursive: true, force: true });

console.log(`SQL 점검: 통과 ${ok} · 건너뜀 ${skipped} (조립 쿼리) · 실패 ${failures.length}`);
for (const f of failures) console.log(`  ✗ ${f.where}  ${f.error}\n      ${f.sql}`);
process.exit(failures.length ? 1 : 0);
