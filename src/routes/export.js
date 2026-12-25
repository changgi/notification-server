// src/routes/export.js
const express = require('express');
const router  = express.Router();
const { currentTenantId } = require('../tenant/tenantContext');
const { exportLogsCsv, exportSummaryCsv, exportLogsExcel, exportBlocklistExcel } = require('../export/exportService');
const { requireApiKey } = require('../auth/apiKeyAuth');
const logger = require('../utils/logger');

router.use(requireApiKey('admin'));

// ── 공통 필터 파싱 ────────────────────────────
function parseFilters(query) {
  const { from, to, type, status, provider, limit } = query;
  return {
    from:     from     || new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10),
    to:       to       || new Date().toISOString().slice(0, 10),
    type:     type     || null,
    status:   status   || null,
    provider: provider || null,
    tenantId: currentTenantId(),   // 내보내기는 요청의 테넌트로 한정
    limit:    Math.min(parseInt(limit) || 10000, 100000),
  };
}

/**
 * GET /api/export/logs/csv
 * 발송 이력 CSV 다운로드
 *
 * Query: from=2025-01-01&to=2025-12-31&type=SMS&status=failed
 */
router.get('/logs/csv', (req, res) => {
  try {
    const filters  = parseFilters(req.query);
    const csv      = exportLogsCsv(filters);
    const filename = `send_logs_${filters.from}_${filters.to}.csv`;

    logger.info('[Export] CSV 다운로드', { ...filters });

    res.set({
      'Content-Type':        'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
      'Cache-Control':       'no-cache',
    });
    res.send(csv);
  } catch (err) {
    logger.error('[Export] CSV 생성 실패', { error: err.message });
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/export/summary/csv
 * 일별 요약 CSV 다운로드
 */
router.get('/summary/csv', (req, res) => {
  try {
    const filters  = parseFilters(req.query);
    const csv      = exportSummaryCsv(filters);
    const filename = `send_summary_${filters.from}_${filters.to}.csv`;

    res.set({
      'Content-Type':        'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
    });
    res.send(csv);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/export/logs/excel
 * 발송 이력 + 통계 Excel(.xlsx) 다운로드
 * 시트 4개: 발송이력 / 일별요약 / 통계집계 / 내보내기정보
 */
router.get('/logs/excel', (req, res) => {
  try {
    const filters  = parseFilters(req.query);
    const buffer   = exportLogsExcel(filters);
    const filename = `notification_report_${filters.from}_${filters.to}.xlsx`;

    logger.info('[Export] Excel 다운로드', { ...filters });

    res.set({
      'Content-Type':        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
      'Content-Length':      buffer.length,
      'Cache-Control':       'no-cache',
    });
    res.send(buffer);
  } catch (err) {
    logger.error('[Export] Excel 생성 실패', { error: err.message });
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/export/blocklist/excel
 * 수신거부 목록 Excel 다운로드
 */
router.get('/blocklist/excel', (req, res) => {
  try {
    const buffer   = exportBlocklistExcel();
    const filename = `blocklist_${new Date().toISOString().slice(0, 10)}.xlsx`;

    res.set({
      'Content-Type':        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
      'Content-Length':      buffer.length,
    });
    res.send(buffer);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/export/links
 * 사용 가능한 Export 링크 목록 반환 (대시보드용)
 */
router.get('/links', (req, res) => {
  const base    = `${req.protocol}://${req.get('host')}`;
  const today   = new Date().toISOString().slice(0, 10);
  const month   = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);

  res.json({
    success: true,
    data: [
      { label: '발송이력 CSV (최근 30일)',   url: `${base}/api/export/logs/csv?from=${month}&to=${today}`,    format: 'csv'  },
      { label: '일별요약 CSV (최근 30일)',   url: `${base}/api/export/summary/csv?from=${month}&to=${today}`, format: 'csv'  },
      { label: '발송이력 Excel (최근 30일)', url: `${base}/api/export/logs/excel?from=${month}&to=${today}`,  format: 'xlsx' },
      { label: '수신거부 목록 Excel',        url: `${base}/api/export/blocklist/excel`,                       format: 'xlsx' },
    ],
  });
});

module.exports = router;
