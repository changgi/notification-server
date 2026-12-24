# Changelog

본 프로젝트의 주요 변경사항을 기록합니다. v1~v33 은 개발 당시 버전별 기능 요약이며, 버전별 날짜는 기록이 남아 있지 않아 적지 않았습니다.

형식은 [Keep a Changelog](https://keepachangelog.com/ko/1.1.0/)를 따르며,
버전 관리는 [Semantic Versioning](https://semver.org/lang/ko/)을 따릅니다.

---

## [Unreleased]

GitHub 공개 준비. 서버를 실제로 띄워 점검하면서 찾은 결함을 고쳤다.

### Fixed
- v21~v33 라우터 35개가 `src/index.js` 에 연결되지 않아 404 를 반환하던 문제
  (`/healthz`, `/api/graphql`, `/api/gdpr`, `/api/campaigns`, `/api/billing-v2`, `/api/dsl`, `/api/openapi` 등)
- `send_logs`·`templates` 에 없는 컬럼(`channel`, `body`)을 조회하던 6개 모듈의 쿼리
- FTS5 검색 테이블이 예약 컬럼명 `rowid` 때문에 생성되지 않던 문제, 재색인 쿼리
- Redis 없이 SIGTERM 을 받으면 예외로 종료되던 문제
- `DB_PATH` 환경 변수가 무시되던 문제 — `src/db/dbPath.js` 로 경로 단일화
- 통합 테스트 2개의 인증 준비 코드 (전체 테스트 통과 135 → 214 / 298)
- `actions/labeler@v5` 와 맞지 않던 `labeler.yml` 형식
- `/health` 가 버전을 `10.0.0` 으로 보고하던 문제

### Security
- GraphQL 쿼리 엔드포인트에 admin 키 인증 추가 (이전에는 라우터에 인증이 없었음)

### Changed
- 초기화 오류를 삼키던 빈 `catch` 59곳이 경고 로그를 남긴다
- CI: 구문 검사·스모크 테스트·안정 테스트를 필수로, 전체 테스트는 비차단으로 분리
- 배포 잡은 저장소 변수 `DEPLOY_ENABLED=true` 일 때만 실행, 서버 주소는 변수로 분리
- Docker 이미지에 `cli/`, `scripts/` 포함

### Added
- `package-lock.json` (없어서 `npm ci`, Docker 빌드, CI 가 실패했음)
- `npm run check`, `npm run smoke`, `npm run test:stable`
- LICENSE, CONTRIBUTING, CODE_OF_CONDUCT, SECURITY, 이슈·PR 템플릿, Dependabot 설정
- `docs/KNOWN-ISSUES.md`

### Docs
- 측정한 적 없는 성능·커버리지·가용성 수치를 "목표" 또는 "미측정"으로 정정
- 규모 수치를 실측값으로 정정 (테이블 144 → 136 등)

---

## [v33.0.0]

### Added
- **과금 대시보드 v2** (`billingv2/`) — 4가지 요금제, 종량제, 부가세 포함 인보이스 자동 생성, 크레딧
- **알림 규칙 DSL** (`ruledsl/`) — WHEN/IF/THEN/DELAY/LIMIT 문법, 11가지 연산자, 6가지 액션
- **OpenAPI 3.0 자동 생성기** (`openapiGen/`) — 서버 라우트에서 OAS 3.0 스펙 자동 빌드, 내장 Swagger UI
- `/api/billing-v2`, `/api/dsl`, `/api/openapi` 라우트 그룹 추가
- 대시보드 페이지 3개 추가 (총 80개)

---

## [v32.0.0]

### Added
- **콘텐츠 캘린더** (`contentcalendar/`) — 발송 계획 캘린더 뷰, 충돌 검사, 반복 규칙
- **발송 시뮬레이터** (`simulator/`) — 실제 발송 없이 흐름 검증
- **대시보드 위젯 엔진** (`widgetengine/`) — 커스텀 위젯·레이아웃 저장
- 베이지안 A/B 분석 활용 사례 확대

---

## [v31.0.0]

### Added
- **캠페인 빌더** (`campaignbuilder/`) — 10가지 노드 타입 (send/wait/condition/ab/webhook)
- **여정 맵** (`journey/`) — 수신자별 채널 접점 타임라인, 6가지 마일스톤
- **A/B 분석 고도화** (`abanalytics/`) — 빈도주의 + 베이지안 이중 분석

---

## [v30.0.0]

### Added
- **API 게이트웨이** (`apigateway/`) — prefix 매칭 라우팅, 서킷 브레이커
- **Rate Limit v2** (`ratelimitv2/`) — 3가지 알고리즘 (슬라이딩/토큰 버킷/고정)

---

## [v29.0.0]

### Added
- **연락처 임포트 파이프라인** (`contactimport/`) — CSV/JSON, 10만+ 행 처리
- **동적 폼 빌더** (`formbuilder/`) — 커스텀 수집 폼
- **알림 센터 v2** (`notifcenterv2/`) — 이모지 반응, 우선순위 큐

---

## [v28.0.0]

### Added
- **이벤트 스트리밍** (`streaming/`) — 토픽 기반 Pub/Sub, DLQ, 재생
- **고급 데이터 내보내기** (`advexport/`) — 예약 내보내기, 압축
- **시스템 모니터링** (`sysmonitor/`) — CPU/메모리/디스크 메트릭 수집

---

## [v27.0.0]

### Added
- **AI 메시지 자동 생성** (`aicomposer/`) — Claude API 연동, 다국어·톤·목적별
- **참여 예측** (`prediction/`) — 수신자 세그먼트 자동 분류
- **스마트 재발송** (`smartretry/`) — 실패 원인 분류 + 4가지 재시도 전략

---

## [v26.0.0]

### Added
- **협업 알림 AlertOps** (`collab/`) — 심각도, ACK, 에스컬레이션, @멘션
- **템플릿 마켓플레이스** (`marketplace/`) — 공유·평점·설치
- **웹훅 디버거** (`webhookdebugger/`) — 수신 로그, 재생

---

## [v25.0.0]

### Added
- **커스텀 메트릭** (`custommetrics/`) — 테넌트별 KPI 정의
- **멀티 워크스페이스** (`workspace/`) — 테넌트 내 분리 공간
- 통합 테스트 60+ 케이스 추가

---

## [v24.0.0]

### Added
- **플러그인 시스템** (`plugin/`) — 커스텀 확장, 핫리로드
- **수신 웹훅 파이프라인** (`inboundpipeline/`) — 외부 이벤트 수신
- **Admin CLI** (`cli/notif-admin.js`) — 13개 명령어

---

## [v23.0.0]

### Added
- **통합 수신함** (`inbox/`) — 멀티채널 통합 뷰
- **메시지 스레드** (`thread/`) — 대화 그룹화
- **배지 WebSocket 푸시** — 실시간 미읽음 카운트

---

## [v22.0.0]

### Added (AI 1차 도입)
- **발송 시각 최적화** (`sendtime/`) — 수신자별 최적 시각 추천
- **감성 분석** (`sentiment/`) — 발송 전 톤·스팸 점수 검사
- **언어 감지** — 자동 다국어 분기

---

## [v21.0.0]

### Added
- **GraphQL API** (`graphql/`) — Playground 포함
- **GDPR 컴플라이언스** (`gdpr/`) — 데이터 내보내기·삭제·동의 관리
- **SLA 모니터링** (`sla/`) — 가동률·응답 시간 추적

---

## [v20.0.0]

### Added
- **템플릿 버전 관리** (`templateversion/`) — 승인 워크플로우·롤백
- **고급 예약 발송** (`advschedule/`) — 반복·예외·조건

---

## [v19.0.0]

### Added
- **다이제스트** (`digest/`) — 알림 요약 발송
- **사용자 세그먼트** (`segment/`) — 조건 기반 분류
- **SSE 실시간** (`sse/`) — Server-Sent Events

---

## [v18.0.0]

### Added
- **옴니채널 발송** (`omnichannel/`) — 자동 채널 선택·장애조치
- **발송 규칙 엔진** (`sendrules/`) — 이벤트 트리거
- **홈 대시보드** — 종합 KPI 뷰

---

## [v17.0.0]

### Added
- **인앱 알림 센터** (`notificationcenter/`)
- **멀티 프로바이더 라우터** (`providerrouter/`)
- **FTS5 전문 검색** (`search/`) — 한국어 토크나이징

---

## [v16.0.0]

### Added
- **딜리버리 리포트** (`delivery/`) — 오픈/클릭/반송 추적
- **빌링 기본** (`billing/`) — 월별 인보이스
- **E2E 테스트** — Supertest + Jest

---

## [v15.0.0]

### Added
- **감사 로그** (`audit/`)
- **헬스체크** (`health/`) — liveness/readiness/full
- **Rate Limiting**
- **SDK v3** — Rate Limit, SSE, 큐 발송

---

## [v14.0.0]

### Added
- **장애조치 체인** (`failover/`)
- **개인화 엔진** (`personalization/`)
- **발송 플로우** (`flow/`) — 단순 자동화

---

## [v13.0.0]

### Added
- **이벤트 버스** (`eventbus/`) — 모듈 결합도 감소
- **통합 분석** (`analytics/`)
- **Socket.io WebSocket** (`realtime/`)

---

## [v12.0.0]

### Added
- **구독 관리** (`subscription/`)
- **할당량** (`quota/`)
- **이메일 디자이너** — 드래그 앤 드롭
- **Prometheus 메트릭**

---

## [v11.0.0]

### Added
- **CI/CD** — GitHub Actions
- **Docker + docker-compose + Nginx**
- **Jest 테스트 프레임워크**
- **SDK v2** — 재시도, 배치

---

## [v10.0.0]

### Added
- **브로드캐스트** (`broadcast/`)
- **A/B 테스트** (`ab/`)
- **SDK v1** — 클라이언트 라이브러리

---

## [v6.0.0] ~ [v9.0.0]

### Added
- **API Key 역할** (admin, sms, email, readonly, public)
- **Bull + Redis 큐**
- **i18n 다국어** (ko, en, ja, zh)
- **Joi 검증**
- **Swagger API 문서**

---

## [v3.0.0] ~ [v5.0.0]

### Added
- **템플릿 엔진** — {{변수}} 치환
- **수신거부 / 블록리스트**
- **Webhook 발송** — HMAC-SHA256 서명

---

## [v2.0.0]

### Added
- **카카오 알림톡** (알리고 연동)
- **예약 발송** — node-cron
- **스케줄링 큐**

---

## [v1.0.0]

### Added
- **SMS 발송** — NAVER Cloud SENS (HMAC-SHA256)
- **이메일 발송** — Nodemailer (SMTP/SendGrid/SES)
- **SQLite DB** — WAL 모드
- **Winston 로깅**
- **API Key 기본 인증**
- **Express 서버 기본 구조**

---

