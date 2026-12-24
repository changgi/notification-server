// src/routes/rateLimitV2.js  (v30)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  check, listRules, createRule, deleteRule,
  addToAllowlist, removeFromAllowlist,
  getViolations, getStats,
} = require('../ratelimitv2/rateLimitV2Service');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

router.get('/stats',       (req, res) => res.json({ success: true, data: getStats(req.tenantId) }));
router.get('/rules',       (req, res) => res.json({ success: true, data: listRules(req.tenantId) }));
router.get('/violations',  (req, res) => { const r = getViolations({ tenantId: req.tenantId, ...req.query }); res.json({ success: true, ...r }); });

/** POST /api/rl/check — 제한 확인 테스트 */
router.post('/check', (req, res) => {
  const result = check({ tenantId: req.tenantId, ...req.body });
  res.json({ success: true, data: result });
});

router.post('/rules', (req, res) => {
  try {
    const r = createRule({ tenantId: req.tenantId, ...req.body });
    res.status(201).json({ success: true, data: r });
  } catch (err) { res.status(400).json({ success: false, message: err.message }); }
});

router.delete('/rules/:id', (req, res) => {
  deleteRule(parseInt(req.params.id));
  res.json({ success: true, message: '삭제됨' });
});

router.post('/allowlist', (req, res) => {
  addToAllowlist(req.tenantId, req.body.keyType || 'api_key', req.body.keyValue, req.body.reason);
  res.json({ success: true });
});

router.delete('/allowlist', (req, res) => {
  removeFromAllowlist(req.tenantId, req.body.keyType || 'api_key', req.body.keyValue);
  res.json({ success: true, message: '제거됨' });
});

module.exports = router;
