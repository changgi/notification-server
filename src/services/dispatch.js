// src/services/dispatch.js
// 자동화(캠페인 빌더, 규칙 DSL 등)가 메시지를 보낼 때 쓰는 공용 함수.
// 직접 발송 API 와 같은 규칙을 적용한다: 수신거부·일간 한도 확인 → 발송 이력 기록 → 전송 → 결과 기록.
// 예외를 던지지 않고 결과를 돌려주므로, 호출하는 쪽은 ok 값으로 성공 여부를 판단한다.
'use strict';
const { logRepo } = require('../db/repository');
const { checkSend } = require('../middlewares/sendGuard');
const { runAsTenant } = require('../tenant/tenantContext');

/**
 * @param {object} m
 * @param {'EMAIL'|'SMS'} m.channel
 * @param {string} m.to
 * @param {string} [m.subject]   이메일 제목
 * @param {string} [m.content]   본문 (SMS 본문 / 이메일 text)
 * @param {string} [m.html]      이메일 HTML 본문
 * @param {string} [m.provider]  이메일 발송 수단 (기본 smtp)
 * @returns {Promise<{ ok: boolean, logId?: number, skipped?: boolean, error?: string }>}
 */
async function dispatch({ channel, to, subject, content, html, provider, tenantId, isRetry, track, onLog }) {
  // 요청 밖(예약 실행, 외부에서 들어온 웹훅 등)에서는 어느 테넌트의 발송인지 명시해야 한다
  if (tenantId) return runAsTenant(tenantId, () => dispatch({ channel, to, subject, content, html, provider, isRetry, track, onLog }));

  const ch = String(channel || '').toUpperCase();
  if (ch !== 'EMAIL' && ch !== 'SMS') return { ok: false, error: `지원하지 않는 채널: ${channel}` };
  if (!to) return { ok: false, error: '수신자 없음' };

  const denied = checkSend(ch, to);
  if (denied) return { ok: false, skipped: true, error: denied.body.message };

  const emailProvider = provider || 'smtp';
  const logId = logRepo.create({
    type: ch, provider: ch === 'SMS' ? 'sens' : emailProvider,
    recipient: to, subject: ch === 'EMAIL' ? subject : null, content: content || html || '',
  });
  if (onLog) { try { onLog(logId); } catch { /* 호출한 쪽의 부가 기록 실패가 발송을 막지 않게 */ } }
  // track: 열람 픽셀과 클릭 추적 링크를 넣는다 (TRACKING_ENABLED 일 때만 실제로 바뀐다)
  if (track && ch === 'EMAIL' && html) {
    html = require('../tracking/trackingService').injectTracking(html, logId, require('../tenant/tenantContext').currentTenantId()).html;
  }
  try {
    const result = ch === 'SMS'
      ? await require('./smsService').sendSms({ to, content: content || '' })
      : await require('./emailService').sendEmail({ to, subject, html, text: content, provider: emailProvider });
    logRepo.updateResult(logId, { status: 'success', requestId: result && result.requestId, messageId: result && result.messageId });
    return { ok: true, logId, result };
  } catch (err) {
    logRepo.updateResult(logId, { status: 'failed', errorMsg: err.message });
    // 재발송 규칙이 이 실패를 보고 다음 시도를 등록한다. 재발송 자체의 실패는 재발송 실행기가 원래 건 기준으로 처리한다.
    if (!isRetry && err.code !== 'BLOCKED_RECIPIENT') require('./announce').announceFailed({ channel: ch, recipient: to, errorMsg: err.message, logId });
    return { ok: false, logId, error: err.message };
  }
}

/**
 * dispatch 와 같지만 실패하면 예외를 던지고, 성공하면 발송사 응답(+ logId)을 돌려준다.
 * 단계별 성공·실패를 예외로 구분하는 자동화(대체 발송 체인, 플로우, 재시도 등)에서 쓴다.
 */
async function send(message) {
  const r = await dispatch(message);
  if (!r.ok) {
    const err = new Error(r.error || '발송 실패');
    if (r.skipped) err.code = 'SEND_BLOCKED';
    err.logId = r.logId;
    throw err;
  }
  return { ...(r.result || {}), logId: r.logId };
}

module.exports = { dispatch, send };
