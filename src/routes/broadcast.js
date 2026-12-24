// src/routes/broadcast.js
const express = require('express');
const router  = express.Router();
const multer  = require('multer');
const {
  createCampaign, getCampaign, listCampaigns,
  updateCampaignStatus, addRecipients, getRecipientStats,
  parseRecipientsCsv, executeCampaign,
} = require('../broadcast/broadcastService');
const { requireApiKey } = require('../auth/apiKeyAuth');
const logger = require('../utils/logger');

router.use(requireApiKey('admin'));

// CSV 업로드용 multer (메모리 저장)
const csvUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'text/csv' || file.originalname.endsWith('.csv')) cb(null, true);
    else cb(new Error('CSV 파일만 허용됩니다'));
  },
});

/**
 * GET /api/broadcast
 * 캠페인 목록 조회
 */
router.get('/', (req, res) => {
  const { status, page, limit } = req.query;
  const result = listCampaigns({ tenantId: req.tenantId, status, page, limit });
  res.json({ success: true, ...result });
});

/**
 * POST /api/broadcast
 * 캠페인 생성
 *
 * Body:
 * {
 *   "name": "4월 교육 공지",
 *   "type": "EMAIL",
 *   "provider": "smtp",
 *   "subject": "{{name}}님, 4월 교육 일정 안내",
 *   "content": "안녕하세요 {{name}}님, ...",
 *   "html": "<p>HTML 내용...</p>",
 *   "variables": { "course": "기록관리 기초" },
 *   "scheduledAt": "2025-04-01T09:00:00"
 * }
 */
router.post('/', (req, res) => {
  try {
    const campaign = createCampaign({
      ...req.body,
      tenantId:  req.tenantId,
      createdBy: req.apiKeyName,
    });
    res.status(201).json({ success: true, message: '캠페인 생성 완료', data: campaign });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/broadcast/:id
 * 캠페인 단건 조회
 */
router.get('/:id', (req, res) => {
  const campaign = getCampaign(parseInt(req.params.id));
  if (!campaign) return res.status(404).json({ success: false, message: '캠페인 없음' });
  res.json({ success: true, data: campaign });
});

/**
 * DELETE /api/broadcast/:id
 * 캠페인 취소
 */
router.delete('/:id', (req, res) => {
  const campaign = getCampaign(parseInt(req.params.id));
  if (!campaign) return res.status(404).json({ success: false, message: '캠페인 없음' });
  if (campaign.status === 'sending') {
    return res.status(400).json({ success: false, message: '발송 중인 캠페인은 취소할 수 없습니다' });
  }
  updateCampaignStatus(parseInt(req.params.id), 'cancelled');
  res.json({ success: true, message: '캠페인이 취소되었습니다' });
});

/**
 * POST /api/broadcast/:id/recipients
 * 수신자 목록 직접 등록 (JSON)
 *
 * Body:
 * {
 *   "recipients": [
 *     { "recipient": "user@archives.go.kr", "variables": { "name": "홍길동" } },
 *     { "recipient": "01012345678" }
 *   ]
 * }
 */
router.post('/:id/recipients', (req, res) => {
  const { recipients } = req.body;
  if (!Array.isArray(recipients) || !recipients.length) {
    return res.status(400).json({ success: false, message: 'recipients 배열 필수' });
  }

  const campaign = getCampaign(parseInt(req.params.id));
  if (!campaign) return res.status(404).json({ success: false, message: '캠페인 없음' });
  if (!['draft'].includes(campaign.status)) {
    return res.status(400).json({ success: false, message: 'draft 상태에서만 수신자 추가 가능' });
  }

  addRecipients(parseInt(req.params.id), recipients);
  res.json({ success: true, message: `${recipients.length}명 등록 완료` });
});

/**
 * POST /api/broadcast/:id/recipients/csv
 * 수신자 목록 CSV 파일 업로드
 *
 * CSV 형식:
 * recipient,name,date
 * user@test.com,홍길동,2025-04-01
 * 01012345678,이순신,2025-04-02
 */
router.post('/:id/recipients/csv', csvUpload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ success: false, message: 'CSV 파일 필수 (field: file)' });

  const campaign = getCampaign(parseInt(req.params.id));
  if (!campaign) return res.status(404).json({ success: false, message: '캠페인 없음' });
  if (campaign.status !== 'draft') {
    return res.status(400).json({ success: false, message: 'draft 상태에서만 수신자 추가 가능' });
  }

  try {
    const csvText    = req.file.buffer.toString('utf-8');
    const recipients = parseRecipientsCsv(csvText);
    addRecipients(parseInt(req.params.id), recipients);
    res.json({
      success: true,
      message: `CSV에서 ${recipients.length}명 등록 완료`,
      data:    { count: recipients.length, preview: recipients.slice(0, 3) },
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/broadcast/:id/recipients/stats
 * 캠페인 수신자 발송 진행 현황
 */
router.get('/:id/recipients/stats', (req, res) => {
  const stats = getRecipientStats(parseInt(req.params.id));
  const total  = stats.reduce((s, r) => s + r.cnt, 0);
  res.json({ success: true, data: { stats, total } });
});

/**
 * POST /api/broadcast/:id/send
 * 캠페인 즉시 발송 시작
 * (대용량은 비동기 실행 후 202 즉시 반환)
 */
router.post('/:id/send', async (req, res) => {
  const campaignId = parseInt(req.params.id);
  const campaign   = getCampaign(campaignId);
  if (!campaign) return res.status(404).json({ success: false, message: '캠페인 없음' });

  if (!['draft','scheduled'].includes(campaign.status)) {
    return res.status(400).json({ success: false, message: `현재 상태에서 발송 불가: ${campaign.status}` });
  }
  if (campaign.total_count === 0) {
    return res.status(400).json({ success: false, message: '수신자가 없습니다. 먼저 수신자를 등록하세요.' });
  }

  const { batchSize = 50, delayMs = 200 } = req.body;

  logger.info('[Broadcast] 발송 요청', { campaignId, totalCount: campaign.total_count });

  // 소량(<= 100)은 동기 실행, 대량은 비동기
  if (campaign.total_count <= 100) {
    try {
      const result = await executeCampaign(campaignId, { batchSize, delayMs });
      return res.json({ success: true, message: '캠페인 발송 완료', data: result });
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  }

  // 대량: 백그라운드 실행 후 202 즉시 반환
  res.status(202).json({
    success: true,
    message: `캠페인 발송을 시작했습니다 (${campaign.total_count}건). 진행 현황은 /api/broadcast/${campaignId}/recipients/stats 에서 확인하세요.`,
    data: { campaignId, totalCount: campaign.total_count },
  });

  // 백그라운드 실행
  executeCampaign(campaignId, { batchSize, delayMs }).catch(err => {
    logger.error('[Broadcast] 백그라운드 캠페인 실패', { campaignId, error: err.message });
  });
});

module.exports = router;
