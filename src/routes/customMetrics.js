// src/routes/customMetrics.js  (v25)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  listMetrics, getMetric, createMetric, updateMetric, deleteMetric,
  evaluateMetric, evaluateAll, takeSnapshot, getHistory,
  seedBuiltinMetrics, getLayout, saveLayout, BUILTIN_QUERIES,
} = require('../custommetrics/customMetricsService');
const { mayUseCustomSql } = require('../utils/readOnlySql');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

/** GET /api/custom-metrics — 메트릭 목록 */
router.get('/', (req, res) => {
  res.json({ success: true, data: listMetrics(req.tenantId) });
});

/** GET /api/custom-metrics/evaluate — 모든 메트릭 현재값 계산 */
router.get('/evaluate', (req, res) => {
  const data = evaluateAll(req.tenantId);
  res.json({ success: true, data });
});

/** GET /api/custom-metrics/builtins — 내장 공식 목록 */
router.get('/builtins', (req, res) => {
  res.json({ success: true, data: Object.keys(BUILTIN_QUERIES).map(k => ({ key: k, sql: BUILTIN_QUERIES[k] })) });
});

/** GET /api/custom-metrics/layout/:name */
router.get('/layout/:name', (req, res) => {
  const layout = getLayout(req.tenantId, req.params.name);
  res.json({ success: true, data: layout });
});

/** PUT /api/custom-metrics/layout/:name */
router.put('/layout/:name', (req, res) => {
  saveLayout(req.tenantId, req.params.name, req.body.layout || []);
  res.json({ success: true });
});

/** GET /api/custom-metrics/:id */
router.get('/:id', (req, res) => {
  const m = getMetric(parseInt(req.params.id));
  if (!m) return res.status(404).json({ success: false, message: '메트릭 없음' });
  res.json({ success: true, data: m });
});

/** GET /api/custom-metrics/:id/value — 단일 메트릭 현재값 */
router.get('/:id/value', (req, res) => {
  const m = getMetric(parseInt(req.params.id));
  if (!m) return res.status(404).json({ success: false, message: '메트릭 없음' });
  const result = evaluateMetric(m, req.tenantId);
  res.json({ success: true, data: result });
});

/** GET /api/custom-metrics/:id/history */
router.get('/:id/history', (req, res) => {
  const data = getHistory(parseInt(req.params.id), req.query);
  res.json({ success: true, data });
});

/**
 * POST /api/custom-metrics
 * { name, metricType?, querySql?, unit?, format?, color?, icon?, goal?, goalDirection? }
 */
router.post('/', (req, res) => {
  try {
    const m = createMetric({ ...req.body, tenantId: req.tenantId, allowCustomSql: mayUseCustomSql(req) });
    res.status(201).json({ success: true, data: m });
  } catch (err) {
    res.status(err.status || 400).json({ success: false, message: err.message });
  }
});

/** PATCH /api/custom-metrics/:id */
router.patch('/:id', (req, res) => {
  try {
    const m = updateMetric(parseInt(req.params.id), req.body, { allowCustomSql: mayUseCustomSql(req) });
    if (!m) return res.status(404).json({ success: false, message: '메트릭 없음' });
    res.json({ success: true, data: m });
  } catch (err) {
    res.status(err.status || 400).json({ success: false, message: err.message });
  }
});

/** DELETE /api/custom-metrics/:id */
router.delete('/:id', (req, res) => {
  deleteMetric(parseInt(req.params.id));
  res.json({ success: true, message: '삭제됨' });
});

/** POST /api/custom-metrics/snapshot — 일별 스냅샷 저장 */
router.post('/snapshot', (req, res) => {
  const saved = takeSnapshot(req.tenantId);
  res.json({ success: true, data: { saved } });
});

/** POST /api/custom-metrics/seed — 내장 메트릭 초기화 */
router.post('/seed', (req, res) => {
  const inserted = seedBuiltinMetrics(req.tenantId);
  res.json({ success: true, data: { inserted } });
});

module.exports = router;
