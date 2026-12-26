// src/routes/pipeline.js  (v24)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  listEndpoints, createEndpoint, updateEndpoint, deleteEndpoint,
  processIncoming, listEvents, getStats,
} = require('../inboundpipeline/pipelineService');
const { requireApiKey } = require('../auth/apiKeyAuth');

// ── 공개 수신 엔드포인트 (외부 서비스가 POST) ──────────────────────
/**
 * POST /api/pipeline/in/:slug
 * 외부 서비스(Stripe, Shopify, GitHub 등) → 내부 파이프라인
 */
router.post('/in/:slug', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
  // Content-Type 이 JSON 이면 앞단의 express.json() 이 이미 객체로 바꿔 놓는다. (그대로 toString 하면 "[object Object]")
  // 서명 검증에는 받은 그대로의 바이트가 필요하므로 원문(req.rawBody)을 쓴다.
  let payload, rawBody;
  if (Buffer.isBuffer(req.body)) {
    rawBody = req.body.toString();
    try { payload = JSON.parse(rawBody); } catch { payload = { raw: rawBody }; }
  } else {
    payload = req.body && typeof req.body === 'object' ? req.body : {};
    rawBody = req.rawBody ? req.rawBody.toString() : JSON.stringify(payload);
  }

  const result = await processIncoming(req.params.slug, payload, req.headers, rawBody);
  if (result.status === 'not_found')     return res.status(404).json({ error: 'endpoint not found' });
  if (result.status === 'unauthorized')  return res.status(401).json({ error: result.error });
  res.json({ received: true, status: result.status });
});

// ── 관리 API (인증 필요) ───────────────────────────────────────────
router.use(requireApiKey('admin'));

/** GET /api/pipeline/stats */
router.get('/stats', (req, res) => {
  res.json({ success: true, data: getStats(req.tenantId) });
});

/** GET /api/pipeline — 엔드포인트 목록 */
router.get('/', (req, res) => {
  res.json({ success: true, data: listEndpoints(req.tenantId) });
});

/** GET /api/pipeline/:id/events — 이벤트 이력 */
router.get('/:id/events', (req, res) => {
  const result = listEvents(parseInt(req.params.id), req.query);
  res.json({ success: true, ...result });
});

/**
 * POST /api/pipeline
 * {
 *   name, description?, slug?, source?,
 *   secret?, verifySignature?,
 *   actions: [{ type, params }],
 *   filters?: { "event_type": "payment_intent.succeeded" }
 * }
 *
 * 지원 액션 타입:
 *   send_email, send_sms, trigger_flow, trigger_rule,
 *   update_subscription, push_notification, log
 */
router.post('/', (req, res) => {
  try {
    const ep = createEndpoint({ tenantId: req.tenantId, ...req.body });
    res.status(201).json({ success: true, data: ep });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/** PATCH /api/pipeline/:id */
router.patch('/:id', (req, res) => {
  const ep = updateEndpoint(parseInt(req.params.id), req.body);
  if (!ep) return res.status(404).json({ success: false, message: '엔드포인트 없음' });
  res.json({ success: true, data: ep });
});

/** DELETE /api/pipeline/:id */
router.delete('/:id', (req, res) => {
  deleteEndpoint(parseInt(req.params.id));
  res.json({ success: true, message: '삭제됨' });
});

module.exports = router;
