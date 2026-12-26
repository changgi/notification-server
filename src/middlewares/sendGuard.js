// src/middlewares/sendGuard.js
// 직접 발송(API 한 번 호출 = 발송)의 공통 관문.
//   1) 수신거부한 주소로는 보내지 않는다.
//   2) 테넌트의 일간 발송 한도를 넘기지 않는다.
// 브로드캐스트·예약 발송은 각자의 실행 경로에서 같은 검사를 한다.
'use strict';
const { isOptedOut } = require('../services/optOutGate');
const { checkDailyLimit } = require('../tenant/tenantService');
const { currentTenantId } = require('../tenant/tenantContext');
const logger = require('../utils/logger');

const asList = (v) => (v == null ? [] : (Array.isArray(v) ? v : String(v).split(','))).map(x => String(x).trim()).filter(Boolean);

/**
 * @param {'SMS'|'EMAIL'|'KAKAO'} channel
 * @param {string|string[]} recipients  받는 사람 (이메일이면 to·cc·bcc 를 모두 넘긴다)
 * @returns {null | { status: number, body: object }}  null 이면 보내도 된다
 */
function checkSend(channel, recipients) {
  const list = asList(recipients);
  const blockChannel = channel === 'EMAIL' ? 'EMAIL' : 'SMS';   // 수신거부 목록은 문자 계열을 SMS 로 관리
  const blocked = list.filter(addr => isOptedOut(addr, blockChannel));
  if (blocked.length) {
    logger.warn('수신거부 대상 발송 차단', { channel, count: blocked.length });
    return { status: 403, body: { success: false, code: 'BLOCKED_RECIPIENT', errorCode: 'BLOCKED_RECIPIENT', message: '수신거부 처리된 수신자가 포함되어 있습니다', blocked } };
  }
  try {
    checkDailyLimit(currentTenantId(), channel, list.length || 1);
  } catch (err) {
    return { status: 429, body: { success: false, code: 'QUOTA_EXCEEDED', errorCode: 'QUOTA_EXCEEDED', message: err.message } };
  }
  // /api/quota/plans 로 정한 시간·일·월 한도
  const quota = require('../quota/quotaService').checkQuota(currentTenantId(), channel, list.length || 1);
  if (!quota.allowed) {
    return { status: 429, body: { success: false, code: 'QUOTA_EXCEEDED', errorCode: 'QUOTA_EXCEEDED', message: quota.reason } };
  }
  return null;
}

/** Express 미들웨어 형태: req.body 의 to (필요하면 cc, bcc) 를 검사한다. */
function sendGuard(channel, fields = ['to']) {
  return (req, res, next) => {
    const recipients = fields.flatMap(f => asList(req.body && req.body[f]));
    if (!recipients.length) return next();          // 필수값 검증은 뒤의 핸들러가 한다
    const denied = checkSend(channel, recipients);
    if (denied) return res.status(denied.status).json(denied.body);
    next();
  };
}

module.exports = { checkSend, sendGuard };
