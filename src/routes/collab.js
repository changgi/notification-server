// src/routes/collab.js  (v26)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  createAlert, listAlerts, getAlert,
  acknowledge, resolve, mute, assign, escalate,
  addComment, subscribe,
  createEscalationRule, listEscalationRules, checkEscalations,
  getStats,
} = require('../collab/collabService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

/** GET /api/collab/stats */
router.get('/stats', (req, res) => {
  res.json({ success: true, data: getStats(req.tenantId) });
});

/** GET /api/collab/alerts */
router.get('/alerts', (req, res) => {
  const result = listAlerts({ tenantId: req.tenantId, ...req.query });
  res.json({ success: true, ...result });
});

/** GET /api/collab/alerts/:id */
router.get('/alerts/:id', (req, res) => {
  const a = getAlert(parseInt(req.params.id));
  if (!a) return res.status(404).json({ success: false, message: '알림 없음' });
  res.json({ success: true, data: a });
});

/**
 * POST /api/collab/alerts
 * { title, body, severity?, source?, assignee?, team?, mentions?, tags? }
 */
router.post('/alerts', (req, res) => {
  try {
    const a = createAlert({ tenantId: req.tenantId, ...req.body });
    res.status(201).json({ success: true, data: a });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/** POST /api/collab/alerts/:id/ack */
router.post('/alerts/:id/ack', (req, res) => {
  const a = acknowledge(parseInt(req.params.id), req.apiKeyName || 'api');
  res.json({ success: true, data: a });
});

/** POST /api/collab/alerts/:id/resolve */
router.post('/alerts/:id/resolve', (req, res) => {
  const a = resolve(parseInt(req.params.id), req.apiKeyName || 'api', req.body.note);
  res.json({ success: true, data: a });
});

/** POST /api/collab/alerts/:id/mute */
router.post('/alerts/:id/mute', (req, res) => {
  const result = mute(parseInt(req.params.id), req.body.minutes || 60);
  res.json({ success: true, data: result });
});

/** POST /api/collab/alerts/:id/assign */
router.post('/alerts/:id/assign', (req, res) => {
  const result = assign(parseInt(req.params.id), req.body.assignee);
  res.json({ success: true, data: result });
});

/** POST /api/collab/alerts/:id/escalate */
router.post('/alerts/:id/escalate', (req, res) => {
  const result = escalate(parseInt(req.params.id));
  res.json({ success: true, data: result });
});

/**
 * POST /api/collab/alerts/:id/comments
 * { author, body, mentions? }
 */
router.post('/alerts/:id/comments', (req, res) => {
  try {
    const c = addComment(parseInt(req.params.id), { tenantId: req.tenantId, ...req.body });
    res.status(201).json({ success: true, data: c });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/** POST /api/collab/subscribe */
router.post('/subscribe', (req, res) => {
  const result = subscribe(req.tenantId, req.body.userId, req.body);
  res.json({ success: true, data: result });
});

/** GET /api/collab/escalation-rules */
router.get('/escalation-rules', (req, res) => {
  res.json({ success: true, data: listEscalationRules(req.tenantId) });
});

/** POST /api/collab/escalation-rules */
router.post('/escalation-rules', (req, res) => {
  try {
    const r = createEscalationRule({ tenantId: req.tenantId, ...req.body });
    res.status(201).json({ success: true, data: r });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/** POST /api/collab/escalation-rules/check */
router.post('/escalation-rules/check', async (req, res) => {
  const escalated = checkEscalations(req.tenantId);
  res.json({ success: true, data: { escalated } });
});

module.exports = router;
