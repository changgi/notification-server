// src/db/connection.js
// 서비스 모듈이 better-sqlite3 대신 불러 쓰는 DB 생성자. 쓰는 법은 같다:
//
//   const Database = require('../db/connection');
//   const db = new Database(DB_PATH);  …  db.close();
//
// 다른 점은 하나다. 앱의 DB 파일(DB_PATH)을 열면 프로세스에 하나뿐인 공유 연결을 돌려주고, close() 는 아무 일도 하지 않는다.
//
// 왜: 서비스 함수들은 불릴 때마다 연결을 새로 열고 닫는다. SQLite 는 연결을 열 때마다 스키마 전체(표·인덱스 400여 개)를
// 다시 읽으므로 조회 한 번에 1ms 넘게 걸렸다(공유 연결에서는 0.005ms). 대부분의 API 에서 이것이 가장 큰 비용이었다.
// better-sqlite3 는 동기식이라 한 연결을 여러 요청이 나눠 써도 문장이 섞이지 않는다.
//
// 읽기 전용 연결이나 다른 파일은 지금까지처럼 따로 열리고 실제로 닫힌다.
'use strict';
require('./bindBooleans');
const RealDatabase = require('better-sqlite3');
const path = require('path');
const DB_PATH = require('./dbPath');

let shared = null;
let handle = null;

function openShared() {
  if (shared && shared.open) return shared;
  shared = new RealDatabase(DB_PATH);
  shared.pragma('journal_mode = WAL');
  shared.pragma('foreign_keys = ON');
  shared.pragma('busy_timeout = 5000');   // 워커 등 다른 프로세스가 쓰는 동안 잠깐 기다린다
  return shared;
}

function sharedHandle() {
  if (handle) return handle;
  handle = new Proxy({}, {
    get(_target, prop) {
      if (prop === 'close') return closeNoop;
      const db = openShared();
      const value = db[prop];
      return typeof value === 'function' ? value.bind(db) : value;
    },
    has(_target, prop) { return prop in openShared(); },
  });
  return handle;
}
function closeNoop() { return handle; }

function isAppDb(file, options) {
  if (typeof file !== 'string' || file === ':memory:' || file === '') return false;
  if (options && (options.readonly || options.fileMustExist || options.nativeBinding || options.timeout !== undefined)) return false;
  return path.resolve(file) === DB_PATH;
}

/** better-sqlite3 의 Database 와 같은 방식으로 쓴다: new Database(file, options) */
function Database(file, options) {
  if (isAppDb(file, options)) return sharedHandle();
  return new RealDatabase(file, options);
}

/** 프로세스를 끝낼 때 공유 연결을 정리한다 (WAL 을 본 파일에 합친 뒤 닫는다). */
Database.closeShared = function closeShared() {
  if (shared && shared.open) {
    try { shared.pragma('wal_checkpoint(TRUNCATE)'); } catch { /* 다른 프로세스가 쓰는 중이면 건너뛴다 */ }
    shared.close();
  }
  shared = null;
};
Database.SqliteError = RealDatabase.SqliteError;

module.exports = Database;
