// src/routes/journey.js  (v31)
'use strict';

const express = require('express');
const router  = express.Router();
const { recordTouchpoint, getJourney, compareJourneys, getStats } = require('../journey/journeyService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

router.get('/stats', (req, res) => res.json({ success: true, data: getStats(req.tenantId) }));

router.get('/:recipient', (req, res) => {
  const data = getJourney(req.tenantId, req.params.recipient, req.query);
  res.json({ success: true, data });
});

router.post('/compare', (req, res) => {
  const { recipients = [], days = 30 } = req.body;
  if (!recipients.length) return res.status(400).json({ success: false, message: 'recipients 필수' });
  const data = compareJourneys(req.tenantId, recipients, { days });
  res.json({ success: true, data });
});

router.post('/touchpoint', (req, res) => {
  recordTouchpoint({ tenantId: req.tenantId, ...req.body });
  res.json({ success: true });
});

module.exports = router;


// src/routes/abAnalytics.js  (v31)
const express2 = require('express');
const router2  = express2.Router();
const { analyze, autoApplyWinner, getHistory, getStats: getABStats } = require('../abanalytics/abAnalyticsService');
const { requireApiKey: req2 } = require('../auth/apiKeyAuth');

router2.use(req2('admin'));

router2.get('/stats', (req, res) => res.json({ success: true, data: getABStats(req.tenantId) }));

router2.get('/:testId/analyze', (req, res) => {
  const result = analyze(parseInt(req.params.testId), req.tenantId);
  if (!result) return res.status(404).json({ success: false, message: 'A/B 테스트 없음' });
  if (result.error) return res.status(400).json({ success: false, message: result.error });
  res.json({ success: true, data: result });
});

router2.get('/:testId/history', (req, res) => {
  res.json({ success: true, data: getHistory(parseInt(req.params.testId)) });
});

router2.post('/:testId/auto-apply', async (req, res) => {
  const result = await autoApplyWinner(parseInt(req.params.testId), req.tenantId, req.body);
  res.json({ success: true, data: result });
});

module.exports.journeyRouter    = router;
module.exports.abAnalyticsRouter = router2;
