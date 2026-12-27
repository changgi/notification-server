// src/contacts/alternateAddress.js
// "이메일이 안 되면 문자로" 같은 채널 전환에는 같은 사람의 다른 채널 주소가 필요하다.
// 발송 건에는 주소 하나만 있으므로 연락처에서 찾는다:
//   1) 그 주소의 연락처 variables 에 phone(문자·카카오) / email(이메일) 값이 있으면 그것
//   2) 없으면, 같은 이름으로 등록된 대상 채널 연락처가 정확히 하나일 때 그 주소
// 찾지 못하면 null — 엉뚱한 사람에게 보내는 것보다 전환하지 않는 편이 낫다.
'use strict';
const db = require('../db/database');

function findAlternateAddress(tenantId, address, targetChannel) {
  const channel = String(targetChannel || '').toUpperCase();
  if (!address || !channel) return null;
  const rows = db.prepare('SELECT name, channel, address, variables FROM contacts WHERE tenant_id = ? AND lower(address) = lower(?) AND is_active = 1')
    .all(tenantId, String(address));
  const key = channel === 'EMAIL' ? 'email' : 'phone';
  for (const row of rows) {
    let vars = {};
    try { vars = JSON.parse(row.variables || '{}') || {}; } catch { /* 형식이 깨진 값은 무시 */ }
    if (typeof vars[key] === 'string' && vars[key].trim()) return vars[key].trim();
  }
  for (const row of rows) {
    if (!row.name) continue;
    const same = db.prepare('SELECT address FROM contacts WHERE tenant_id = ? AND name = ? AND channel = ? AND is_active = 1 LIMIT 2')
      .all(tenantId, row.name, channel);
    if (same.length === 1) return same[0].address;
  }
  return null;
}

module.exports = { findAlternateAddress };
