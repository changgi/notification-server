// src/routes/segments.js  (v19)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  listSegments, getSegment, createSegment, updateSegment, deleteSegment,
  addMembers, removeMembers, getMembers,
  computeSegment, getRecipients, importCsv, getStats,
} = require('../segment/segmentService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

/** GET /api/segments/stats */
router.get('/stats', (req, res) => {
  res.json({ success: true, data: getStats(req.tenantId) });
});

/** GET /api/segments */
router.get('/', (req, res) => {
  res.json({ success: true, data: listSegments(req.tenantId) });
});

/** GET /api/segments/:id */
router.get('/:id', (req, res) => {
  const seg = getSegment(parseInt(req.params.id));
  if (!seg) return res.status(404).json({ success: false, message: '세그먼트 없음' });
  res.json({ success: true, data: seg });
});

/** GET /api/segments/:id/members */
router.get('/:id/members', (req, res) => {
  const result = getMembers(parseInt(req.params.id), req.query);
  res.json({ success: true, ...result });
});

/**
 * GET /api/segments/:id/recipients
 * 발송 가능한 주소 목록 (구독 상태 필터링 포함)
 */
router.get('/:id/recipients', (req, res) => {
  const addresses = getRecipients(parseInt(req.params.id), {
    tenantId: req.tenantId, channel: req.query.channel,
    checkSubscription: req.query.checkSubscription !== 'false',
  });
  res.json({ success: true, data: addresses, count: addresses.length });
});

/**
 * POST /api/segments
 * { name, description?, type?, rules?: [{field,op,value}], channel? }
 */
router.post('/', (req, res) => {
  try {
    const seg = createSegment({ tenantId: req.tenantId, ...req.body });
    res.status(201).json({ success: true, data: seg });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/** PATCH /api/segments/:id */
router.patch('/:id', (req, res) => {
  const seg = updateSegment(parseInt(req.params.id), req.body);
  if (!seg) return res.status(404).json({ success: false, message: '세그먼트 없음' });
  res.json({ success: true, data: seg });
});

/** DELETE /api/segments/:id */
router.delete('/:id', (req, res) => {
  deleteSegment(parseInt(req.params.id));
  res.json({ success: true, message: '삭제됨' });
});

/**
 * POST /api/segments/:id/members
 * { addresses: ['a@b.com', ...] }
 */
router.post('/:id/members', (req, res) => {
  const { addresses = [] } = req.body;
  if (!addresses.length) return res.status(400).json({ success: false, message: 'addresses 필수' });
  const added = addMembers(parseInt(req.params.id), req.tenantId, addresses);
  res.json({ success: true, data: { added } });
});

/**
 * DELETE /api/segments/:id/members
 * { addresses: [...] }
 */
router.delete('/:id/members', (req, res) => {
  const { addresses = [] } = req.body;
  removeMembers(parseInt(req.params.id), addresses);
  res.json({ success: true, message: '제거됨' });
});

/**
 * POST /api/segments/:id/compute
 * 동적 세그먼트 멤버 재계산
 */
router.post('/:id/compute', (req, res) => {
  const count = computeSegment(parseInt(req.params.id));
  res.json({ success: true, data: { memberCount: count } });
});

/**
 * POST /api/segments/:id/import/csv
 */
router.post('/:id/import/csv', (req, res) => {
  try {
    const file = req.files?.file?.[0] || req.file;
    if (!file) return res.status(400).json({ success: false, message: '파일 없음' });
    const result = importCsv(parseInt(req.params.id), req.tenantId, file.buffer.toString('utf8'));
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

module.exports = router;
