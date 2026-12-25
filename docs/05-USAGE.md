# 📖 사용 문서 (Usage Document)

> Notification API Server v33 API 사용법, SDK 예제, CLI 가이드

---

## 목차

1. [시작하기](#1-시작하기)
2. [인증](#2-인증)
3. [발송 API](#3-발송-api)
4. [템플릿 API](#4-템플릿-api)
5. [연락처 및 세그먼트](#5-연락처-및-세그먼트)
6. [캠페인 및 자동화](#6-캠페인-및-자동화)
7. [분석 및 리포트](#7-분석-및-리포트)
8. [AI 기능](#8-ai-기능)
9. [SDK 사용법](#9-sdk-사용법)
10. [CLI 사용법](#10-cli-사용법)
11. [관리자 대시보드](#11-관리자-대시보드)
12. [흔한 사용 시나리오](#12-흔한-사용-시나리오)

---

## 1. 시작하기

### 1.1 API 기본 URL

```
http://localhost:3000  (개발)
https://notifications.your-domain.com  (프로덕션)
```

### 1.2 요청 형식

- 모든 요청은 `Content-Type: application/json`
- 응답은 일관된 구조 (`{ success: boolean, data?: any, message?: string }`)
- 인증은 Bearer 토큰 방식

### 1.3 응답 형식

**성공 응답:**
```json
{
  "success": true,
  "data": { ... }
}
```

**실패 응답:**
```json
{
  "success": false,
  "message": "오류 메시지"
}
```

**페이지네이션:**
```json
{
  "success": true,
  "data": [...],
  "pagination": {
    "page": 1,
    "limit": 30,
    "total": 150,
    "totalPages": 5
  }
}
```

---

## 2. 인증

### 2.1 API Key 발급

마스터 키(또는 `admin` 범위의 키)로 호출합니다.

```bash
curl -X POST http://localhost:3000/api/keys \
  -H "Authorization: Bearer $MASTER_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "My App API Key",
    "scopes": ["sms", "email"],
    "rateLimit": 100
  }'
```

응답 (201):
```json
{
  "success": true,
  "message": "API Key가 발급되었습니다. 이 값은 다시 확인할 수 없으니 안전하게 보관하세요.",
  "data": {
    "id": 42,
    "name": "My App API Key",
    "key": "nk_3f9c…",
    "prefix": "nk_3f9c",
    "scopes": ["sms", "email"],
    "rateLimit": 100,
    "tenantId": "default"
  }
}
```

⚠️ **`key` 값은 발급 직후에만 한 번 보입니다.** 서버에는 해시만 저장됩니다.
(`rawKey` 는 이전 버전과의 호환을 위해 같은 값으로 함께 내려갑니다.)

### 2.2 범위(scopes)

| 범위 | 쓸 수 있는 API |
|------|----------------|
| `all` | 모든 API |
| `admin` | 관리·조회·부가 기능 API (대부분의 `/api/*`) |
| `sms` | `/api/sms/*` |
| `email` | `/api/email/*` |

`scopes` 를 생략하면 `["sms", "email"]` 입니다. `rateLimit` 은 키별 분당 요청 한도입니다.

### 2.3 API Key 사용

모든 호출에 Authorization 헤더를 붙입니다.

```bash
curl -H "Authorization: Bearer $API_KEY" http://localhost:3000/api/logs
```

### 2.4 테넌트와 키

- 키는 **발급될 때의 테넌트에 묶입니다.** 테넌트 전용 키는 다른 테넌트의 데이터를 보거나 바꿀 수 없고,
  `X-Tenant-ID` 헤더로 다른 테넌트를 지정하면 403 입니다.
- 마스터 키와 `default` 테넌트의 키는 **운영자 키**입니다. `X-Tenant-ID: <테넌트 id>` 헤더로 대상 테넌트를 고를 수 있고,
  생략하면 `default` 테넌트로 동작합니다. 테넌트 생성·삭제(`/api/tenants`)는 운영자 키만 가능합니다.
- 테넌트 전용 키 발급: 운영자 키로 `X-Tenant-ID` 를 지정해 `POST /api/keys` 를 호출합니다.
- 요청 본문·쿼리의 `tenantId` 는 무시됩니다.

---

## 3. 발송 API

> 이 절의 예시는 테스트(`tests/delivery.test.js`, `tests/api.test.js`)로 확인한 실제 계약입니다.
> 발송 전에 **수신거부 목록**과 **테넌트 일일 한도**를 확인합니다. 수신거부 대상이면 403 `BLOCKED_RECIPIENT`,
> 한도를 넘으면 429 `QUOTA_EXCEEDED` 입니다. `?dryRun=true` 또는 `X-Dry-Run: true` 를 붙이면 실제로 보내지 않습니다.

### 3.1 SMS 발송

#### 단건 발송

```bash
curl -X POST http://localhost:3000/api/sms/send \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "to": "01012345678",
    "content": "안녕하세요! 회원가입이 완료되었습니다."
  }'
```

`type` 을 `"LMS"` 로 주면 장문으로 보내며 `subject` 를 함께 줄 수 있습니다.

#### 템플릿 사용

```bash
curl -X POST http://localhost:3000/api/sms/send-template \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "to": "01012345678",
    "template": 5,
    "variables": { "name": "홍길동", "code": "123456" }
  }'
```

`template` 에는 템플릿 id 또는 이름을 줍니다.

#### 여러 명에게

```bash
curl -X POST http://localhost:3000/api/sms/send-bulk \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "messages": [
      { "to": "01012345678", "content": "홍길동님, 주문이 접수되었습니다." },
      { "to": "01098765432", "content": "김철수님, 주문이 접수되었습니다." }
    ]
  }'
```

#### 예약 발송

예약은 별도 API 입니다 (`admin` 범위). 시각은 ISO 8601 로 주며 UTC 로 저장됩니다.

```bash
curl -X POST http://localhost:3000/api/schedule \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "type": "SMS",
    "provider": "sens",
    "recipient": "01012345678",
    "content": "내일 오전 10시에 회의가 있습니다.",
    "scheduledAt": "2026-04-19T09:55:00+09:00"
  }'
```

`GET /api/schedule` 로 목록, `DELETE /api/schedule/:id` 로 취소합니다.

### 3.2 이메일 발송

```bash
curl -X POST http://localhost:3000/api/email/send \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "to": "user@example.com",
    "subject": "회원가입을 환영합니다!",
    "html": "<h1>안녕하세요, 홍길동님!</h1><p>회원가입이 완료되었습니다.</p>"
  }'
```

- `to`, `cc`, `bcc` 는 문자열 또는 배열입니다. `provider` 는 `smtp`(기본) / `sendgrid` / `ses`.
- 첨부 파일은 `multipart/form-data` 로 `files` 필드에 최대 5개까지 붙입니다.
  ```bash
  curl -X POST http://localhost:3000/api/email/send \
    -H "Authorization: Bearer $API_KEY" \
    -F to=user@example.com -F subject="자료 송부" -F text="첨부를 확인해 주세요." \
    -F files=@welcome.pdf
  ```
- 템플릿 발송은 `POST /api/email/send-template` (`to`, `template`, `variables`).

### 3.3 카카오 알림톡

```bash
curl -X POST http://localhost:3000/api/kakao/alimtalk \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "to": "01012345678",
    "templateCode": "TEMPLATE_001",
    "variables": { "name": "홍길동", "주문번호": "ORD-20260418-001" },
    "fallbackSms": true
  }'
```

여러 명은 `POST /api/kakao/alimtalk/bulk`, 친구톡은 `POST /api/kakao/friendtalk` 입니다.

### 3.4 옴니채널 발송 (자동 채널 선택)

```bash
curl -X POST http://localhost:3000/api/omnichannel/send \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "recipient": "user@example.com",
    "channels": ["KAKAO", "SMS", "EMAIL"],
    "subject": "주문 확인",
    "content": "주문번호 #12345 접수 완료"
  }'
```

응답에 실제로 어떤 채널로 발송되었는지 포함됩니다.

### 3.5 대량 발송 (Broadcast)

```bash
curl -X POST http://localhost:3000/api/broadcast \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "4월 이벤트 안내",
    "channel": "EMAIL",
    "templateId": 12,
    "segmentId": 3,
    "scheduledAt": "2026-04-20T10:00:00+09:00"
  }'
```

---

## 4. 템플릿 API

### 4.1 템플릿 생성

```bash
curl -X POST http://localhost:3000/api/templates \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "환영 이메일",
    "channel": "EMAIL",
    "subject": "{{name}}님, 환영합니다!",
    "body": "<h1>안녕하세요 {{name}}님!</h1><p>{{회사명}}에 가입해 주셔서 감사합니다.</p>"
  }'
```

### 4.2 템플릿 변수 문법

- 기본 변수: `{{name}}`
- 조건부: `{{#if premium}}프리미엄{{/if}}`
- 반복: `{{#each items}}{{this}}{{/each}}`

### 4.3 템플릿 버전 관리 (v20)

```bash
# 버전 생성 (템플릿 5번)
POST /api/template-versions/5
{
  "content": "새 버전 내용",
  "changeLog": "문구 개선"
}

# 버전 목록 / 현재 버전
GET /api/template-versions/5/list
GET /api/template-versions/5/current

# 승인 워크플로우
POST /api/template-versions/version/:versionId/submit
POST /api/template-versions/version/:versionId/approve
POST /api/template-versions/version/:versionId/reject

# 롤백
POST /api/template-versions/5/rollback/:versionId
```

---

## 5. 연락처 및 세그먼트

### 5.1 연락처 등록

```bash
curl -X POST http://localhost:3000/api/contacts \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "address": "user@example.com",
    "channel": "EMAIL",
    "name": "홍길동",
    "variables": {
      "tier": "gold",
      "joinedAt": "2026-01-15"
    }
  }'
```

### 5.2 CSV 대량 임포트

```bash
# 1. 미리보기
curl -X POST http://localhost:3000/api/contact-import/preview \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "rawData": "이메일,이름\nuser1@test.com,홍길동\nuser2@test.com,김영희",
    "sourceType": "csv"
  }'

# 2. 실행
curl -X POST http://localhost:3000/api/contact-import/run \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "4월 신규 가입자",
    "rawData": "이메일,이름\nuser1@test.com,홍길동\n...",
    "sourceType": "csv",
    "duplicateStrategy": "update",
    "defaultChannel": "EMAIL"
  }'
```

### 5.3 세그먼트 생성 (조건 기반)

```bash
curl -X POST http://localhost:3000/api/segments \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "VIP 고객",
    "description": "최근 30일 내 가입한 프리미엄 사용자",
    "conditions": [
      { "field": "tier", "op": "eq", "value": "gold" },
      { "field": "joinedAt", "op": "gt", "value": "2026-03-18" }
    ],
    "logic": "AND"
  }'
```

### 5.4 구독/수신거부

```bash
# 구독
POST /api/subscriptions/subscribe
{
  "address": "user@example.com",
  "channel": "EMAIL",
  "category": "newsletter"
}

# 수신거부
POST /api/subscriptions/unsubscribe
{ "address": "user@example.com", "channel": "EMAIL", "reason": "user_request" }
```

---

## 6. 캠페인 및 자동화

### 6.1 발송 플로우 (단순 자동화)

```bash
POST /api/flows
{
  "name": "회원가입 환영 시퀀스",
  "triggerEvent": "user.signup",
  "steps": [
    {
      "type": "send",
      "channel": "EMAIL",
      "templateId": 10
    },
    {
      "type": "wait",
      "delaySec": 86400
    },
    {
      "type": "send",
      "channel": "SMS",
      "templateId": 11
    }
  ]
}
```

### 6.2 캠페인 빌더 (복잡한 자동화, v31)

```bash
POST /api/campaigns
{
  "name": "재참여 캠페인",
  "goal": "reactivation",
  "triggerType": "schedule",
  "nodes": [
    {
      "id": "n1",
      "type": "send_email",
      "config": { "templateId": 20 },
      "next": "n2"
    },
    {
      "id": "n2",
      "type": "wait",
      "config": { "delaySec": 172800 },
      "next": "n3"
    },
    {
      "id": "n3",
      "type": "condition",
      "config": {
        "field": "opened",
        "op": "eq",
        "value": "true"
      },
      "next": null,
      "nextOnFail": "n4"
    },
    {
      "id": "n4",
      "type": "send_sms",
      "config": { "content": "{{name}}님, 저희를 잊지 마세요!" },
      "next": null
    }
  ]
}

# 활성화
POST /api/campaigns/:id/activate

# 수신자 등록
POST /api/campaigns/:id/enroll
{
  "recipient": "user@example.com",
  "variables": { "name": "홍길동" }
}
```

### 6.3 A/B 테스트

```bash
# 생성
POST /api/ab
{
  "name": "제목 A/B 테스트",
  "variants": [
    { "name": "A", "subject": "특별 혜택을 놓치지 마세요!" },
    { "name": "B", "subject": "10% 할인 쿠폰 도착!" }
  ],
  "splitRatio": [50, 50]
}

# 분석
GET /api/ab-analytics/:testId/analyze
```

### 6.4 DSL 규칙 (v33)

```bash
POST /api/dsl/rules
{
  "name": "고액 주문 알림",
  "dslText": "WHEN order.created\nAND order.amount > 100000\nTHEN send EMAIL to {{customer.email}} WITH content \"프리미엄 고객 전용 혜택\"\nAND send SMS to {{customer.phone}} WITH content \"주문 감사합니다\"\nDELAY 1m"
}

# 이벤트로 트리거
POST /api/dsl/trigger
{
  "eventType": "order.created",
  "context": {
    "order": { "amount": 150000 },
    "customer": { "email": "vip@example.com", "phone": "01012345678" }
  }
}
```

---

## 7. 분석 및 리포트

### 7.1 발송 통계

```bash
# 전체 요약
GET /api/analytics/summary?from=2026-04-01&to=2026-04-30

# 채널별
GET /api/analytics/channels?from=2026-04-01

# 일별 추이
GET /api/analytics/daily?days=30
```

### 7.2 딜리버리 리포트

```bash
GET /api/delivery?channel=EMAIL&from=2026-04-01
```

응답:
```json
{
  "sent": 10000,
  "delivered": 9800,
  "opened": 3200,
  "clicked": 450,
  "bounced": 200,
  "complained": 5,
  "deliveryRate": 0.98,
  "openRate": 0.326,
  "clickRate": 0.046
}
```

### 7.3 여정 맵 (v31)

```bash
GET /api/journey/user@example.com?days=90
```

### 7.4 전문 검색 (v17)

```bash
GET /api/search?q=주문번호&channel=EMAIL&from=2026-04-01
```

---

## 8. AI 기능

### 8.1 AI 메시지 생성 (v27)

```bash
POST /api/ai-composer/compose
{
  "channel": "EMAIL",
  "purpose": "promo",
  "tone": "friendly",
  "language": "ko",
  "context": {
    "productName": "프리미엄 플랜",
    "discount": "30%",
    "deadline": "4월 30일"
  },
  "variants": 3
}
```

응답:
```json
{
  "success": true,
  "data": {
    "variants": [
      {
        "subject": "💝 30% 할인 혜택, 놓치지 마세요!",
        "body": "..."
      },
      {
        "subject": "4월 마지막 기회! 프리미엄 30% 할인",
        "body": "..."
      },
      ...
    ]
  }
}
```

### 8.2 감성 분석 (v22)

```bash
POST /api/sentiment/analyze
{
  "text": "이 서비스 정말 최고예요! 항상 감사합니다."
}
```

응답:
```json
{
  "sentiment": "positive",
  "score": 0.92,
  "spamScore": 0.08,
  "language": "ko",
  "issues": []
}
```

### 8.3 발송 시각 최적화 (v22)

```bash
GET /api/send-time/recommend?recipient=user@example.com&channel=EMAIL
```

응답:
```json
{
  "recommendedAt": "2026-04-19T10:30:00+09:00",
  "reason": "수신자의 과거 오픈 패턴 분석",
  "confidence": 0.85
}
```

### 8.4 참여 예측 (v27)

```bash
POST /api/prediction/bulk
{
  "recipients": ["user1@test.com", "user2@test.com"]
}
```

---

## 9. SDK 사용법

### 9.1 SDK 설치 (Node.js)

```bash
# npm 등록된 상태라면
npm install @your-org/notification-sdk

# 또는 직접 복사
cp notification-server/sdk/NotificationClientV3.js ./
```

### 9.2 SDK v3 기본 사용

```javascript
const NotificationClient = require('./NotificationClientV3');

const client = new NotificationClient({
  baseUrl: 'http://localhost:3000',
  apiKey: process.env.NOTIFICATION_API_KEY,
  rateLimit: 10,      // 분당 10회
  retryCount: 3,
  timeout: 30000,
});

// SMS 발송
async function sendWelcomeSMS(phone, name) {
  try {
    const result = await client.sendSms({
      to: phone,
      templateId: 5,
      variables: { name }
    });
    console.log('발송 성공:', result.logId);
  } catch (err) {
    console.error('발송 실패:', err.message);
  }
}

sendWelcomeSMS('01012345678', '홍길동');
```

### 9.3 배치 발송

```javascript
const recipients = [
  { to: '01011111111', name: '홍길동' },
  { to: '01022222222', name: '김영희' },
  { to: '01033333333', name: '박철수' },
];

const results = await client.sendBatch('sms', {
  templateId: 5,
  recipients,
  concurrency: 5,  // 동시 발송 5건
});

console.log(`성공: ${results.succeeded}, 실패: ${results.failed}`);
```

### 9.4 실시간 이벤트 구독 (SSE)

```javascript
// 실시간 발송 이벤트 수신
client.subscribe('send.success', (event) => {
  console.log(`✅ 발송 성공: ${event.recipient} (${event.channel})`);
});

client.subscribe('send.failure', (event) => {
  console.error(`❌ 발송 실패: ${event.recipient} — ${event.error}`);
});

// 구독 해제
client.unsubscribe('send.success');
```

### 9.5 큐를 통한 발송

```javascript
// 즉시 응답, 백그라운드 처리
const jobId = await client.enqueue('sms', {
  to: '01012345678',
  content: '안녕하세요!',
});

// 잡 상태 확인
const status = await client.getJobStatus(jobId);
// { status: 'completed', result: {...} }
```

### 9.6 SDK 버전 비교

| 기능 | v1 | v2 | v3 |
|------|-----|-----|-----|
| 기본 발송 | ✅ | ✅ | ✅ |
| Promise API | ✅ | ✅ | ✅ |
| 재시도 | ❌ | ✅ | ✅ |
| 배치 발송 | ❌ | ✅ | ✅ |
| 이벤트 구독 | ❌ | ❌ | ✅ |
| Rate Limit | ❌ | ❌ | ✅ |
| 큐 사용 | ❌ | ❌ | ✅ |

---

## 10. CLI 사용법

### 10.1 CLI 설치

```bash
# 프로젝트 루트에서
npm link   # 전역 notif-admin 명령어 등록

# 또는 직접 실행
node cli/notif-admin.js <command>
```

### 10.2 13가지 명령어

```bash
# 1. 서버 상태 확인
notif-admin status

# 2. 최근 발송 로그
notif-admin logs              # 기본 10개
notif-admin logs 20           # 20개
notif-admin logs 10 EMAIL     # 이메일만

# 3. 발송 통계
notif-admin stats

# 4. 템플릿 목록
notif-admin templates

# 5. API Key 관리
notif-admin keys
notif-admin keys:create "My App"

# 6. 구독 통계
notif-admin subs

# 7. 할당량 현황
notif-admin quota

# 8. 감사 로그
notif-admin audit 50

# 9. SLA 상태
notif-admin sla

# 10. 플러그인 목록
notif-admin plugins

# 11. DB 백업
notif-admin db:backup

# 12. 분석 데이터 마이그레이션
notif-admin analytics:backfill

# 13. 도움말
notif-admin help
```

### 10.3 CLI 출력 예시

```bash
$ notif-admin status

╔══════════════════════════════════════════════════╗
║   Notification Server v33 - Status               ║
╠══════════════════════════════════════════════════╣
║ Server:      ✅ Running (45231s uptime)          ║
║ Database:    ✅ Connected (136 tables)           ║
║ Redis:       ✅ Connected                        ║
║ Bull Queue:  ✅ Active (0 stuck)                 ║
╠══════════════════════════════════════════════════╣
║ Memory:      124 MB / 1024 MB                    ║
║ CPU Load:    0.42                                ║
║ Dependencies:                                    ║
║   • NAVER SENS:   ✅ OK                          ║
║   • SMTP:         ✅ OK                          ║
║   • 알리고:        ⚠️  Warning                    ║
║   • Claude API:   ✅ OK                          ║
╚══════════════════════════════════════════════════╝
```

---

## 11. 관리자 대시보드

### 11.1 접근

```
http://localhost:3000/admin
```

관리자 API Key로 로그인합니다.

### 11.2 주요 페이지

대시보드는 **80개 페이지**로 구성되어 있으며, 좌측 사이드바로 탐색합니다.

#### 주요 카테고리

- 🏠 **홈** — 전체 요약 대시보드
- 📤 **발송** — SMS, 이메일, 카카오, 옴니채널, 예약
- 📝 **콘텐츠** — 템플릿, 폼 빌더, 콘텐츠 캘린더, 시뮬레이터
- 👥 **대상** — 연락처, 세그먼트, 구독, 임포트
- ⚡ **자동화** — 플로우, 캠페인 빌더, DSL 규칙
- 🤖 **AI** — 메시지 생성, 감성 분석, 참여 예측, 여정 맵
- 📊 **분석** — 통계, 딜리버리, 검색, 위젯 엔진
- 🔔 **알림 센터** — 인앱 알림, 수신함, 스레드
- ⚙️ **인프라** — API 게이트웨이, Rate Limit, 스트리밍, 모니터
- 🏢 **관리** — 테넌트, 워크스페이스, API Key, 과금

### 11.3 활용 팁

- 검색창(Ctrl+K)으로 페이지 빠르게 이동
- 다크 모드 지원 (상단 토글)
- 즐겨찾기 추가 가능
- 모든 테이블 CSV 내보내기 버튼

---

## 12. 흔한 사용 시나리오

### 시나리오 1: 회원가입 환영 시퀀스 자동화

```javascript
// 회원가입 시 API 서버에서 호출
async function onUserSignup(user) {
  const client = new NotificationClient({ ... });
  
  // 1. 즉시 환영 이메일
  await client.sendEmail({
    to: user.email,
    templateId: 1,  // welcome_email
    variables: { name: user.name }
  });
  
  // 2. DSL 규칙으로 연계 이벤트 발송
  await client.triggerEvent('user.signup', {
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone
    }
  });
}
```

DSL 규칙 예시:
```
WHEN user.signup
THEN send EMAIL to {{user.email}} USING template "day1"
DELAY 1d

WHEN user.signup
DELAY 7d
THEN send EMAIL to {{user.email}} USING template "day7"
```

### 시나리오 2: 대량 이벤트 발송 (세그먼트 기반)

```javascript
// 1. VIP 세그먼트 만들기
const segment = await client.createSegment({
  name: 'VIP',
  conditions: [{ field: 'tier', op: 'eq', value: 'gold' }]
});

// 2. 세그먼트 수신자에게 브로드캐스트
await client.createBroadcast({
  name: 'VIP 4월 혜택',
  channel: 'EMAIL',
  templateId: 15,
  segmentId: segment.id,
  scheduledAt: '2026-04-20T10:00:00+09:00'
});
```

### 시나리오 3: 주문 알림 (옴니채널)

```javascript
async function sendOrderNotification(order) {
  const client = new NotificationClient({ ... });
  
  // 카카오 알림톡 우선, 실패 시 SMS, 이메일 순
  await client.sendOmnichannel({
    recipient: order.customer.phone,
    channels: ['KAKAO', 'SMS', 'EMAIL'],
    subject: `주문 #${order.id} 접수 완료`,
    content: `주문번호: ${order.id}\n예상 배송: ${order.estimatedDelivery}`,
    templateId: {
      KAKAO: 20,
      SMS: 21,
      EMAIL: 22
    }
  });
}
```

### 시나리오 4: A/B 테스트로 최적화

```javascript
// 1. A/B 테스트 설정
const test = await client.createABTest({
  name: '4월 뉴스레터 제목 테스트',
  variants: [
    { name: 'A', subject: '봄맞이 특별 할인!' },
    { name: 'B', subject: '🌸 딱 이번 주만 - 30% 할인' }
  ],
  splitRatio: [50, 50]
});

// 2. 발송 (자동으로 변형 배정)
await client.createBroadcast({
  abTestId: test.id,
  segmentId: 1,
  templateId: 5
});

// 3. 3일 후 승자 자동 선택 (베이지안 분석)
await client.applyABWinner(test.id, { threshold: 0.95 });
```

### 시나리오 5: 실시간 대시보드

```javascript
// 프론트엔드에서 SSE 연결
const evtSrc = new EventSource('/api/sse?token=YOUR_TOKEN');

evtSrc.addEventListener('send.success', (e) => {
  const data = JSON.parse(e.data);
  updateChart(data);  // 실시간 차트 업데이트
});

evtSrc.addEventListener('quota.warning', (e) => {
  showAlert('할당량 80% 도달');
});
```

### 시나리오 6: GDPR 개인정보 삭제 요청

```bash
# 1. 데이터 내보내기 (요청자에게 제공)
POST /api/gdpr/requests
{
  "requestType": "access",
  "subject": "user@example.com"
}

# 2. 완전 삭제
POST /api/gdpr/requests
{
  "requestType": "delete",
  "subject": "user@example.com",
  "reason": "user_request"
}

# 3. 접수된 요청 처리 (요청 id 는 위 응답의 data.id)
POST /api/gdpr/requests/:id/process

# 모든 테이블에서 해당 사용자 데이터 삭제됨
# 감사 로그에는 기록 유지
```

---

## 추가 리소스

### API 전체 레퍼런스
- Swagger UI: `http://localhost:3000/api/docs`
- OpenAPI 3.0 스펙: `http://localhost:3000/api/openapi/spec.json`
- GraphQL Playground: `http://localhost:3000/api/graphql/playground`

### 예제 코드
- 발송 예제: `sdk/examples.js`
- 고급 예제: `sdk/examplesV2.js`
- SDK 소스: `sdk/NotificationClient*.js`

### 관련 문서
- 🏗 [설계 문서](./01-DESIGN.md) — 내부 구조 이해
- 📋 [기획 문서](./02-PLANNING.md) — 기능 배경
- 🚀 [인프라 문서](./03-INFRASTRUCTURE.md) — 운영 구성
- 📦 [설치 문서](./04-INSTALLATION.md) — 설치 및 설정
- 📑 [API 레퍼런스](./06-API-REFERENCE.md) — 엔드포인트 상세

---

*Soli Deo Gloria* 🙏
