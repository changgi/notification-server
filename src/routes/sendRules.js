// src/routes/sendRules.js  (v18)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  listRules, getRule, createRule, updateRule, deleteRule,
  trigger, listExecutions, getStats,
} = require('../sendrules/sendRulesService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

/** GET /api/send-rules/stats */
router.get('/stats', (req, res) => {
  res.json({ success: true, data: getStats(req.tenantId) });
});

/** GET /api/send-rules */
router.get('/', (req, res) => {
  res.json({ success: true, data: listRules(req.tenantId) });
});

/** GET /api/send-rules/:id */
router.get('/:id', (req, res) => {
  const rule = getRule(parseInt(req.params.id));
  if (!rule) return res.status(404).json({ success: false, message: '규칙 없음' });
  res.json({ success: true, data: rule });
});

/** GET /api/send-rules/:id/executions */
router.get('/:id/executions', (req, res) => {
  const result = listExecutions(parseInt(req.params.id), req.query);
  res.json({ success: true, ...result });
});

/**
 * POST /api/send-rules
 * {
 *   name, triggerEvent, channels: ['EMAIL'],
 *   conditions?: [{key,op,value}],
 *   templateId?, subject?, content?,
 *   variablesMap?: { name: 'userName' },
 *   strategy?, delaySec?, cooldownSec?
 * }
 */
router.post('/', (req, res) => {
  try {
    const rule = createRule({ tenantId: req.tenantId, ...req.body });
    res.status(201).json({ success: true, data: rule });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/** PATCH /api/send-rules/:id */
router.patch('/:id', (req, res) => {
  const rule = updateRule(parseInt(req.params.id), req.body);
  if (!rule) return res.status(404).json({ success: false, message: '규칙 없음' });
  res.json({ success: true, data: rule });
});

/** DELETE /api/send-rules/:id */
router.delete('/:id', (req, res) => {
  deleteRule(parseInt(req.params.id));
  res.json({ success: true, message: '삭제됨' });
});

/**
 * POST /api/send-rules/trigger
 * { event, recipient, context?: {} }
 * 규칙 수동 트리거 (테스트용)
 */
router.post('/trigger', async (req, res) => {
  try {
    const { event, recipient, context = {} } = req.body;
    if (!event)     return res.status(400).json({ success: false, message: 'event 필수' });
    if (!recipient) return res.status(400).json({ success: false, message: 'recipient 필수' });
    const result = await trigger(event, recipient, context, req.tenantId);
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

module.exports = router;
