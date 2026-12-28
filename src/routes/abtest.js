// src/routes/abtest.js
const express = require('express');
const router  = express.Router();
const {
  createAbTest, getAbTest, listAbTests,
  startAbTest, selectWinner, getAbTestResults,
} = require('../ab/abTestService');
const { requireApiKey } = require('../auth/apiKeyAuth');
const { groupsToRecipients } = require('../contacts/contactService');

router.use(requireApiKey('admin'));

/**
 * GET /api/ab
 * A/B 테스트 목록
 */
router.get('/', (req, res) => {
  const { status, page, limit } = req.query;
  const data = listAbTests({ tenantId: req.tenantId, status, page, limit });
  res.json({ success: true, data, total: data.length });
});

/**
 * POST /api/ab
 * A/B 테스트 생성
 *
 * Body 예시:
 * {
 *   "name": "4월 교육 공지 A/B",
 *   "type": "EMAIL",
 *   "winnerMetric": "open_rate",       // open_rate | click_rate | success_rate
 *   "testDurationMin": 120,            // 2시간 후 우승자 선정
 *   "autoSendWinner": true,
 *   "variants": [
 *     { "name": "A", "ratio": 0.5, "subject": "교육 안내", "content": "본문 A", "html": "<p>A</p>" },
 *     { "name": "B", "ratio": 0.5, "subject": "[중요] 교육 안내", "content": "본문 B", "html": "<p>B</p>" }
 *   ]
 * }
 */
router.post('/', (req, res) => {
  try {
    const test = createAbTest({ ...req.body, tenantId: req.tenantId });
    res.status(201).json({ success: true, data: test });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/ab/:id
 */
router.get('/:id', (req, res) => {
  const test = getAbTest(parseInt(req.params.id));
  if (!test) return res.status(404).json({ success: false, message: 'A/B 테스트 없음' });
  res.json({ success: true, data: test });
});

/**
 * POST /api/ab/:id/start
 * A/B 테스트 시작
 *
 * Body:
 * {
 *   "recipients": [                        // 직접 지정
 *     { "recipient": "a@test.com", "variables": {} }
 *   ],
 *   "groupIds": [1, 2],                    // OR: 연락처 그룹에서 자동 조회
 *   "channel": "EMAIL"                     // groupIds 사용 시 필수
 * }
 */
router.post('/:id/start', async (req, res) => {
  const testId = parseInt(req.params.id);
  const test   = getAbTest(testId);
  if (!test) return res.status(404).json({ success: false, message: 'A/B 테스트 없음' });
  if (test.status !== 'draft') {
    return res.status(400).json({ success: false, message: `현재 상태에서 시작 불가: ${test.status}` });
  }

  let { recipients, groupIds, channel } = req.body;

  // 그룹에서 수신자 자동 조회
  if (!recipients?.length && groupIds?.length) {
    if (!channel) return res.status(400).json({ success: false, message: 'groupIds 사용 시 channel 필수' });
    try {
      recipients = groupsToRecipients(groupIds, channel, req.tenantId);   // 자기 테넌트의 그룹만
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
  }

  if (!recipients?.length) {
    return res.status(400).json({ success: false, message: 'recipients 또는 groupIds 필수' });
  }

  // 소량 동기 / 대량 비동기
  if (recipients.length <= 200) {
    try {
      await startAbTest(testId, recipients);
      return res.json({ success: true, message: 'A/B 테스트 시작됨', data: getAbTest(testId) });
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  }

  res.status(202).json({
    success: true,
    message: `A/B 테스트 시작됨 (${recipients.length}명, 백그라운드 실행)`,
    data: { testId, totalRecipients: recipients.length },
  });
  startAbTest(testId, recipients).catch(err =>
    require('../utils/logger').error('[AB] 백그라운드 실행 오류', { testId, error: err.message })
  );
});

/**
 * POST /api/ab/:id/select-winner
 * 수동으로 우승자 선정 (테스트 기간 종료 전 강제 실행)
 */
router.post('/:id/select-winner', async (req, res) => {
  try {
    const result = await selectWinner(parseInt(req.params.id));
    res.json({ success: true, message: '우승자가 선정되었습니다', data: result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/ab/:id/results
 * 상세 결과 조회 (변형별 오픈/클릭/성공율 비교)
 */
router.get('/:id/results', (req, res) => {
  const results = getAbTestResults(parseInt(req.params.id));
  if (!results) return res.status(404).json({ success: false, message: '결과 없음' });
  res.json({ success: true, data: results });
});

module.exports = router;
