// src/routes/metrics.js
const express = require('express');
const router  = express.Router();
const { getMetrics, getContentType } = require('../metrics/metricsService');
const db     = require('../db/database');
const logger = require('../utils/logger');

// 메트릭 엔드포인트는 내부망만 허용 (Prometheus scraper IP)
function internalOnly(req, res, next) {
  const allowed = (process.env.METRICS_ALLOWED_IPS || '127.0.0.1,::1,::ffff:127.0.0.1').split(',');
  const ip      = req.ip || req.connection.remoteAddress || '';

  // METRICS_AUTH_TOKEN 설정 시 Bearer 토큰으로도 허용
  const token = process.env.METRICS_AUTH_TOKEN;
  if (token) {
    const authHeader = req.headers['authorization'] || '';
    if (authHeader === `Bearer ${token}`) return next();
  }

  if (allowed.some(a => ip.includes(a.trim()))) return next();

  logger.warn('[Metrics] 접근 거부', { ip });
  res.status(403).json({ error: 'Metrics endpoint: 허용된 IP에서만 접근 가능합니다' });
}

/**
 * GET /metrics
 * Prometheus scrape 엔드포인트
 */
router.get('/', internalOnly, async (req, res) => {
  try {
    const metrics = await getMetrics();
    res.set('Content-Type', getContentType());
    res.end(metrics);
  } catch (err) {
    logger.error('[Metrics] 수집 실패', { error: err.message });
    res.status(500).end(err.message);
  }
});

/**
 * GET /metrics/summary
 * JSON 형태 요약 메트릭 (대시보드용, API Key 인증)
 */
router.get('/summary', require('../auth/apiKeyAuth').requireApiKey('admin'), (req, res) => {
  try {
    // 오늘 발송 요약
    const today = new Date().toISOString().slice(0, 10);
    const todayStats = db.prepare(`
      SELECT type, status, COUNT(*) as cnt
      FROM send_logs WHERE tenant_id = ? AND created_at >= ? AND created_at < date(?, '+1 day') GROUP BY type, status
    `).all(req.tenantId, today, today);   // 날짜를 범위로 비교해야 색인을 탄다

    // 이번 달 발송 요약
    const thisMonth = today.slice(0, 7);
    const monthStats = db.prepare(`
      SELECT type, COUNT(*) as cnt,
        SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) as success
      FROM send_logs WHERE tenant_id = ? AND created_at >= ? AND created_at < date(?, '+1 month') GROUP BY type
    `).all(req.tenantId, `${thisMonth}-01`, `${thisMonth}-01`);

    // 최근 24시간 시간대별 발송
    const hourly = db.prepare(`
      SELECT strftime('%H', created_at) as hour,
        COUNT(*) as cnt,
        SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) as success
      FROM send_logs
      WHERE created_at >= datetime('now', '-24 hours', 'localtime') AND tenant_id = ?
      GROUP BY hour ORDER BY hour
    `).all(req.tenantId);

    // 큐 현황
    const queuePending = db.prepare(`SELECT COUNT(*) as cnt FROM scheduled_jobs WHERE status = 'pending' AND tenant_id = ?`).get(req.tenantId);

    res.json({
      success: true,
      data: { today: todayStats, thisMonth: monthStats, hourly, queue: { pending: queuePending.cnt } },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
