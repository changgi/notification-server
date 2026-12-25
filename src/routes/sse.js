// src/routes/sse.js  (v19)
'use strict';

const express = require('express');
const router  = express.Router();
const { requireApiKey } = require('../auth/apiKeyAuth');
const sseSvc  = require('../sse/sseService');

/**
 * GET /api/sse/stream
 * SSE 스트림 연결. 발송 이벤트에는 수신자 주소가 들어 있으므로 admin 키가 필요하다.
 * EventSource 는 헤더를 못 붙이므로 ?api_key=... 로 전달한다.
 * ?channel=EMAIL&recipient=user@test.com&event=send.success
 */
router.get('/stream', requireApiKey('admin'), (req, res) => {
  const tenantId = req.tenantId;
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
 * GET /api/sse/stats — 현재 연결 통계
 */
router.get('/stats', requireApiKey('admin'), (req, res) => {
  res.json({ success: true, data: sseSvc.getStats() });
});

/**
 * POST /api/sse/broadcast — 수동 이벤트 브로드캐스트 (테스트용)
 * { event, data }  — 요청한 테넌트에만 전달된다
 */
router.post('/broadcast', requireApiKey('admin'), (req, res) => {
  const { event, data } = req.body;
  const tenantId = req.tenantId;
  if (!event) return res.status(400).json({ success: false, message: 'event 필수' });
  const sent = sseSvc.broadcast(event, data || {}, tenantId);
  res.json({ success: true, data: { sent } });
});

module.exports = router;
