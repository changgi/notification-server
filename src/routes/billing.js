// src/routes/billing.js  (v16)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  listPlans, setPlan, deletePlan,
  generateInvoice, listInvoices, getInvoice, updateInvoiceStatus, voidInvoice,
  getBillingSummary, previewBilling,
} = require('../billing/billingService');
const { requireApiKey, requireOperator } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

/** GET /api/billing/summary */
router.get('/summary', (req, res) => {
  res.json({ success: true, data: getBillingSummary(req.tenantId) });
});

// ── 단가 플랜 ─────────────────────────────────────────────────────
/** GET /api/billing/plans */
router.get('/plans', (req, res) => {
  res.json({ success: true, data: listPlans(req.tenantId) });
});

/**
 * PUT /api/billing/plans
 * { channel, unitPrice, freeTier?, currency? }
 */
// 단가·인보이스 생성·상태 변경은 운영자만 할 수 있다.
// 테넌트 키로 허용하면 테넌트가 자기 단가를 0 으로 만들거나 인보이스를 스스로 수납 처리할 수 있다.
router.put('/plans', requireOperator, (req, res) => {
  try {
    const plan = setPlan({ tenantId: req.tenantId, ...req.body });
    res.json({ success: true, data: plan });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/** DELETE /api/billing/plans/:channel */
router.delete('/plans/:channel', requireOperator, (req, res) => {
  deletePlan(req.tenantId, req.params.channel);
  res.json({ success: true, message: '삭제됨' });
});

// ── 인보이스 ──────────────────────────────────────────────────────
/** GET /api/billing/invoices */
router.get('/invoices', (req, res) => {
  const result = listInvoices({ tenantId: req.tenantId, ...req.query });
  res.json({ success: true, ...result });
});

/** GET /api/billing/invoices/:id */
router.get('/invoices/:id', (req, res) => {
  const inv = getInvoice(parseInt(req.params.id));
  if (!inv) return res.status(404).json({ success: false, message: '인보이스 없음' });
  res.json({ success: true, data: inv });
});

/**
 * POST /api/billing/invoices/generate
 * { periodStart, periodEnd, taxRate?, notes? }
 */
router.post('/invoices/generate', requireOperator, async (req, res) => {
  try {
    const { periodStart, periodEnd, ...opts } = req.body;
    if (!periodStart || !periodEnd)
      return res.status(400).json({ success: false, message: 'periodStart, periodEnd 필수' });
    const inv = await generateInvoice(req.tenantId, periodStart, periodEnd, opts);
    res.status(201).json({ success: true, data: inv });
  } catch (err) {
    res.status(err.status || 400).json({ success: false, message: err.message });
  }
});

/**
 * PATCH /api/billing/invoices/:id/status
 * { status: 'issued'|'paid'|'overdue'|'void', paidAt? }
 */
router.patch('/invoices/:id/status', requireOperator, (req, res) => {
  try {
    const inv = updateInvoiceStatus(parseInt(req.params.id), req.body.status, req.body);
    if (!inv) return res.status(404).json({ success: false, message: '인보이스 없음' });
    res.json({ success: true, data: inv });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
});

/** DELETE /api/billing/invoices/:id — void */
router.delete('/invoices/:id', requireOperator, (req, res) => {
  try {
    const inv = voidInvoice(parseInt(req.params.id));
    if (!inv) return res.status(404).json({ success: false, message: '인보이스 없음' });
    res.json({ success: true, message: '무효화됨' });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/billing/preview?periodStart=YYYY-MM-DD&periodEnd=YYYY-MM-DD
 * 청구 전 사용량 미리보기
 */
router.get('/preview', (req, res) => {
  const { periodStart, periodEnd } = req.query;
  if (!periodStart || !periodEnd)
    return res.status(400).json({ success: false, message: 'periodStart, periodEnd 필수' });
  try {
    const data = previewBilling(req.tenantId, periodStart, periodEnd);
    res.json({ success: true, data });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
});

module.exports = router;
