// src/routes/prediction.js  (v27)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  predict, predictBulk, runBulkPrediction,
  getChurnRiskyRecipients, getSegment,
  getStats, getSegmentDistribution,
} = require('../prediction/predictionService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

router.get('/stats', (req, res) => res.json({ success: true, data: getStats(req.tenantId) }));
router.get('/segments', (req, res) => res.json({ success: true, data: getSegmentDistribution(req.tenantId) }));

router.get('/churn-risk', (req, res) => {
  const data = getChurnRiskyRecipients(req.tenantId, req.query);
  res.json({ success: true, data, count: data.length });
});

router.get('/segment/:label', (req, res) => {
  const data = getSegment(req.tenantId, req.params.label, req.query);
  res.json({ success: true, data, count: data.length });
});

router.get('/recipient', (req, res) => {
  const { recipient, channel = 'EMAIL' } = req.query;
  if (!recipient) return res.status(400).json({ success: false, message: 'recipient 필수' });
  const data = predict(req.tenantId, recipient, channel);
  res.json({ success: true, data });
});

router.post('/bulk', (req, res) => {
  const { recipients = [], channel = 'EMAIL' } = req.body;
  if (!recipients.length) return res.status(400).json({ success: false, message: 'recipients 필수' });
  const data = predictBulk(req.tenantId, recipients, channel);
  res.json({ success: true, data, count: data.length });
});

router.post('/run', (req, res) => {
  const { channel = 'EMAIL' } = req.body;
  const count = runBulkPrediction(req.tenantId, channel);
  res.json({ success: true, data: { updated: count } });
});

module.exports = router;
