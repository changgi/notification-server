// src/routes/center.js  (v17)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  push, pushBulk, list, markRead, archive, remove, purgeExpired,
  getPreferences, setPreference, getStats,
} = require('../notificationcenter/centerService');
const { requireApiKey } = require('../auth/apiKeyAuth');

// 수신자는 API Key 없이도 자신의 알림 조회 가능 (Bearer = recipient token)
// 관리자(push·stats) 는 admin 권한 필요
router.use(requireApiKey('admin'));

/**
 * GET /api/center/stats — 전체 통계
 */
router.get('/stats', (req, res) => {
  res.json({ success: true, data: getStats(req.tenantId) });
});

/**
 * GET /api/center/:recipient — 수신자 알림 목록
 * ?unreadOnly=true&category=&type=&page=&limit=
 */
router.get('/:recipient', (req, res) => {
  try {
    const result = list({
      tenantId  : req.tenantId,
      recipient : req.params.recipient,
      ...req.query,
      unreadOnly: req.query.unreadOnly === 'true',
    });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/center — 알림 발송
 * { recipient, title, body, type?, category?, actionUrl?, priority?, expiresAt?, metadata? }
 */
router.post('/', (req, res) => {
  try {
    const notif = push({ tenantId: req.tenantId, ...req.body });
    res.status(201).json({ success: true, data: notif });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/center/bulk — 여러 수신자에게 발송
 * { notifications: [{recipient, title, body, ...}] }
 */
router.post('/bulk', (req, res) => {
  const { notifications = [] } = req.body;
  if (!notifications.length) return res.status(400).json({ success: false, message: 'notifications 필수' });
  const results = pushBulk(notifications.map(n => ({ tenantId: req.tenantId, ...n })));
  res.json({ success: true, data: results });
});

/**
 * POST /api/center/:recipient/read
 * { ids?: [1,2,3] }  — 없으면 전체 읽음
 */
router.post('/:recipient/read', (req, res) => {
  const result = markRead(req.tenantId, req.params.recipient, req.body.ids || []);
  res.json({ success: true, ...result });
});

/**
 * POST /api/center/:recipient/archive
 * { ids?: [1,2,3] }  — 없으면 읽은 것 전체 아카이브
 */
router.post('/:recipient/archive', (req, res) => {
  const result = archive(req.tenantId, req.params.recipient, req.body.ids || []);
  res.json({ success: true, ...result });
});

/**
 * DELETE /api/center/:recipient/:id — 단건 삭제
 */
router.delete('/:recipient/:id', (req, res) => {
  remove(req.tenantId, req.params.recipient, parseInt(req.params.id));
  res.json({ success: true, message: '삭제됨' });
});

/**
 * DELETE /api/center/:recipient/purge — 만료 알림 정리
 */
router.delete('/:recipient/purge', (req, res) => {
  const deleted = purgeExpired(req.tenantId);
  res.json({ success: true, data: { deleted } });
});

/**
 * GET /api/center/:recipient/preferences — 수신 설정
 */
router.get('/:recipient/preferences', (req, res) => {
  const prefs = getPreferences(req.tenantId, req.params.recipient);
  res.json({ success: true, data: prefs });
});

/**
 * PUT /api/center/:recipient/preferences/:category
 * { enabled: true|false }
 */
router.put('/:recipient/preferences/:category', (req, res) => {
  const pref = setPreference(req.tenantId, req.params.recipient, req.params.category, req.body.enabled !== false);
  res.json({ success: true, data: pref });
});

module.exports = router;
