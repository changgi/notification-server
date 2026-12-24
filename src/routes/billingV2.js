// src/routes/billingV2.js  (v33)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  getSubscription, changePlan, recordUsage, getUsage,
  generateInvoice, listInvoices, addCredit, getCreditBalance,
  getDashboard, getStats, PRICING_PLANS,
} = require('../billingv2/billingV2Service');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

router.get('/plans',     (req, res) => res.json({ success: true, data: PRICING_PLANS }));
router.get('/stats',     (req, res) => res.json({ success: true, data: getStats(req.tenantId) }));
router.get('/dashboard', (req, res) => res.json({ success: true, data: getDashboard(req.tenantId) }));
router.get('/subscription', (req, res) => res.json({ success: true, data: getSubscription(req.tenantId) }));
router.get('/usage',     (req, res) => res.json({ success: true, data: getUsage(req.tenantId, req.query.period) }));
router.get('/invoices',  (req, res) => { const r = listInvoices(req.tenantId, req.query); res.json({ success: true, ...r }); });
router.get('/credit',    (req, res) => res.json({ success: true, data: { balance: getCreditBalance(req.tenantId) } }));

router.put('/plan', (req, res) => {
  try {
    const sub = changePlan(req.tenantId, req.body.plan);
    res.json({ success: true, data: sub });
  } catch (err) { res.status(400).json({ success: false, message: err.message }); }
});

router.post('/invoice', (req, res) => {
  const inv = generateInvoice(req.tenantId, req.body.period);
  res.json({ success: true, data: inv });
});

router.post('/usage', (req, res) => {
  const { channel, quantity = 1 } = req.body;
  if (!channel) return res.status(400).json({ success: false, message: 'channel 필수' });
  recordUsage(req.tenantId, channel, quantity);
  res.json({ success: true });
});

router.post('/credit', (req, res) => {
  const { amount, reason, expiresInDays } = req.body;
  if (!amount) return res.status(400).json({ success: false, message: 'amount 필수' });
  const result = addCredit(req.tenantId, amount, reason, expiresInDays);
  res.json({ success: true, data: result });
});

module.exports = router;
