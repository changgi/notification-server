# ⚠️ 알려진 문제 (Known Issues)

> 이 문서는 "지금 실제로 되는 것과 안 되는 것"을 숨기지 않고 적어 두는 곳입니다.
> 수치는 2026-12-25 기준으로 직접 실행해 얻은 값입니다 (Node 22, Redis 없음).

---

## 1. 검증 현황 요약

| 검증 | 명령 | 결과 |
|------|------|------|
| 구문 검사 | `npm run check` | **183 / 183 통과** |
| 스모크 테스트 | `npm run smoke` | **73 / 73 통과** — 서버 기동 후 공개 경로 7, API 그룹 61, 인증 강제 5 |
| 안정 테스트 | `npm run test:stable` | **69 / 69 통과** (5개 스위트) |
| 전체 테스트 | `npm test` | **214 / 298 통과**, 84개 실패 (아래 2절) |

스모크 테스트는 "라우터가 연결되어 응답하는가"만 봅니다. 각 기능의 업무 로직이 옳은지는 보장하지 않습니다.
외부 발송(NAVER SENS, SMTP, 알리고, Claude API)은 실제 계정으로 검증하지 않았습니다.

---

## 2. 실패하는 테스트 84개

원인은 대부분 **테스트가 예전 API 계약을 기준으로 쓰여 있고 코드가 그 뒤에 바뀐 것**입니다.
서버 결함인지 테스트 결함인지는 건별로 확인이 필요합니다.

| 스위트 | 통과 | 주된 실패 원인 |
|--------|------|----------------|
| `contactService.test.js` | 0 / 23 | 테스트가 `createContact`, `importCsv`, `exportCsv` 를 호출하지만 서비스가 내보내는 함수 이름이 다름 |
| `api.test.js` | 26 / 62 | 테스트 DB에 `send_logs.template_id` 컬럼이 없음(테스트용 DB 초기화 경로 문제), 일부 응답 형식 불일치, 타임아웃 |
| `abTestService.test.js` | 7 / 19 | `splitRecipients` 등 테스트가 기대하는 함수가 서비스에 없음 |
| `v16.e2e.test.js` | 40 / 47 | 템플릿 생성 요청 필드명 불일치(`channel`/`body` ↔ 실제 `type`/`content`), `/api/billing/invoices/generate` 오류, `GET /` 경로 없음 |
| `broadcastService.test.js` | 19 / 23 | 테스트 DB에 `send_logs.template_id` 컬럼이 없음 (`api.test.js` 와 같은 원인) |
| `v25.integration.test.js` | 47 / 48 | `GET /` 서버 정보 경로 없음 |
| `queueService.test.js` | 6 / 7 | 기대값 불일치 1건 (원인 미확인) |

CI에서는 전체 테스트를 **비차단(non-blocking)** 잡으로 돌립니다. 실패를 모두 해소하면
`.github/workflows/ci-cd.yml` 의 `full-tests` 잡에서 `continue-on-error` 를 지우세요.

---

## 3. 문서와 코드의 불일치

`docs/05-USAGE.md`, `docs/06-API-REFERENCE.md` 의 요청·응답 예시는 설계 의도를 기준으로 쓰였고,
일부는 실제 구현과 다릅니다. 확인된 것:

| 문서 표기 | 실제 구현 |
|-----------|-----------|
| 템플릿 필드 `channel`, `body` | `type` (`SMS`/`EMAIL`/`BOTH`), `content` |
| 키 발급 응답 `data.apiKey` | `data.rawKey` |
| 키 발급 요청 `role` | `scopes` 배열 (예: `["all"]`, `["sms"]`) |
| `POST /api/sms` | `POST /api/sms/send`, `POST /api/sms/send-bulk` |
| `send_logs.channel` | 컬럼명은 `type` |

**실제 계약의 기준은 서버가 생성하는 스펙입니다**: `GET /api/openapi/spec.json`, `GET /api/docs`.
문서 예시가 동작하지 않으면 스펙과 `src/routes/*.js` 를 확인해 주세요.

---

## 4. 보안상 반드시 알아야 할 것

- **기본 마스터 키**: `MASTER_API_KEY` 환경 변수가 없으면 `src/auth/apiKeyAuth.js` 가
  소스에 공개된 기본값(`dev-master-key-change-in-production`)을 마스터 키로 씁니다.
  외부에서 접근 가능한 서버에서는 **반드시** 길고 무작위인 값을 설정하세요.
- `docker-compose.yml`, `.env.example` 의 값은 모두 예시입니다. 실제 비밀값을 커밋하지 마세요.
- 자세한 내용은 [SECURITY.md](../SECURITY.md).

---

## 5. 구조적 한계

- SQLite 단일 파일 DB라 서버를 여러 대로 늘릴 수 없습니다. 수평 확장은 PostgreSQL 전환이 선행되어야 하며 아직 구현되지 않았습니다 (`docs/03-INFRASTRUCTURE.md` 10절은 계획입니다).
- 서비스 모듈마다 DB 연결을 따로 엽니다. 동작은 하지만 트랜잭션을 모듈 간에 묶을 수 없습니다.
- 관리자 대시보드는 418KB 단일 HTML 파일이라 부분 수정·테스트가 어렵습니다.
- `docs/03-INFRASTRUCTURE.md` 의 성능 수치(RPS, 처리량)는 **측정값이 아니라 설계 목표**입니다. 부하 테스트는 수행하지 않았습니다.

---

## 6. 2026-12-25 에 고친 것 (참고)

GitHub 공개 준비 중 실제로 서버를 띄워 점검하면서 발견·수정한 결함입니다.

1. v21~v33 라우터 35개가 `index.js` 에 연결되지 않아 404 를 돌려주던 문제 → 연결
2. GraphQL 엔드포인트에 인증이 없던 문제 → admin 키 필요 (플레이그라운드 HTML 은 공개)
3. `send_logs`·`templates` 에 없는 컬럼(`channel`, `body`)을 조회하던 6개 모듈의 쿼리 → 실제 컬럼(`type`, `content`)으로 수정
4. FTS5 검색 테이블이 예약 컬럼명(`rowid`) 때문에 생성되지 않던 문제 → 수정, 재색인 쿼리 수정
5. 초기화 오류를 삼키던 빈 `catch` 59곳 → 경고 로그를 남기도록 변경
6. `DB_PATH` 환경 변수가 무시되던 문제 → `src/db/dbPath.js` 로 경로 단일화 (57개 모듈)
7. Redis 없이 종료(SIGTERM)하면 프로세스가 예외로 죽던 문제 → 수정
8. `package-lock.json` 이 없어 `npm ci`·Docker 빌드·CI 가 실패하던 문제 → 생성
9. 통합 테스트 2개의 인증 준비 코드 오류 → 수정 (전체 통과 135 → 214)
