# 📨 Notification API Server v33

> Node.js + Express 기반 엔터프라이즈급 통합 알림 발송 플랫폼
> v1부터 v33까지 33번의 점진적 개발로 완성된 오픈소스 알림 서버

## 🚀 빠른 시작

```bash
npm install && cp .env.example .env
npm run dev              # 개발 서버
npm start                # 프로덕션
docker compose up -d     # Docker 전체 스택
npm test                 # 테스트
npm run admin status     # CLI 운영 도구
```

## 🌐 주요 접근 URL

| 서비스 | URL |
|--------|-----|
| 🎛 관리자 대시보드 | http://localhost:3000/admin |
| 📚 Swagger API 문서 | http://localhost:3000/api/docs |
| 🔮 GraphQL Playground | http://localhost:3000/api/graphql/playground |
| 📖 OpenAPI 3.0 스펙 | http://localhost:3000/api/openapi/ |
| 📊 실시간 모니터 | http://localhost:3000/monitor |
| 🩺 헬스체크 | http://localhost:3000/healthz/full |

## 📊 v33 최종 프로젝트 규모

| 항목 | 수량 |
|------|------|
| JS 소스 파일 | **168개** |
| 전체 JS 코드 | **29,526라인** |
| API 라우트 그룹 | **70+개** |
| DB 테이블 | **144개** |
| 대시보드 페이지 | **80개** |
| 대시보드 크기 | **418KB** |
| 테스트 파일 | **12개** (200+ 케이스) |
| SDK 세대 | v1 · v2 · v3 |
| CLI 명령어 | **13개** |

## 📚 문서

**📁 [`docs/`](./docs/) 폴더에 모든 공식 문서가 정리되어 있습니다.**

| 문서 | 설명 |
|------|------|
| [📋 docs/README.md](./docs/README.md) | 문서 센터 인덱스 |
| [🏗 01-DESIGN.md](./docs/01-DESIGN.md) | 설계 문서 (아키텍처, 5-Layer, ADR) |
| [📋 02-PLANNING.md](./docs/02-PLANNING.md) | 기획 문서 (비전, v1~v33 이력, 로드맵) |
| [🚀 03-INFRASTRUCTURE.md](./docs/03-INFRASTRUCTURE.md) | 인프라 문서 (Docker, Nginx, 모니터링) |
| [📦 04-INSTALLATION.md](./docs/04-INSTALLATION.md) | 설치 문서 (환경 설정, 외부 연동) |
| [📖 05-USAGE.md](./docs/05-USAGE.md) | 사용 문서 (API·SDK·CLI 예제) |
| [📑 06-API-REFERENCE.md](./docs/06-API-REFERENCE.md) | API 상세 스펙 |

**🎨 시각 자료:** [`PROJECT_OVERVIEW.html`](./PROJECT_OVERVIEW.html) — 프로젝트 전체 구성 인터랙티브 문서

## 📖 v1~v33 기능 히스토리

| 버전 | 주요 기능 |
|------|----------|
| v1~v11 | SMS/이메일/카카오 기본, 템플릿, 예약, 수신거부, Webhook, 큐, i18n, 브로드캐스트, A/B, CI/CD |
| v12~v15 | 구독/할당량, 이벤트 버스, 통합 분석, 장애조치, 개인화, 플로우, 감사 로그, 헬스체크 |
| v16~v20 | 딜리버리 리포트, 빌링, E2E 테스트, 알림 센터, 멀티 프로바이더, FTS5, 옴니채널, 규칙 엔진, 세그먼트, SSE, 템플릿 버전 |
| v21~v25 | GraphQL, GDPR, SLA, 발송 시각 최적화, 감성 분석, 수신함, 스레드, 플러그인, 파이프라인, CLI, 커스텀 메트릭, 워크스페이스 |
| v26~v30 | 협업 알림, 마켓플레이스, 웹훅 디버거, AI 메시지 생성, 예측, 스마트 재발송, 스트리밍, 고급 Export, 시스템 모니터, 연락처 임포트, 폼 빌더, 알림센터 v2, API 게이트웨이, Rate Limit v2 |
| v31~v33 | 캠페인 빌더, 여정 맵, 베이지안 A/B 분석, 콘텐츠 캘린더, 시뮬레이터, 위젯 엔진, 과금 v2, 알림 규칙 DSL, OpenAPI 3.0 자동 생성 |

## 🏗 핵심 기술 스택

**런타임 & 프레임워크**
- Node.js 18+ / Express 4
- better-sqlite3 (WAL 모드, FTS5)
- Bull + ioredis (메시지 큐)

**프로바이더**
- NAVER Cloud SENS (SMS, HMAC-SHA256)
- Nodemailer + SendGrid + AWS SES (이메일)
- 알리고 (카카오 알림톡/친구톡)
- Anthropic Claude API (AI)

**인프라**
- Docker + docker-compose + Nginx
- Prometheus + Grafana 모니터링
- GitHub Actions CI/CD
- Socket.io + SSE (실시간)
- Jest + Supertest (테스트)

## 📁 파일 구조

```
notification-server/
├── 📋 PROJECT_OVERVIEW.html   # 프로젝트 시각 문서 (84KB)
├── 📚 docs/                   # 공식 문서 (7개 MD)
├── 📦 package.json
├── 🐳 Dockerfile
├── 🐳 docker-compose.yml
├── ⚙️ .env.example
├── 📜 README.md              # 이 파일
├── src/                       # 소스 코드 (168개 JS, 89개 모듈)
│   ├── index.js              # 메인 서버
│   ├── admin/dashboard.html  # 관리자 SPA (418KB, 80 페이지)
│   ├── routes/               # 71개 라우트 파일
│   ├── services/             # SMS·이메일 발송
│   ├── db/                   # database.js, repository.js
│   └── [89개 도메인 모듈]      # auth, templates, flow, ...
├── sdk/                       # 클라이언트 SDK (v1·v2·v3)
├── cli/notif-admin.js         # 운영 CLI (13개 명령어)
├── tests/                     # 12개 테스트 파일 (200+ 케이스)
├── plugins/                   # 플러그인 디렉토리
├── grafana/                   # Grafana 대시보드
├── nginx/nginx.conf           # Nginx 설정
└── .github/workflows/         # GitHub Actions
```

## 🛡 라이선스

**MIT License** — 상업 이용 가능

---

**✝️ Soli Deo Gloria** — 오직 하나님께 영광
