// src/services/announce.js
// 발송 성공을 이벤트 버스에 알린다 (분석·여정·스트리밍 등이 구독한다).
// 전송은 이미 끝난 뒤이므로, 여기서 난 오류가 발송 결과를 '실패'로 뒤집어서는 안 된다.
// 실패로 기록되면 호출한 쪽이 재시도해서 같은 메시지가 두 번 나간다.
'use strict';
const logger = require('../utils/logger');

let bus;
function announceSent(channel, recipients) {
  try {
    bus = bus || require('../eventbus/eventBus');
    bus.publish('send.success', { channel, recipient: [].concat(recipients).join(',') });
  } catch (err) {
    logger.warn('[EventBus] send.success 알림 실패 (발송은 성공)', { error: err.message });
  }
}

module.exports = { announceSent };
