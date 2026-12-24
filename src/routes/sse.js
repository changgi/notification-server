// src/routes/sse.js  (v19)
'use strict';

const express = require('express');
const router  = express.Router();
const sseSvc  = require('../sse/sseService');

/**
 * GET /api/sse/stream
 * SSE 스트림 연결 (인증 불필요 — 클라이언트 EventSource)
 * ?channel=EMAIL&recipient=user@test.com&event=send.success
 */
router.get('/stream', (req, res) => {
  const tenantId = req.headers['x-tenant-id'] || req.query.tenantId || 'default';
  const filter   = {
    channel  : req.query.channel   || null,
    recipient: req.query.recipient || null,
    event    : req.query.event     || null,
  };

  const clientId = sseSvc.connect(res, tenantId, filter);

  // 연결 종료 처리
  req.on('close',   () => sseSvc.disconnect(clientId));
  req.on('aborted', () => sseSvc.disconnect(clientId));
});

/**
 * GET /api/sse/stats — 현재 연결 통계 (인증 불필요)
 */
router.get('/stats', (req, res) => {
  res.json({ success: true, data: sseSvc.getStats() });
});

/**
 * POST /api/sse/broadcast — 수동 이벤트 브로드캐스트 (테스트용)
 * { event, data, tenantId? }
 */
router.post('/broadcast', (req, res) => {
  const { event, data, tenantId } = req.body;
  if (!event) return res.status(400).json({ success: false, message: 'event 필수' });
  const sent = sseSvc.broadcast(event, data || {}, tenantId);
  res.json({ success: true, data: { sent } });
});

module.exports = router;
