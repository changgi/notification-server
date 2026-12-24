// src/routes/personalization.js  (v14)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  upsertProfile, getProfile, listProfiles, deleteProfile, importProfilesCsv,
  render, renderBatch, preview, extractVariables,
} = require('../personalization/personalizationService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

/** GET /api/personalization — 프로필 목록 */
router.get('/', (req, res) => {
  const result = listProfiles({ tenantId: req.tenantId, ...req.query });
  res.json({ success: true, ...result });
});

/** GET /api/personalization/:identifier — 단건 */
router.get('/:identifier', (req, res) => {
  const p = getProfile(req.tenantId, req.params.identifier);
  if (!p) return res.status(404).json({ success: false, message: '프로필 없음' });
  res.json({ success: true, data: p });
});

/**
 * PUT /api/personalization/:identifier
 * { locale?, timezone?, variables?, tags? }
 */
router.put('/:identifier', (req, res) => {
  try {
    const p = upsertProfile({ tenantId: req.tenantId, identifier: req.params.identifier, ...req.body });
    res.json({ success: true, data: p });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/** DELETE /api/personalization/:identifier */
router.delete('/:identifier', (req, res) => {
  deleteProfile(req.tenantId, req.params.identifier);
  res.json({ success: true, message: '삭제됨' });
});

/**
 * POST /api/personalization/render
 * { template, variables? } → 즉시 렌더링
 */
router.post('/render', (req, res) => {
  const { template, variables = {} } = req.body;
  if (!template) return res.status(400).json({ success: false, message: 'template 필수' });
  const rendered  = render(template, variables);
  const usedVars  = extractVariables(template);
  res.json({ success: true, data: { rendered, usedVars } });
});

/**
 * POST /api/personalization/preview
 * { template, identifier, extraVars? }
 */
router.post('/preview', (req, res) => {
  const { template, identifier, extraVars = {} } = req.body;
  if (!template)    return res.status(400).json({ success: false, message: 'template 필수' });
  if (!identifier)  return res.status(400).json({ success: false, message: 'identifier 필수' });
  const result = preview(template, identifier, req.tenantId, extraVars);
  res.json({ success: true, data: result });
});

/**
 * POST /api/personalization/render-batch
 * { template, recipients: [{recipient, variables?}] }
 */
router.post('/render-batch', (req, res) => {
  const { template, recipients = [] } = req.body;
  if (!template)        return res.status(400).json({ success: false, message: 'template 필수' });
  if (!recipients.length) return res.status(400).json({ success: false, message: 'recipients 필수' });
  const result = renderBatch(template, recipients, req.tenantId);
  res.json({ success: true, data: result });
});

/**
 * POST /api/personalization/extract-variables
 * { template }
 */
router.post('/extract-variables', (req, res) => {
  const { template } = req.body;
  if (!template) return res.status(400).json({ success: false, message: 'template 필수' });
  res.json({ success: true, data: { variables: extractVariables(template) } });
});

/**
 * POST /api/personalization/import/csv
 */
router.post('/import/csv', (req, res) => {
  try {
    const file = req.files?.file?.[0] || req.file;
    if (!file) return res.status(400).json({ success: false, message: '파일 없음' });
    const result = importProfilesCsv(file.buffer.toString('utf8'), { tenantId: req.tenantId });
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

module.exports = router;
