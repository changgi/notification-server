// src/utils/readOnlySql.js
// 운영자가 직접 적은 SQL(대시보드 위젯, 커스텀 지표)을 실행하는 유일한 통로.
//
// 직접 적은 SQL 은 테넌트 구분 없이 DB 전체를 읽을 수 있다. 그래서
//   - 운영자 키로, default 테넌트에만 둘 수 있고 (만드는 쪽에서 확인)
//   - 실행은 읽기 전용 연결로, 조회 한 문장만 허용한다.
// 이전에는 admin 범위의 키(테넌트 키 포함)가 SQL 을 등록할 수 있었고 쓰기 가능한 연결로 실행되어,
// 다른 테넌트의 데이터를 읽거나 `DELETE … RETURNING` 으로 지울 수 있었다.
'use strict';
const Database = require('better-sqlite3');
const DB_PATH  = require('../db/dbPath');

/** 조회(SELECT/WITH) 로 시작하는 문장인가 */
const looksLikeQuery = (sql) => /^\s*(select|with)\b/i.test(String(sql || ''));

/**
 * @param {string} sql        조회 한 문장
 * @param {Array}  [params]   바인딩 값
 * @param {number} [maxRows]  돌려줄 최대 행 수
 */
function runReadOnly(sql, params = [], maxRows = 1000) {
  if (!looksLikeQuery(sql)) throw new Error('조회(SELECT) 문만 실행할 수 있습니다');
  const ro = new Database(DB_PATH, { readonly: true });
  try {
    const stmt = ro.prepare(sql);               // 문장이 둘 이상이면 여기서 오류
    if (!stmt.reader) throw new Error('조회(SELECT) 문만 실행할 수 있습니다');
    const rows = [];
    for (const row of stmt.iterate(...params)) { rows.push(row); if (rows.length >= maxRows) break; }
    return rows;
  } finally { ro.close(); }
}

/** 직접 적은 SQL 을 둘 수 있는 요청인가: 운영자 키 + default 테넌트 */
const mayUseCustomSql = (req) => !!(req && req.apiKey && req.apiKey.isOperator && (req.tenantId || 'default') === 'default');

module.exports = { runReadOnly, looksLikeQuery, mayUseCustomSql };
