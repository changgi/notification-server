// src/db/bindBooleans.js
// SQLite 에는 불리언 타입이 없고, better-sqlite3 는 true/false 를 바인딩하면
// "SQLite3 can only bind numbers, strings, bigints, buffers, and null" 로 실패한다.
// 수정 API 에 { "isActive": false } 처럼 JSON 불리언을 보내면 이 오류로 500 이 났다
// (요청 값을 그대로 SQL 에 넘기는 수정 함수가 여러 모듈에 있다).
//
// 모듈마다 고치는 대신 바인딩 직전 한 곳에서 true → 1, false → 0 으로 바꾼다.
// 원래 실패하던 값만 바꾸므로 기존 동작에는 영향이 없다.
'use strict';
const Database = require('better-sqlite3');

const PATCHED = Symbol.for('notification-server.bindBooleans');

function coerce(value) {
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (Array.isArray(value)) return value.some(v => typeof v === 'boolean') ? value.map(v => (typeof v === 'boolean' ? (v ? 1 : 0) : v)) : value;
  // 이름 붙인 파라미터 객체. (prototype 을 직접 비교하지 않는다 — 다른 실행 컨텍스트에서 만든 객체도 같은 꼴이면 처리한다)
  if (value && typeof value === 'object' && !Buffer.isBuffer(value) && Object.prototype.toString.call(value) === '[object Object]') {
    let copy = null;
    for (const key of Object.keys(value)) {
      if (typeof value[key] === 'boolean') { copy = copy || { ...value }; copy[key] = value[key] ? 1 : 0; }
    }
    return copy || value;
  }
  return value;
}

function install() {
  const probe = new Database(':memory:');
  const proto = Object.getPrototypeOf(probe.prepare('SELECT 1'));
  probe.close();
  if (proto[PATCHED]) return;
  for (const method of ['run', 'get', 'all', 'iterate', 'bind']) {
    const original = proto[method];
    if (typeof original !== 'function') continue;
    proto[method] = function boundWithBooleans(...args) {
      for (let i = 0; i < args.length; i++) {
        const v = args[i];
        if (typeof v === 'boolean' || (v !== null && typeof v === 'object')) args[i] = coerce(v);
      }
      return original.apply(this, args);
    };
  }
  Object.defineProperty(proto, PATCHED, { value: true });
}

install();
module.exports = { install, coerce };
