// src/routes/audit.js  (v15)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  listLogs, getLogStats, purgeOldLogs,
  getSettings, updateSettings,
} = require('../audit/auditService');
const { getRateLimitStats } = require('../middlewares/perKeyRateLimit');
const { requireApiKey }     = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

/** GET /api/audit — 로그 목록 */
router.get('/', (req, res) => {
  const result = listLogs({ tenantId: req.tenantId, ...req.query });
  res.json({ success: true, ...result });
});

/** GET /api/audit/stats — 집계 통계 */
router.get('/stats', (req, res) => {
  const data = getLogStats(req.tenantId, req.query);
  res.json({ success: true, data });
});

/** GET /api/audit/settings — 보관 설정 조회 */
router.get('/settings', (req, res) => {
  res.json({ success: true, data: getSettings(req.tenantId) });
});

/**
 * PATCH /api/audit/settings
 * { retainDays?, logReads?, logSends? }
 */
router.patch('/settings', (req, res) => {
  const cfg = updateSettings(req.tenantId, req.body);
  res.json({ success: true, data: cfg });
});

/** DELETE /api/audit/purge — 오래된 로그 삭제 */
router.delete('/purge', (req, res) => {
  const deleted = purgeOldLogs(req.tenantId);
  res.json({ success: true, data: { deleted } });
});

/** GET /api/audit/ratelimit — 현재 Rate Limit 현황 */
router.get('/ratelimit', (req, res) => {
  res.json({ success: true, data: getRateLimitStats() });
});

module.exports = router;
