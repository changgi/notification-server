// src/routes/delivery.js  (v16)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  createReport, updateStatus, handleDlr,
  getReport, listReports, getDeliveryStats,
} = require('../delivery/deliveryService');
const { requireApiKey } = require('../auth/apiKeyAuth');

// ── 공개 DLR 수신 (공급자 → 서버, 인증 없이) ──────────────────────
/**
 * POST /api/delivery/dlr/:provider
 * 공급자(SENS·SendGrid·SES·Aligo)에서 배달 상태 콜백 수신
 */
router.post('/dlr/:provider', (req, res) => {
  // 발송사는 API Key 없이 호출한다. DLR_WEBHOOK_TOKEN 을 설정하면 발송사 콘솔에 등록하는 콜백 주소에
  // ?token=... 을 붙여(또는 X-Webhook-Token 헤더로) 같은 값을 보내야만 받아들인다. 설정하지 않으면
  // 메시지 ID 를 아는 누구나 배달 상태를 바꿀 수 있으므로 운영에서는 설정을 권한다.
  const expected = process.env.DLR_WEBHOOK_TOKEN;
  if (expected) {
    const given = String(req.query.token || req.get('x-webhook-token') || '');
    const a = Buffer.from(given), b = Buffer.from(expected);
    if (a.length !== b.length || !require('crypto').timingSafeEqual(a, b)) {
      return res.status(401).json({ success: false, message: '웹훅 토큰이 올바르지 않습니다' });
    }
  }
  const result = handleDlr(req.params.provider, req.body);
  res.json({ success: true, updated: !!result });
});

// ── 인증 필요 ──────────────────────────────────────────────────────
router.use(requireApiKey('admin'));

/** GET /api/delivery — 목록 */
router.get('/', (req, res) => {
  const result = listReports({ tenantId: req.tenantId, ...req.query });
  res.json({ success: true, ...result });
});

/** GET /api/delivery/stats — 통계 */
router.get('/stats', (req, res) => {
  const data = getDeliveryStats(req.tenantId, req.query);
  res.json({ success: true, data });
});

/** GET /api/delivery/:messageId — 단건 + 이벤트 이력 */
router.get('/:messageId', (req, res) => {
  const rep = getReport(req.params.messageId);
  if (!rep) return res.status(404).json({ success: false, message: '리포트 없음' });
  res.json({ success: true, data: rep });
});

/**
 * POST /api/delivery
 * { messageId?, logId?, channel, recipient, provider?, metadata? }
 */
router.post('/', (req, res) => {
  try {
    const rep = createReport({ ...req.body, tenantId: req.tenantId });
    res.status(201).json({ success: true, data: rep });
  } catch (err) {
    res.status(err.status || 400).json({ success: false, message: err.message });
  }
});

/**
 * PATCH /api/delivery/:messageId/status
 * { status, detail?, providerMsgId?, failReason? }
 */
router.patch('/:messageId/status', (req, res) => {
  const rep = updateStatus(req.params.messageId, req.body.status, req.body);
  if (!rep) return res.status(404).json({ success: false, message: '리포트 없음' });
  res.json({ success: true, data: rep });
});

module.exports = router;
