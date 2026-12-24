// src/routes/analytics.js  (v13)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  getSummary, getChannelBreakdown, getDailyTrend, getHeatmap,
  getMonthlyTrend, getTopRecipients,
  getApiKeyStats, getEndpointStats,
  backfillFromSendLogs,
} = require('../analytics/analyticsService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

/**
 * GET /api/analytics/summary
 * ?from=YYYY-MM-DD&to=YYYY-MM-DD
 */
router.get('/summary', (req, res) => {
  const data = getSummary(req.tenantId, req.query);
  res.json({ success: true, data });
});

/**
 * GET /api/analytics/channels
 */
router.get('/channels', (req, res) => {
  const data = getChannelBreakdown(req.tenantId, req.query);
  res.json({ success: true, data });
});

/**
 * GET /api/analytics/daily
 * ?from&to&channel&last=30
 */
router.get('/daily', (req, res) => {
  const data = getDailyTrend(req.tenantId, req.query);
  res.json({ success: true, data });
});

/**
 * GET /api/analytics/monthly
 * ?channel&last=12
 */
router.get('/monthly', (req, res) => {
  const data = getMonthlyTrend(req.tenantId, req.query);
  res.json({ success: true, data });
});

/**
 * GET /api/analytics/heatmap
 * ?from&to&eventType=send.success
 */
router.get('/heatmap', (req, res) => {
  const data = getHeatmap(req.tenantId, req.query);
  res.json({ success: true, data });
});

/**
 * GET /api/analytics/top-recipients
 * ?limit=10&from&to
 */
router.get('/top-recipients', (req, res) => {
  const data = getTopRecipients(req.tenantId, req.query);
  res.json({ success: true, data });
});

/**
 * GET /api/analytics/api-keys
 * API Key별 사용 통계
 */
router.get('/api-keys', (req, res) => {
  const data = getApiKeyStats(req.tenantId, req.query);
  res.json({ success: true, data });
});

/**
 * GET /api/analytics/endpoints
 * 엔드포인트별 호출 빈도
 */
router.get('/endpoints', (req, res) => {
  const data = getEndpointStats(req.tenantId, req.query);
  res.json({ success: true, data });
});

/**
 * POST /api/analytics/backfill
 * 기존 send_logs → analytics_daily 마이그레이션
 */
router.post('/backfill', (req, res) => {
  const count = backfillFromSendLogs(req.tenantId);
  res.json({ success: true, data: { migrated: count } });
});

/**
 * GET /api/analytics/eventbus
 * 이벤트 버스 핸들러 목록
 */
router.get('/eventbus', (req, res) => {
  const eventBus = require('../eventbus/eventBus');
  res.json({ success: true, data: eventBus.listHandlers() });
});

module.exports = router;
