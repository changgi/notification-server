// src/routes/advExport.js  (v28)
'use strict';

const express  = require('express');
const router   = express.Router();
const path     = require('path');
const {
  createAndRun, listJobs, getJob, downloadJob,
  createSchedule, listSchedules, getStats, REPORT_QUERIES,
} = require('../advexport/advExportService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

router.get('/stats',     (req, res) => res.json({ success: true, data: getStats(req.tenantId) }));
router.get('/types',     (req, res) => res.json({ success: true, data: Object.entries(REPORT_QUERIES).map(([k,v])=>({key:k,label:v.label})) }));
router.get('/jobs',      (req, res) => { const r = listJobs({ tenantId: req.tenantId, ...req.query }); res.json({ success: true, ...r }); });
router.get('/schedules', (req, res) => res.json({ success: true, data: listSchedules(req.tenantId) }));

router.get('/jobs/:jobId', (req, res) => {
  const job = getJob(req.params.jobId);
  if (!job) return res.status(404).json({ success: false, message: '작업 없음' });
  res.json({ success: true, data: job });
});

router.get('/download/:jobId', (req, res) => {
  const info = downloadJob(req.params.jobId);
  if (!info) return res.status(404).json({ success: false, message: '파일 없음' });
  const mimeMap = { csv: 'text/csv', json: 'application/json', html: 'text/html', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  res.setHeader('Content-Type', mimeMap[info.format] || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${path.basename(info.filePath)}"`);
  res.sendFile(info.filePath);
});

router.post('/run', async (req, res) => {
  try {
    const result = await createAndRun({ tenantId: req.tenantId, ...req.body });
    res.status(201).json({ success: true, data: result });
  } catch (err) { res.status(400).json({ success: false, message: err.message }); }
});

router.post('/schedules', (req, res) => {
  try {
    const s = createSchedule({ tenantId: req.tenantId, ...req.body });
    res.status(201).json({ success: true, data: s });
  } catch (err) { res.status(400).json({ success: false, message: err.message }); }
});

module.exports = router;


// src/routes/sysMonitor.js  (v28) — 같은 파일에 추가
const express2 = require('express');
const router2  = express2.Router();
const {
  collectMetrics, getHistory, getLiveMetrics,
  getCurrentMetrics, getSystemAlerts, resolveAlert, THRESHOLDS,
} = require('../sysmonitor/sysMonitorService');
const { requireApiKey: req2Auth, requireOperator: req2Operator } = require('../auth/apiKeyAuth');

router2.use(req2Auth('admin'));
router2.use(req2Operator);   // 서버 전체의 CPU·메모리·경보는 운영자만 본다

router2.get('/current',    (req, res) => res.json({ success: true, data: getCurrentMetrics() }));
router2.get('/live',       (req, res) => res.json({ success: true, data: getLiveMetrics() }));
router2.get('/history',    (req, res) => { const data = getHistory(req.query); res.json({ success: true, data }); });
router2.get('/alerts',     (req, res) => res.json({ success: true, data: getSystemAlerts(req.query) }));
router2.get('/thresholds', (req, res) => res.json({ success: true, data: THRESHOLDS }));

router2.post('/collect',   (req, res) => {
  const m = collectMetrics();
  res.json({ success: true, data: m });
});

router2.post('/alerts/:id/resolve', (req, res) => {
  resolveAlert(parseInt(req.params.id));
  res.json({ success: true });
});

module.exports.advExportRouter = router;
module.exports.sysMonitorRouter = router2;
