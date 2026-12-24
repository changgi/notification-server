// src/routes/logs.js
const express = require('express');
const router = express.Router();
const { logRepo } = require('../db/repository');

/**
 * GET /api/logs
 * 발송 이력 목록 (필터 + 페이징)
 *
 * Query:
 *   type=SMS|EMAIL
 *   status=pending|success|failed
 *   provider=sens|smtp|sendgrid|ses
 *   from=2025-01-01
 *   to=2025-01-31
 *   page=1
 *   limit=20
 */
router.get('/', (req, res) => {
  const { type, status, provider, from, to, page, limit } = req.query;
  const result = logRepo.findAll({
    type, status, provider, from, to,
    page: Number(page) || 1,
    limit: Number(limit) || 20,
  });
  res.json({ success: true, ...result });
});

/**
 * GET /api/logs/:id
 * 발송 이력 단건 조회
 */
router.get('/:id', (req, res) => {
  const log = logRepo.findById(Number(req.params.id));
  if (!log) return res.status(404).json({ success: false, message: '이력을 찾을 수 없습니다' });
  res.json({ success: true, data: log });
});

/**
 * GET /api/logs/stats/summary
 * 발송 통계 (type/provider/status별 건수)
 *
 * Query: from, to (날짜 필터)
 */
router.get('/stats/summary', (req, res) => {
  const { from, to } = req.query;
  const rows = logRepo.getStats({ from, to });

  // 집계 가공
  const summary = {
    total: 0,
    byType: {},
    byProvider: {},
    byStatus: { success: 0, failed: 0, pending: 0 },
  };

  rows.forEach(({ type, provider, status, count }) => {
    summary.total += count;
    summary.byType[type] = (summary.byType[type] || 0) + count;
    summary.byProvider[provider] = (summary.byProvider[provider] || 0) + count;
    summary.byStatus[status] = (summary.byStatus[status] || 0) + count;
  });

  res.json({ success: true, data: { summary, detail: rows } });
});

module.exports = router;
