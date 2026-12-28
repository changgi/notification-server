// tests/connection.test.js
// 서비스들이 쓰는 DB 연결이 하나로 공유되는지 확인한다.
// 이전에는 서비스 함수가 불릴 때마다 SQLite 파일을 새로 열었다. 표가 400개가 넘는 스키마를 연결마다 다시 읽느라
// 조회 한 번에 1ms 넘게 걸렸고, 이것이 대부분의 API 에서 가장 큰 비용이었다.
const path = require('path');
const fs = require('fs');
require('../src/db/database');   // 기본 표 생성
const Database = require('../src/db/connection');
const DB_PATH = require('../src/db/dbPath');
const RealDatabase = require('better-sqlite3');

test('같은 DB 파일은 몇 번을 열어도 한 연결을 쓴다', () => {
  const a = new Database(DB_PATH);
  const b = new Database(DB_PATH);
  a.exec('CREATE TEMP TABLE _shared_probe (x INTEGER)');      // TEMP 표는 그 연결에서만 보인다
  a.prepare('INSERT INTO _shared_probe VALUES (?)').run(7);
  expect(b.prepare('SELECT x FROM _shared_probe').get()).toEqual({ x: 7 });
  a.exec('DROP TABLE _shared_probe');
});

test('close() 를 불러도 공유 연결은 닫히지 않는다', () => {
  const a = new Database(DB_PATH);
  a.close();
  expect(a.open).toBe(true);
  expect(a.prepare('SELECT 1 AS one').get()).toEqual({ one: 1 });
  const b = new Database(DB_PATH);
  b.close(); b.close();
  expect(new Database(DB_PATH).prepare('SELECT 2 AS two').get()).toEqual({ two: 2 });
});

test('트랜잭션·pragma·exec 가 그대로 동작한다', () => {
  const db = new Database(DB_PATH);
  db.exec('CREATE TABLE IF NOT EXISTS _conn_probe (id INTEGER PRIMARY KEY, v TEXT)');
  const insert = db.prepare('INSERT INTO _conn_probe(v) VALUES(?)');
  db.transaction((items) => items.forEach(v => insert.run(v)))(['a', 'b']);
  expect(() => db.transaction(() => { insert.run('c'); throw new Error('되돌리기'); })()).toThrow('되돌리기');
  expect(db.prepare('SELECT v FROM _conn_probe ORDER BY id').all().map(r => r.v)).toEqual(['a', 'b']);
  expect(db.inTransaction).toBe(false);
  expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
  expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
  db.exec('DROP TABLE _conn_probe');
  db.close();
});

test('읽기 전용이나 다른 파일은 따로 열리고 실제로 닫힌다', () => {
  const ro = new Database(DB_PATH, { readonly: true });
  expect(() => ro.exec('CREATE TABLE _nope (x)')).toThrow(/readonly/i);
  ro.close();
  expect(ro.open).toBe(false);

  const other = path.join(path.dirname(DB_PATH), `other-${process.pid}.db`);
  const o = new Database(other);
  o.exec('CREATE TABLE t (x)');
  o.close();
  expect(o.open).toBe(false);
  for (const f of [other, `${other}-wal`, `${other}-shm`]) fs.rmSync(f, { force: true });
});

test('서비스 모듈은 better-sqlite3 를 직접 열지 않고 공유 연결을 쓴다', () => {
  const root = path.join(__dirname, '../src');
  const allowed = new Set(['db/connection.js', 'db/bindBooleans.js', 'utils/readOnlySql.js']);
  const offenders = [];
  (function walk(dir) {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) { walk(full); continue; }
      if (!name.endsWith('.js')) continue;
      const rel = path.relative(root, full);
      if (!allowed.has(rel) && /require\(['"]better-sqlite3['"]\)/.test(fs.readFileSync(full, 'utf8'))) offenders.push(rel);
    }
  })(root);
  expect(offenders).toEqual([]);
});

test('연결을 새로 여는 것보다 훨씬 빠르다 (조회 300번)', () => {
  const time = (fn) => { const t = process.hrtime.bigint(); for (let i = 0; i < 300; i++) fn(); return Number(process.hrtime.bigint() - t) / 1e6; };
  const fresh  = time(() => { const d = new RealDatabase(DB_PATH); d.prepare('SELECT COUNT(*) AS c FROM send_logs').get(); d.close(); });
  const shared = time(() => { const d = new Database(DB_PATH); d.prepare('SELECT COUNT(*) AS c FROM send_logs').get(); d.close(); });
  expect(shared).toBeLessThan(fresh / 5);
});
