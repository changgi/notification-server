// src/routes/omnichannel.js  (v18)
'use strict';

const express = require('express');
const router  = express.Router();
const { send, sendBulk, listRequests, getStats } = require('../omnichannel/omnichannelService');
const { requireApiKey } = require('../auth/apiKeyAuth');
const { perKeyRateLimit } = require('../middlewares/perKeyRateLimit');

router.use(requireApiKey('admin'));

/** GET /api/omnichannel/stats */
router.get('/stats', (req, res) => {
  res.json({ success: true, data: getStats(req.tenantId) });
});

/** GET /api/omnichannel — 이력 목록 */
router.get('/', (req, res) => {
  const result = listRequests({ tenantId: req.tenantId, ...req.query });
  res.json({ success: true, ...result });
});

/**
 * POST /api/omnichannel/send
 * {
 *   recipient, channels: ['EMAIL','SMS'],
 *   subject?, content?, templateId?, variables?,
 *   strategy?: 'first_success'|'all'|'best_effort',
 *   category?
 * }
 */
router.post('/send', perKeyRateLimit('send'), async (req, res) => {
  try {
    const result = await send({ tenantId: req.tenantId, ...req.body });
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/omnichannel/send-bulk
 * {
 *   recipients: ['addr1', 'addr2'] or [{recipient,variables?},...],
 *   channels, subject?, content?, templateId?, variables?, strategy?
 * }
 */
router.post('/send-bulk', perKeyRateLimit('send'), async (req, res) => {
  try {
    const { recipients, ...opts } = req.body;
    if (!recipients?.length) return res.status(400).json({ success: false, message: 'recipients 필수' });
    const results = await sendBulk({ tenantId: req.tenantId, recipients, ...opts });
    const succeeded = results.filter(r => r.finalStatus === 'success' || r.finalStatus === 'partial').length;
    res.json({ success: true, data: results, summary: { total: results.length, succeeded, failed: results.length - succeeded } });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

module.exports = router;
