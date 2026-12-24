// src/routes/templateVersions.js  (v20)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  listVersions, getVersion, getCurrentVersion,
  createVersion, submitForReview, approveVersion, rejectVersion,
  rollback, diff, getVersionStats,
} = require('../templateversion/templateVersionService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

/** GET /api/template-versions/stats */
router.get('/stats', (req, res) => {
  res.json({ success: true, data: getVersionStats(req.tenantId) });
});

/**
 * GET /api/template-versions/:templateId/list
 * 특정 템플릿의 버전 이력
 */
router.get('/:templateId/list', (req, res) => {
  const result = listVersions(parseInt(req.params.templateId), req.query);
  res.json({ success: true, ...result });
});

/**
 * GET /api/template-versions/:templateId/current
 * 현재 활성 버전
 */
router.get('/:templateId/current', (req, res) => {
  const v = getCurrentVersion(parseInt(req.params.templateId));
  res.json({ success: true, data: v });
});

/**
 * GET /api/template-versions/version/:id
 * 특정 버전 단건 (승인 이력 포함)
 */
router.get('/version/:id', (req, res) => {
  const v = getVersion(parseInt(req.params.id));
  if (!v) return res.status(404).json({ success: false, message: '버전 없음' });
  res.json({ success: true, data: v });
});

/**
 * GET /api/template-versions/diff/:id1/:id2
 * 두 버전 비교
 */
router.get('/diff/:id1/:id2', (req, res) => {
  try {
    const result = diff(parseInt(req.params.id1), parseInt(req.params.id2));
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/template-versions/:templateId
 * { name?, channel?, subject?, body?, variables?, changeNote?, autoApprove? }
 */
router.post('/:templateId', (req, res) => {
  try {
    const v = createVersion(parseInt(req.params.templateId), {
      tenantId: req.tenantId,
      createdBy: req.apiKeyName || 'api',
      ...req.body,
    });
    res.status(201).json({ success: true, data: v });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/template-versions/version/:id/submit
 * 검토 요청
 */
router.post('/version/:id/submit', (req, res) => {
  const v = submitForReview(parseInt(req.params.id), req.apiKeyName);
  if (!v) return res.status(404).json({ success: false, message: '버전 없음' });
  res.json({ success: true, data: v });
});

/**
 * POST /api/template-versions/version/:id/approve
 * { comment? }
 */
router.post('/version/:id/approve', (req, res) => {
  const v = approveVersion(parseInt(req.params.id), { actor: req.apiKeyName, ...req.body });
  if (!v) return res.status(404).json({ success: false, message: '버전 없음' });
  res.json({ success: true, data: v });
});

/**
 * POST /api/template-versions/version/:id/reject
 * { comment? }
 */
router.post('/version/:id/reject', (req, res) => {
  const v = rejectVersion(parseInt(req.params.id), { actor: req.apiKeyName, ...req.body });
  if (!v) return res.status(404).json({ success: false, message: '버전 없음' });
  res.json({ success: true, data: v });
});

/**
 * POST /api/template-versions/:templateId/rollback/:versionId
 * { changeNote? }
 */
router.post('/:templateId/rollback/:versionId', (req, res) => {
  try {
    const v = rollback(parseInt(req.params.templateId), parseInt(req.params.versionId), {
      actor: req.apiKeyName, ...req.body,
    });
    res.json({ success: true, data: v });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

module.exports = router;
