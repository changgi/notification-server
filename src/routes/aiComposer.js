// src/routes/aiComposer.js  (v27)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  compose, translate, improve, generateSubjectLines,
  listCompositions, approveAndSave, getStats,
} = require('../aicomposer/aiComposerService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

router.get('/stats', (req, res) => {
  res.json({ success: true, data: getStats(req.tenantId) });
});

router.get('/', (req, res) => {
  const result = listCompositions({ tenantId: req.tenantId, ...req.query });
  res.json({ success: true, ...result });
});

/**
 * POST /api/ai-composer/compose
 * { channel, purpose, tone?, language?, context?, variants? }
 */
router.post('/compose', async (req, res) => {
  try {
    const result = await compose({ tenantId: req.tenantId, ...req.body });
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/ai-composer/translate
 * { text, from?, to? }
 */
router.post('/translate', async (req, res) => {
  const { text, from = 'ko', to = 'en' } = req.body;
  if (!text) return res.status(400).json({ success: false, message: 'text 필수' });
  const result = await translate(text, { from, to });
  res.json({ success: true, data: result });
});

/**
 * POST /api/ai-composer/improve
 * { text, channel?, goal? }
 */
router.post('/improve', async (req, res) => {
  const { text, channel, goal } = req.body;
  if (!text) return res.status(400).json({ success: false, message: 'text 필수' });
  const result = await improve(text, { channel, goal });
  res.json({ success: true, data: result });
});

/**
 * POST /api/ai-composer/subject-lines
 * { topic, count?, tone?, language? }
 */
router.post('/subject-lines', async (req, res) => {
  const { topic, count = 5, tone = 'friendly', language = 'ko' } = req.body;
  if (!topic) return res.status(400).json({ success: false, message: 'topic 필수' });
  const result = await generateSubjectLines(topic, { count, tone, language });
  res.json({ success: true, data: result });
});

/**
 * POST /api/ai-composer/:id/approve
 * 작성물 승인 → templates 테이블 저장
 */
router.post('/:id/approve', (req, res) => {
  try {
    const result = approveAndSave(parseInt(req.params.id), req.tenantId);
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

module.exports = router;
