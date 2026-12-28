# 📑 API 레퍼런스 (API Reference)

> 주요 엔드포인트의 상세 스펙, 파라미터, 응답 형식

> ⚠️ **이 문서의 신뢰 범위**
> - **2절(발송 API)** 은 테스트로 확인한 실제 계약입니다.
> - 문서에 적힌 **모든 경로**는 `npm run check:docs` 가 서버의 실제 라우트와 대조합니다 (없는 경로가 있으면 실패).
> - 3절 이후의 **요청·응답 본문 예시**는 설계 당시 의도를 기준으로 쓰였고 건별로 검증하지 않았습니다.
>   필드가 다르면 아래 자동 생성 스펙과 `src/routes/*.js` 가 기준입니다.

> **전체 API 스펙은 Swagger/OpenAPI에서 자동 생성됩니다:**
> - http://localhost:3000/api/docs (Swagger UI)
> - http://localhost:3000/api/openapi/ (내장 Swagger UI)
> - http://localhost:3000/api/openapi/spec.json (JSON)
> - http://localhost:3000/api/openapi/spec.yaml (YAML)

---

## 목차

1. [공통 사항](#1-공통-사항)
2. [발송 API](#2-발송-api)
3. [템플릿 API](#3-템플릿-api)
4. [연락처 & 구독 API](#4-연락처--구독-api)
5. [세그먼트 API](#5-세그먼트-api)
6. [캠페인 API](#6-캠페인-api)
7. [분석 API](#7-분석-api)
8. [AI API](#8-ai-api)
9. [DSL API](#9-dsl-api)
10. [과금 API](#10-과금-api)
11. [관리 API](#11-관리-api)
12. [에러 코드](#12-에러-코드)

---

## 1. 공통 사항

### 1.1 Base URL

```
http://localhost:3000    # 개발
https://your-domain.com  # 프로덕션
```

### 1.2 인증

모든 API 요청(public 엔드포인트 제외)은 Bearer 토큰이 필요합니다.

```
Authorization: Bearer <API_KEY>
```

### 1.3 공통 헤더

| 헤더 | 필수 | 설명 |
|------|------|------|
| `Authorization` | ✅ | `Bearer <api-key>` |
| `Content-Type` | POST/PATCH | `application/json` |
| `X-Tenant-Id` | 선택 | 테넌트 지정 (admin만) |
| `X-Request-Id` | 선택 | 요청 추적용 ID |

### 1.4 공통 응답 헤더

| 헤더 | 설명 |
|------|------|
| `X-RateLimit-Remaining` | 남은 요청 횟수 |
| `X-RateLimit-Reset` | Rate Limit 리셋 시각 |
| `X-Request-Id` | 서버가 할당한 요청 ID |

### 1.5 페이지네이션 파라미터

```
?page=1&limit=30
```

| 파라미터 | 기본값 | 최대값 |
|---------|--------|--------|
| `page` | 1 | — |
| `limit` | 30 | 100 (리소스별 상이) |

### 1.6 정렬 파라미터

```
?sortBy=createdAt&order=desc
```

---

## 2. 발송 API

> 공통: 발송 전에 수신거부 목록과 테넌트 일일 한도를 확인합니다.
> 수신거부 대상 → **403** `{"code":"BLOCKED_RECIPIENT"}`, 한도 초과 → **429** `{"code":"QUOTA_EXCEEDED"}`.
> `?dryRun=true` 또는 `X-Dry-Run: true` 이면 보내지 않고 `{"dryRun": true}` 로 답합니다.
> 발송에 실패하면 발송사 오류 상태(또는 500)와 함께 `logId` 를 돌려주며, 이력에는 `failed` 로 남습니다.

### 2.1 SMS 발송

| 메서드·경로 | 본문 |
|-------------|------|
| **`POST /api/sms/send`** | `to`✅, `content`✅, `type`(`SMS`\|`LMS`), `subject` |
| **`POST /api/sms/send-template`** | `to`✅, `template`✅ (id 또는 이름), `variables` |
| **`POST /api/sms/send-bulk`** | `messages`✅ `[{ to, content }]`, `type` |
| **`GET /api/sms/status/:requestId`** | — (발송사 접수 상태 조회) |

**범위**: `sms` 또는 `all`

**요청:**
```json
{ "to": "01012345678", "content": "안녕하세요!" }
```

**응답 (200):**
```json
{
  "success": true,
  "message": "SMS 발송 완료",
  "data": {
    "provider": "sens",
    "requestId": "RSSA-1700000000000-1234-12345678-abcDEFgh",
    "statusCode": "202",
    "statusName": "success",
    "logId": 12345
  }
}
```

### 2.2 이메일 발송

| 메서드·경로 | 본문 |
|-------------|------|
| **`POST /api/email/send`** | `to`✅, `subject`✅, `html` 또는 `text`✅, `cc`, `bcc`, `provider`(`smtp`\|`sendgrid`\|`ses`) |
| **`POST /api/email/send-template`** | `to`✅, `template`✅, `variables`, `cc`, `bcc`, `provider` |
| **`POST /api/email/send-multi`** | 위와 같고 `providers` 배열 순서대로 시도 |

**범위**: `email` 또는 `all`. `to`·`cc`·`bcc` 는 문자열 또는 배열.
첨부는 `multipart/form-data` 의 `files` 필드(최대 5개).

**응답 (200):**
```json
{
  "success": true,
  "message": "이메일 발송 완료",
  "data": { "provider": "smtp", "messageId": "<abc@example.com>", "logId": 12346, "attachments": 0 }
}
```

### 2.3 카카오 알림톡

| 메서드·경로 | 본문 |
|-------------|------|
| **`POST /api/kakao/alimtalk`** | `to`✅, `templateCode`✅, `variables`, `fallbackSms`(기본 true), `fallbackContent` |
| **`POST /api/kakao/alimtalk/bulk`** | 여러 수신자 |
| **`POST /api/kakao/friendtalk`** | 친구톡 |
| **`GET /api/kakao/templates`**, **`GET /api/kakao/status/:mid`** | 조회 |

**범위**: `admin` 또는 `all`

### 2.4 옴니채널 발송

**`POST /api/omnichannel/send`** (여러 명: **`POST /api/omnichannel/send-bulk`**)

**범위**: `admin` 또는 `all`

```json
{
  "recipient": "user@example.com",
  "channels": ["EMAIL", "SMS"],
  "subject": "주문 확인",
  "content": "주문번호 #12345 접수 완료",
  "strategy": "first_success"
}
```

`templateId`·`variables` 로 템플릿을 쓸 수 있습니다. 채널 순서대로 시도하며 결과는 `data.results` 에 채널별로 담깁니다.

### 2.5 예약 발송

**`POST /api/schedule`** — `type`✅(`SMS`\|`EMAIL`), `recipient`✅, `scheduledAt`✅(ISO 8601, 미래 시각),
`provider`, `subject`, `content`, `html`, `template`, `variables`, `retryMax`(0~5, 기본 3)

**`GET /api/schedule`** 목록 · **`DELETE /api/schedule/:id`** 취소. 범위: `admin`.

### 2.6 대량 발송 (Broadcast)

**`POST /api/broadcast`**

**요청 본문:**
```json
{
  "name": "4월 뉴스레터",
  "channel": "EMAIL",
  "templateId": 15,
  "segmentId": 3,
  "recipients": ["user1@test.com", "user2@test.com"],
  "scheduledAt": "2026-04-20T10:00:00+09:00",
  "throttle": { "perMin": 500 },
  "abTestId": 7
}
```

`segmentId` 또는 `recipients` 중 하나는 필수.

---

## 3. 템플릿 API

### 3.1 템플릿 목록

**`GET /api/templates?page=1&limit=30&channel=EMAIL`**

### 3.2 템플릿 생성

**`POST /api/templates`**

```json
{
  "name": "환영 이메일",
  "channel": "EMAIL",
  "subject": "{{name}}님, 환영합니다!",
  "body": "<h1>안녕하세요 {{name}}님!</h1>",
  "category": "transactional",
  "tags": ["welcome", "onboarding"]
}
```

### 3.3 템플릿 수정

**`PATCH /api/templates/:id`**

변경된 필드만 전송.

### 3.4 템플릿 삭제

**`DELETE /api/templates/:id`**

사용 중인 템플릿은 soft delete.

### 3.5 템플릿 렌더링 (미리보기)

**`POST /api/templates/:id/preview`**

```json
{
  "variables": { "name": "홍길동" }
}
```

---

## 4. 연락처 & 구독 API

### 4.1 연락처 목록

**`GET /api/contacts?channel=EMAIL&search=hong&page=1`**

### 4.2 연락처 생성

**`POST /api/contacts`**

```json
{
  "address": "user@example.com",
  "channel": "EMAIL",
  "name": "홍길동",
  "variables": { "tier": "gold", "age": 30 }
}
```

### 4.3 CSV/JSON 임포트

**`POST /api/contact-import/run`**

```json
{
  "name": "4월 신규",
  "rawData": "이메일,이름\nuser1@test.com,홍길동\n...",
  "sourceType": "csv",
  "mapping": {
    "이메일": "address",
    "이름": "name"
  },
  "duplicateStrategy": "update",
  "defaultChannel": "EMAIL",
  "segmentId": 5
}
```

**응답:**
```json
{
  "success": true,
  "data": {
    "jobId": "imp_abc123",
    "status": "running"
  }
}
```

`GET /api/contact-import/jobs` 로 작업 목록·진행 상황, `GET /api/contact-import/jobs/:jobId/errors` 로 실패 행을 조회합니다.

### 4.4 구독 관리

**`POST /api/subscriptions/subscribe`** — 구독 (`address`, `channel`, `category`)
**`POST /api/subscriptions/unsubscribe`** — 수신거부 (`address`, `channel`, `reason`)
**`GET /api/subscriptions?address=...&channel=...`** — 구독 상태 조회

---

## 5. 세그먼트 API

### 5.1 세그먼트 생성

**`POST /api/segments`**

```json
{
  "name": "VIP 고객",
  "description": "최근 30일 내 가입한 프리미엄 사용자",
  "conditions": [
    { "field": "variables.tier", "op": "eq", "value": "gold" },
    { "field": "createdAt", "op": "gt", "value": "2026-03-18" }
  ],
  "logic": "AND"
}
```

**지원 연산자:** `eq`, `neq`, `gt`, `lt`, `gte`, `lte`, `contains`, `in`, `not_in`, `exists`

### 5.2 세그먼트 수신자 조회

**`GET /api/segments/:id/recipients?limit=100`**

### 5.3 세그먼트 통계

**`GET /api/segments/stats`** (전체) · **`GET /api/segments/:id`** (세그먼트별 인원 포함)

---

## 6. 캠페인 API

### 6.1 캠페인 빌더 (v31)

**`POST /api/campaigns`**

```json
{
  "name": "재참여 캠페인",
  "goal": "reactivation",
  "triggerType": "manual",
  "nodes": [
    {
      "id": "n1",
      "type": "send_email",
      "config": { "templateId": 20, "subject": "오랜만이에요!" },
      "next": "n2"
    },
    {
      "id": "n2",
      "type": "wait",
      "config": { "delaySec": 86400 },
      "next": "n3"
    },
    {
      "id": "n3",
      "type": "condition",
      "config": { "field": "opened", "op": "eq", "value": "true" },
      "next": "n4",
      "nextOnFail": null
    }
  ]
}
```

**노드 타입 10가지:** `send_email`, `send_sms`, `send_push`, `wait`, `condition`, `ab_split`, `update_var`, `add_tag`, `webhook`, `exit`

### 6.2 수신자 등록

**`POST /api/campaigns/:id/enroll`**

```json
{
  "recipient": "user@example.com",
  "variables": { "name": "홍길동" }
}
```

### 6.3 캠페인 통계

**`GET /api/campaigns/:id/stats`**

```json
{
  "enrolled": 1000,
  "completed": 850,
  "converted": 120,
  "conversionRate": 12.0,
  "byStatus": { "active": 100, "completed": 850, "failed": 50 },
  "nodeStats": [
    { "node_type": "send_email", "status": "ok", "cnt": 950 }
  ]
}
```

### 6.4 A/B 테스트

**`POST /api/ab`** — 테스트 생성
**`GET /api/ab-analytics/:testId/analyze`** — 통계 분석
**`POST /api/ab-analytics/:testId/auto-apply`** — 자동 승자 적용

---

## 7. 분석 API

### 7.1 통합 분석

**`GET /api/analytics/summary`** · `/channels` · `/daily` · `/monthly` · `/heatmap` · `/top-recipients`

쿼리 파라미터:
- `from`, `to` — 기간 (ISO 날짜)
- `groupBy` — `day`, `hour`, `channel`, `status`
- `channel` — 채널 필터

**응답:**
```json
{
  "success": true,
  "data": {
    "summary": {
      "sent": 10000,
      "delivered": 9800,
      "opened": 3200,
      "clicked": 450,
      "deliveryRate": 0.98,
      "openRate": 0.326,
      "clickRate": 0.046
    },
    "series": [
      { "date": "2026-04-01", "sent": 340, "opened": 100 },
      ...
    ]
  }
}
```

### 7.2 딜리버리 리포트

**`GET /api/delivery?channel=EMAIL&days=30`**

### 7.3 FTS 전문 검색

**`GET /api/search?q=주문번호&channel=EMAIL`**

```json
{
  "success": true,
  "data": [
    {
      "id": 12345,
      "subject": "주문번호 #ABC123 확인",
      "body": "고객님의 주문번호 ...",
      "recipient": "user@example.com",
      "snippet": "<mark>주문번호</mark> #ABC123 확인",
      "createdAt": "2026-04-18T10:30:00Z"
    }
  ]
}
```

### 7.4 여정 맵

**`GET /api/journey/:recipient?days=90`**

---

## 8. AI API

### 8.1 AI 메시지 생성

**`POST /api/ai-composer/compose`**

```json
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
  "variants": 3,
  "maxLength": 200
}
```

**Purpose 값**: `welcome`, `transact`, `promo`, `alert`, `reminder`, `notification`

**Tone 값**: `formal`, `friendly`, `urgent`, `playful`, `neutral`

### 8.2 감성 분석

**`POST /api/sentiment/analyze`**

```json
{
  "text": "이 서비스 정말 최고예요!"
}
```

**응답:**
```json
{
  "sentiment": "positive",
  "score": 0.92,
  "spamScore": 0.08,
  "language": "ko",
  "issues": [],
  "suggestions": []
}
```

### 8.3 발송 시각 최적화

**`GET /api/send-time/recommend?recipient=user@example.com&channel=EMAIL`**

여러 명은 **`POST /api/send-time/recommend-bulk`** `{ "recipients": [...], "channel": "EMAIL" }`.

### 8.4 참여 예측

**`POST /api/prediction/bulk`** (한 명은 `GET /api/prediction/recipient?recipient=...`)

```json
{
  "recipients": ["user1@test.com", "user2@test.com"]
}
```

**응답:**
```json
{
  "success": true,
  "data": {
    "predictions": [
      {
        "recipient": "user1@test.com",
        "segment": "power_user",
        "openProb": 0.85,
        "clickProb": 0.32,
        "engagementScore": 0.78
      }
    ]
  }
}
```

### 8.5 번역

**`POST /api/ai-composer/translate`**

```json
{
  "text": "안녕하세요!",
  "from": "ko",
  "to": "en"
}
```

---

## 9. DSL API

### 9.1 DSL 규칙 생성

**`POST /api/dsl/rules`**

```json
{
  "name": "고액 주문 처리",
  "dslText": "WHEN order.created\nAND order.amount > 100000\nTHEN send EMAIL to {{customer.email}} WITH content \"프리미엄 혜택\"\nDELAY 5m"
}
```

### 9.2 DSL 유효성 검사

**`POST /api/dsl/validate`**

```json
{
  "dslText": "WHEN user.signup\nTHEN send EMAIL to {{user.email}} USING template \"welcome\""
}
```

**응답:**
```json
{
  "success": true,
  "data": {
    "valid": true,
    "errors": [],
    "ast": {
      "when": "user.signup",
      "conditions": [],
      "actions": [...]
    }
  }
}
```

### 9.3 이벤트 트리거

**`POST /api/dsl/trigger`**

```json
{
  "eventType": "order.created",
  "context": {
    "order": { "id": "ORD001", "amount": 150000 },
    "customer": { "email": "user@test.com", "name": "홍길동" }
  }
}
```

**응답:**
```json
{
  "success": true,
  "data": [
    {
      "ruleId": "dsl_abc123",
      "name": "고액 주문 처리",
      "status": "ok",
      "actions": [
        { "type": "send", "channel": "EMAIL", "ok": true }
      ]
    }
  ],
  "triggered": 1
}
```

---

## 10. 과금 API

### 10.1 현재 과금 대시보드

**`GET /api/billing-v2/dashboard`**

**응답:**
```json
{
  "subscription": {
    "plan": "pro",
    "cycleStart": "2026-04-01",
    "cycleEnd": "2026-04-30"
  },
  "plan": {
    "id": "pro",
    "name": "프로",
    "price": 99000,
    "limits": { "email": 100000, "sms": 10000 },
    "unitCosts": { "email": 1.5, "sms": 6 }
  },
  "period": "2026-04",
  "usage": { "EMAIL": 45000, "SMS": 3200 },
  "usagePct": { "EMAIL": 45.0, "SMS": 32.0 },
  "creditBalance": 50000,
  "unpaidAmount": 0
}
```

### 10.2 플랜 변경 (운영자 키 전용)

**`PUT /api/billing-v2/plan`**

플랜 변경, 크레딧 지급(`POST /api/billing-v2/credit`), 사용량 수동 기록(`POST /api/billing-v2/usage`)은 운영자 키
(마스터 키 또는 default 테넌트 키)에 `X-Tenant-ID` 로 대상 테넌트를 지정해서 호출합니다. 테넌트 전용 키는 403 입니다.

```json
{
  "plan": "enterprise"
}
```

### 10.3 인보이스 생성

**`POST /api/billing-v2/invoice`**

```json
{
  "period": "2026-04"
}
```

`period` 는 `YYYY-MM` 형식입니다 (생략하면 이번 달). 같은 달의 초안이 있으면 같은 번호로 갱신합니다.

청구 금액 계산:

| 항목 | 규칙 |
|------|------|
| 사용량 | 그 달에 **성공한** 발송 건수. 알림톡·친구톡은 `KAKAO` 로 따로 셉니다 |
| 포함량 | 플랜의 `limits` 까지는 플랜 요금에 포함 (추가 청구 없음) |
| 초과분 | (사용량 − 포함량) × 단가(`unitCosts`) × 초과 배수(`overageMultiplier`) |
| 엔터프라이즈 | 포함량이 없어 전부를 단가 × 0.9 로 청구 |
| 할인 | (플랜 요금 + 사용량 청구액) × 할인율 |
| 부가세 | 할인 뒤 금액의 10% |
| 반올림 | 원 단위 |

예: 스타터(29,000원, SMS 포함 1,000건, 단가 7원, 배수 1.2)에서 SMS 1,200건 →
초과 200 × 7 × 1.2 = 1,680원, 부가세 3,068원, 합계 33,748원.

### 10.4 인보이스 목록

**`GET /api/billing-v2/invoices?page=1&limit=12`**

---

## 11. 관리 API

### 11.1 API Key 관리

```bash
GET    /api/keys              # 목록
POST   /api/keys              # 생성
DELETE /api/keys/:id          # 폐기 (교체는 새 키 발급 후 기존 키 폐기)
```

### 11.2 테넌트 관리

```bash
GET    /api/tenants
POST   /api/tenants
PATCH  /api/tenants/:id
DELETE /api/tenants/:id
```

### 11.3 할당량

```bash
GET    /api/quota/usage             # 현재 사용량
GET    /api/quota/plans             # 채널별 한도
PUT    /api/quota/plans             # 한도 설정 (요청한 테넌트에 적용)
DELETE /api/quota/plans/:channel    # 한도 제거
```

### 11.4 감사 로그

```bash
GET /api/audit?action=send.sms&actor=user@...&from=2026-04-01
```

### 11.5 GDPR

```bash
POST /api/gdpr/requests               # 요청 접수 { requestType: access|delete|portability|…, subject }
POST /api/gdpr/requests/:id/process   # 처리
POST /api/gdpr/consents               # 동의 기록 { subject, purpose, granted }
```

### 11.6 헬스체크

```bash
GET /healthz                # 간단 (liveness)
GET /healthz/ready          # 준비 (readiness)
GET /healthz/full           # 상세 (의존성 포함)
```

---

## 12. 에러 코드

### 12.1 HTTP 상태 코드

| 상태 | 의미 | 대응 방법 |
|------|------|----------|
| 200 | 성공 | — |
| 201 | 생성됨 | — |
| 400 | 잘못된 요청 | 파라미터 확인 |
| 401 | 인증 실패 | API Key 확인 |
| 403 | 권한 부족 | 역할 확인 |
| 404 | 리소스 없음 | ID 확인 |
| 409 | 충돌 (중복) | 기존 리소스 확인 |
| 422 | 검증 실패 | 데이터 형식 확인 |
| 429 | Rate Limit 초과 | 재시도 간격 조정 |
| 500 | 서버 에러 | 로그 확인, 문의 |
| 502 | 외부 서비스 에러 | 프로바이더 상태 확인 |
| 503 | 서비스 일시 중단 | 잠시 후 재시도 |

### 12.2 커스텀 에러 코드

응답 본문에 `errorCode` 필드가 포함될 수 있습니다.

| errorCode | 설명 |
|-----------|------|
| `INVALID_RECIPIENT` | 수신자 주소 형식 오류 |
| `BLOCKED_RECIPIENT` | 블록리스트 포함 |
| `UNSUBSCRIBED` | 수신거부 상태 |
| `QUOTA_EXCEEDED` | 할당량 초과 |
| `PROVIDER_ERROR` | 외부 프로바이더 오류 |
| `INVALID_TEMPLATE` | 템플릿 오류 |
| `RATE_LIMITED` | Rate Limit 초과 |
| `CIRCUIT_OPEN` | 서킷 브레이커 차단 |

### 12.3 에러 응답 형식

```json
{
  "success": false,
  "message": "수신자가 수신거부 상태입니다.",
  "errorCode": "UNSUBSCRIBED",
  "details": {
    "recipient": "user@example.com",
    "unsubscribedAt": "2026-03-15T10:00:00Z"
  },
  "requestId": "req_abc123"
}
```

---

## 관련 문서

- 🏗 [설계 문서](./01-DESIGN.md)
- 📋 [기획 문서](./02-PLANNING.md)
- 🚀 [인프라 문서](./03-INFRASTRUCTURE.md)
- 📦 [설치 문서](./04-INSTALLATION.md)
- 📖 [사용 문서](./05-USAGE.md)

---

*Soli Deo Gloria* 🙏
