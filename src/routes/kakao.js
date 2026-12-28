// src/routes/kakao.js
const express = require('express');
const router  = express.Router();
const { sendAlimtalk, sendAlimtalkBulk, sendFriendtalk, getTemplateList, getAlimtalkStatus } = require('../kakao/kakaoService');
const { logRepo }   = require('../db/repository');
const { isOptedOut } = require('../services/optOutGate');
const { checkSend } = require('../middlewares/sendGuard');
const { recordFailure } = require('../alerts/alertService');
const { dryRunMiddleware, skipIfDryRun } = require('../middlewares/dryRun');
const { requireApiKey } = require('../auth/apiKeyAuth');
const logger = require('../utils/logger');

router.use(requireApiKey('sms')); // SMS 권한으로 카카오도 제어
router.use(dryRunMiddleware);

/**
 * POST /api/kakao/alimtalk
 * 알림톡 단건 발송
 */
router.post('/alimtalk', async (req, res) => {
  if (skipIfDryRun(req, res)) return;

  const { to, templateCode, variables = {}, fallbackSms = true, fallbackContent } = req.body;

  if (!to || !templateCode) {
    return res.status(400).json({ success: false, message: 'to, templateCode 필드는 필수입니다' });
  }

  // 수신거부(차단 목록·구독 해지·반송) + 일간 한도 + 사용량 한도 — 문자·이메일 발송과 같은 관문
  const denied = checkSend('KAKAO', to);
  if (denied) return res.status(denied.status).json(denied.body);

  const logId = logRepo.create({
    type: 'SMS', provider: 'kakao_alimtalk', recipient: to,
    content: `[알림톡] ${templateCode}`,
    meta: { templateCode, variables },
  });

  try {
    const result = await sendAlimtalk({ to, templateCode, variables, fallbackSms, fallbackContent });
    logRepo.updateResult(logId, { status: 'success', requestId: result.requestId });
    res.json({ success: true, message: '알림톡 발송 완료', data: { ...result, logId } });
  } catch (err) {
    logRepo.updateResult(logId, { status: 'failed', errorMsg: err.message });
    await recordFailure({ type: 'SMS', provider: 'kakao_alimtalk', recipient: to, errorMsg: err.message, logId });
    logger.error('알림톡 발송 실패', { error: err.message });
    res.status(err.status || 500).json({ success: false, code: err.code, message: err.message, logId });
  }
});

/**
 * POST /api/kakao/alimtalk/bulk
 * 알림톡 대량 발송
 *
 * Body:
 * {
 *   "templateCode": "EDU_WELCOME_01",
 *   "fallbackSms": true,
 *   "messages": [
 *     { "to": "01011111111", "variables": { "name": "홍길동", "date": "2025-04-01" } },
 *     { "to": "01022222222", "variables": { "name": "이순신", "date": "2025-04-01" } }
 *   ]
 * }
 */
router.post('/alimtalk/bulk', async (req, res) => {
  if (skipIfDryRun(req, res)) return;

  const { templateCode, messages, fallbackSms = true } = req.body;

  if (!templateCode || !Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ success: false, message: 'templateCode, messages 필드는 필수입니다' });
  }

  // 수신거부 필터링
  const blocked  = messages.filter(m => isOptedOut(m.to, 'SMS'));
  const filtered = messages.filter(m => !isOptedOut(m.to, 'SMS'));

  if (filtered.length === 0) {
    return res.status(403).json({ success: false, message: '모든 수신자가 수신거부 상태입니다', blocked: blocked.map(m => m.to) });
  }

  // 남은 수신자 수로 일간 한도·사용량 한도를 확인한다
  const denied = checkSend('KAKAO', filtered.map(m => m.to));
  if (denied) return res.status(denied.status).json(denied.body);

  const db = require('../db/database');
  const logIds = db.transaction(msgs =>
    msgs.map(m => logRepo.create({ type: 'SMS', provider: 'kakao_alimtalk', recipient: m.to, content: `[알림톡] ${templateCode}` }))
  )(filtered);

  try {
    const result = await sendAlimtalkBulk({ messages: filtered, templateCode, fallbackSms });
    db.transaction(ids => ids.forEach(id => logRepo.updateResult(id, { status: 'success', requestId: result.mid?.toString() })))(logIds);
    res.json({
      success: true,
      message: `알림톡 대량 발송 완료 (${filtered.length}건${blocked.length ? `, ${blocked.length}건 수신거부 제외` : ''})`,
      data: { ...result, logIds, blockedCount: blocked.length },
    });
  } catch (err) {
    db.transaction(ids => ids.forEach(id => logRepo.updateResult(id, { status: 'failed', errorMsg: err.message })))(logIds);
    await recordFailure({ type: 'SMS', provider: 'kakao_alimtalk', recipient: `${filtered.length}건`, errorMsg: err.message, logId: logIds[0] });
    res.status(err.status || 500).json({ success: false, code: err.code, message: err.message, logIds });
  }
});

/**
 * POST /api/kakao/friendtalk
 * 친구톡 발송
 */
router.post('/friendtalk', async (req, res) => {
  if (skipIfDryRun(req, res)) return;

  const { to, content, imageUrl, buttons } = req.body;
  if (!to || !content) return res.status(400).json({ success: false, message: 'to, content 필드 필수' });

  const denied = checkSend('KAKAO', to);
  if (denied) return res.status(denied.status).json(denied.body);

  const logId = logRepo.create({ type: 'SMS', provider: 'kakao_friendtalk', recipient: to, content });

  try {
    const result = await sendFriendtalk({ to, content, imageUrl, buttons });
    logRepo.updateResult(logId, { status: 'success', requestId: result.mid?.toString() });
    res.json({ success: true, message: '친구톡 발송 완료', data: { ...result, logId } });
  } catch (err) {
    logRepo.updateResult(logId, { status: 'failed', errorMsg: err.message });
    res.status(err.status || 500).json({ success: false, code: err.code, message: err.message, logId });
  }
});

/**
 * GET /api/kakao/templates
 * 카카오 알림톡 템플릿 목록
 */
router.get('/templates', async (req, res) => {
  try {
    const data = await getTemplateList();
    res.json({ success: true, data });
  } catch (err) {
    // 중계사(알리고) 쪽 실패·미설정: 이 서버의 오류가 아니므로 502
    if (err.code === 'NOT_CONFIGURED') return res.status(503).json({ success: false, code: err.code, message: err.message });
    res.status(502).json({ success: false, message: `카카오 중계사 호출 실패: ${err.message}` });
  }
});

/**
 * GET /api/kakao/status/:mid
 * 알림톡 발송 결과 조회
 */
router.get('/status/:mid', async (req, res) => {
  try {
    const data = await getAlimtalkStatus(req.params.mid);
    res.json({ success: true, data });
  } catch (err) {
    if (err.code === 'NOT_CONFIGURED') return res.status(503).json({ success: false, code: err.code, message: err.message });
    res.status(502).json({ success: false, message: `카카오 중계사 호출 실패: ${err.message}` });
  }
});

module.exports = router;
