// src/openapiGen/openApiService.js  (v33)
// OpenAPI 3.0 스펙 자동 생성 — 등록된 모든 라우트에서 문서 자동 빌드
'use strict';

const logger = require('../utils/logger');

// ── API 스펙 정의 ──────────────────────────────────────────────────
function generateSpec(baseUrl = 'http://localhost:3000') {
  const spec = {
    openapi: '3.0.3',
    info: {
      title      : 'Notification API Server',
      description: 'v33 엔터프라이즈급 통합 알림 발송 플랫폼 — 멀티채널, AI, 자동화',
      version    : 'v33',
      contact    : { name: 'NARA Education Center', email: 'support@nara.go.kr' },
      license    : { name: 'MIT' },
    },
    servers: [{ url: baseUrl, description: '현재 서버' }],
    security: [{ BearerAuth: [] }],
    components: {
      securitySchemes: {
        BearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'API Key', description: 'API Key를 Bearer 토큰으로 전달' },
      },
      schemas: _buildSchemas(),
      parameters: {
        tenantId: { name: 'X-Tenant-Id', in: 'header', schema: { type: 'string' }, description: '테넌트 ID' },
        page    : { name: 'page',  in: 'query', schema: { type: 'integer', default: 1 } },
        limit   : { name: 'limit', in: 'query', schema: { type: 'integer', default: 30 } },
      },
      responses: {
        Success : { description: '성공', content: { 'application/json': { schema: { '$ref': '#/components/schemas/SuccessResponse' } } } },
        Error   : { description: '오류', content: { 'application/json': { schema: { '$ref': '#/components/schemas/ErrorResponse' } } } },
        NotFound: { description: '항목 없음' },
        Unauthorized: { description: '인증 실패' },
      },
    },
    tags: _buildTags(),
    paths: _buildPaths(),
  };
  return spec;
}

// ── 태그 정의 ─────────────────────────────────────────────────────
function _buildTags() {
  return [
    { name: '발송', description: 'SMS · 이메일 · 카카오 · 옴니채널 발송' },
    { name: '템플릿', description: '발송 템플릿 관리' },
    { name: '연락처', description: '연락처 및 구독 관리' },
    { name: '세그먼트', description: '수신자 세그먼트' },
    { name: '캠페인', description: '브로드캐스트 · 자동화 캠페인' },
    { name: 'A/B 테스트', description: 'A/B 테스트 및 분석' },
    { name: '분석', description: '발송 통계 및 딜리버리 리포트' },
    { name: '자동화', description: '플로우 · 발송 규칙 · 여정 맵' },
    { name: '인프라', description: 'API 게이트웨이 · Rate Limit · 스트리밍' },
    { name: 'AI', description: 'AI 메시지 생성 · 감성 분석 · 참여 예측' },
    { name: '과금', description: '구독 · 인보이스 · 크레딧' },
    { name: 'DSL', description: '알림 규칙 DSL 엔진' },
    { name: '모니터링', description: '시스템 모니터 · 헬스체크 · 감사로그' },
    { name: '관리', description: '테넌트 · 워크스페이스 · API Key 관리' },
  ];
}

