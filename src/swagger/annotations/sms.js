// src/swagger/annotations/sms.js
/**
 * @swagger
 * /api/sms/send:
 *   post:
 *     tags: [SMS]
 *     summary: SMS 단건 발송
 *     description: |
 *       네이버 클라우드 SENS를 통해 SMS/LMS/MMS를 발송합니다.
 *       - SMS: 90자 이내
 *       - LMS: 2000자 이내, 제목 가능
 *       - 수신거부 목록 자동 차단
 *     parameters:
 *       - in: query
 *         name: dry_run
 *         schema: { type: boolean }
 *         description: true면 실제 발송 없이 입력값 검증만 수행
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/SmsSendRequest' }
 *           examples:
 *             SMS:
 *               summary: 일반 SMS
 *               value: { to: "01012345678", content: "안녕하세요! 교육 신청이 완료되었습니다." }
 *             LMS:
 *               summary: 장문 LMS
 *               value: { to: "01012345678", type: "LMS", subject: "교육 안내", content: "홍길동님, 2025년 4월 1일 기록관리 교육에 신청해 주셔서 감사합니다..." }
 *     responses:
 *       200:
 *         description: 발송 성공
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/SmsResult' }
 *       400:
 *         description: 입력값 오류
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorResponse' }
 *       401:
 *         description: API Key 없음
 *       403:
 *         description: 수신거부 대상 또는 권한 없음
 *       429:
 *         description: Rate Limit 초과
 *
 * /api/sms/send-template:
 *   post:
 *     tags: [SMS]
 *     summary: 템플릿 SMS 발송
 *     description: 미리 등록된 템플릿에 변수를 치환하여 발송합니다.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [to, template]
 *             properties:
 *               to:        { type: string, example: "01012345678" }
 *               template:  { oneOf: [{type: string}, {type: integer}], example: "edu_welcome", description: "템플릿 이름 또는 ID" }
 *               variables: { type: object, example: { name: "홍길동", date: "2025-04-01" } }
 *     responses:
 *       200:
 *         description: 발송 성공
 *       400:
 *         description: 템플릿 없음 또는 변수 누락
 *
 * /api/sms/send-bulk:
 *   post:
 *     tags: [SMS]
 *     summary: SMS 대량 발송
 *     description: 최대 1,000건을 한 번에 발송합니다.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/SmsBulkRequest' }
 *     responses:
 *       200:
 *         description: 대량 발송 요청 완료
 *
 * /api/sms/status/{requestId}:
 *   get:
 *     tags: [SMS]
 *     summary: 발송 결과 조회
 *     parameters:
 *       - in: path
 *         name: requestId
 *         required: true
 *         schema: { type: string }
 *         example: "20250101000000000000"
 *     responses:
 *       200:
 *         description: 발송 상태 반환
 */
