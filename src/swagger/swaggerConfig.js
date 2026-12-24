// src/swagger/swaggerConfig.js
const swaggerJsdoc = require('swagger-jsdoc');

const definition = {
  openapi: '3.0.0',
  info: {
    title: '📨 Notification API Server',
    version: '6.0.0',
    description: `
## SMS · Email · KakaoTalk 통합 발송 API

### 인증
모든 API는 \`Authorization: Bearer <api_key>\` 헤더가 필요합니다.  
마스터 키로 \`POST /api/keys\`에서 발급받으세요.

### Dry Run 테스트
\`?dry_run=true\` 쿼리 또는 \`X-Dry-Run: true\` 헤더로 실제 발송 없이 검증 가능합니다.

### 제공 채널
- **SMS**: 네이버 클라우드 SENS (단건 / LMS / 대량)
- **Email**: SMTP · SendGrid · AWS SES (첨부파일 지원)
- **KakaoTalk**: 알림톡 · 친구톡 (카카오 비즈메시지)
    `,
    contact: { name: '기록관리교육센터', email: 'admin@archives.go.kr' },
    license: { name: 'MIT' },
  },
  servers: [
    { url: 'http://localhost:3000', description: '개발 서버' },
    { url: 'https://notify.archives.go.kr', description: '운영 서버' },
  ],
  components: {
    securitySchemes: {
      BearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'API Key',
        description: '발급받은 API Key를 입력하세요 (예: nk_abc123...)',
      },
    },
    schemas: {
      // ── 공통 ──
      SuccessResponse: {
        type: 'object',
        properties: {
          success: { type: 'boolean', example: true },
          message: { type: 'string', example: '발송 완료' },
        },
      },
      ErrorResponse: {
        type: 'object',
        properties: {
          success: { type: 'boolean', example: false },
          message: { type: 'string', example: '오류 메시지' },
          errors:  { type: 'array', items: { type: 'string' } },
        },
      },
      Pagination: {
        type: 'object',
        properties: {
          page:       { type: 'integer', example: 1 },
          limit:      { type: 'integer', example: 20 },
          total:      { type: 'integer', example: 150 },
          totalPages: { type: 'integer', example: 8 },
        },
      },
      // ── SMS ──
      SmsSendRequest: {
        type: 'object',
        required: ['to', 'content'],
        properties: {
          to:      { type: 'string', example: '01012345678', description: '수신번호 (하이픈 없이)' },
          content: { type: 'string', maxLength: 90, example: '안녕하세요! 교육 신청이 완료되었습니다.', description: 'SMS 90자, LMS 2000자 이내' },
          type:    { type: 'string', enum: ['SMS', 'LMS', 'MMS'], default: 'SMS' },
          subject: { type: 'string', maxLength: 40, example: '교육 안내', description: 'LMS/MMS 전용 제목' },
        },
      },
      SmsBulkRequest: {
        type: 'object',
        required: ['messages'],
        properties: {
          type: { type: 'string', enum: ['SMS', 'LMS', 'MMS'], default: 'SMS' },
          messages: {
            type: 'array', minItems: 1, maxItems: 1000,
            items: {
              type: 'object',
              required: ['to', 'content'],
              properties: {
                to:      { type: 'string', example: '01012345678' },
                content: { type: 'string', example: '홍길동님 안녕하세요!' },
                subject: { type: 'string' },
              },
            },
          },
        },
      },
      SmsResult: {
        type: 'object',
        properties: {
          provider:   { type: 'string', example: 'sens' },
          requestId:  { type: 'string', example: '20250101000000000000' },
          statusCode: { type: 'string', example: '202' },
          statusName: { type: 'string', example: 'success' },
          logId:      { type: 'integer', example: 42 },
        },
      },
      // ── Email ──
      EmailSendRequest: {
        type: 'object',
        required: ['to', 'subject'],
        properties: {
          to:       { oneOf: [{ type: 'string', format: 'email' }, { type: 'array', items: { type: 'string', format: 'email' } }], example: 'user@archives.go.kr' },
          subject:  { type: 'string', example: '교육 안내 메일' },
          html:     { type: 'string', example: '<h1>안녕하세요</h1>' },
          text:     { type: 'string', example: '안녕하세요' },
          cc:       { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
          bcc:      { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
          provider: { type: 'string', enum: ['smtp', 'sendgrid', 'ses'], default: 'smtp' },
        },
      },
      // ── Template ──
      Template: {
        type: 'object',
        properties: {
          id:          { type: 'integer', example: 1 },
          name:        { type: 'string', example: 'edu_welcome' },
          type:        { type: 'string', enum: ['SMS', 'EMAIL', 'BOTH'] },
          subject:     { type: 'string', example: '{{name}}님, 교육 안내' },
          content:     { type: 'string', example: '{{name}}님 {{date}} 교육에 신청되었습니다.' },
          html:        { type: 'string', example: '<p>{{name}}님 환영합니다</p>' },
          variables:   { type: 'array', items: { type: 'string' }, example: ['name', 'date'] },
          description: { type: 'string', example: '교육 신청 환영 메시지' },
          is_active:   { type: 'integer', example: 1 },
          created_at:  { type: 'string', format: 'date-time' },
        },
      },
      // ── Kakao ──
      KakaoAlimtalkRequest: {
        type: 'object',
        required: ['to', 'templateCode', 'variables'],
        properties: {
          to:           { type: 'string', example: '01012345678' },
          templateCode: { type: 'string', example: 'EDU_WELCOME_01', description: '카카오 비즈메시지 템플릿 코드' },
          variables:    { type: 'object', example: { name: '홍길동', date: '2025-04-01' } },
          fallbackSms:  { type: 'boolean', default: true, description: '알림톡 실패 시 SMS 대체 발송' },
        },
      },
      // ── Log ──
      SendLog: {
        type: 'object',
        properties: {
          id:         { type: 'integer' },
          type:       { type: 'string', enum: ['SMS', 'EMAIL', 'KAKAO'] },
          provider:   { type: 'string' },
          status:     { type: 'string', enum: ['pending', 'success', 'failed', 'retrying', 'scheduled'] },
          recipient:  { type: 'string' },
          subject:    { type: 'string' },
          content:    { type: 'string' },
          error_msg:  { type: 'string' },
          created_at: { type: 'string', format: 'date-time' },
        },
      },
    },
  },
  security: [{ BearerAuth: [] }],
  tags: [
    { name: 'SMS',       description: '문자 메시지 발송 (네이버 SENS)' },
    { name: 'Email',     description: '이메일 발송 (SMTP / SendGrid / AWS SES)' },
    { name: 'KakaoTalk', description: '카카오 알림톡 · 친구톡' },
    { name: 'Templates', description: '발송 템플릿 관리' },
    { name: 'Schedule',  description: '예약 발송 관리' },
    { name: 'Blocklist', description: '수신거부 목록 관리' },
    { name: 'Logs',      description: '발송 이력 조회 · 통계' },
    { name: 'Reports',   description: '일간 · 주간 발송 리포트' },
    { name: 'Webhooks',  description: '발송 결과 수신 Webhook' },
    { name: 'Keys',      description: 'API Key 관리' },
    { name: 'System',    description: '시스템 상태 · 관리' },
  ],
};

const options = {
  definition,
  apis: ['./src/routes/*.js', './src/swagger/annotations/*.js'],
};

const swaggerSpec = swaggerJsdoc(options);
module.exports = swaggerSpec;
