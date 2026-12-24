// src/routes/i18n.js
const express = require('express');
const router  = express.Router();
const { registerLocalizedTemplates, renderLocalizedTemplate, localeMiddleware, SUPPORTED_LOCALES } = require('../i18n/i18nService');
const { requireApiKey } = require('../auth/apiKeyAuth');
const { enqueueSms, enqueueEmail } = require('../queue/queueService');

router.use(requireApiKey('admin'));
router.use(localeMiddleware);

/**
 * GET /api/i18n/locales
 * 지원 언어 목록
 */
router.get('/locales', (req, res) => {
  res.json({
    success: true,
    data: {
      supported: SUPPORTED_LOCALES,
      default: 'ko',
      labels: { ko: '한국어', en: 'English', ja: '日本語', zh: '中文' },
    },
  });
});

/**
 * POST /api/i18n/templates
 * 다국어 템플릿 세트 일괄 등록
 *
 * Body:
 * {
 *   "baseName": "edu_welcome",
 *   "type": "BOTH",
 *   "variables": ["name", "date"],
 *   "locales": {
 *     "ko": { "subject": "{{name}}님 환영합니다", "content": "{{date}} 교육 신청 완료!", "html": "<h1>...</h1>" },
 *     "en": { "subject": "Welcome {{name}}", "content": "Your registration for {{date}} is confirmed!", "html": "<h1>...</h1>" },
 *     "ja": { "subject": "{{name}}様ようこそ", "content": "{{date}}の研修申込が完了しました。" }
 *   }
 * }
 */
router.post('/templates', (req, res) => {
  const { baseName, type, variables, locales } = req.body;

  if (!baseName || !type || !locales || typeof locales !== 'object') {
    return res.status(400).json({ success: false, message: 'baseName, type, locales 필드 필수' });
  }

  const registered = registerLocalizedTemplates({ baseName, type, variables, locales });
  res.status(201).json({
    success: true,
    message: `${registered.length}개 다국어 템플릿 등록 완료`,
    data: { baseName, registered },
  });
});

/**
 * POST /api/i18n/templates/:name/preview
 * 다국어 템플릿 미리보기
 *
 * Query: ?lang=en
 * Body: { "variables": { "name": "홍길동", "date": "2025-04-01" } }
 */
router.post('/templates/:name/preview', (req, res) => {
  const { name }      = req.params;
  const { variables } = req.body;
  const locale        = req.locale;

  try {
    const rendered = renderLocalizedTemplate(name, variables, locale);
    res.json({ success: true, data: { ...rendered, locale } });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/i18n/sms/send
 * 다국어 템플릿 SMS 발송 (큐 사용)
 *
 * Query: ?lang=en  (또는 헤더 X-Locale: en, Accept-Language)
 * Body: { "to": "01012345678", "template": "edu_welcome", "variables": {...} }
 */
router.post('/sms/send', async (req, res) => {
  const { to, template, variables = {} } = req.body;
  const locale = req.locale;

  if (!to || !template) return res.status(400).json({ success: false, message: 'to, template 필드 필수' });

  try {
    const rendered = renderLocalizedTemplate(template, variables, locale);
    const result   = await enqueueSms({ to, content: rendered.content });
    res.json({
      success: true,
      message: `SMS 발송 요청 완료 (언어: ${locale})`,
      data: { ...result, locale, rendered },
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/i18n/email/send
 * 다국어 템플릿 이메일 발송 (큐 사용)
 */
router.post('/email/send', async (req, res) => {
  const { to, template, variables = {}, provider = 'smtp' } = req.body;
  const locale = req.locale;

  if (!to || !template) return res.status(400).json({ success: false, message: 'to, template 필드 필수' });

  try {
    const rendered = renderLocalizedTemplate(template, variables, locale);
    const result   = await enqueueEmail({
      to, subject: rendered.subject,
      html: rendered.html || undefined,
      text: rendered.content,
      provider,
    });
    res.json({
      success: true,
      message: `이메일 발송 요청 완료 (언어: ${locale})`,
      data: { ...result, locale, rendered },
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

module.exports = router;