// ── 주요 경로 정의 ─────────────────────────────────────────────────
function _buildPaths() {
  const P = {};

  // ── 발송 ─────────────────────────────────────────────────────────
  P['/api/sms'] = {
    post: { tags: ['발송'], summary: 'SMS 발송', operationId: 'sendSms',
      requestBody: { required: true, content: { 'application/json': { schema: { '$ref': '#/components/schemas/SmsSendRequest' } } } },
      responses: { '200': { '$ref': '#/components/responses/Success' }, '400': { '$ref': '#/components/responses/Error' } } },
  };
  P['/api/email'] = {
    post: { tags: ['발송'], summary: '이메일 발송', operationId: 'sendEmail',
      requestBody: { required: true, content: { 'application/json': { schema: { '$ref': '#/components/schemas/EmailSendRequest' } } } },
      responses: { '200': { '$ref': '#/components/responses/Success' } } },
  };
  P['/api/omnichannel'] = {
    post: { tags: ['발송'], summary: '옴니채널 발송 (채널 자동 선택)', operationId: 'sendOmnichannel',
      requestBody: { required: true, content: { 'application/json': { schema: { '$ref': '#/components/schemas/OmnichannelRequest' } } } },
      responses: { '200': { '$ref': '#/components/responses/Success' } } },
  };

  // ── 템플릿 ────────────────────────────────────────────────────────
  P['/api/templates'] = {
    get : { tags: ['템플릿'], summary: '템플릿 목록', operationId: 'listTemplates',
      parameters: [{ '$ref': '#/components/parameters/page' }, { '$ref': '#/components/parameters/limit' }],
      responses: { '200': { '$ref': '#/components/responses/Success' } } },
    post: { tags: ['템플릿'], summary: '템플릿 생성', operationId: 'createTemplate',
      requestBody: { required: true, content: { 'application/json': { schema: { '$ref': '#/components/schemas/TemplateRequest' } } } },
      responses: { '201': { '$ref': '#/components/responses/Success' } } },
  };
  P['/api/templates/{id}'] = {
    get   : { tags: ['템플릿'], summary: '템플릿 조회', operationId: 'getTemplate',     parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }], responses: { '200': { '$ref': '#/components/responses/Success' } } },
    patch : { tags: ['템플릿'], summary: '템플릿 수정', operationId: 'updateTemplate',  parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }], requestBody: { required: true, content: { 'application/json': { schema: { '$ref': '#/components/schemas/TemplateRequest' } } } }, responses: { '200': { '$ref': '#/components/responses/Success' } } },
    delete: { tags: ['템플릿'], summary: '템플릿 삭제', operationId: 'deleteTemplate',  parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }], responses: { '200': { '$ref': '#/components/responses/Success' } } },
  };

  // ── AI Composer ────────────────────────────────────────────────────
  P['/api/ai-composer/compose'] = {
    post: { tags: ['AI'], summary: 'AI 메시지 자동 생성', operationId: 'composeMessage',
      requestBody: { required: true, content: { 'application/json': { schema: { '$ref': '#/components/schemas/ComposeRequest' } } } },
      responses: { '200': { '$ref': '#/components/responses/Success' } } },
  };
  P['/api/ai-composer/translate'] = {
    post: { tags: ['AI'], summary: '메시지 번역', operationId: 'translateMessage',
      requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { text: { type: 'string' }, from: { type: 'string', default: 'ko' }, to: { type: 'string', default: 'en' } } } } } },
      responses: { '200': { '$ref': '#/components/responses/Success' } } },
  };

  // ── DSL ────────────────────────────────────────────────────────────
  P['/api/dsl/rules'] = {
    get : { tags: ['DSL'], summary: 'DSL 규칙 목록', operationId: 'listDslRules', responses: { '200': { '$ref': '#/components/responses/Success' } } },
    post: { tags: ['DSL'], summary: 'DSL 규칙 생성', operationId: 'createDslRule',
      requestBody: { required: true, content: { 'application/json': { schema: { '$ref': '#/components/schemas/DslRuleRequest' } } } },
      responses: { '201': { '$ref': '#/components/responses/Success' } } },
  };
  P['/api/dsl/validate'] = {
    post: { tags: ['DSL'], summary: 'DSL 유효성 검사', operationId: 'validateDsl',
      requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { dslText: { type: 'string' } } } } } },
      responses: { '200': { '$ref': '#/components/responses/Success' } } },
  };
  P['/api/dsl/trigger'] = {
    post: { tags: ['DSL'], summary: '이벤트로 DSL 규칙 트리거', operationId: 'triggerDsl',
      requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { eventType: { type: 'string' }, context: { type: 'object' } } } } } },
      responses: { '200': { '$ref': '#/components/responses/Success' } } },
  };

  // ── 과금 ──────────────────────────────────────────────────────────
  P['/api/billing-v2/dashboard'] = {
    get: { tags: ['과금'], summary: '과금 대시보드', operationId: 'getBillingDashboard', responses: { '200': { '$ref': '#/components/responses/Success' } } },
  };
  P['/api/billing-v2/plan'] = {
    put: { tags: ['과금'], summary: '플랜 변경', operationId: 'changePlan',
      requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { plan: { type: 'string', enum: ['free', 'starter', 'pro', 'enterprise'] } } } } } },
      responses: { '200': { '$ref': '#/components/responses/Success' } } },
  };
  P['/api/billing-v2/invoice'] = {
    post: { tags: ['과금'], summary: '인보이스 생성', operationId: 'generateInvoice',
      requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { period: { type: 'string', example: '2026-03' } } } } } },
      responses: { '200': { '$ref': '#/components/responses/Success' } } },
  };

  // ── 모니터링 ──────────────────────────────────────────────────────
  P['/healthz'] = { get: { tags: ['모니터링'], summary: '서버 생존 확인', operationId: 'healthz', security: [], responses: { '200': { description: '정상' } } } };
  P['/healthz/full'] = { get: { tags: ['모니터링'], summary: '상세 헬스체크', operationId: 'healthzFull', security: [], responses: { '200': { '$ref': '#/components/responses/Success' } } } };
  P['/api/sys-monitor/current'] = { get: { tags: ['모니터링'], summary: '현재 시스템 메트릭', operationId: 'sysMetrics', responses: { '200': { '$ref': '#/components/responses/Success' } } } };

  return P;
}

