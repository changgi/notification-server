// src/routes/webhooks.js
const express = require('express');
const router = express.Router();
const { requireApiKey, requireOperator } = require('../auth/apiKeyAuth');
const crypto = require('crypto');
const { webhookRepo, logRepo } = require('../db/repository');
const logger = require('../utils/logger');

// 웹훅 본문 원문. 앞단의 express.json() 이 이미 본문을 객체로 바꿔 놓았으면 verify 콜백이
// 남긴 req.rawBody 를 쓴다 (서명 검증과 JSON 파싱 모두 손대지 않은 원문으로 해야 한다).
function rawBodyOf(req) {
  if (req.rawBody) return Buffer.isBuffer(req.rawBody) ? req.rawBody.toString('utf8') : String(req.rawBody);
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
  if (typeof req.body === 'string') return req.body;
  return JSON.stringify(req.body === undefined ? {} : req.body);
}

// ─────────────────────────────────────────────
// 네이버 SENS Webhook
// POST /api/webhooks/sens
//
// 네이버 콘솔 > SENS > 서비스 > 결과 수신 URL 설정
// ─────────────────────────────────────────────
router.post('/sens', express.raw({ type: '*/*' }), (req, res) => {
  let payload;
  try {
    payload = JSON.parse(rawBodyOf(req));
  } catch {
    return res.status(400).json({ message: 'Invalid JSON' });
  }

  const logId = webhookRepo.create({
    source: 'sens',
    eventType: payload.statusName || 'unknown',
    payload,
  });

  logger.info('SENS Webhook 수신', {
    logId,
    requestId: payload.requestId,
    statusCode: payload.statusCode,
    statusName: payload.statusName,
  });

  // 발송 이력 상태 업데이트
  if (payload.requestId) {
    try {
      // requestId로 로그 조회 후 업데이트
      const stmt = require('../db/database').prepare(
        `SELECT id FROM send_logs WHERE request_id = ? ORDER BY created_at DESC LIMIT 1`
      );
      const row = stmt.get(payload.requestId);
      if (row) {
        const isSuccess = ['success', 'COMPLETED'].includes(payload.statusName);
        logRepo.updateResult(row.id, {
          status: isSuccess ? 'success' : 'failed',
          requestId: payload.requestId,
          errorMsg: isSuccess ? null : payload.statusName,
        });
      }
    } catch (err) {
      logger.error('SENS Webhook 이력 업데이트 실패', { error: err.message });
    }
  }

  webhookRepo.markProcessed(logId);
  res.json({ message: 'ok' });
});

// ─────────────────────────────────────────────
// SendGrid Event Webhook
// POST /api/webhooks/sendgrid
//
// SendGrid > Settings > Mail Settings > Event Webhook
// ─────────────────────────────────────────────
router.post('/sendgrid', express.raw({ type: 'application/json' }), (req, res) => {
  // SendGrid 는 이벤트 배열을 application/json 으로 보낸다. 앞단 json 파서를 거쳤으면
  // 원문은 req.rawBody 에 있다 — 서명도 파싱도 이 원문으로 한다.
  const raw = rawBodyOf(req);

  // SendGrid 서명 검증 (선택사항 - SENDGRID_WEBHOOK_KEY 설정 시 활성화)
  if (process.env.SENDGRID_WEBHOOK_KEY) {
    const signature = req.headers['x-twilio-email-event-webhook-signature'];
    const timestamp = req.headers['x-twilio-email-event-webhook-timestamp'];
    const payload = timestamp + raw;
    const hmac = crypto
      .createHmac('sha256', process.env.SENDGRID_WEBHOOK_KEY)
      .update(payload)
      .digest('base64');

    // 서명 비교는 상수 시간으로 한다 (앞자리부터 비교하며 시간이 새는 것을 막는다)
    const given = Buffer.from(String(signature || ''));
    const expected = Buffer.from(hmac);
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
      logger.warn('SendGrid Webhook 서명 불일치');
      return res.status(403).json({ message: 'Invalid signature' });
    }
  }

  let events;
  try {
    events = JSON.parse(raw);
  } catch {
    return res.status(400).json({ message: 'Invalid JSON' });
  }

  if (!Array.isArray(events)) events = [events];

  events.forEach(event => {
    const logId = webhookRepo.create({
      source: 'sendgrid',
      eventType: event.event,
      payload: event,
    });

    logger.info('SendGrid Webhook 이벤트', {
      logId,
      event: event.event,
      email: event.email,
      messageId: event.sg_message_id,
    });

    // 발송 이력 업데이트
    if (event.sg_message_id) {
      try {
        const stmt = require('../db/database').prepare(
          `SELECT id FROM send_logs WHERE message_id LIKE ? ORDER BY created_at DESC LIMIT 1`
        );
        const row = stmt.get(`${event.sg_message_id.split('.')[0]}%`);
        if (row) {
          const successEvents = ['delivered', 'open', 'click'];
          const failEvents = ['bounce', 'dropped', 'spamreport', 'unsubscribe'];
          let status = null;
          if (successEvents.includes(event.event)) status = 'success';
          if (failEvents.includes(event.event)) status = 'failed';

          if (status) {
            logRepo.updateResult(row.id, {
              status,
              messageId: event.sg_message_id,
              errorMsg: status === 'failed' ? event.reason || event.event : null,
            });
          }
        }
      } catch (err) {
        logger.error('SendGrid Webhook 이력 업데이트 실패', { error: err.message });
      }
    }

    webhookRepo.markProcessed(logId);
  });

  res.json({ message: 'ok' });
});

