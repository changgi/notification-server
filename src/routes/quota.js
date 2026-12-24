// src/routes/quota.js  (v12)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  listPlans, setPlan, deletePlan,
  getUsage, getAllUsage, checkQuota,
  listAlerts, getUsageHistory,
} = require('../quota/quotaService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

/** GET /api/quota/plans — 플랜 목록 */
router.get('/plans', (req, res) => {
  res.json({ success: true, data: listPlans(req.tenantId) });
});

/**
 * PUT /api/quota/plans
 * { channel, dailyLimit?, monthlyLimit?, hourlyLimit?, alertPct? }
 */
router.put('/plans', (req, res) => {
  try {
    const plan = setPlan({ tenantId: req.tenantId, ...req.body });
    res.json({ success: true, data: plan });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/** DELETE /api/quota/plans/:channel */
router.delete('/plans/:channel', (req, res) => {
  deletePlan(req.tenantId, req.params.channel);
  res.json({ success: true, message: '삭제됨' });
});

/** GET /api/quota/usage — 전체 현황 */
router.get('/usage', (req, res) => {
  res.json({ success: true, data: getAllUsage(req.tenantId) });
});

/** GET /api/quota/usage/:channel — 채널별 상세 */
router.get('/usage/:channel', (req, res) => {
  const data = getUsage(req.tenantId, req.params.channel);
  res.json({ success: true, data });
});

/**
 * GET /api/quota/usage/:channel/history
 * ?periodType=daily&last=30
 */
router.get('/usage/:channel/history', (req, res) => {
  const data = getUsageHistory({
    tenantId  : req.tenantId,
    channel   : req.params.channel,
    periodType: req.query.periodType || 'daily',
    last      : parseInt(req.query.last || '30'),
  });
  res.json({ success: true, data });
});

/**
 * GET /api/quota/check?channel=EMAIL&count=100
 * 발송 전 할당량 사전 확인
 */
router.get('/check', (req, res) => {
  const result = checkQuota(req.tenantId, req.query.channel || 'EMAIL', parseInt(req.query.count || '1'));
  res.json({ success: true, ...result });
});

/** GET /api/quota/alerts — 경고 이력 */
router.get('/alerts', (req, res) => {
  const result = listAlerts({ tenantId: req.tenantId, ...req.query });
  res.json({ success: true, ...result });
});

module.exports = router;
