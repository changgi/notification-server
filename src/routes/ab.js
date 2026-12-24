// src/routes/ab.js — A/B 테스트 REST API (v10)
'use strict';

const express = require('express');
const router  = express.Router();
const { requireApiKey } = require('../auth/apiKeyAuth');
const {
  listTests, getTest, createTest, updateTestStatus, deleteTest,
  determineWinner, distributeRecipients,
} = require('../ab/abTestService');

router.use(requireApiKey('admin'));

/**
 * GET /api/ab
 * A/B 테스트 목록
 */
router.get('/', (req, res) => {
  const r = listTests({ tenantId: req.tenantId, ...req.query });
  res.json({ success: true, ...r });
});

/**
 * POST /api/ab
 * A/B 테스트 생성
 *
 * Body:
 * {
 *   "name": "제목 테스트 4월",
 *   "campaignId": 1,               // 연결할 캠페인 (선택)
 *   "splitMethod": "random",        // random | sequential
 *   "winnerMetric": "open",         // open | click | conversion
 *   "autoSendWinner": false,
 *   "variants": [
 *     { "name":"A", "subject":"[긴급] 교육 안내", "content":"...", "splitPct":50 },
 *     { "name":"B", "subject":"교육 일정 공지",   "content":"...", "splitPct":50 }
 *   ]
 * }
 */
router.post('/', (req, res) => {
  try {
    const test = createTest({ tenantId: req.tenantId, ...req.body });
    res.status(201).json({ success: true, message: 'A/B 테스트 생성됨', data: test });
  } catch(e) { res.status(400).json({ success: false, message: e.message }); }
});

/**
 * GET /api/ab/:id
 * 테스트 상세 (변형 통계 포함)
 */
router.get('/:id', (req, res) => {
  const t = getTest(parseInt(req.params.id));
  if (!t) return res.status(404).json({ success: false, message: '테스트 없음' });
  res.json({ success: true, data: t });
});

/**
 * PATCH /api/ab/:id/status   { status: "running" | "paused" | "done" }
 */
router.patch('/:id/status', (req, res) => {
  const { status } = req.body;
  if (!['running','paused','done','draft'].includes(status))
    return res.status(400).json({ success: false, message: '유효하지 않은 상태' });
  updateTestStatus(parseInt(req.params.id), status);
  res.json({ success: true, message: `상태 → ${status}` });
});

/**
 * GET /api/ab/:id/winner
 * 승자 판정 (현재 통계 기준)
 */
router.get('/:id/winner', (req, res) => {
  const winner = determineWinner(parseInt(req.params.id));
  if (!winner) return res.status(404).json({ success: false, message: '데이터 없음' });
  res.json({ success: true, data: winner });
});

/**
 * POST /api/ab/:id/distribute
 * 수신자 배분 미리보기 (실제 발송 없음)
 *
 * Body: { recipients: ["a@b.com","c@d.com",...] }
 */
router.post('/:id/distribute', (req, res) => {
  const test = getTest(parseInt(req.params.id));
  if (!test) return res.status(404).json({ success: false, message: '테스트 없음' });
  const { recipients = [] } = req.body;
  if (!recipients.length) return res.status(400).json({ success: false, message: 'recipients 필수' });

  const distributed = distributeRecipients(recipients, test.variants, test.split_method);
  res.json({
    success: true,
    data: distributed.map(v => ({
      variantId: v.id, name: v.name, splitPct: v.split_pct,
      count: v.recipients.length, preview: v.recipients.slice(0, 3),
    })),
  });
});

/**
 * DELETE /api/ab/:id
 */
router.delete('/:id', (req, res) => {
  deleteTest(parseInt(req.params.id));
  res.json({ success: true, message: '삭제됨' });
});

module.exports = router;
