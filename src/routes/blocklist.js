// src/routes/blocklist.js
const express = require('express');
const router = express.Router();
const { block, unblock, findAll, isBlocked } = require('../blocklist/blocklistService');

/**
 * GET /api/blocklist
 * 수신거부 목록 조회
 * Query: channel=SMS|EMAIL|ALL, page, limit
 */
router.get('/', (req, res) => {
  const { channel, page, limit } = req.query;
  const result = findAll({ channel, page: Number(page) || 1, limit: Number(limit) || 20 });
  res.json({ success: true, ...result });
});

/**
 * POST /api/blocklist
 * 수신거부 등록
 * Body: { address, channel, reason }
 *
 * 예시:
 * { "address": "01012345678", "channel": "SMS", "reason": "user_request" }
 * { "address": "user@example.com", "channel": "EMAIL", "reason": "bounce" }
 */
router.post('/', (req, res) => {
  const { address, channel = 'ALL', reason = 'admin', blockedBy = 'admin' } = req.body;
  if (!address) return res.status(400).json({ success: false, message: 'address는 필수입니다' });

  block({ address, channel, reason, blockedBy });
  res.status(201).json({ success: true, message: '수신거부 등록 완료', data: { address, channel, reason } });
});

/**
 * POST /api/blocklist/bulk
 * 수신거부 대량 등록
 * Body: { addresses: ["01011111111", "01022222222"], channel: "SMS", reason: "user_request" }
 */
router.post('/bulk', (req, res) => {
  const { addresses, channel = 'ALL', reason = 'admin' } = req.body;
  if (!Array.isArray(addresses) || addresses.length === 0) {
    return res.status(400).json({ success: false, message: 'addresses 배열이 필요합니다' });
  }

  const results = addresses.map(address => ({
    address,
    success: block({ address, channel, reason, blockedBy: 'admin' }),
  }));

  res.status(201).json({
    success: true,
    message: `${results.filter(r => r.success).length}건 수신거부 등록 완료`,
    data: results,
  });
});

/**
 * DELETE /api/blocklist
 * 수신거부 해제
 * Body: { address, channel }
 */
router.delete('/', (req, res) => {
  const { address, channel } = req.body;
  if (!address) return res.status(400).json({ success: false, message: 'address는 필수입니다' });

  unblock({ address, channel });
  res.json({ success: true, message: '수신거부 해제 완료' });
});

/**
 * GET /api/blocklist/check
 * 특정 주소의 수신거부 여부 확인
 * Query: address, channel
 */
router.get('/check', (req, res) => {
  const { address, channel = 'ALL' } = req.query;
  if (!address) return res.status(400).json({ success: false, message: 'address 파라미터가 필요합니다' });

  const blocked = isBlocked(address, channel);
  res.json({ success: true, data: { address, channel, blocked } });
});

module.exports = router;
