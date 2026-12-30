# 🏗 설계 문서 (Design Document)

> Notification API Server v33 시스템 아키텍처 및 설계 원칙

---

## 목차

1. [설계 철학](#1-설계-철학)
2. [시스템 아키텍처](#2-시스템-아키텍처)
3. [레이어 구조](#3-레이어-구조)
4. [데이터 모델](#4-데이터-모델)
5. [이벤트 버스 흐름](#5-이벤트-버스-흐름)
6. [멀티테넌트 격리](#6-멀티테넌트-격리)
7. [보안 설계](#7-보안-설계)
8. [확장성 전략](#8-확장성-전략)
9. [장애 복구 설계](#9-장애-복구-설계)
10. [주요 설계 결정 (ADR)](#10-주요-설계-결정-adr)

---

## 1. 설계 철학

### 1.1 핵심 원칙

**Modular Monolith** — 모놀리식이지만 모듈 경계가 명확한 구조를 채택합니다. 각 모듈은 독립적으로 추출하여 마이크로서비스로 전환할 수 있습니다.

### 1.2 SOLID 원칙 준수

| 원칙 | 적용 방식 |
|------|----------|
| 단일 책임 (SRP) | 각 서비스 모듈은 하나의 도메인만 담당 (예: `smsService`는 SMS만) |
| 개방/폐쇄 (OCP) | 플러그인 시스템으로 기능 확장 (수정 없이 추가) |
| 의존성 역전 (DIP) | 이벤트 버스를 통한 느슨한 결합 |
| 인터페이스 분리 (ISP) | REST, GraphQL, SDK 각각 별도 인터페이스 |

### 1.3 설계 가치

1. **개발자 경험 우선** — 명확한 네이밍, 일관된 API, 풍부한 문서
2. **운영 친화** — 헬스체크, 메트릭, 감사로그 기본 제공
3. **점진적 도입** — 간단한 기능부터 시작하여 필요 시 고도화 가능
4. **한국 친화** — 국내 SMS·카카오 서비스, 한국어 우선 지원

---

## 2. 시스템 아키텍처

### 2.1 전체 구성도

```
┌─────────────────────────────────────────────────────────────┐
│                      Client Layer                            │
│  Web Dashboard │ Mobile App │ External Systems │ Webhooks    │
└──────────┬─────────────┬──────────────┬──────────┬──────────┘
           │             │              │          │
           ▼             ▼              ▼          ▼
┌─────────────────────────────────────────────────────────────┐
│                    Nginx Reverse Proxy                       │
│           SSL/TLS │ Rate Limit │ Static Files                │
└──────────────────────┬──────────────────────────────────────┘
                       │
                       ▼
┌─────────────────────────────────────────────────────────────┐
│                     API Gateway Layer                        │
│    Routing │ Auth │ Rate Limit v2 │ Circuit Breaker          │
└──────────────────────┬──────────────────────────────────────┘
                       │
       ┌───────────────┼───────────────┬──────────────┐
       ▼               ▼               ▼              ▼
┌────────────┐  ┌────────────┐  ┌────────────┐  ┌──────────┐
│   REST     │  │  GraphQL   │  │    SSE     │  │WebSocket │
│  (Express) │  │            │  │ (realtime) │  │(Socket.io)│
└─────┬──────┘  └─────┬──────┘  └─────┬──────┘  └────┬─────┘
      │               │               │              │
      └───────────────┴───────┬───────┴──────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────┐
│                  Application Service Layer                   │
│                                                              │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐       │
│  │ Sending  │ │ Template │ │ Contact  │ │ Campaign │       │
│  │ Service  │ │  Engine  │ │ Service  │ │ Builder  │       │
│  └──────────┘ └──────────┘ └──────────┘ └──────────┘       │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐       │
│  │    AI    │ │ Analytics│ │  Billing │ │   DSL    │       │
│  │ Composer │ │          │ │    v2    │ │  Engine  │       │
│  └──────────┘ └──────────┘ └──────────┘ └──────────┘       │
└──────────────────────┬──────────────────────────────────────┘
                       │
                       ▼
┌─────────────────────────────────────────────────────────────┐
│                      Event Bus Layer                         │
│   send.* │ email.open │ campaign.* │ ab.* │ system.*         │
└──────────────────────┬──────────────────────────────────────┘
                       │
           ┌───────────┼───────────────┬─────────────┐
           ▼           ▼               ▼             ▼
      ┌─────────┐ ┌─────────┐ ┌─────────────┐ ┌─────────┐
      │  Bull   │ │  SQLite │ │  Streaming  │ │ Journey │
      │  Queue  │ │   DB    │ │   Topics    │ │  Map    │
      │ (Redis) │ │  (WAL)  │ │             │ │         │
      └────┬────┘ └─────────┘ └─────────────┘ └─────────┘
           │
           ▼
┌─────────────────────────────────────────────────────────────┐
│                  External Providers                          │
│  NAVER SENS │ SendGrid │ AWS SES │ 알리고 │ Claude API       │
└─────────────────────────────────────────────────────────────┘
```

### 2.2 기술 스택 선택 근거

| 기술 | 선택 이유 |
|------|----------|
| Node.js | 비동기 I/O가 알림 발송에 최적, 풍부한 패키지 생태계 |
| Express | 가벼운 미들웨어 구조, 높은 커스터마이징 가능성 |
| SQLite (WAL) | 임베디드, 백업 간편, 중소규모에 충분한 성능 (구체적 처리량은 미측정) |
| Bull + Redis | 검증된 큐 시스템, 지연·반복·재시도 지원 |
| Prometheus | 메트릭 표준, Grafana 연동 용이 |
| Claude API | AI 메시지 품질, 한국어 지원 우수 |

---

## 3. 레이어 구조

### 3.1 5-Layer 아키텍처

```
┌────────────────────────────────────────────┐
│  Layer 5: Interface (REST/GraphQL/SSE)     │
├────────────────────────────────────────────┤
│  Layer 4: Application Services             │
├────────────────────────────────────────────┤
│  Layer 3: Event Bus / Queue                │
├────────────────────────────────────────────┤
│  Layer 2: Repository (Data Access)         │
├────────────────────────────────────────────┤
│  Layer 1: Database / External Services     │
└────────────────────────────────────────────┘
```

### 3.2 각 레이어 책임

**Layer 5 (Interface)** — `src/routes/*.js`
- HTTP 요청/응답 변환
- 입력 검증 (Joi)
- 인증/인가 미들웨어 적용
- Rate Limit 적용

**Layer 4 (Application Services)** — `src/<domain>/`
- 비즈니스 로직 구현
- 도메인 규칙 검증
- 트랜잭션 경계 관리
- 이벤트 발행

**Layer 3 (Event Bus / Queue)** — `src/eventbus/`, `src/queue/`
- 모듈 간 느슨한 결합
- 비동기 작업 위임
- 재시도 및 DLQ

**Layer 2 (Repository)** — `src/db/repository.js`
- SQL 쿼리 캡슐화
- 트랜잭션 처리
- 데이터 변환

**Layer 1 (Database / External)**
- SQLite + WAL 모드
- Redis (Bull 큐)
- 외부 API (SENS, SendGrid, Claude)

### 3.3 모듈 간 통신 규칙

1. **상위 레이어 → 하위 레이어**만 직접 호출 허용
2. **같은 레이어 내** 서비스 간 통신은 **이벤트 버스** 경유 권장
3. **순환 의존성** 엄격 금지 (실시간 검증)

---

## 4. 데이터 모델

### 4.1 주요 엔티티 관계

```
Tenant (테넌트)
  └─ Workspaces (워크스페이스)
  └─ API Keys
  └─ Billing Subscription
  └─ Quota Plans

Send Log
  ├─ Tenant
  ├─ Template (nullable)
  ├─ Contact (nullable)
  ├─ Delivery Events (1:N)
  └─ Analytics Events (1:N)

Contact (연락처)
  ├─ Tenant
  ├─ Subscriptions (1:N)
  ├─ Segment Members (M:N)
  └─ Journey Touchpoints (1:N)

Template
  ├─ Tenant
  ├─ Template Versions (1:N)
  └─ Marketplace Listings (0:1)

Campaign (캠페인 빌더)
  ├─ Nodes (JSON)
  ├─ Enrollments (1:N)
  └─ Execution Logs (1:N)
```

### 4.2 테이블 그룹 (137개)

| 그룹 | 테이블 수 | 주요 테이블 |
|------|----------|-----------|
| 발송 & 로그 | 4 | send_logs, webhook_logs |
| 템플릿 | 6 | templates, template_versions, marketplace_* |
| 연락처/구독 | 7 | contacts, subscriptions, contact_import_jobs |
| 세그먼트 | 3 | segments, segment_members |
| 캠페인 | 7 | broadcast_*, ab_*, cb_* |
| 자동화 | 10 | flows, send_rules, digest_*, adv_* |
| 분석 | 6 | analytics_*, delivery_*, ab_analysis_* |
| AI | 7 | ai_compositions, sentiment_*, prediction_* |
| 알림 센터 | 8 | nc_*, ncv2_*, inbox_*, threads |
| 협업/SLA | 7 | collab_*, sla_* |
| 멀티테넌트 | 10 | tenants, workspaces, api_keys, quota_* |
| 인프라 | 17 | gateway_*, rl_*, stream_*, plugins |
| 과금 | 7 | billing_*, bv2_* |
| DSL | 2 | dsl_rules, dsl_executions |
| 기획 도구 | 13 | cal_*, sim_runs, dashboard_widgets |
| 컴플라이언스 | 5 | audit_*, gdpr_* |
| 검색/여정 | 6 | search_*, journey_* |
| **합계** | **137** | `CREATE TABLE IF NOT EXISTS` 정의 이름 수(2026-12-30 실측, 내부 `_tenant_migration` 포함). 위 그룹별 개수는 대략적 분류이며 합계와 정확히 맞지 않음. FTS5 가상 테이블 2개·그림자 테이블 10개·`sqlite_sequence` 는 별도 |

### 4.3 데이터 설계 원칙

1. **tenant_id** 컬럼을 모든 주요 테이블에 포함 (멀티테넌트 격리)
2. **created_at**, **updated_at** 타임스탬프 기본 제공
3. **소프트 삭제** 대신 **상태(status)** 필드 활용
4. **JSON 필드**로 유연한 확장 (metadata, tags, config)
5. **인덱스**: tenant_id, created_at, status 조합으로 최적화

### 4.4 주요 인덱스 전략

```sql
-- 발송 로그 조회 최적화
CREATE INDEX idx_sl_tenant_date ON send_logs(tenant_id, created_at DESC);
CREATE INDEX idx_sl_status      ON send_logs(tenant_id, status);
CREATE INDEX idx_sl_recipient   ON send_logs(recipient);

-- 세그먼트 멤버 조회
CREATE INDEX idx_sm_seg ON segment_members(segment_id, contact_id);

-- FTS5 전문 검색 (v17)
CREATE VIRTUAL TABLE search_messages USING fts5(
  tenant_id UNINDEXED,
  subject,
  body,
  recipient,
  tokenize='porter unicode61'
);
```

---

## 5. 이벤트 버스 흐름

### 5.1 이벤트 버스 구조

```javascript
// src/eventbus/eventBus.js
class EventBus {
  register(event, handlerName, fn)   // 핸들러 등록
  emit(event, payload)               // 이벤트 발행 (비동기)
  getHandlers(event)                 // 등록된 핸들러 조회
}
```

### 5.2 주요 이벤트 카탈로그

| 이벤트 | 발행 시점 | 주요 구독자 |
|--------|----------|-----------|
| `send.success` | 발송 성공 | analytics, journey, streaming, sla |
| `send.failure` | 발송 실패 | smart-retry, alerts, sla |
| `email.open` | 이메일 오픈 | analytics, journey, prediction |
| `email.click` | 링크 클릭 | analytics, journey, prediction |
| `subscribe.created` | 구독 생성 | segment, analytics |
| `unsubscribe.created` | 수신거부 | blocklist, journey |
| `campaign.enrolled` | 캠페인 등록 | analytics |
| `ab.winner.selected` | A/B 승자 | audit, notifications |
| `quota.exceeded` | 할당량 초과 | alerts, billing |
| `system.error` | 시스템 에러 | alerts, audit |

### 5.3 이벤트 흐름 예시

**이메일 발송 성공 시:**

```
1. emailService.sendEmail() 완료
2. eventBus.emit('send.success', { ... })
3. 동시에 다음 핸들러 실행:
   - analyticsService.recordSend()
   - journeyService.recordTouchpoint()
   - streamingService.publishToTopic()
   - slaService.updateMetrics()
```

### 5.4 스트리밍 브리지 (v28)

이벤트 버스 이벤트를 스트리밍 토픽으로 자동 전달합니다.

```javascript
// src/streaming/streamingService.js
function bridgeEventBus() {
  eventBus.onAny((event, payload) => {
    if (event.startsWith('send.') || event.startsWith('email.')) {
      publishToTopic(event, payload);
    }
  });
}
```

---

## 6. 멀티테넌트 격리

### 6.1 격리 수준

**Shared Schema, Shared Database** 방식을 채택했습니다.

| 방식 | 선택 안한 이유 |
|------|-------------|
| DB별 격리 | 137개 테이블 × 테넌트 수 = 관리 불가능 |
| 스키마별 격리 | SQLite는 스키마 미지원 |
| 공유 스키마 ✅ | tenant_id로 논리적 격리, 관리 용이 |

### 6.2 격리 메커니즘

1. **모든 쿼리에 tenant_id 강제**

```javascript
// 미들웨어에서 자동 주입
app.use(tenantMiddleware);

// 서비스 레이어
function listSendLogs(tenantId, filters) {
  return db.prepare(`SELECT * FROM send_logs WHERE tenant_id=? ...`)
    .all(tenantId, ...);
}
```

2. **API Key → Tenant 매핑**

```javascript
// API Key 검증 시 tenant_id 추출
req.tenantId = apiKey.tenant_id;
```

3. **Cross-tenant 접근 차단**

- `req.params.tenantId`와 `req.tenantId` 불일치 시 403
- 관리자 API Key는 tenant 전환 허용 (감사로그 기록)

### 6.3 공유 vs 격리 리소스

| 리소스 | 범위 |
|--------|------|
| 테넌트 데이터 | 격리 (tenant_id) |
| 워크스페이스 | 격리 (tenant_id + workspace_id) |
| 템플릿 | 격리 또는 마켓플레이스 공유 |
| API Keys | 격리 |
| 과금 데이터 | 격리 |
| 기본 라우트 / 시스템 설정 | 공유 (읽기 전용) |
| 마켓플레이스 템플릿 | 공유 (모든 테넌트 접근) |

---

## 7. 보안 설계

### 7.1 인증 흐름

```
Client Request
  │
  ├─ Header: "Authorization: Bearer <API_KEY>"
  │
  ▼
apiKeyAuth Middleware
  │
  ├─ SHA-256 해시로 DB 조회
  ├─ 역할(role) 검증: admin|sms|email|readonly|public
  ├─ 사용량 기록 (api_key_usage)
  │
  ▼
req.apiKey, req.tenantId, req.role 주입
  │
  ▼
라우트 핸들러 실행
```

### 7.2 역할 기반 접근 제어 (RBAC)

| 역할 | 권한 |
|------|------|
| `admin` | 모든 API 접근 |
| `sms` | SMS 발송만 |
| `email` | 이메일 발송만 |
| `readonly` | 조회만 허용 (로그, 분석) |
| `public` | 인증 불필요 (헬스체크, 수신거부 링크) |

### 7.3 주요 보안 조치

1. **API Key 해시 저장** — 원본은 노출되지 않음
2. **HMAC-SHA256 서명** — 웹훅 페이로드 무결성 검증
3. **Rate Limit** — IP 및 API Key별 (3가지 알고리즘)
4. **SQL Injection 방어** — 값은 Prepared Statement 바인딩으로 전달 (절 조립부는 감사 필요, SECURITY.md 참고)
5. **XSS 방어** — HTML 렌더링 시 이스케이프
6. **HTTPS 강제** — Nginx에서 HTTP → HTTPS 리다이렉트
7. **CORS 화이트리스트** — 허용 도메인만 접근
8. **감사 로그** — 민감 작업 전부 기록

### 7.4 비밀 정보 관리

| 정보 | 저장 위치 | 암호화 |
|------|----------|--------|
| API Key | DB (SHA-256 해시) | ✅ |
| 프로바이더 Secret | 환경 변수 (.env) | OS 수준 |
| 사용자 비밀번호 | 저장하지 않음 (SSO 권장) | N/A |
| 인보이스 PDF | 파일 시스템 | 선택적 |

---

## 8. 확장성 전략

### 8.1 수직 확장 (Vertical Scaling)

SQLite는 단일 파일이므로 단일 서버 내 최적화가 중요합니다.

| 최적화 | 효과 |
|--------|------|
| WAL 모드 | 동시 읽기/쓰기 성능 10배+ |
| 인덱스 | 쿼리 시간 100배+ 단축 |
| 메모리 캐시 (`cache_size=10000`) | I/O 최소화 |
| VACUUM | DB 파일 단편화 제거 |

### 8.2 수평 확장 (Horizontal Scaling)

**Read Replica**: Master-Slave 구조 (SQLite에서는 제한적)

**Queue Worker 분리**: Bull 큐 워커를 별도 프로세스/서버로 분리

```
┌──────────┐   ┌──────────┐   ┌──────────┐
│  API 1   │   │  API 2   │   │  API 3   │ ← Nginx 로드 밸런싱
└─────┬────┘   └─────┬────┘   └─────┬────┘
      │              │              │
      └──────────────┼──────────────┘
                     │
                     ▼
              ┌──────────┐
              │  Redis   │ ← Bull Queue 중앙화
              └─────┬────┘
                    │
      ┌─────────────┼─────────────┐
      ▼             ▼             ▼
┌──────────┐ ┌──────────┐ ┌──────────┐
│ Worker 1 │ │ Worker 2 │ │ Worker 3 │ ← 발송 전담 워커
└──────────┘ └──────────┘ └──────────┘
```

### 8.3 대규모 확장 시 마이그레이션 경로

```
단계 1: SQLite (단일 서버 규모)
         ↓
단계 2: PostgreSQL 전환 (다중 서버 규모)
         ↓
단계 3: 서비스별 분리 (마이크로서비스)
         ↓
단계 4: 이벤트 스트리밍 플랫폼 도입 (Kafka)
```

### 8.4 데이터베이스 마이그레이션

SQLite → PostgreSQL 전환 시 필요 작업:

1. `better-sqlite3` → `pg` 드라이버 교체
2. SQLite 전용 문법 수정 (`AUTOINCREMENT` → `SERIAL`, `DATETIME` → `TIMESTAMP`)
3. `strftime()` 함수 → `TO_CHAR()` 등 대응
4. 트랜잭션 격리 수준 검토
5. 연결 풀 설정 (`pg.Pool`)

---

## 9. 장애 복구 설계

### 9.1 장애 시나리오 및 대응

| 장애 유형 | 대응 방식 |
|---------|----------|
| SMS 프로바이더 다운 | Failover Chain → 백업 프로바이더 |
| Redis 연결 끊김 | 큐 없이 동기 발송으로 폴백 |
| SQLite 락 경합 | WAL 모드 + 재시도 (3회) |
| API Rate Limit 초과 | Circuit Breaker로 잠시 차단 |
| 외부 API 느림 | Timeout 설정 (기본 30초) |
| 서버 재시작 | 큐 데이터 Redis에 영속화 |

### 9.2 Circuit Breaker 패턴 (v30)

```
                 ┌─────────┐
                 │ CLOSED  │ (정상 동작)
                 └────┬────┘
                      │ 5회 연속 실패
                      ▼
                 ┌─────────┐
                 │  OPEN   │ (요청 차단, 60초)
                 └────┬────┘
                      │ 60초 경과
                      ▼
                 ┌──────────┐
                 │HALF-OPEN │ (1건만 시도)
                 └────┬─────┘
                      │
         성공 ◄───────┼────────► 실패
           │                      │
           ▼                      ▼
       ┌─────────┐           ┌─────────┐
       │ CLOSED  │           │  OPEN   │
       └─────────┘           └─────────┘
```

### 9.3 재시도 전략 (Smart Retry v27)

```javascript
// 실패 원인 분류 → 전략 선택
const strategies = {
  'RATE_LIMITED': { backoff: 'exponential', maxRetries: 5 },
  'TEMPORARY_ERROR': { backoff: 'linear', maxRetries: 3 },
  'INVALID_RECIPIENT': { backoff: null, maxRetries: 0 },  // 즉시 포기
  'PROVIDER_DOWN': { backoff: 'exponential', switchProvider: true },
};
```

### 9.4 백업 및 복구

```bash
# 일일 자동 백업 (cron)
0 3 * * * cd /opt/notification-server && npm run admin db:backup

# 주간 원격 백업 (S3 등)
0 4 * * 0 aws s3 sync ./data/backups s3://your-bucket/notification-backups/
```

**복구 시간 목표(RTO)**: 15분
**복구 지점 목표(RPO)**: 24시간 (일일 백업 기준)

---

## 10. 주요 설계 결정 (ADR)

### ADR-001: SQLite를 메인 DB로 선택

**결정**: SQLite (better-sqlite3 + WAL 모드)

**상태**: ✅ 채택

**배경**: MVP 단계에서 설치 간편성, 운영 부담 최소화가 최우선

**대안**:
- PostgreSQL — 운영 복잡도 증가
- MongoDB — 관계형 쿼리 불편

**결과**: 중소규모까지 충분, 향후 PostgreSQL 마이그레이션 경로 확보

---

### ADR-002: 이벤트 버스 도입 (v13)

**결정**: 커스텀 인메모리 이벤트 버스

**상태**: ✅ 채택

**배경**: 모듈 간 직접 호출이 증가하며 순환 의존성 발생

**결과**: 88개 서비스가 느슨하게 결합, 확장 용이

---

### ADR-003: 관리자 대시보드를 단일 HTML로 구현

**결정**: 단일 HTML 파일 (dashboard.html, 418KB)

**상태**: ✅ 채택

**배경**: 별도 빌드 프로세스 없이 간편 배포 필요

**대안**:
- React SPA — 빌드 도구 의존, 복잡도 증가
- Vue 프로젝트 — 동일

**결과**: 수정 즉시 반영, 80개 페이지를 단일 파일로 관리

**트레이드오프**: 파일 크기 커짐, 초기 로드 약간 느림 (캐싱으로 해결)

---

### ADR-004: AI 기능에 Claude API 사용

**결정**: Anthropic Claude API (claude-sonnet-4)

**상태**: ✅ 채택 (v22~v27)

**배경**: 한국어 메시지 생성 품질, 감성 분석 정확도

**대안**:
- OpenAI GPT-4 — 비용 더 높음
- 로컬 LLM — 인프라 복잡도 증가

**결과**: AI 메시지 생성, 번역, 감성 분석 품질 우수

---

### ADR-005: 알림 센터 v1 유지 + v2 신규 추가

**결정**: v1을 유지하고 v2를 별도 테이블로 추가

**상태**: ✅ 채택 (v29)

**배경**: v1 사용자가 이미 있어 강제 마이그레이션 불가

**결과**: `/api/center` (v1), `/api/ncv2` (v2) 병행 운영

**트레이드오프**: DB 테이블 중복, 운영 복잡도 증가 (미래 통합 필요)

---

### ADR-006: DSL 언어 자체 구현 (v33)

**결정**: 정규식 기반 간단 파서 자체 구현

**상태**: ✅ 채택

**배경**: 복잡한 파서 제너레이터 (ANTLR 등) 도입은 과도

**결과**: `WHEN/AND/IF/THEN/DELAY/LIMIT` 10줄 내외로 규칙 작성

**트레이드오프**: 고급 문법 확장 시 재설계 필요

---

## 설계 리뷰 체크리스트

새 기능을 추가할 때 다음을 검토하세요.

- [ ] 멀티테넌트 격리 (tenant_id 포함)
- [ ] 이벤트 발행 (`eventBus.emit`)
- [ ] 인덱스 적절성 (EXPLAIN QUERY PLAN)
- [ ] 감사 로그 필요성
- [ ] 과금 미터링 연동 (`recordUsage`)
- [ ] API 문서화 (Swagger/OpenAPI)
- [ ] 테스트 작성 (단위 + 통합)
- [ ] 대시보드 페이지 추가
- [ ] CLI 명령어 필요성
- [ ] GDPR 관련 데이터 여부

---

## 관련 문서

- 📦 [설치 문서](./04-INSTALLATION.md)
- 📋 [기획 문서](./02-PLANNING.md) — 로드맵 및 버전 이력
- 🚀 [인프라 문서](./03-INFRASTRUCTURE.md) — 운영 아키텍처
- 📖 [사용 문서](./05-USAGE.md) — API 활용 예제

---

*Soli Deo Gloria* 🙏
