// src/routes/smartRetry.js  (v27)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  classifyFailure, enqueue, processRetries,
  listQueue, cancel, getStats,
} = require('../smartretry/smartRetryService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

router.get('/stats', (req, res) => res.json({ success: true, data: getStats(req.tenantId) }));

router.get('/', (req, res) => {
  const result = listQueue({ tenantId: req.tenantId, ...req.query });
  res.json({ success: true, ...result });
});

/**
 * POST /api/smart-retry/classify
 * { errorMsg } — 실패 분류만
 */
router.post('/classify', (req, res) => {
  const result = classifyFailure(req.body.errorMsg || '');
  res.json({ success: true, data: result });
});

/**
 * POST /api/smart-retry/enqueue
 * { channel, recipient, content, errorMsg, strategy?, maxAttempts? }
 */
router.post('/enqueue', (req, res) => {
  const result = enqueue({ tenantId: req.tenantId, ...req.body });
  res.json({ success: true, data: result });
});

/** POST /api/smart-retry/process — 대기 항목 처리 */
router.post('/process', async (req, res) => {
  const results = await processRetries(req.tenantId);
  res.json({ success: true, data: results, processed: results.length });
});

/** DELETE /api/smart-retry/:id — 취소 */
router.delete('/:id', (req, res) => {
  cancel(parseInt(req.params.id));
  res.json({ success: true, message: '취소됨' });
});

module.exports = router;
