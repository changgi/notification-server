// src/routes/gdpr.js  (v21)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  createRequest, listRequests, getRequest,
  processDeleteRequest, processAccessRequest, rejectRequest,
  recordConsent, getConsents, checkConsent, getStats,
} = require('../gdpr/gdprService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

/** GET /api/gdpr/stats */
router.get('/stats', (req, res) => {
  res.json({ success: true, data: getStats(req.tenantId) });
});

/** GET /api/gdpr/requests */
router.get('/requests', (req, res) => {
  const result = listRequests({ tenantId: req.tenantId, ...req.query });
  res.json({ success: true, ...result });
});

/** GET /api/gdpr/requests/:id */
router.get('/requests/:id', (req, res) => {
  const req2 = getRequest(parseInt(req.params.id));
  if (!req2) return res.status(404).json({ success: false, message: '요청 없음' });
  res.json({ success: true, data: req2 });
});

/**
 * POST /api/gdpr/requests
 * { requestType, subject, reason? }
 */
router.post('/requests', (req, res) => {
  try {
    const r = createRequest({
      tenantId: req.tenantId, requestedBy: req.apiKeyName, ...req.body,
    });
    res.status(201).json({ success: true, data: r });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/** POST /api/gdpr/requests/:id/process — 삭제/접근 처리 */
router.post('/requests/:id/process', async (req, res) => {
  try {
    const r = getRequest(parseInt(req.params.id));
    if (!r) return res.status(404).json({ success: false, message: '요청 없음' });

    let result;
    if (r.request_type === 'delete' || r.request_type === 'restrict') {
      result = processDeleteRequest(r.id, req.apiKeyName);
    } else if (r.request_type === 'access' || r.request_type === 'portability') {
      result = processAccessRequest(r.id, req.apiKeyName);
    } else {
      return res.status(400).json({ success: false, message: `지원하지 않는 유형: ${r.request_type}` });
    }
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/** POST /api/gdpr/requests/:id/reject */
router.post('/requests/:id/reject', (req, res) => {
  const r = rejectRequest(parseInt(req.params.id), { reason: req.body.reason, actor: req.apiKeyName });
  res.json({ success: true, data: r });
});

// ── 동의 ──────────────────────────────────────────────────────────
/**
 * GET /api/gdpr/consents/:subject
 */
router.get('/consents/:subject', (req, res) => {
  const consents = getConsents(req.tenantId, req.params.subject);
  res.json({ success: true, data: consents });
});

/**
 * GET /api/gdpr/consents/:subject/:purpose/check
 */
router.get('/consents/:subject/:purpose/check', (req, res) => {
  const granted = checkConsent(req.tenantId, req.params.subject, req.params.purpose);
  res.json({ success: true, data: { granted } });
});

/**
 * POST /api/gdpr/consents
 * { subject, purpose, granted?, ipAddress?, consentText?, version? }
 */
router.post('/consents', (req, res) => {
  try {
    const con = recordConsent({ tenantId: req.tenantId, ...req.body });
    res.json({ success: true, data: con });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

module.exports = router;
