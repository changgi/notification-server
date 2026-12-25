// src/routes/templates.js
const express = require('express');
const router = express.Router();
const Joi = require('joi');
const { templateRepo } = require('../db/repository');
const { renderTemplate } = require('../templates/templateEngine');
const { channelToType } = require('../templates/templateStore');

// 요청 본문의 별칭을 정식 필드로 바꾼다: channel → type, body → content.
// (다른 API 들은 channel/body 라는 이름을 쓰므로 여기서도 받아 준다. 정식 이름이 있으면 그쪽이 우선.)
function normalizeBody(input = {}) {
  const { channel, body, ...rest } = input;
  if (rest.type === undefined && channel !== undefined) rest.type = channelToType(channel);
  if (rest.content === undefined && body !== undefined) rest.content = body;
  return rest;
}

const templateSchema = Joi.object({
  name: Joi.string().max(100).required(),
  type: Joi.string().valid('SMS', 'EMAIL', 'BOTH').required(),
  subject: Joi.string().max(255).optional().allow(''),
  content: Joi.string().required(),      // SMS용 텍스트 / 이메일 plain text
  html: Joi.string().optional().allow(''), // 이메일 HTML
  variables: Joi.array().items(Joi.string()).optional(),
  description: Joi.string().max(500).optional().allow(''),
});

/**
 * GET /api/templates
 * 템플릿 목록
 */
router.get('/', (req, res) => {
  const { type, page, limit } = req.query;
  const result = templateRepo.findAll({
    type,
    page: Number(page) || 1,
    limit: Number(limit) || 20,
  });
  res.json({ success: true, ...result });
});

/**
 * GET /api/templates/:id
 * 템플릿 단건 조회
 */
router.get('/:id', (req, res) => {
  const id = Number(req.params.id);
  const template = templateRepo.findById(id);
  if (!template) return res.status(404).json({ success: false, message: '템플릿을 찾을 수 없습니다' });
  res.json({ success: true, data: template });
});

/**
 * POST /api/templates
 * 템플릿 생성
 *
 * Body 예시:
 * {
 *   "name": "welcome_sms",
 *   "type": "SMS",
 *   "content": "안녕하세요 {{name}}님! {{date}} 교육에 오신 것을 환영합니다.",
 *   "variables": ["name", "date"],
 *   "description": "교육 환영 SMS"
 * }
 */
router.post('/', (req, res) => {
  const { error, value } = templateSchema.validate(normalizeBody(req.body), { abortEarly: false });
  if (error) {
    return res.status(400).json({
      success: false,
      errors: error.details.map(d => d.message),
    });
  }

  try {
    const id = templateRepo.create(value);
    const created = templateRepo.findById(id);
    res.status(201).json({ success: true, message: '템플릿 생성 완료', data: created });
  } catch (err) {
    if (err.message.includes('UNIQUE')) {
      return res.status(409).json({ success: false, message: `이미 존재하는 템플릿 이름: ${value.name}` });
    }
    throw err;
  }
});

/**
 * PUT /api/templates/:id
 * 템플릿 수정
 */
router.put('/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = templateRepo.findById(id);
  if (!existing) return res.status(404).json({ success: false, message: '템플릿을 찾을 수 없습니다' });

  const { error, value } = templateSchema.validate(normalizeBody(req.body), { abortEarly: false, allowUnknown: true });
  if (error) {
    return res.status(400).json({ success: false, errors: error.details.map(d => d.message) });
  }

  templateRepo.update(id, value);
  res.json({ success: true, message: '템플릿 수정 완료', data: templateRepo.findById(id) });
});

/**
 * DELETE /api/templates/:id
 * 템플릿 비활성화 (soft delete)
 */
/**
 * PATCH /api/templates/:id
 * 일부 필드만 수정 (PUT 은 전체 교체)
 */
router.patch('/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = templateRepo.findById(id);
  if (!existing) return res.status(404).json({ success: false, message: '템플릿을 찾을 수 없습니다' });

  const patchSchema = templateSchema.fork(['name', 'type', 'content'], s => s.optional()).min(1);
  const { error, value } = patchSchema.validate(normalizeBody(req.body), { abortEarly: false });
  if (error) {
    return res.status(400).json({ success: false, errors: error.details.map(d => d.message) });
  }
  try {
    templateRepo.update(id, value);
  } catch (err) {
    if (err.message.includes('UNIQUE')) {
      return res.status(409).json({ success: false, message: `이미 존재하는 템플릿 이름: ${value.name}` });
    }
    throw err;
  }
  res.json({ success: true, message: '템플릿 수정 완료', data: templateRepo.findById(id) });
});

router.delete('/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = templateRepo.findById(id);
  if (!existing) return res.status(404).json({ success: false, message: '템플릿을 찾을 수 없습니다' });

  templateRepo.delete(id);
  res.json({ success: true, message: '템플릿 삭제 완료' });
});

/**
 * POST /api/templates/:id/preview
 * 템플릿 미리보기 (변수 치환 결과 확인)
 *
 * Body: { "variables": { "name": "홍길동", "date": "2025-01-15" } }
 */
router.post('/:id/preview', (req, res) => {
  const id = Number(req.params.id);
  const variables = req.body.variables || {};

  try {
    const rendered = renderTemplate(id, variables);
    res.json({ success: true, data: rendered });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

module.exports = router;
