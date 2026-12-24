// src/middlewares/validate.js
const Joi = require('joi');

const schemas = {
  // SMS 단건 발송
  sendSms: Joi.object({
    to: Joi.string()
      .pattern(/^01[0-9]{8,9}$/)
      .required()
      .messages({
        'string.pattern.base': '올바른 휴대폰 번호를 입력해주세요 (예: 01012345678)',
        'any.required': '수신번호(to)는 필수입니다',
      }),
    content: Joi.string().max(90).required().messages({
      'string.max': 'SMS 내용은 90자를 초과할 수 없습니다',
      'any.required': '내용(content)은 필수입니다',
    }),
    type: Joi.string().valid('SMS', 'LMS', 'MMS').default('SMS'),
    subject: Joi.when('type', {
      is: Joi.valid('LMS', 'MMS'),
      then: Joi.string().max(40).optional(),
    }),
  }),

  // SMS 대량 발송
  sendSmsBulk: Joi.object({
    messages: Joi.array()
      .items(
        Joi.object({
          to: Joi.string().pattern(/^01[0-9]{8,9}$/).required(),
          content: Joi.string().max(90).required(),
          subject: Joi.string().max(40).optional(),
        })
      )
      .min(1)
      .max(1000)
      .required()
      .messages({
        'array.min': '최소 1건 이상 입력해주세요',
        'array.max': '한 번에 최대 1000건까지 발송 가능합니다',
      }),
    type: Joi.string().valid('SMS', 'LMS', 'MMS').default('SMS'),
  }),

  // 이메일 단건 발송
  sendEmail: Joi.object({
    to: Joi.alternatives()
      .try(
        Joi.string().email(),
        Joi.array().items(Joi.string().email()).min(1).max(50)
      )
      .required()
      .messages({ 'any.required': '수신자(to)는 필수입니다' }),
    subject: Joi.string().max(255).required().messages({
      'any.required': '제목(subject)은 필수입니다',
    }),
    html: Joi.string().optional(),
    text: Joi.string().optional(),
    cc: Joi.alternatives()
      .try(
        Joi.string().email(),
        Joi.array().items(Joi.string().email())
      )
      .optional(),
    bcc: Joi.alternatives()
      .try(
        Joi.string().email(),
        Joi.array().items(Joi.string().email())
      )
      .optional(),
    provider: Joi.string().valid('smtp', 'sendgrid', 'ses').default('smtp'),
  }).or('html', 'text'),
};

const validate = (schemaName) => (req, res, next) => {
  const schema = schemas[schemaName];
  if (!schema) return next();

  const { error, value } = schema.validate(req.body, { abortEarly: false });
  if (error) {
    return res.status(400).json({
      success: false,
      message: '입력값 오류',
      errors: error.details.map((d) => d.message),
    });
  }
  req.body = value;
  next();
};

module.exports = validate;