// ── 스키마 정의 ───────────────────────────────────────────────────
function _buildSchemas() {
  return {
    SuccessResponse: {
      type: 'object',
      properties: { success: { type: 'boolean', example: true }, data: { type: 'object' } },
    },
    ErrorResponse: {
      type: 'object',
      properties: { success: { type: 'boolean', example: false }, message: { type: 'string' } },
    },
    SmsSendRequest: {
      type: 'object', required: ['to', 'content'],
      properties: {
        to     : { type: 'string', description: '수신자 전화번호', example: '01012345678' },
        content: { type: 'string', description: '발송 내용', example: '안녕하세요!' },
        from   : { type: 'string', description: '발신번호' },
        scheduledAt: { type: 'string', format: 'date-time', description: '예약 발송 시각' },
      },
    },
    EmailSendRequest: {
      type: 'object', required: ['to', 'subject', 'html'],
      properties: {
        to        : { type: 'string', format: 'email' },
        subject   : { type: 'string' },
        html      : { type: 'string' },
        templateId: { type: 'integer' },
        variables : { type: 'object' },
      },
    },
    OmnichannelRequest: {
      type: 'object', required: ['recipient'],
      properties: {
        recipient  : { type: 'string' },
        channels   : { type: 'array', items: { type: 'string', enum: ['EMAIL','SMS','KAKAO','INAPP'] } },
        subject    : { type: 'string' },
        content    : { type: 'string' },
        templateId : { type: 'integer' },
      },
    },
    TemplateRequest: {
      type: 'object', required: ['name', 'channel', 'body'],
      properties: {
        name   : { type: 'string' },
        channel: { type: 'string', enum: ['EMAIL','SMS','KAKAO','INAPP'] },
        subject: { type: 'string' },
        body   : { type: 'string' },
      },
    },
    ComposeRequest: {
      type: 'object',
      properties: {
        channel  : { type: 'string', enum: ['EMAIL','SMS','KAKAO','INAPP'], default: 'EMAIL' },
        purpose  : { type: 'string', enum: ['welcome','transact','promo','alert','reminder','notification'] },
        tone     : { type: 'string', enum: ['formal','friendly','urgent','playful'] },
        language : { type: 'string', enum: ['ko','en','ja','zh'], default: 'ko' },
        context  : { type: 'object' },
        variants : { type: 'integer', minimum: 1, maximum: 3, default: 1 },
      },
    },
    DslRuleRequest: {
      type: 'object', required: ['name', 'dslText'],
      properties: {
        name       : { type: 'string', description: '규칙 이름' },
        description: { type: 'string' },
        dslText    : { type: 'string', description: 'DSL 텍스트', example: 'WHEN order.created\nAND order.amount > 50000\nTHEN send EMAIL to {{customer.email}} WITH content "주문 감사합니다!"' },
      },
    },
  };
}

// ── 스펙 직렬화 ───────────────────────────────────────────────────
function toJson(spec) { return JSON.stringify(spec, null, 2); }
function toYaml(spec) {
  // 간단한 YAML 직렬화 (js-yaml 없이)
  function convert(obj, indent = 0) {
    const pad = '  '.repeat(indent);
    if (obj === null || obj === undefined) return 'null';
    if (typeof obj === 'boolean') return String(obj);
    if (typeof obj === 'number')  return String(obj);
    if (typeof obj === 'string') {
      if (obj.includes('\n') || obj.includes(':') || obj.includes('"'))
        return `"${obj.replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;
      return obj;
    }
    if (Array.isArray(obj)) {
      if (!obj.length) return '[]';
      return '\n' + obj.map(v => `${pad}- ${convert(v, indent + 1).trimStart()}`).join('\n');
    }
    const entries = Object.entries(obj);
    if (!entries.length) return '{}';
    return '\n' + entries.map(([k, v]) => {
      const val = convert(v, indent + 1);
      return `${pad}${k}:${val.startsWith('\n') ? val : ' ' + val}`;
    }).join('\n');
  }
  return Object.entries(spec).map(([k, v]) => `${k}:${convert(v, 1).startsWith('\n') ? convert(v, 1) : ' ' + convert(v, 1)}`).join('\n');
}

function getStats() {
  const spec  = generateSpec();
  const paths = Object.keys(spec.paths);
  const ops   = paths.reduce((n, p) => n + Object.keys(spec.paths[p]).length, 0);
  return { paths: paths.length, operations: ops, schemas: Object.keys(spec.components.schemas).length, tags: spec.tags.length, version: spec.info.version };
}

module.exports = { generateSpec, toJson, toYaml, getStats };
