// src/routes/schedule.js
const express = require('express');
const router = express.Router();
const { scheduleJob, cancelJob, listJobs } = require('../scheduler/jobScheduler');
const Joi = require('joi');

const scheduleSchema = Joi.object({
  type:        Joi.string().valid('SMS', 'EMAIL').required(),
  provider:    Joi.string().valid('sens', 'smtp', 'sendgrid', 'ses').default('smtp'),
  recipient:   Joi.alternatives().try(
                 Joi.string().required(),
                 Joi.array().items(Joi.string()).min(1)
               ).required(),
  subject:     Joi.string().max(255).optional().allow(''),
  content:     Joi.string().optional().allow(''),
  html:        Joi.string().optional().allow(''),
  template:    Joi.alternatives().try(Joi.number(), Joi.string()).optional(),
  variables:   Joi.object().optional(),
  scheduledAt: Joi.string().isoDate().required()
    .messages({ 'string.isoDate': 'scheduledAt은 ISO8601 형식이어야 합니다 (예: 2025-03-20T09:00:00)' }),
  retryMax:    Joi.number().integer().min(0).max(5).default(3),
  meta:        Joi.object().optional(),
}).or('content', 'html', 'template');

/**
 * GET /api/schedule
 * 예약 잡 목록
 * Query: status=pending|done|failed|cancelled, type=SMS|EMAIL, page, limit
 */
router.get('/', (req, res) => {
  const { status, type, page, limit } = req.query;
  const result = listJobs({ status, type, page: Number(page) || 1, limit: Number(limit) || 20 });
  res.json({ success: true, ...result });
});

/**
 * POST /api/schedule
 * 예약 발송 등록
 *
 * 예시 (SMS):
 * {
 *   "type": "SMS",
 *   "recipient": "01012345678",
 *   "content": "공지: 내일 교육이 있습니다.",
 *   "scheduledAt": "2025-03-20T09:00:00",
 *   "retryMax": 3
 * }
 *
 * 예시 (템플릿 이메일):
 * {
 *   "type": "EMAIL",
 *   "provider": "sendgrid",
 *   "recipient": "user@example.com",
 *   "template": "edu_welcome",
 *   "variables": { "name": "홍길동", "date": "2025-03-20" },
 *   "scheduledAt": "2025-03-19T18:00:00"
 * }
 */
router.post('/', (req, res) => {
  const { error, value } = scheduleSchema.validate(req.body, { abortEarly: false });
  if (error) {
    return res.status(400).json({
      success: false,
      errors: error.details.map(d => d.message),
    });
  }

  // 과거 시각 체크
  if (new Date(value.scheduledAt) <= new Date()) {
    return res.status(400).json({
      success: false,
      message: 'scheduledAt은 현재 시각 이후여야 합니다',
    });
  }

  // template 필드를 templateId로 변환
  let templateId = null;
  if (value.template !== undefined) {
    templateId = isNaN(value.template) ? value.template : Number(value.template);
  }

  const jobId = scheduleJob({
    type:        value.type,
    provider:    value.provider,
    recipient:   value.recipient,
    subject:     value.subject,
    content:     value.content,
    html:        value.html,
    templateId,
    variables:   value.variables,
    scheduledAt: value.scheduledAt,
    retryMax:    value.retryMax,
    meta:        value.meta || {},
  });

  res.status(201).json({
    success: true,
    message: '예약 발송 등록 완료',
    data: { jobId, scheduledAt: value.scheduledAt, type: value.type },
  });
});

/**
 * DELETE /api/schedule/:id
 * 예약 잡 취소
 */
router.delete('/:id', (req, res) => {
  const id = Number(req.params.id);
  const cancelled = cancelJob(id);
  if (!cancelled) {
    return res.status(404).json({
      success: false,
      message: '취소 가능한 예약 잡을 찾을 수 없습니다 (이미 처리됐거나 없는 ID)',
    });
  }
  res.json({ success: true, message: `예약 잡 #${id} 취소 완료` });
});

module.exports = router;
