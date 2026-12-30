# 📨 Notification API Server

[![CI/CD](https://github.com/changgi/notification-server/actions/workflows/ci-cd.yml/badge.svg)](https://github.com/changgi/notification-server/actions/workflows/ci-cd.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Node.js](https://img.shields.io/badge/node-%3E%3D18-brightgreen)
![Version](https://img.shields.io/badge/version-33.0.0-informational)

SMS·이메일·카카오 알림톡을 하나의 API로 발송하고, 템플릿·연락처·캠페인·분석까지 관리하는
자체 호스팅용 알림 서버입니다. Node.js + Express + SQLite 로 만들었고, v1 부터 v33 까지
기능을 하나씩 쌓아 올렸습니다.

> **현재 상태를 먼저 알려 드립니다.** 자동 검증(구문·린트·SQL·문서·테스트 685개·스모크)은 모두 통과합니다.
> 다만 외부 발송사(NAVER SENS·SMTP·알리고)로 **실제 계정을 써서 보내 본 적은 없고**, 성능은 개발용 기계에서 간이 측정만 했으며(`npm run bench`),
> 테넌트 분리는 자동 전수 검사까지만 했고 외부 감사는 받지 않았습니다. 운영에 쓰기 전에 [알려진 문제](docs/KNOWN-ISSUES.md)와
> [보안 정책](SECURITY.md)을 꼭 읽어 주세요.

## 🚀 빠른 시작

```bash
git clone https://github.com/changgi/notification-server.git
cd notification-server
npm ci
cp .env.example .env        # MASTER_API_KEY 를 반드시 바꾸세요
npm run dev
```

Docker 를 쓴다면:

```bash
cp .env.example .env
docker compose up -d
```

Redis 가 없어도 동작합니다(큐 없이 직접 발송). Node.js 20 이상이 필요합니다.

## 🌐 접속 주소

| 화면 | 주소 | 인증 |
|------|------|------|
| 관리자 대시보드 | http://localhost:3000/admin | 화면은 공개, API 호출에 키 필요 |
| Swagger 문서 | http://localhost:3000/api/docs | 공개 |
| OpenAPI 3.0 스펙 | http://localhost:3000/api/openapi/spec.json | 공개 |
| GraphQL 플레이그라운드 | http://localhost:3000/api/graphql/playground | 화면은 공개, 쿼리에 admin 키 |
| 실시간 모니터 | http://localhost:3000/monitor | 공개 |
| 헬스체크 | http://localhost:3000/healthz/full | 공개 |

API 호출 예:

```bash
curl -H "Authorization: Bearer $MASTER_API_KEY" http://localhost:3000/api/templates
```

## ✅ 검증 명령

| 명령 | 내용 | 현재 결과 |
|------|------|-----------|
| `npm run verify` | 아래 여섯 가지를 차례로 실행 (CI 필수 검사와 같음) | 통과 |
| `npm run check` | 모든 JS 구문 검사 | 227 / 227 |
| `npm run lint` | 정의되지 않은 식별자 등 | 오류 0 |
| `npm run check:sql` | 모든 SQL 을 실제 스키마에 대해 준비 | 934 통과 · 실패 0 |
| `npm run check:docs` | 문서·SDK·CLI·관리 화면의 경로, 환경 변수 이름을 코드와 대조 | 불일치 0 |
| `npm test` | 전체 테스트 (줄 커버리지 81.77%) | 685 / 685 |
| `npm run smoke` | 서버를 띄워 전체 API 그룹 응답·인증 확인 | 73 / 73 |

무엇이 검증되지 않았는지는 [docs/KNOWN-ISSUES.md](docs/KNOWN-ISSUES.md) 에 적어 두었습니다.

## 📊 규모 (실측, 2026-12-30)

| 항목 | 수량 |
|------|------|
| JS 소스 파일 (src·sdk·cli) | 190개 · 31,867줄 |
| API 엔드포인트 (라우트 핸들러) | 561개 |
| 연결된 경로 그룹 | 79개 |
| DB 테이블 | 137개 (FTS5 가상 테이블 2개 별도) |
| 관리자 대시보드 | 단일 HTML, 80개 화면 |
| 테스트 | 30개 파일 · 685 케이스 |
| SDK | v1 · v2 · v3 (Node.js) |

> 수치 기준 (2026-12-30, `main` `ab03cde` 실측): JS 파일 190개는 `src`·`sdk`·`cli` 의 `*.js` 를 `wc -l` 한 합(31,867줄). API 엔드포인트 561개는 서버 기동 시 Express 라우트 스택에 등록되는 라우트 핸들러 수(`npm run check:docs` 출력의 "서버 라우트 561개 기준"). DB 테이블 137개는 `CREATE TABLE IF NOT EXISTS` 정의 이름 수(내부 `_tenant_migration` 포함)이고, FTS5 가상 테이블 2개(`search_messages`·`search_templates`)와 SQLite 가 함께 만드는 그림자 테이블 10개·`sqlite_sequence` 를 더하면 기동 직후 `sqlite_master` 의 테이블은 150개다.

## 🧩 주요 기능

| 영역 | 내용 |
|------|------|
| 발송 | SMS(NAVER Cloud SENS), 이메일(SMTP·SendGrid·AWS SES), 카카오 알림톡(알리고), 옴니채널, 예약, 대량 발송 |
| 콘텐츠 | 템플릿과 버전 관리, 마켓플레이스, 폼 빌더, 콘텐츠 캘린더 |
| 대상 | 연락처·그룹, 세그먼트, 구독/수신거부, 블록리스트, CSV 임포트 |
| 자동화 | 발송 플로우, 캠페인 빌더, 발송 규칙, 규칙 DSL, 장애조치 체인 |
| 분석 | 발송 통계, 딜리버리 리포트, 오픈·클릭 추적, 여정 맵, A/B 분석, FTS5 전문 검색 |
| AI | 메시지 생성(Claude API), 감성 분석, 발송 시각 추천, 참여 예측 |
| 운영 | 멀티테넌트·워크스페이스, API Key·스코프, 할당량, 과금, 감사 로그, GDPR, SLA |
| 인프라 | Bull 큐(Redis), SSE·WebSocket, Prometheus 메트릭, API 게이트웨이, Rate Limit |

## 📚 문서

| 문서 | 내용 |
|------|------|
| [docs/README.md](docs/README.md) | 문서 안내 |
| [01-DESIGN.md](docs/01-DESIGN.md) | 아키텍처, 데이터 모델, 설계 결정(ADR) |
| [02-PLANNING.md](docs/02-PLANNING.md) | 기획 의도, 버전별 이력, 로드맵 |
| [03-INFRASTRUCTURE.md](docs/03-INFRASTRUCTURE.md) | Docker, Nginx, 모니터링, 백업 |
| [04-INSTALLATION.md](docs/04-INSTALLATION.md) | 설치, 환경 변수, 외부 서비스 연동 |
| [05-USAGE.md](docs/05-USAGE.md) | API·SDK·CLI 사용법 |
| [06-API-REFERENCE.md](docs/06-API-REFERENCE.md) | 엔드포인트 설명 |
| [07-DEVELOPMENT-LOG.md](docs/07-DEVELOPMENT-LOG.md) | 제작 과정 기록 (대화로 만들고 검증해 온 경과) |
| [KNOWN-ISSUES.md](docs/KNOWN-ISSUES.md) | **알려진 문제, 문서와 코드의 불일치** |
| [PROJECT_OVERVIEW.html](PROJECT_OVERVIEW.html) | 전체 구성을 한 화면에 정리한 HTML (내려받아 브라우저로 열기) |

문서의 요청·응답 예시 중 일부는 실제 구현과 다릅니다. 정확한 계약은 서버가 생성하는
`/api/openapi/spec.json` 을 기준으로 삼아 주세요.

## 📁 구조

```
notification-server/
├── src/
│   ├── index.js              # 서버 진입점 (라우터 연결)
│   ├── routes/               # 라우터 71개
│   ├── db/                   # database.js, dbPath.js, repository.js
│   ├── auth/                 # API Key 인증
│   ├── admin/dashboard.html  # 관리자 대시보드
│   └── <도메인>/              # 서비스 모듈 (sms, templates, campaignbuilder, …)
├── sdk/                      # Node.js 클라이언트 SDK v1·v2·v3
├── cli/notif-admin.js        # 운영 CLI (npm run admin <명령>)
├── scripts/                  # check-syntax.js, smoke.js
├── tests/                    # Jest 테스트
├── docs/                     # 문서
├── nginx/ · grafana/         # 리버스 프록시·대시보드 설정
├── Dockerfile · docker-compose.yml · docker-compose.monitoring.yml
└── .github/                  # CI, 이슈·PR 템플릿, Dependabot
```

## 🤝 기여

[CONTRIBUTING.md](CONTRIBUTING.md) 를 읽어 주세요. 지금 가장 도움이 되는 일은
[알려진 문제](docs/KNOWN-ISSUES.md)의 "미확인" 항목을 하나씩 확인해 테스트로 고정하는 것입니다. 보안 문제는 [SECURITY.md](SECURITY.md) 의 절차로 알려 주세요.

## 📝 변경 이력

[CHANGELOG.md](CHANGELOG.md)

## 🛡 라이선스

[MIT](LICENSE) © 2026 Song Chang-gi

---

*Soli Deo Gloria*
