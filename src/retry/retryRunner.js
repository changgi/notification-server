// src/retry/retryRunner.js
// 재발송 규칙이 등록해 둔 재발송(retry_executions, status='pending')을 실제로 보낸다.
// 서버가 주기적으로 runPendingRetries() 를 부른다. (이전에는 등록만 되고 아무도 실행하지 않았다)
//
// 재발송도 직접 발송과 같은 규칙(수신거부·한도·이력)을 따르도록 dispatch 로 보낸다.
// 재발송이 또 실패하면 원래 발송 건(log_id) 기준으로 다음 시도를 등록하므로 max_attempts 에서 멈춘다.
'use strict';
const db = require('../db/database');
const logger = require('../utils/logger');
const { dispatch } = require('../services/dispatch');
const { processPendingRetries, handleSendFailure } = require('./retryRuleService');
const { findAlternateAddress } = require('../contacts/alternateAddress');

async function runPendingRetries() {
  return processPendingRetries(async (exec) => {
    const original = db.prepare('SELECT type, subject, content FROM send_logs WHERE id = ? AND tenant_id = ?').get(exec.log_id, exec.tenant_id);
    if (!original) throw new Error(`원래 발송 건 #${exec.log_id} 을 찾을 수 없습니다`);

    const channel = String(exec.channel || original.type).toUpperCase();
    // 다른 채널로 대체하는 규칙이면 같은 사람의 그 채널 주소를 연락처에서 찾는다
    let to = exec.recipient;
    if (channel !== String(original.type).toUpperCase()) {
      to = findAlternateAddress(exec.tenant_id, exec.recipient, channel);
      if (!to) throw new Error(`${channel} 로 대체할 주소를 연락처에서 찾지 못했습니다`);
    }
    const r = await dispatch({
      channel, to, tenantId: exec.tenant_id, isRetry: true,
      subject: original.subject || '알림',
      content: channel === 'SMS' ? original.content : undefined,
      html: channel === 'EMAIL' ? original.content : undefined,
    });
    if (!r.ok) {
      // 수신거부·한도 때문에 막힌 것은 다시 시도해도 같으므로 다음 시도를 만들지 않는다
      const err = new Error(r.error || '재발송 실패');
      if (!r.skipped) {
        err.afterMark = () => handleSendFailure({ id: exec.log_id, tenantId: exec.tenant_id, channel: original.type, recipient: exec.recipient, errorMsg: r.error || '' });
      }
      throw err;
    }
    logger.info('[RetryRule] 재발송 성공', { execId: exec.id, logId: exec.log_id, newLogId: r.logId });
  });
}

module.exports = { runPendingRetries };
