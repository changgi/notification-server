// src/routes/streaming.js  (v28)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  createTopic, listTopics, publish, subscribeWebhook, listSubscriptions,
  getEvents, replay, getDlq, purgeExpired, getStats,
} = require('../streaming/streamingService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

router.get('/stats',   (req, res) => res.json({ success: true, data: getStats(req.tenantId) }));
router.get('/topics',  (req, res) => res.json({ success: true, data: listTopics(req.tenantId) }));
router.get('/subs',    (req, res) => res.json({ success: true, data: listSubscriptions(req.tenantId) }));
router.get('/dlq',     (req, res) => { const r = getDlq({ ...req.query, tenantId: req.tenantId }); res.json({ success: true, ...r }); });

router.post('/topics', (req, res) => {
  const t = createTopic({ tenantId: req.tenantId, ...req.body });
  res.status(201).json({ success: true, data: t });
});

router.get('/events/:topic', (req, res) => {
  const data = getEvents(req.params.topic, { tenantId: req.tenantId, ...req.query });
  res.json({ success: true, data, count: data.length });
});

router.post('/publish', async (req, res) => {
  try {
    const { topic, payload, headers, partition } = req.body;
    if (!topic) return res.status(400).json({ success: false, message: 'topic 필수' });
    const result = await publish(topic, payload, { tenantId: req.tenantId, headers, partition });
    res.json({ success: true, data: result });
  } catch (err) { res.status(400).json({ success: false, message: err.message }); }
});

router.post('/subscribe/webhook', async (req, res) => {
  try {
    const id = await subscribeWebhook({ ...req.body, tenantId: req.tenantId });
    res.status(201).json({ success: true, data: { subscriptionId: id } });
  } catch (err) { res.status(err.status || 400).json({ success: false, message: err.message }); }
});

router.post('/replay', async (req, res) => {
  try {
    const result = await replay(req.body.topic, { ...req.body, tenantId: req.tenantId });
    res.json({ success: true, data: result });
  } catch (err) { res.status(400).json({ success: false, message: err.message }); }
});

router.post('/purge', (req, res) => {
  const deleted = purgeExpired();
  res.json({ success: true, data: { deleted } });
});

module.exports = router;
