// src/swagger/annotations/email.js

/**
 * @swagger
 * /api/email/send:
 *   post:
 *     tags: [Email]
 *     summary: 이메일 발송
 *     description: |
 *       SMTP / SendGrid / AWS SES 중 provider를 선택해 발송합니다.
 *       첨부파일이 있을 경우 `multipart/form-data`로 전송하세요.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/EmailSendRequest' }
 *           example:
 *             to: "user@archives.go.kr"
 *             subject: "교육 안내"
 *             html: "<h1>안녕하세요</h1><p>교육 일정을 안내드립니다.</p>"
 *             provider: "smtp"
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             properties:
 *               to:       { type: string }
 *               subject:  { type: string }
 *               html:     { type: string }
 *               provider: { type: string, enum: [smtp, sendgrid, ses] }
 *               files:
 *                 type: array
 *                 items: { type: string, format: binary }
 *                 description: "첨부파일 (최대 5개, 각 10MB)"
 *     responses:
 *       200: { description: 발송 성공 }
 *       400: { description: 입력값 오류 }
 *
 * /api/email/send-template:
 *   post:
 *     tags: [Email]
 *     summary: 템플릿 이메일 발송
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [to, template]
 *             properties:
 *               to:        { type: string, format: email }
 *               template:  { oneOf: [{type: string}, {type: integer}] }
 *               variables: { type: object }
 *               provider:  { type: string, enum: [smtp, sendgrid, ses], default: smtp }
 *               cc:        { type: string }
 *               bcc:       { type: string }
 *     responses:
 *       200: { description: 템플릿 발송 성공 }
 *
 * /api/email/send-multi:
 *   post:
 *     tags: [Email]
 *     summary: 여러 Provider 동시 발송
 *     description: 복수의 Provider로 동시 발송합니다 (failover / A·B 테스트).
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [providers, to, subject]
 *             properties:
 *               providers: { type: array, items: { type: string, enum: [smtp, sendgrid, ses] }, example: [smtp, sendgrid] }
 *               to:        { type: string }
 *               subject:   { type: string }
 *               html:      { type: string }
 *     responses:
 *       200: { description: 멀티 발송 결과 }
 */

/**
 * @swagger
 * /api/kakao/alimtalk:
 *   post:
 *     tags: [KakaoTalk]
 *     summary: 카카오 알림톡 발송
 *     description: |
 *       카카오 비즈메시지 알림톡을 발송합니다.
 *       - 사전 심사 승인된 템플릿 코드가 필요합니다.
 *       - 발송 실패 시 SMS로 자동 대체 발송 가능합니다 (fallbackSms: true).
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/KakaoAlimtalkRequest' }
 *           example:
 *             to: "01012345678"
 *             templateCode: "EDU_WELCOME_01"
 *             variables: { name: "홍길동", date: "2025-04-01", course: "기록관리 기초" }
 *             fallbackSms: true
 *     responses:
 *       200: { description: 알림톡 발송 성공 }
 *       400: { description: 템플릿 코드 오류 }
 *
 * /api/kakao/friendtalk:
 *   post:
 *     tags: [KakaoTalk]
 *     summary: 카카오 친구톡 발송
 *     description: 카카오 채널 친구에게 이미지·버튼 포함 메시지를 발송합니다.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [to, content]
 *             properties:
 *               to:      { type: string, example: "01012345678" }
 *               content: { type: string, example: "새로운 교육 과정이 열렸습니다!" }
 *               imageUrl: { type: string, format: uri }
 *               buttons:
 *                 type: array
 *                 items:
 *                   type: object
 *                   properties:
 *                     name:       { type: string, example: "자세히 보기" }
 *                     type:       { type: string, enum: [WL, AL, BK, MD], description: "WL:웹링크 AL:앱링크 BK:봇키워드 MD:메시지전달" }
 *                     linkMobile: { type: string, format: uri }
 *                     linkPc:     { type: string, format: uri }
 *     responses:
 *       200: { description: 친구톡 발송 성공 }
 *
 * /api/kakao/templates:
 *   get:
 *     tags: [KakaoTalk]
 *     summary: 카카오 알림톡 템플릿 목록 조회
 *     responses:
 *       200: { description: 등록된 템플릿 목록 }
 */

/**
 * @swagger
 * /api/templates:
 *   get:
 *     tags: [Templates]
 *     summary: 템플릿 목록 조회
 *     parameters:
 *       - in: query
 *         name: type
 *         schema: { type: string, enum: [SMS, EMAIL, BOTH] }
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 20 }
 *     responses:
 *       200:
 *         description: 목록 반환
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:    { type: array, items: { $ref: '#/components/schemas/Template' } }
 *                 pagination: { $ref: '#/components/schemas/Pagination' }
 *
 *   post:
 *     tags: [Templates]
 *     summary: 템플릿 생성
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, type, content]
 *             properties:
 *               name:        { type: string, example: "edu_welcome" }
 *               type:        { type: string, enum: [SMS, EMAIL, BOTH] }
 *               subject:     { type: string, example: "{{name}}님, 교육 안내" }
 *               content:     { type: string, example: "{{name}}님 {{date}} 교육 신청 완료!" }
 *               html:        { type: string }
 *               variables:   { type: array, items: { type: string }, example: ["name", "date"] }
 *               description: { type: string }
 *     responses:
 *       201: { description: 생성 완료 }
 *       409: { description: 이름 중복 }
 *
 * /api/templates/{id}/preview:
 *   post:
 *     tags: [Templates]
 *     summary: 변수 치환 미리보기
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               variables: { type: object, example: { name: "홍길동", date: "2025-04-01" } }
 *     responses:
 *       200: { description: 치환 결과 반환 }
 */

/**
 * @swagger
 * /api/logs:
 *   get:
 *     tags: [Logs]
 *     summary: 발송 이력 목록
 *     parameters:
 *       - { in: query, name: type,     schema: { type: string, enum: [SMS, EMAIL, KAKAO] } }
 *       - { in: query, name: status,   schema: { type: string, enum: [pending, success, failed] } }
 *       - { in: query, name: provider, schema: { type: string } }
 *       - { in: query, name: from,     schema: { type: string, format: date }, example: "2025-01-01" }
 *       - { in: query, name: to,       schema: { type: string, format: date }, example: "2025-12-31" }
 *       - { in: query, name: page,     schema: { type: integer, default: 1 } }
 *       - { in: query, name: limit,    schema: { type: integer, default: 20 } }
 *     responses:
 *       200:
 *         description: 이력 목록
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:       { type: array, items: { $ref: '#/components/schemas/SendLog' } }
 *                 pagination: { $ref: '#/components/schemas/Pagination' }
 *
 * /api/logs/stats/summary:
 *   get:
 *     tags: [Logs]
 *     summary: 발송 통계 집계
 *     parameters:
 *       - { in: query, name: from, schema: { type: string, format: date } }
 *       - { in: query, name: to,   schema: { type: string, format: date } }
 *     responses:
 *       200: { description: 통계 반환 }
 *
 * /health:
 *   get:
 *     tags: [System]
 *     summary: 서버 상태 확인
 *     security: []
 *     responses:
 *       200:
 *         description: 정상
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status:    { type: string, example: ok }
 *                 version:   { type: string, example: "6.0.0" }
 *                 timestamp: { type: string, format: date-time }
 */
