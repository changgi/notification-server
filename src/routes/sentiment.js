// src/routes/sentiment.js  (v22)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  detectLanguage, detectLanguageBatch,
  analyzeSentiment, analyzeWithClaude, analyzeBatch,
  saveResult, listResults, getStats,
} = require('../sentiment/sentimentService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

/** GET /api/sentiment/stats */
router.get('/stats', (req, res) => {
  res.json({ success: true, data: getStats(req.tenantId) });
});

/** GET /api/sentiment/results */
router.get('/results', (req, res) => {
  const result = listResults({ tenantId: req.tenantId, ...req.query });
  res.json({ success: true, ...result });
});

/**
 * POST /api/sentiment/analyze
 * { text, refId?, refType?, useClaude? }
 * 단일 메시지 분석
 */
router.post('/analyze', async (req, res) => {
  const { text, refId, refType = 'message', useClaude = false } = req.body;
  if (!text) return res.status(400).json({ success: false, message: 'text 필수' });

  try {
    const langResult = detectLanguage(text);
    const analysis   = useClaude
      ? await analyzeWithClaude(text, req.tenantId)
      : analyzeSentiment(text, req.tenantId);

    const saved = saveResult({
      tenantId: req.tenantId, refId, refType, text,
      result: { ...analysis, ...langResult },
    });

    res.json({
      success: true,
      data: {
        ...analysis,
        language: langResult.language,
        langConfidence: langResult.confidence,
        langBreakdown: langResult.breakdown,
        saved: !!saved,
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/sentiment/analyze-batch
 * { messages: ['text1', ...] or [{content:'...'},...], useClaude? }
 */
router.post('/analyze-batch', async (req, res) => {
  const { messages = [], useClaude = false } = req.body;
  if (!messages.length) return res.status(400).json({ success: false, message: 'messages 필수' });
  try {
    const results = await analyzeBatch(messages, { tenantId: req.tenantId, useClaude });
    res.json({ success: true, data: results, count: results.length });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/sentiment/detect-language
 * { text } or { texts: ['...', ...] }
 */
router.post('/detect-language', (req, res) => {
  const { text, texts } = req.body;
  if (texts && Array.isArray(texts)) {
    return res.json({ success: true, data: detectLanguageBatch(texts) });
  }
  if (!text) return res.status(400).json({ success: false, message: 'text 또는 texts 필수' });
  res.json({ success: true, data: detectLanguage(text) });
});

/**
 * POST /api/sentiment/check-spam
 * { text } — 스팸 가능성만 빠르게 확인
 */
router.post('/check-spam', (req, res) => {
  const { text } = req.body;
  if (!text) return res.status(400).json({ success: false, message: 'text 필수' });
  const result = analyzeSentiment(text, req.tenantId);
  res.json({
    success: true,
    data: {
      spamScore    : result.spamScore,
      isAppropriate: result.isAppropriate,
      issues       : result.issues,
    },
  });
});

module.exports = router;
