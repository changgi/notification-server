// src/routes/sendTime.js  (v22)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  recommend, recommendBulk, scheduleBuckets,
  getProfile, getGlobalBestTimes, getStats,
} = require('../sendtime/sendTimeService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

/** GET /api/send-time/stats */
router.get('/stats', (req, res) => {
  res.json({ success: true, data: getStats(req.tenantId) });
});

/** GET /api/send-time/global-best?channel=EMAIL */
router.get('/global-best', (req, res) => {
  const data = getGlobalBestTimes(req.tenantId, req.query.channel || 'EMAIL');
  res.json({ success: true, data });
});

/**
 * GET /api/send-time/recommend?recipient=user@x.com&channel=EMAIL
 * 단일 수신자 최적 발송 시각 추천
 */
router.get('/recommend', (req, res) => {
  const { recipient, channel = 'EMAIL', lookAheadHours } = req.query;
  if (!recipient) return res.status(400).json({ success: false, message: 'recipient 필수' });
  const data = recommend(req.tenantId, recipient, channel,
    { lookAheadHours: parseInt(lookAheadHours || 168) });
  res.json({ success: true, data });
});

/**
 * GET /api/send-time/profile?recipient=user@x.com&channel=EMAIL
 * 수신자 참여 프로필 조회
 */
router.get('/profile', (req, res) => {
  const { recipient, channel = 'EMAIL' } = req.query;
  if (!recipient) return res.status(400).json({ success: false, message: 'recipient 필수' });
  const data = getProfile(req.tenantId, recipient, channel);
  res.json({ success: true, data });
});

/**
 * POST /api/send-time/recommend-bulk
 * { recipients: ['a@b.com', ...], channel? }
 */
router.post('/recommend-bulk', (req, res) => {
  const { recipients = [], channel = 'EMAIL' } = req.body;
  if (!recipients.length) return res.status(400).json({ success: false, message: 'recipients 필수' });
  const data = recommendBulk(req.tenantId, recipients, channel);
  res.json({ success: true, data });
});

/**
 * POST /api/send-time/schedule-buckets
 * { recipients, channel? }
 * 수신자를 최적 발송 시각 버킷으로 그룹화
 */
router.post('/schedule-buckets', (req, res) => {
  const { recipients = [], channel = 'EMAIL' } = req.body;
  if (!recipients.length) return res.status(400).json({ success: false, message: 'recipients 필수' });
  const data = scheduleBuckets(req.tenantId, recipients, channel);
  res.json({ success: true, data });
});

module.exports = router;
