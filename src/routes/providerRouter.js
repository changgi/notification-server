// src/routes/providerRouter.js  (v17)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  listConfigs, setConfig, deleteConfig,
  route, getMetrics, getProviderHealth, resetProviderHealth,
} = require('../providerrouter/providerRouter');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

/** GET /api/providers — 프로바이더 설정 목록 */
router.get('/', (req, res) => {
  res.json({ success: true, data: listConfigs(req.tenantId) });
});

/** GET /api/providers/health — 실시간 상태 */
router.get('/health', (req, res) => {
  res.json({ success: true, data: getProviderHealth() });
});

/** GET /api/providers/metrics?channel=EMAIL&last=24 */
router.get('/metrics', (req, res) => {
  const data = getMetrics(req.tenantId, req.query);
  res.json({ success: true, data });
});

/**
 * GET /api/providers/route?channel=EMAIL&strategy=priority
 * 라우팅 결과 미리보기 (실제 발송 없음)
 */
router.get('/route', (req, res) => {
  const { channel, strategy = 'priority', ...context } = req.query;
  if (!channel) return res.status(400).json({ success: false, message: 'channel 필수' });
  const result = route(channel, context, req.tenantId, strategy);
  res.json({ success: true, data: result });
});

/**
 * PUT /api/providers
 * { channel, provider, priority?, weight?, costPerK?, maxPerMin?, conditions? }
 */
router.put('/', (req, res) => {
  try {
    const cfg = setConfig({ tenantId: req.tenantId, ...req.body });
    res.json({ success: true, data: cfg });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/** DELETE /api/providers/:channel/:provider */
router.delete('/:channel/:provider', (req, res) => {
  deleteConfig(req.tenantId, req.params.channel, req.params.provider);
  res.json({ success: true, message: '삭제됨' });
});

/**
 * POST /api/providers/:channel/:provider/reset
 * 프로바이더 상태 초기화 (circuit breaker 해제)
 */
router.post('/:channel/:provider/reset', (req, res) => {
  const result = resetProviderHealth(req.params.channel.toUpperCase(), req.params.provider);
  res.json({ success: true, data: result });
});

module.exports = router;
