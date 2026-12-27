// src/routes/sms.js (v6 - WebSocket emit 추가)
const express = require('express');
const router  = express.Router();
const { sendSms, sendSmsBulk, getSmsStatus } = require('../services/smsService');
const { renderTemplate }   = require('../templates/templateEngine');
const { logRepo }          = require('../db/repository');
const validate             = require('../middlewares/validate');
const { dryRunMiddleware, skipIfDryRun } = require('../middlewares/dryRun');
const { sendGuard, checkSend } = require('../middlewares/sendGuard');
const { requireApiKey }    = require('../auth/apiKeyAuth');
const { recordFailure }    = require('../alerts/alertService');
const { emitSendLog, emitSendUpdate, emitStatsNow } = require('../realtime/socketServer');
const logger = require('../utils/logger');

router.use(requireApiKey('sms'));
router.use(dryRunMiddleware);

router.post('/send', validate('sendSms'), sendGuard('SMS'), async (req, res) => {
  if (skipIfDryRun(req, res)) return;
  const { to, content, type, subject } = req.body;
  const logId = logRepo.create({ type: 'SMS', provider: 'sens', recipient: to, content });
  emitSendLog({ id: logId, type: 'SMS', provider: 'sens', recipient: to, status: 'pending' });
  try {
    const result = await sendSms({ to, content, type, subject });
    logRepo.updateResult(logId, { status: 'success', requestId: result.requestId });
    emitSendUpdate(logId, { status: 'success', requestId: result.requestId });
    emitStatsNow();
    res.json({ success: true, message: 'SMS 발송 완료', data: { ...result, logId } });
  } catch (err) {
    logRepo.updateResult(logId, { status: 'failed', errorMsg: err.message });
    emitSendUpdate(logId, { status: 'failed', errorMsg: err.message });
    await recordFailure({ type: 'SMS', provider: 'sens', recipient: to, errorMsg: err.message, logId });
    res.status(err.status || err.response?.status || 500).json({ success: false, code: err.code, message: err.message, logId });
  }
});

router.post('/send-template', sendGuard('SMS'), async (req, res) => {
  if (skipIfDryRun(req, res)) return;
  const { to, template: tmpl, variables = {} } = req.body;
  if (!to || !tmpl) return res.status(400).json({ success: false, message: 'to, template 필드 필수' });
  let rendered;
  try { rendered = renderTemplate(isNaN(tmpl) ? tmpl : Number(tmpl), variables); }
  catch (err) { return res.status(400).json({ success: false, message: err.message }); }
  const logId = logRepo.create({ type: 'SMS', provider: 'sens', recipient: to, content: rendered.content, templateId: rendered.templateId });
  emitSendLog({ id: logId, type: 'SMS', provider: 'sens', recipient: to, status: 'pending' });
  try {
    const result = await sendSms({ to, content: rendered.content, type: 'SMS' });
    logRepo.updateResult(logId, { status: 'success', requestId: result.requestId });
    emitSendUpdate(logId, { status: 'success' });
    emitStatsNow();
    res.json({ success: true, message: 'SMS 템플릿 발송 완료', data: { ...result, logId, rendered } });
  } catch (err) {
    logRepo.updateResult(logId, { status: 'failed', errorMsg: err.message });
    emitSendUpdate(logId, { status: 'failed', errorMsg: err.message });
    await recordFailure({ type: 'SMS', provider: 'sens', recipient: to, errorMsg: err.message, logId });
    res.status(err.status || 500).json({ success: false, code: err.code, message: err.message, logId });
  }
});

router.post('/send-bulk', validate('sendSmsBulk'), async (req, res) => {
  if (skipIfDryRun(req, res)) return;
  const { messages, type } = req.body;
  const denied = checkSend('SMS', messages.map(m => m.to));
  if (denied) return res.status(denied.status).json(denied.body);
  const db = require('../db/database');
  const logIds = db.transaction(msgs =>
    msgs.map(m => logRepo.create({ type: 'SMS', provider: 'sens', recipient: m.to, content: m.content }))
  )(messages);
  try {
    const result = await sendSmsBulk({ messages, type });
    db.transaction(ids => ids.forEach(id => logRepo.updateResult(id, { status: 'success', requestId: result.requestId })))(logIds);
    emitStatsNow();
    res.json({ success: true, message: '대량 SMS 발송 완료', data: { ...result, logIds } });
  } catch (err) {
    db.transaction(ids => ids.forEach(id => logRepo.updateResult(id, { status: 'failed', errorMsg: err.message })))(logIds);
    await recordFailure({ type: 'SMS', provider: 'sens', recipient: `${messages.length}건`, errorMsg: err.message, logId: logIds[0] });
    res.status(err.status || 500).json({ success: false, code: err.code, message: err.message, logIds });
  }
});

router.get('/status/:requestId', async (req, res) => {
  try {
    const result = await getSmsStatus(req.params.requestId);
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