// ─────────────────────────────────────────────
// AWS SES / SNS Webhook
// POST /api/webhooks/ses
//
// AWS SNS > Topic > Subscription > HTTPS endpoint 설정
// ─────────────────────────────────────────────
router.post('/ses', express.json({ type: ['application/json', 'text/plain'] }), async (req, res) => {
  const body = req.body;
  const messageType = req.headers['x-amz-sns-message-type'];

  // SNS 구독 확인 (최초 1회)
  if (messageType === 'SubscriptionConfirmation') {
    const axios = require('axios');
    // 이 경로는 인증 없이 열려 있다. 본문의 주소를 그대로 호출하면 누구든 서버가 임의의 주소로
    // 요청을 보내게 할 수 있으므로, AWS SNS 의 구독 확인 주소 형식일 때만 호출한다.
    let confirmUrl;
    try { confirmUrl = new URL(String(body && body.SubscribeURL)); } catch { confirmUrl = null; }
    const isSns = confirmUrl && confirmUrl.protocol === 'https:' && !confirmUrl.username && !confirmUrl.port
      && /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/.test(confirmUrl.hostname);
    if (!isSns) {
      logger.warn('SNS 구독 확인 주소가 AWS SNS 형식이 아니어서 무시합니다', { host: confirmUrl && confirmUrl.hostname });
      return res.status(400).json({ success: false, message: 'SubscribeURL 이 AWS SNS 주소가 아닙니다' });
    }
    try {
      await axios.get(confirmUrl.href, { maxRedirects: 0, timeout: 5000 });
      logger.info('SNS 구독 확인 완료', { topicArn: body.TopicArn });
    } catch (err) {
      logger.error('SNS 구독 확인 실패', { error: err.message });
    }
    return res.json({ message: 'subscription confirmed' });
  }

  if (messageType === 'Notification') {
    let notification;
    try {
      notification = typeof body.Message === 'string' ? JSON.parse(body.Message) : body.Message;
    } catch {
      notification = body;
    }

    const logId = webhookRepo.create({
      source: 'ses',
      eventType: notification.notificationType || notification.eventType,
      payload: notification,
    });

    logger.info('AWS SES Webhook 이벤트', {
      logId,
      type: notification.notificationType,
    });

    // Bounce / Complaint 처리
    const nType = notification.notificationType;
    if (['Bounce', 'Complaint'].includes(nType)) {
      const recipients =
        nType === 'Bounce'
          ? notification.bounce?.bouncedRecipients?.map(r => r.emailAddress) || []
          : notification.complaint?.complainedRecipients?.map(r => r.emailAddress) || [];

      logger.warn(`SES ${nType} 발생`, { recipients });
      // 여기서 수신 거부 목록 DB 저장 등 추가 처리 가능
    }

    webhookRepo.markProcessed(logId);
  }

  res.json({ message: 'ok' });
});

// ─────────────────────────────────────────────
// Webhook 수신 이력 조회
// GET /api/webhooks?source=sens&processed=0
// ─────────────────────────────────────────────
router.get('/', requireApiKey('admin'), requireOperator, (req, res) => {   // 수신(POST)은 공개, 이력 조회는 인증 필요
  const { source, processed, page, limit } = req.query;
  const result = webhookRepo.findAll({
    source,
    processed: processed !== undefined ? processed === '1' : undefined,
    page: Number(page) || 1,
    limit: Number(limit) || 20,
  });
  res.json({ success: true, ...result });
});

module.exports = router;
