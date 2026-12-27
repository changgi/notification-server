// src/routes/email.js (v5 - 첨부파일 + multipart 지원)
const express  = require('express');
const router   = express.Router();
const { sendEmail, sendEmailMultiProvider } = require('../services/emailService');
const { renderTemplate }     = require('../templates/templateEngine');
const { logRepo }            = require('../db/repository');
const { dryRunMiddleware, skipIfDryRun } = require('../middlewares/dryRun');
const { requireApiKey }      = require('../auth/apiKeyAuth');
const { recordFailure }      = require('../alerts/alertService');
const { emailUpload, handleUploadError, cleanupFiles } = require('../middlewares/upload');
const logger = require('../utils/logger');
const { checkSend } = require('../middlewares/sendGuard');

router.use(requireApiKey('email'));
router.use(dryRunMiddleware);

// ── 필드 파싱 헬퍼 (multipart body는 문자열) ──
function parseField(val) {
  if (!val) return undefined;
  try { return JSON.parse(val); } catch { return val; }
}

/**
 * POST /api/email/send
 * Content-Type: application/json  OR  multipart/form-data (첨부파일 있을 때)
 *
 * multipart 예:
 *   to, subject, html/text, provider, cc, bcc (일반 필드)
 *   files[] (파일 필드, 최대 5개)
 */
router.post('/send',
  emailUpload.array('files', 5),
  handleUploadError,
  async (req, res) => {
    if (skipIfDryRun(req, res)) return;

    const to       = parseField(req.body.to);
    const subject  = req.body.subject;
    const html     = req.body.html;
    const text     = req.body.text;
    const cc       = parseField(req.body.cc);
    const bcc      = parseField(req.body.bcc);
    const provider = req.body.provider || 'smtp';
    const files    = req.files || [];

    if (!to || !subject || (!html && !text)) {
      cleanupFiles(files);
      return res.status(400).json({ success: false, message: 'to, subject, html/text 필수' });
    }

    const denied = checkSend('EMAIL', [to, cc, bcc].flat().filter(Boolean));
    if (denied) { cleanupFiles(files); return res.status(denied.status).json(denied.body); }

    const recipient = Array.isArray(to) ? to.join(',') : to;
    const logId = logRepo.create({ type: 'EMAIL', provider, recipient, subject, content: text || html });

    try {
      const result = await sendEmail({ to, subject, html, text, cc, bcc, provider, files });
      logRepo.updateResult(logId, { status: 'success', messageId: result.messageId });
      cleanupFiles(files);
      res.json({
        success: true,
        message: `이메일 발송 완료${files.length ? ` (첨부 ${files.length}개)` : ''}`,
        data: { ...result, logId, attachments: files.length },
      });
    } catch (err) {
      logRepo.updateResult(logId, { status: 'failed', errorMsg: err.message });
      await recordFailure({ type: 'EMAIL', provider, recipient, errorMsg: err.message, logId });
      cleanupFiles(files);
      res.status(err.status || 500).json({ success: false, code: err.code, message: err.message, logId });
    }
  }
);

/**
 * POST /api/email/send-template
 */
router.post('/send-template',
  emailUpload.array('files', 5),
  handleUploadError,
  async (req, res) => {
    if (skipIfDryRun(req, res)) return;

    const to        = parseField(req.body.to);
    const tmpl      = req.body.template;
    const variables = parseField(req.body.variables) || {};
    const provider  = req.body.provider || 'smtp';
    const cc        = parseField(req.body.cc);
    const bcc       = parseField(req.body.bcc);
    const files     = req.files || [];

    if (!to || !tmpl) {
      cleanupFiles(files);
      return res.status(400).json({ success: false, message: 'to, template 필드 필수' });
    }

    const denied = checkSend('EMAIL', [to, cc, bcc].flat().filter(Boolean));
    if (denied) { cleanupFiles(files); return res.status(denied.status).json(denied.body); }

    let rendered;
    try { rendered = renderTemplate(isNaN(tmpl) ? tmpl : Number(tmpl), variables); }
    catch (err) {
      cleanupFiles(files);
      return res.status(400).json({ success: false, message: err.message });
    }

    const recipient = Array.isArray(to) ? to.join(',') : to;
    const logId = logRepo.create({
      type: 'EMAIL', provider, recipient,
      subject: rendered.subject, content: rendered.content, templateId: rendered.templateId,
    });

    try {
      const result = await sendEmail({
        to, subject: rendered.subject, html: rendered.html || undefined,
        text: rendered.content, cc, bcc, provider, files,
      });
      logRepo.updateResult(logId, { status: 'success', messageId: result.messageId });
      cleanupFiles(files);
      res.json({ success: true, message: '이메일 템플릿 발송 완료', data: { ...result, logId, rendered } });
    } catch (err) {
      logRepo.updateResult(logId, { status: 'failed', errorMsg: err.message });
      await recordFailure({ type: 'EMAIL', provider, recipient, errorMsg: err.message, logId });
      cleanupFiles(files);
      res.status(err.status || 500).json({ success: false, code: err.code, message: err.message, logId });
    }
  }
);

/**
 * POST /api/email/send-multi
 */
router.post('/send-multi', async (req, res) => {
  if (skipIfDryRun(req, res)) return;
  const { providers, ...params } = req.body;
  if (!providers?.length) return res.status(400).json({ success: false, message: 'providers 배열 필요' });
  try {
    const results = await sendEmailMultiProvider({ providers, ...params });
    const allFailed = results.every(r => r.status === 'rejected');
    res.status(allFailed ? 500 : 200).json({ success: !allFailed, data: results });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
