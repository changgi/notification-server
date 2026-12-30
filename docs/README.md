# 📚 Notification API Server v33 — 문서 센터

> 프로젝트의 모든 공식 문서 인덱스

---

## 📖 문서 구성

이 프로젝트는 6개의 공식 문서로 구성되어 있으며, 각 문서는 역할별로 필요한 내용을 담고 있습니다.

### 🎯 역할별 추천 읽기 순서

#### 처음 설치하는 사용자
1. 📦 **[04-INSTALLATION.md](./04-INSTALLATION.md)** — 설치부터 시작
2. 📖 **[05-USAGE.md](./05-USAGE.md)** — API 사용법 숙지
3. 🚀 **[03-INFRASTRUCTURE.md](./03-INFRASTRUCTURE.md)** — 프로덕션 배포

#### 개발자 (기능 확장)
1. 🏗 **[01-DESIGN.md](./01-DESIGN.md)** — 아키텍처 이해
2. 📋 **[02-PLANNING.md](./02-PLANNING.md)** — 버전 히스토리
3. 📑 **[06-API-REFERENCE.md](./06-API-REFERENCE.md)** — API 스펙

#### 기획자 / 매니저
1. 📋 **[02-PLANNING.md](./02-PLANNING.md)** — 비전 및 로드맵
2. 📖 **[05-USAGE.md](./05-USAGE.md)** — 주요 활용 시나리오
3. 🏗 **[01-DESIGN.md](./01-DESIGN.md)** — 기술 선택 배경

#### 인프라 엔지니어
1. 🚀 **[03-INFRASTRUCTURE.md](./03-INFRASTRUCTURE.md)** — 운영 가이드
2. 📦 **[04-INSTALLATION.md](./04-INSTALLATION.md)** — 배포 절차
3. 🏗 **[01-DESIGN.md](./01-DESIGN.md)** — 확장성 고려

---

## 📂 전체 문서 목록

### 🏗 [01-DESIGN.md](./01-DESIGN.md) — 설계 문서

시스템 아키텍처와 설계 원칙을 다룹니다.

**주요 내용:**
- Modular Monolith 설계 철학
- 전체 시스템 아키텍처 다이어그램
- 5-Layer 아키텍처 (Interface → Services → Event Bus → Repository → DB)
- 137개 DB 테이블의 그룹별 구조
- 이벤트 버스 흐름
- 멀티테넌트 격리 전략
- 보안 설계 (RBAC, API Key, HMAC)
- 확장성 전략 (SQLite → PostgreSQL)
- 10가지 주요 설계 결정 (ADR)

---

### 📋 [02-PLANNING.md](./02-PLANNING.md) — 기획 문서

프로젝트 비전, 버전별 기획 의도, 향후 로드맵.

**주요 내용:**
- "국내 중소기업과 공공기관을 위한 오픈소스 통합 알림 플랫폼" 비전
- 타겟 사용자 페르소나 4가지
- 경쟁 제품 분석 (SendGrid, Twilio, Braze, Mautic)
- v1~v33 버전별 기획 의도 (4개 Phase)
- 5개 주요 마일스톤
- 성공 지표 (KPI)
- v34~v50+ 향후 로드맵
- 기능 우선순위 매트릭스
- 리스크 및 완화 방안

---

### 🚀 [03-INFRASTRUCTURE.md](./03-INFRASTRUCTURE.md) — 인프라 문서

프로덕션 배포, 모니터링, 운영 가이드.

**주요 내용:**
- 인프라 토폴로지 (최소/권장/엔터프라이즈 사양)
- Docker 컨테이너 구성 (app + Redis + Nginx)
- Dockerfile 멀티스테이지 빌드
- Nginx 리버스 프록시 상세 설정
- Redis + Bull 큐 아키텍처
- Prometheus + Grafana 모니터링
- GitHub Actions CI/CD 파이프라인
- Winston 로그 관리
- 백업 및 재난 복구
- 보안 구성 체크리스트
- 수평 확장 (멀티 인스턴스, K8s HPA)

---

### 📦 [04-INSTALLATION.md](./04-INSTALLATION.md) — 설치 문서

초기 설치 및 설정 단계별 가이드.

**주요 내용:**
- 사전 요구 사항 (Node.js 20+, Redis, Docker)
- 3가지 설치 방법 (로컬 / Docker / K8s)
- 환경 변수 전체 레퍼런스 (`.env` 모든 항목)
- 외부 서비스 연동 방법:
  - NAVER Cloud SENS (SMS)
  - SendGrid / AWS SES (이메일)
  - 알리고 (카카오 알림톡)
  - Anthropic Claude API (AI)
- 데이터베이스 초기화 및 시드
- 프로덕션 배포 (SSL, PM2, 방화벽)
- Grafana 대시보드 설치
- 자주 발생하는 문제 해결

---

### 📖 [05-USAGE.md](./05-USAGE.md) — 사용 문서

API, SDK, CLI 사용 방법 및 실전 시나리오.

**주요 내용:**
- 인증 및 API Key 발급
- 주요 발송 API (SMS / 이메일 / 카카오 / 옴니채널 / 브로드캐스트)
- 템플릿 시스템
- 연락처 및 CSV 대량 임포트
- 세그먼트 생성 (조건 기반)
- 캠페인 빌더 (10가지 노드 타입)
- DSL 규칙 작성법
- 분석 API (통계, 딜리버리, 여정, 검색)
- AI 기능 (메시지 생성, 감성 분석, 시각 최적화)
- Node.js SDK v1/v2/v3 비교 및 사용법
- CLI 13개 명령어 전체 레퍼런스
- 관리자 대시보드 가이드
- 6가지 실전 시나리오 (회원가입, 대량발송, 주문알림, A/B 등)

