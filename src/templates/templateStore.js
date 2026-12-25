// src/templates/templateStore.js
// 다른 모듈(AI 작성, 마켓플레이스, GraphQL)이 templates 테이블에 템플릿을 만들 때 쓰는 공용 함수.
// templates 의 실제 컬럼은 type / content 이고 type 은 SMS·EMAIL·BOTH 만 허용하며,
// name 은 테넌트 안에서 유일해야 한다. 그 규칙을 한곳에서 맞춘다.
'use strict';

function channelToType(channel) {
  const ch = String(channel || 'EMAIL').toUpperCase();
  if (ch === 'EMAIL') return 'EMAIL';
  if (['SMS', 'LMS', 'MMS', 'KAKAO'].includes(ch)) return 'SMS';   // 문자 계열 본문
  return 'BOTH';
}

// 같은 이름이 있으면 "이름 (2)", "이름 (3)" … 으로 비켜 간다
function uniqueName(db, tenantId, name) {
  const exists = db.prepare('SELECT 1 FROM templates WHERE tenant_id = ? AND name = ?');
  if (!exists.get(tenantId, name)) return name;
  for (let n = 2; ; n++) {
    const candidate = `${name} (${n})`;
    if (!exists.get(tenantId, candidate)) return candidate;
  }
}

/**
 * @param {import('better-sqlite3').Database} db 열려 있는 연결
 * @returns {number} 생성된 템플릿 id
 */
function insertTemplate(db, { tenantId = 'default', name, channel, subject, body }) {
  if (!name) throw new Error('name 필수');
  if (!body) throw new Error('body(content) 필수');
  return db.prepare('INSERT INTO templates(tenant_id, name, type, subject, content) VALUES(?,?,?,?,?)')
    .run(tenantId, uniqueName(db, tenantId, name), channelToType(channel), subject || null, body).lastInsertRowid;
}

module.exports = { insertTemplate, channelToType };
