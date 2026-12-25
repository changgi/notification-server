// src/services/optOutGate.js
// 수신거부 관문. 모든 발송 서비스(sendSms, sendEmail, 카카오)가 실제 전송 직전에 부른다.
// 라우트나 자동화 코드가 확인을 빠뜨려도 여기서 막히므로, 수신거부한 사람에게는
// 어떤 경로로도 발송되지 않는다.
//
// 운영자에게 보내는 시스템 메일(장애 알림, 정기 리포트)은 { system: true } 로 건너뛴다.
'use strict';
const { isBlocked } = require('../blocklist/blocklistService');

class RecipientBlockedError extends Error {
  constructor(blocked) {
    super('수신거부 처리된 수신자가 포함되어 있습니다');
    this.name = 'RecipientBlockedError';
    this.code = 'BLOCKED_RECIPIENT';
    this.blocked = blocked;
    this.response = { status: 403 };   // 라우트의 오류 처리가 HTTP 403 으로 옮긴다
  }
}

const asList = (v) => (v == null ? [] : (Array.isArray(v) ? v : String(v).split(','))).map(x => String(x).trim()).filter(Boolean);

/**
 * @param {'SMS'|'EMAIL'} channel  수신거부 목록의 채널 (카카오 등 문자 계열은 'SMS')
 * @param {...(string|string[])} recipients
 */
function assertNotBlocked(channel, ...recipients) {
  const blocked = recipients.flatMap(asList).filter(addr => isBlocked(addr, channel));
  if (blocked.length) throw new RecipientBlockedError(blocked);
}

module.exports = { assertNotBlocked, RecipientBlockedError };
