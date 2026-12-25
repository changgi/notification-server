// src/services/dispatch.js
// 자동화(캠페인 빌더, 규칙 DSL 등)가 메시지를 보낼 때 쓰는 공용 함수.
// 직접 발송 API 와 같은 규칙을 적용한다: 수신거부·일간 한도 확인 → 발송 이력 기록 → 전송 → 결과 기록.
// 예외를 던지지 않고 결과를 돌려주므로, 호출하는 쪽은 ok 값으로 성공 여부를 판단한다.
'use strict';
const { logRepo } = require('../db/repository');
const { checkSend } = require('../middlewares/sendGuard');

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
async function dispatch({ channel, to, subject, content, html, provider }) {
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
  try {
    const result = ch === 'SMS'
      ? await require('./smsService').sendSms({ to, content: content || '' })
      : await require('./emailService').sendEmail({ to, subject, html, text: content, provider: emailProvider });
    logRepo.updateResult(logId, { status: 'success', requestId: result && result.requestId, messageId: result && result.messageId });
    return { ok: true, logId };
  } catch (err) {
    logRepo.updateResult(logId, { status: 'failed', errorMsg: err.message });
    return { ok: false, logId, error: err.message };
  }
}

module.exports = { dispatch };
