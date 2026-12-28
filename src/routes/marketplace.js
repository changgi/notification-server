// src/routes/marketplace.js  (v26)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  listListings, getListing, publish, updateListing,
  install, fork, rate, getCategories, getStats,
} = require('../marketplace/marketplaceService');
const { requireApiKey } = require('../auth/apiKeyAuth');

// 공개 탐색은 인증 불필요
router.get('/', (req, res) => {
  const result = listListings(req.query);
  res.json({ success: true, ...result });
});

router.get('/categories', (req, res) => {
  res.json({ success: true, data: getCategories() });
});

router.get('/stats', (req, res) => {
  res.json({ success: true, data: getStats() });
});

router.get('/:id', (req, res, next) => {
  const l = getListing(parseInt(req.params.id));     // 인증 없이는 공개 목록만
  if (!l) return next();                              // 비공개일 수 있다 → 인증 뒤의 경로에서 만든 테넌트에게만 보여 준다
  res.json({ success: true, data: l });
});

// 아래는 인증 필요
router.use(requireApiKey('admin'));

/** GET /api/marketplace/:id — 자기가 만든 비공개 목록 */
router.get('/:id', (req, res) => {
  const l = getListing(parseInt(req.params.id), req.tenantId);
  if (!l) return res.status(404).json({ success: false, message: '리스팅 없음' });
  res.json({ success: true, data: l });
});

/**
 * POST /api/marketplace/publish
 * { name, channel, category, body, subject?, tags?, author?, isPublic? }
 */
router.post('/publish', (req, res) => {
  try {
    const l = publish({ tenantId: req.tenantId, ...req.body });
    res.status(201).json({ success: true, data: l });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/** PATCH /api/marketplace/:id */
router.patch('/:id', (req, res) => {
  const l = updateListing(parseInt(req.params.id), req.tenantId, req.body);
  if (!l) return res.status(404).json({ success: false, message: '리스팅 없음 또는 권한 없음' });
  res.json({ success: true, data: l });
});

/**
 * POST /api/marketplace/:id/install
 * { name? } — 내 templates 테이블에 복사
 */
router.post('/:id/install', (req, res) => {
  try {
    const result = install(parseInt(req.params.id), req.tenantId, req.body);
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/marketplace/:id/fork
 * { name?, author? }
 */
router.post('/:id/fork', (req, res) => {
  try {
    const l = fork(parseInt(req.params.id), req.tenantId, req.body);
    res.json({ success: true, data: l });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/marketplace/:id/rate
 * { rating: 1~5, review? }
 */
router.post('/:id/rate', (req, res) => {
  try {
    const result = rate(parseInt(req.params.id), req.tenantId, req.body);
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

module.exports = router;
