// src/routes/threads.js  (v23)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  createThread, addToThread,
  listThreads, getThread,
  markThreadRead, toggleThreadStar, archiveThread,
  summarizeThread, getStats,
} = require('../thread/threadService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

/** GET /api/threads/stats */
router.get('/stats', (req, res) => {
  res.json({ success: true, data: getStats(req.tenantId) });
});

/**
 * GET /api/threads/:recipient — 스레드 목록
 * ?channel=EMAIL&hasUnread=true&search=&page=1
 */
router.get('/:recipient', (req, res) => {
  try {
    const result = listThreads({
      tenantId : req.tenantId,
      recipient: req.params.recipient,
      ...req.query,
      hasUnread: req.query.hasUnread === 'true',
      isStarred: req.query.isStarred === 'true',
    });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/** GET /api/threads/thread/:id — 스레드 상세 + 메시지 목록 */
router.get('/thread/:id', (req, res) => {
  const thread = getThread(parseInt(req.params.id));
  if (!thread) return res.status(404).json({ success: false, message: '스레드 없음' });
  res.json({ success: true, data: thread });
});

/**
 * POST /api/threads — 스레드 생성
 * { recipient, channel?, subject?, participants? }
 */
router.post('/', (req, res) => {
  try {
    const thread = createThread({ tenantId: req.tenantId, ...req.body });
    res.status(201).json({ success: true, data: thread });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/threads/thread/:id/read — 스레드 전체 읽음
 */
router.post('/thread/:id/read', (req, res) => {
  const result = markThreadRead(req.tenantId, parseInt(req.params.id));
  if (!result) return res.status(404).json({ success: false, message: '스레드 없음' });
  res.json({ success: true, data: result });
});

/** POST /api/threads/thread/:id/star */
router.post('/thread/:id/star', (req, res) => {
  const result = toggleThreadStar(req.tenantId, parseInt(req.params.id));
  if (!result) return res.status(404).json({ success: false, message: '스레드 없음' });
  res.json({ success: true, data: result });
});

/** POST /api/threads/thread/:id/archive */
router.post('/thread/:id/archive', (req, res) => {
  archiveThread(req.tenantId, parseInt(req.params.id));
  res.json({ success: true, message: '아카이브됨' });
});

/**
 * POST /api/threads/thread/:id/summarize
 * Claude AI로 스레드 요약 생성
 */
router.post('/thread/:id/summarize', async (req, res) => {
  try {
    const result = await summarizeThread(parseInt(req.params.id));
    if (!result) return res.status(404).json({ success: false, message: '스레드 없음' });
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
