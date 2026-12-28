// src/services/announce.js
// 발송 성공을 이벤트 버스에 알린다 (분석·여정·스트리밍 등이 구독한다).
// 전송은 이미 끝난 뒤이므로, 여기서 난 오류가 발송 결과를 '실패'로 뒤집어서는 안 된다.
// 실패로 기록되면 호출한 쪽이 재시도해서 같은 메시지가 두 번 나간다.
'use strict';
const logger = require('../utils/logger');
const { currentTenantId } = require('../tenant/tenantContext');

let bus;
function announceSent(channel, recipients) {
  try {
    bus = bus || require('../eventbus/eventBus');
    const list = [].concat(recipients).filter(Boolean);
    // 구독자(사용량 집계, 아웃바운드 웹훅, 분석)가 어느 테넌트의 발송인지 알아야 한다
    // latencyMs: 발송사 호출에 걸린 시간 (SLA 평균 전송 시간에 쓰인다)
    const latencyMs = require('../providerrouter/measure').elapsedMs();
    bus.publish('send.success', { tenantId: currentTenantId(), channel, count: list.length || 1, recipient: list.join(','), latencyMs });
  } catch (err) {
    logger.warn('[EventBus] send.success 알림 실패 (발송은 성공)', { error: err.message });
  }
}

/** 발송 실패를 알린다. 재발송 규칙·아웃바운드 웹훅이 구독한다. */
function announceFailed({ channel, recipient, errorMsg, logId }) {
  try {
    bus = bus || require('../eventbus/eventBus');
    bus.publish('send.failed', { id: logId, tenantId: currentTenantId(), channel, recipient: [].concat(recipient).filter(Boolean).join(','), errorMsg: errorMsg || '' });
  } catch (err) {
    logger.warn('[EventBus] send.failed 알림 실패', { error: err.message });
  }
}

module.exports = { announceSent, announceFailed };
