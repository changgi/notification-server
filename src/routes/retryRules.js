// src/routes/retryRules.js  (v11)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  listRules, getRule, createRule, updateRule, deleteRule,
  listExecutions, getRuleStats,
} = require('../retry/retryRuleService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

/**
 * GET /api/retry-rules
 * 재발송 규칙 목록 + 누적 통계
 */
router.get('/', (req, res) => {
  res.json({ success: true, data: listRules(req.tenantId) });
});

/**
 * GET /api/retry-rules/stats
 * 전체 통계 (total, pending, sent, failed)
 */
router.get('/stats', (req, res) => {
  res.json({ success: true, data: getRuleStats(req.tenantId) });
});

/**
 * POST /api/retry-rules
 * {
 *   name, triggerChannel, triggerStatus?,
 *   errorPattern?, action, fallbackChannel?,
 *   delaySeconds?, maxAttempts?, priority?
 * }
 */
router.post('/', (req, res) => {
  try {
    const rule = createRule({ ...req.body, tenantId: req.tenantId });
    res.status(201).json({ success: true, data: rule });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/retry-rules/:id
 */
router.get('/:id', (req, res) => {
  const rule = getRule(parseInt(req.params.id));
  if (!rule) return res.status(404).json({ success: false, message: '규칙 없음' });
  res.json({ success: true, data: rule });
});

/**
 * PATCH /api/retry-rules/:id
 */
router.patch('/:id', (req, res) => {
  try {
    const rule = updateRule(parseInt(req.params.id), req.body);
    res.json({ success: true, data: rule });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * DELETE /api/retry-rules/:id
 */
router.delete('/:id', (req, res) => {
  try {
    deleteRule(parseInt(req.params.id));
    res.json({ success: true, message: '삭제됨' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/retry-rules/executions
 * 재발송 실행 이력 (ruleId?, status?, page, limit)
 */
router.get('/executions/list', (req, res) => {
  const result = listExecutions({ tenantId: req.tenantId, ...req.query });
  res.json({ success: true, ...result });
});

/**
 * GET /api/retry-rules/:id/executions
 * 특정 규칙의 실행 이력
 */
router.get('/:id/executions', (req, res) => {
  const result = listExecutions({
    tenantId: req.tenantId,
    ruleId  : parseInt(req.params.id),
    ...req.query,
  });
  res.json({ success: true, ...result });
});

module.exports = router;