---

### 📑 [06-API-REFERENCE.md](./06-API-REFERENCE.md) — API 레퍼런스

주요 엔드포인트의 상세 스펙.

**주요 내용:**
- 공통 요청/응답 형식
- 70+ API 엔드포인트 상세 스펙
- 필드별 타입, 필수/선택, 설명
- 예시 요청/응답
- HTTP 상태 코드 및 에러 코드
- 자동 생성 문서 링크 (Swagger / OpenAPI)

**자동 생성 문서:**
- 🔍 Swagger UI: http://localhost:3000/api/docs
- 📖 OpenAPI 3.0: http://localhost:3000/api/openapi/
- 📄 JSON: http://localhost:3000/api/openapi/spec.json
- 📄 YAML: http://localhost:3000/api/openapi/spec.yaml

---

### 📓 [07-DEVELOPMENT-LOG.md](./07-DEVELOPMENT-LOG.md) — 제작 과정 기록

사람과 AI 가 대화로 이 서버를 만들고 검증해 온 경과. 회차별 결함, 결함의 유형, 틀렸던 검사와 정정, 남은 한계.

### ⚠️ [KNOWN-ISSUES.md](./KNOWN-ISSUES.md) — 알려진 문제

실제로 실행해 확인한 검증 현황, **검증하지 못한 것**, 테넌트 분리의 범위, 이전 버전과 달라진 동작, 보안상 주의점.
다른 문서를 읽기 전에 먼저 확인하세요.

---

## 🎨 시각 자료

프로젝트에 포함된 시각 문서:

- **`../PROJECT_OVERVIEW.html`** — 프로젝트 전체 구성 시각화 (84KB HTML)
  - 핵심 지표 대시보드
  - 서비스 모듈 카드 그리드
  - API 라우트 분류
  - DB 테이블 14개 그룹
  - v1~v33 타임라인

---

## 🔖 외부 참고 자료

### API 참조
- Express.js: https://expressjs.com
- Bull Queue: https://docs.bullmq.io
- Prometheus: https://prometheus.io/docs
- Swagger/OpenAPI: https://swagger.io/specification

### 프로바이더 문서
- NAVER Cloud SENS: https://api.ncloud-docs.com/docs/ai-application-service-sens
- SendGrid API: https://docs.sendgrid.com
- AWS SES: https://docs.aws.amazon.com/ses
- 알리고 API: https://smartsms.aligo.in/admin/api/spec.html
- Anthropic Claude API: https://docs.anthropic.com

### 오픈소스 라이센스
- 이 프로젝트: **MIT License**
- 의존성 라이센스 목록: `package.json` 및 `npm ls --prod` 참고

---

## 📝 문서 기여

문서 개선 제안은 다음과 같이 기여할 수 있습니다:

1. Issue 등록 (오타, 누락, 개선점)
2. Pull Request (직접 수정)
3. 새 챕터 제안 (설계 문서 체크리스트 작성)

### 문서 작성 규칙

- **언어**: 한국어 우선, 기술 용어는 원어 병기
- **코드 블록**: 실행 가능한 예제 위주
- **표**: 복잡한 정보 정리 시 활용
- **링크**: 다른 문서 참조 시 상대 경로 사용 (`./01-DESIGN.md`)
- **스크린샷**: 필요 시 `docs/images/` 디렉토리에 저장

---

## 🆘 도움이 필요하신가요?

1. **🔍 먼저 검색**: GitHub Issues의 닫힌 이슈들 확인
2. **📖 문서 확인**: 이 문서 센터에서 관련 내용 검색
3. **🐛 버그 신고**: GitHub Issues에 재현 가능한 버그 등록
4. **❓ 질문**: GitHub Discussions 이용
5. **📧 비즈니스 문의**: support@your-domain.com

---

## 📊 문서 상태

| 문서 | 버전 | 최종 업데이트 | 상태 |
|------|------|-------------|------|
| 01-DESIGN.md | v33 | 2026-04-18 | ✅ 최신 |
| 02-PLANNING.md | v33 | 2026-04-18 | ✅ 최신 |
| 03-INFRASTRUCTURE.md | v33 | 2026-04-18 | ✅ 최신 |
| 04-INSTALLATION.md | v33 | 2026-04-18 | ✅ 최신 |
| 05-USAGE.md | v33 | 2026-04-18 | ✅ 최신 |
| 06-API-REFERENCE.md | v33 | 2026-04-18 | ✅ 최신 |

---

## 🏆 프로젝트 현황

| 지표 | 수치 |
|------|------|
| JS 소스 파일 | 190개 |
| 코드 라인 수 | 31,867줄 |
| API 라우트 그룹 | 70+ |
| DB 테이블 | 137개 |
| 대시보드 페이지 | 80개 |
| 테스트 파일 | 30개 (685 케이스, 모두 통과) |
| 지원 채널 | 5개 (SMS, Email, Kakao, InApp, Push) |
| 개발 버전 | v1 ~ v33 (33 버전) |

> 실측 2026-12-30: JS 소스 파일 190개·31,867줄은 `src`·`sdk`·`cli` 의 `*.js` 기준, 라우트 핸들러는 561개. DB 테이블 137개는 `CREATE TABLE IF NOT EXISTS` 정의 이름 수이며 FTS5 가상 테이블 2개·그림자 테이블 10개·`sqlite_sequence` 는 별도다.

---

**✝️ Soli Deo Gloria** — 오직 하나님께 영광
