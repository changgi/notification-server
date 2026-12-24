// src/routes/reports.js
const express = require('express');
const router  = express.Router();
const { getStatsByRange, getYesterdayStats, getLastWeekStats, sendReport, buildReportHtml } = require('../reports/reportService');

/**
 * GET /api/reports/daily
 * 어제 일간 통계
 */
router.get('/daily', (req, res) => {
  const stats = getYesterdayStats();
  res.json({ success: true, data: stats });
});

/**
 * GET /api/reports/weekly
 * 지난주 주간 통계
 */
router.get('/weekly', (req, res) => {
  const stats = getLastWeekStats();
  res.json({ success: true, data: stats });
});

/**
 * GET /api/reports/custom?from=2025-01-01&to=2025-01-31
 * 기간 지정 통계
 */
router.get('/custom', (req, res) => {
  const { from, to } = req.query;
  if (!from || !to) return res.status(400).json({ success: false, message: 'from, to 쿼리 파라미터 필요 (YYYY-MM-DD)' });

  if (new Date(from) > new Date(to)) {
    return res.status(400).json({ success: false, message: 'from이 to보다 이후일 수 없습니다' });
  }

  const stats = getStatsByRange(from, to);
  res.json({ success: true, data: { from, to, ...stats } });
});

/**
 * GET /api/reports/daily/html
 * 일간 리포트 HTML 미리보기 (브라우저에서 직접 확인)
 */
router.get('/daily/html', (req, res) => {
  const stats = getYesterdayStats();
  const html  = buildReportHtml({
    title: '일간 발송 리포트',
    period: stats.date,
    ...stats,
  });
  res.type('html').send(html);
});

/**
 * POST /api/reports/send
 * 리포트 즉시 이메일 발송
 * Body: { type: 'daily'|'weekly'|'custom', from?, to?, recipients?: ['admin@domain.com'] }
 */
router.post('/send', async (req, res) => {
  const { type = 'daily', from, to, recipients } = req.body;

  let stats, title, period;
  if (type === 'daily') {
    stats  = getYesterdayStats();
    title  = '일간 발송 리포트';
    period = stats.date;
  } else if (type === 'weekly') {
    stats  = getLastWeekStats();
    title  = '주간 발송 리포트';
    period = `${stats.from} ~ ${stats.to}`;
  } else if (type === 'custom') {
    if (!from || !to) return res.status(400).json({ success: false, message: 'from, to 필드 필요' });
    stats  = getStatsByRange(from, to);
    title  = '기간별 발송 리포트';
    period = `${from} ~ ${to}`;
  } else {
    return res.status(400).json({ success: false, message: 'type은 daily|weekly|custom 중 하나' });
  }

  try {
    await sendReport({ title, period, stats, recipients });
    res.json({ success: true, message: `${title} 이메일 발송 완료`, data: { period, recipients } });
  } catch (err) {
    res.status(500).json({ success: false, message: `리포트 발송 실패: ${err.message}` });
  }
});

module.exports = router;
