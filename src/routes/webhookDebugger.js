// src/routes/webhookDebugger.js  (v26)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  capture, listCaptures, getCapture, getLiveBuffer,
  replay, starCapture, addNote, deleteCapture, clearCaptures, getStats,
} = require('../webhookdebugger/debuggerService');
const { requireApiKey } = require('../auth/apiKeyAuth');

// ── 공개 캡처 수신 (디버그용, 인증 불필요) ─────────────────────────
/**
 * ALL /api/webhook-debug/capture/*
 * 어떤 경로로 오든 캡처
 */
router.all('/capture/*', (req, res) => {
  const start = Date.now();
  let body = req.body;

  // raw body 지원
  if (Buffer.isBuffer(body)) body = body.toString();

  const cap = capture({
    tenantId   : req.headers['x-tenant-id'] || req.query.tenantId || 'default',
    endpoint   : '/api/webhook-debug/capture' + req.path.slice(8),
    method     : req.method,
    headers    : req.headers,
    query      : req.query,
    body,
    contentType: req.headers['content-type'],
    ip         : req.ip,
    statusCode : 200,
    responseMs : Date.now() - start,
  });

  res.json({ captured: true, captureId: cap.capture_id });
});

// ── 인증 필요 관리 API ─────────────────────────────────────────────
router.use(requireApiKey('admin'));

/** GET /api/webhook-debug/stats */
router.get('/stats', (req, res) => {
  res.json({ success: true, data: getStats(req.tenantId) });
});

/** GET /api/webhook-debug/live — 라이브 버퍼 */
router.get('/live', (req, res) => {
  const data = getLiveBuffer(req.tenantId, parseInt(req.query.limit || '50'));
  res.json({ success: true, data, count: data.length });
});

/** GET /api/webhook-debug — 캡처 목록 */
router.get('/', (req, res) => {
  const result = listCaptures({ tenantId: req.tenantId, ...req.query,
    isStarred: req.query.isStarred === 'true' });
  res.json({ success: true, ...result });
});

/** GET /api/webhook-debug/:captureId */
router.get('/:captureId', (req, res) => {
  const cap = getCapture(req.params.captureId);
  if (!cap) return res.status(404).json({ success: false, message: '캡처 없음' });
  res.json({ success: true, data: cap });
});

/**
 * POST /api/webhook-debug/:captureId/replay
 * { targetUrl?, method?, headers? }
 */
router.post('/:captureId/replay', async (req, res) => {
  try {
    const result = await replay(req.params.captureId, req.body);
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/** POST /api/webhook-debug/:captureId/star */
router.post('/:captureId/star', (req, res) => {
  starCapture(req.params.captureId, req.body.isStarred !== false);
  res.json({ success: true });
});

/**
 * POST /api/webhook-debug/:captureId/note
 * { note }
 */
router.post('/:captureId/note', (req, res) => {
  addNote(req.params.captureId, req.body.note || '');
  res.json({ success: true });
});

/** DELETE /api/webhook-debug/:captureId */
router.delete('/:captureId', (req, res) => {
  deleteCapture(req.params.captureId);
  res.json({ success: true, message: '삭제됨' });
});

/** DELETE /api/webhook-debug — 전체 삭제 */
router.delete('/', (req, res) => {
  const deleted = clearCaptures(req.tenantId);
  res.json({ success: true, data: { deleted } });
});

module.exports = router;
