// src/routes/search.js  (v17)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  rebuildMessageIndex, rebuildTemplateIndex,
  search, autocomplete, getSearchStats,
} = require('../search/searchService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

/**
 * GET /api/search?q=...&channel=&status=&scope=messages&page=1
 * 전문 검색 — FTS5 지원 쿼리 (AND, OR, NOT, "구문", *)
 */
router.get('/', (req, res) => {
  const { q, ...opts } = req.query;
  if (!q) return res.status(400).json({ success: false, message: 'q 파라미터 필수' });
  try {
    const result = search(q, { tenantId: req.tenantId, ...opts });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/search/autocomplete?q=test&field=recipient&limit=10
 */
router.get('/autocomplete', (req, res) => {
  const { q, field = 'recipient', limit = 10 } = req.query;
  const hints = autocomplete(q, req.tenantId, field, parseInt(limit));
  res.json({ success: true, data: hints });
});

/** GET /api/search/stats — 인덱스 현황 */
router.get('/stats', (req, res) => {
  res.json({ success: true, data: getSearchStats(req.tenantId) });
});

/** POST /api/search/reindex/messages — 메시지 인덱스 재구축 */
router.post('/reindex/messages', (req, res) => {
  const count = rebuildMessageIndex(req.tenantId);
  res.json({ success: true, data: { indexed: count } });
});

/** POST /api/search/reindex/templates — 템플릿 인덱스 재구축 */
router.post('/reindex/templates', (req, res) => {
  const count = rebuildTemplateIndex(req.tenantId);
  res.json({ success: true, data: { indexed: count } });
});

module.exports = router;
