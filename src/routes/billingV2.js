// src/routes/billingV2.js  (v33)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  getSubscription, changePlan, recordUsage, getUsage,
  generateInvoice, listInvoices, addCredit, getCreditBalance,
  getDashboard, getStats, PRICING_PLANS, isValidPeriod, BILLABLE_CHANNELS,
} = require('../billingv2/billingV2Service');
const { requireApiKey, requireOperator } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

router.get('/plans',     (req, res) => res.json({ success: true, data: PRICING_PLANS }));
router.get('/stats',     (req, res) => res.json({ success: true, data: getStats(req.tenantId) }));
router.get('/dashboard', (req, res) => res.json({ success: true, data: getDashboard(req.tenantId) }));
router.get('/subscription', (req, res) => res.json({ success: true, data: getSubscription(req.tenantId) }));
router.get('/usage',     (req, res) => res.json({ success: true, data: getUsage(req.tenantId, req.query.period) }));
router.get('/invoices',  (req, res) => { const r = listInvoices(req.tenantId, req.query); res.json({ success: true, ...r }); });
router.get('/credit',    (req, res) => res.json({ success: true, data: { balance: getCreditBalance(req.tenantId) } }));

// 요금에 영향을 주는 변경(플랜·크레딧·사용량 수동 기록)은 운영자만 할 수 있다.
// 테넌트 키로 허용하면 테넌트가 스스로 플랜을 올리거나 크레딧을 채울 수 있다.
router.put('/plan', requireOperator, (req, res) => {
  try {
    const sub = changePlan(req.tenantId, req.body.plan);
    res.json({ success: true, data: sub });
  } catch (err) { res.status(400).json({ success: false, message: err.message }); }
});

router.post('/invoice', (req, res) => {
  const { period } = req.body;
  if (period !== undefined && !isValidPeriod(period)) return res.status(400).json({ success: false, message: 'period 는 YYYY-MM 형식이어야 합니다' });
  const inv = generateInvoice(req.tenantId, period);
  res.json({ success: true, data: inv });
});

router.post('/usage', requireOperator, (req, res) => {
  const { channel, quantity = 1 } = req.body;
  if (!channel) return res.status(400).json({ success: false, message: 'channel 필수' });
  if (!BILLABLE_CHANNELS.includes(String(channel).toUpperCase())) return res.status(400).json({ success: false, message: `channel 은 ${BILLABLE_CHANNELS.join(', ')} 중 하나여야 합니다` });
  if (!Number.isInteger(quantity) || quantity <= 0) return res.status(400).json({ success: false, message: 'quantity 는 1 이상의 정수여야 합니다' });
  recordUsage(req.tenantId, channel, quantity);
  res.json({ success: true });
});

router.post('/credit', requireOperator, (req, res) => {
  const { amount, reason, expiresInDays } = req.body;
  if (amount === undefined || amount === null) return res.status(400).json({ success: false, message: 'amount 필수' });
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) return res.status(400).json({ success: false, message: 'amount 는 0 보다 큰 숫자여야 합니다' });
  if (expiresInDays !== undefined && (!Number.isInteger(expiresInDays) || expiresInDays <= 0)) return res.status(400).json({ success: false, message: 'expiresInDays 는 1 이상의 정수여야 합니다' });
  const result = addCredit(req.tenantId, amount, reason, expiresInDays);
  res.json({ success: true, data: result });
});

module.exports = router;
