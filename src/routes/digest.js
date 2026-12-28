// src/routes/digest.js  (v19)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  listConfigs, getConfig, createConfig, updateConfig, deleteConfig,
  queueItem, processDigest, runScheduledDigests,
  listRuns, listPendingItems, getStats,
} = require('../digest/digestService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

/** GET /api/digest/stats */
router.get('/stats', (req, res) => {
  res.json({ success: true, data: getStats(req.tenantId) });
});

/** GET /api/digest — 설정 목록 */
router.get('/', (req, res) => {
  res.json({ success: true, data: listConfigs(req.tenantId) });
});

/** GET /api/digest/:id */
router.get('/:id', (req, res) => {
  const cfg = getConfig(parseInt(req.params.id));
  if (!cfg) return res.status(404).json({ success: false, message: '설정 없음' });
  res.json({ success: true, data: cfg });
});

/** GET /api/digest/:id/runs — 발송 이력 */
router.get('/:id/runs', (req, res) => {
  const result = listRuns(parseInt(req.params.id), req.query);
  res.json({ success: true, ...result });
});

/**
 * GET /api/digest/:id/pending/:recipient
 * 수신자별 대기 중인 아이템 조회
 */
router.get('/:id/pending/:recipient', (req, res) => {
  const items = listPendingItems(parseInt(req.params.id), req.params.recipient);
  res.json({ success: true, data: items });
});

/**
 * POST /api/digest
 * { name, frequency?, sendHour?, channel?, subjectTpl?, itemTpl?, maxItems? }
 */
router.post('/', (req, res) => {
  try {
    const cfg = createConfig({ tenantId: req.tenantId, ...req.body });
    res.status(201).json({ success: true, data: cfg });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/** PATCH /api/digest/:id */
router.patch('/:id', (req, res) => {
  const cfg = updateConfig(parseInt(req.params.id), req.body);
  if (!cfg) return res.status(404).json({ success: false, message: '설정 없음' });
  res.json({ success: true, data: cfg });
});

/** DELETE /api/digest/:id */
router.delete('/:id', (req, res) => {
  deleteConfig(parseInt(req.params.id));
  res.json({ success: true, message: '삭제됨' });
});

/**
 * POST /api/digest/:id/queue
 * { recipient, title, body, category?, priority? }
 */
router.post('/:id/queue', async (req, res) => {
  try {
    const result = await queueItem({ ...req.body, tenantId: req.tenantId, configId: parseInt(req.params.id) })   // 경로의 값이 본문보다 우선;
    res.status(201).json({ success: true, data: result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/digest/:id/send/:recipient
 * 특정 수신자에게 즉시 다이제스트 발송
 */
router.post('/:id/send/:recipient', async (req, res) => {
  try {
    const result = await processDigest(parseInt(req.params.id), req.params.recipient, req.tenantId);
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/digest/run-scheduled
 * 스케줄 다이제스트 수동 실행
 */
router.post('/run-scheduled', async (req, res) => {
  const results = await runScheduledDigests(req.tenantId);
  res.json({ success: true, data: results });
});

module.exports = router;
