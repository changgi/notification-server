// src/routes/inbox.js  (v23)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  addMessage, listMessages, getMessage,
  markRead, toggleStar, moveToFolder, addLabel, softDelete,
  listFolders, createFolder, getStats, getBadgeCount,
} = require('../inbox/inboxService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

/** GET /api/inbox/stats */
router.get('/stats', (req, res) => {
  res.json({ success: true, data: getStats(req.tenantId) });
});

/**
 * GET /api/inbox/:recipient — 수신함 목록
 * ?folder=inbox&channel=EMAIL&isRead=false&search=&page=1
 */
router.get('/:recipient', (req, res) => {
  try {
    const result = listMessages({
      tenantId : req.tenantId,
      recipient: req.params.recipient,
      ...req.query,
      isRead: req.query.isRead !== undefined ? req.query.isRead === 'true' : undefined,
      isStarred: req.query.isStarred === 'true',
    });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/** GET /api/inbox/:recipient/badge — 미읽음 수 */
router.get('/:recipient/badge', (req, res) => {
  const count = getBadgeCount(req.tenantId, req.params.recipient);
  res.json({ success: true, data: { unreadCount: count } });
});

/** GET /api/inbox/:recipient/folders — 폴더 목록 */
router.get('/:recipient/folders', (req, res) => {
  const data = listFolders(req.tenantId, req.params.recipient);
  res.json({ success: true, data });
});

/** POST /api/inbox/:recipient/folders — 폴더 생성 */
router.post('/:recipient/folders', (req, res) => {
  try {
    const folder = createFolder(req.tenantId, req.params.recipient, req.body);
    res.status(201).json({ success: true, data: folder });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/** GET /api/inbox/message/:id — 단건 */
router.get('/message/:id', (req, res) => {
  const msg = getMessage(parseInt(req.params.id));
  if (!msg) return res.status(404).json({ success: false, message: '메시지 없음' });
  res.json({ success: true, data: msg });
});

/**
 * POST /api/inbox — 메시지 추가
 * { recipient, channel, direction?, sender?, subject?, body, htmlBody?, folder?, priority?, threadId? }
 */
router.post('/', (req, res) => {
  try {
    const msg = addMessage({ tenantId: req.tenantId, ...req.body });
    res.status(201).json({ success: true, data: msg });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/inbox/:recipient/read
 * { ids?: [1,2,3] }  — 없으면 전체 읽음
 */
router.post('/:recipient/read', (req, res) => {
  const result = markRead(req.tenantId, req.params.recipient, req.body.ids || []);
  res.json({ success: true, ...result });
});

/**
 * POST /api/inbox/message/:id/star — 별표 토글
 */
router.post('/message/:id/star', (req, res) => {
  const result = toggleStar(req.tenantId, parseInt(req.params.id));
  if (!result) return res.status(404).json({ success: false, message: '메시지 없음' });
  res.json({ success: true, data: result });
});

/**
 * POST /api/inbox/move
 * { ids: [1,2], folder: 'archive' }
 */
router.post('/move', (req, res) => {
  const { ids = [], folder } = req.body;
  if (!folder || !ids.length) return res.status(400).json({ success: false, message: 'ids, folder 필수' });
  moveToFolder(req.tenantId, ids, folder);
  res.json({ success: true, message: `${ids.length}건 이동됨` });
});

/**
 * POST /api/inbox/message/:id/label
 * { label: '중요' }
 */
router.post('/message/:id/label', (req, res) => {
  const result = addLabel(req.tenantId, parseInt(req.params.id), req.body.label);
  if (!result) return res.status(404).json({ success: false, message: '메시지 없음' });
  res.json({ success: true, data: result });
});

/**
 * DELETE /api/inbox/messages
 * { ids: [1,2,3] }
 */
router.delete('/messages', (req, res) => {
  const { ids = [] } = req.body;
  if (!ids.length) return res.status(400).json({ success: false, message: 'ids 필수' });
  softDelete(req.tenantId, ids);
  res.json({ success: true, message: `${ids.length}건 삭제됨` });
});

module.exports = router;
