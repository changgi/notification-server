// src/routes/subscriptions.js  (v12)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  listSubscriptions, getSubscription, getByToken, getSubscriptionStats,
  subscribe, unsubscribe, markBounce, markComplaint,
  listEvents, importSubscriptionsCsv,
} = require('../subscription/subscriptionService');
const { requireApiKey } = require('../auth/apiKeyAuth');
const { escapeHtml } = require('../utils/escapeHtml');

// 공개 수신거부 엔드포인트는 인증 불필요
router.get('/unsubscribe/:token', (req, res) => {
  const sub = unsubscribe({ token: req.params.token });
  if (!sub) return res.status(404).send('<h2>구독 정보를 찾을 수 없습니다.</h2>');
  // 주소·채널은 구독 등록 API·공개 폼으로 들어온 값이다. HTML 로 그대로 보내면 태그가 실행된다.
  const addr = escapeHtml(sub.address);
  const chan = escapeHtml(sub.channel);
  res.send(`
    <!DOCTYPE html><html lang="ko"><head><meta charset="UTF-8">
    <title>수신거부 완료</title>
    <style>body{font-family:sans-serif;display:flex;justify-content:center;align-items:center;min-height:100vh;margin:0;background:#f5f5f5}
    .box{background:#fff;padding:40px;border-radius:12px;text-align:center;max-width:400px;box-shadow:0 4px 20px rgba(0,0,0,.08)}
    h2{color:#333}p{color:#666;margin:8px 0}.ch{color:#6c63ff;font-weight:600}</style></head>
    <body><div class="box">
      <div style="font-size:48px;margin-bottom:16px">✅</div>
      <h2>수신거부 완료</h2>
      <p><span class="ch">${addr}</span>의</p>
      <p>${chan} 수신거부가 처리되었습니다.</p>
      <p style="font-size:12px;color:#aaa;margin-top:20px">${new Date().toLocaleString('ko-KR')}</p>
    </div></body></html>
  `);
});

// ── 인증 필요 엔드포인트 ───────────────────────────────────────────
router.use(requireApiKey('admin'));

/** GET /api/subscriptions — 목록 */
router.get('/', (req, res) => {
  const result = listSubscriptions({ tenantId: req.tenantId, ...req.query });
  res.json({ success: true, ...result });
});

/** GET /api/subscriptions/stats — 통계 */
router.get('/stats', (req, res) => {
  res.json({ success: true, data: getSubscriptionStats(req.tenantId) });
});

/** GET /api/subscriptions/:id — 단건 */
router.get('/:id', (req, res) => {
  const sub = getSubscription(parseInt(req.params.id));
  if (!sub) return res.status(404).json({ success: false, message: '구독 없음' });
  res.json({ success: true, data: sub });
});

/** GET /api/subscriptions/:id/events — 이벤트 이력 */
router.get('/:id/events', (req, res) => {
  const result = listEvents(parseInt(req.params.id), req.query);
  res.json({ success: true, ...result });
});

/**
 * POST /api/subscriptions/subscribe
 * { address, channel, category?, ipAddress?, source?, metadata? }
 */
router.post('/subscribe', (req, res) => {
  try {
    const sub = subscribe({ tenantId: req.tenantId, ...req.body });
    res.status(201).json({ success: true, data: sub });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/subscriptions/unsubscribe
 * { address, channel, category?, reason? }  OR  { token }
 */
router.post('/unsubscribe', (req, res) => {
  try {
    const sub = unsubscribe({ tenantId: req.tenantId, ...req.body });
    if (!sub) return res.status(404).json({ success: false, message: '구독 없음' });
    res.json({ success: true, data: sub });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/subscriptions/bounce
 * { address, channel?, reason? }
 */
router.post('/bounce', (req, res) => {
  const { address, channel = 'EMAIL', reason } = req.body;
  if (!address) return res.status(400).json({ success: false, message: 'address 필수' });
  markBounce(address, channel, reason, req.tenantId);
  res.json({ success: true });
});

/**
 * POST /api/subscriptions/complaint
 * { address, channel?, reason? }
 */
router.post('/complaint', (req, res) => {
  const { address, channel = 'EMAIL', reason } = req.body;
  if (!address) return res.status(400).json({ success: false, message: 'address 필수' });
  markComplaint(address, channel, reason, req.tenantId);
  res.json({ success: true });
});

/**
 * POST /api/subscriptions/import/csv
 * multipart: file + { channel?, category? }
 */
router.post('/import/csv', (req, res) => {
  try {
    const file = req.files?.file?.[0] || req.file;
    if (!file) return res.status(400).json({ success: false, message: '파일 없음' });
    const csvText = file.buffer.toString('utf8');
    const result  = importSubscriptionsCsv(csvText, {
      tenantId: req.tenantId,
      channel : req.body.channel || 'EMAIL',
      category: req.body.category || 'all',
      source  : 'import',
    });
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

module.exports = router;
