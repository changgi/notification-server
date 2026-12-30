# Changelog

본 프로젝트의 주요 변경사항을 기록합니다. v1~v33 은 개발 당시 버전별 기능 요약이며, 버전별 날짜는 기록이 남아 있지 않아 적지 않았습니다.

형식은 [Keep a Changelog](https://keepachangelog.com/ko/1.1.0/)를 따르며,
버전 관리는 [Semantic Versioning](https://semver.org/lang/ko/)을 따릅니다.

---

## [Unreleased]

GitHub 공개 준비. 서버를 실제로 띄우고 테스트·정적 점검 도구를 만들어 돌리면서 찾은 결함을 고쳤다.
이전 버전에서 동작이 달라지는 항목은 **Changed** 와 `docs/KNOWN-ISSUES.md` 4절에 정리했다.

### Docs
- `docs/KNOWN-ISSUES.md` 7절의 낡은 두 줄 정정: DB 연결 설명(연결을 합친 뒤에도 "모듈마다 따로 엽니다"로 남아 있었음), 일일 한도의 "하루" 기준(`/api/quota/plans` 는 UTC, 테넌트 일간 한도는 서버 현지 날짜)
- `docs/07-DEVELOPMENT-LOG.md`: 제작 과정 기록 추가 (기능 쌓기 → 정리 → 검증·보완의 경과, 결함 유형, 정정 기록)

### Fixed — 발송
- **발송에 성공해도 예외가 나던 문제.** `smsService` 는 정의되지 않은 `getEventBus` 를, `emailService` 의 세 발송 경로
  (SMTP·SendGrid·SES)는 정의되지 않은 `params` 를 전송 직후에 참조했다. 실제로 나간 메시지가 `failed` 로 기록되고
  재시도 대상이 될 수 있었다. 기존 테스트는 발송 서비스를 통째로 목으로 바꿔 두어 드러나지 않았다.
- 캠페인 빌더의 발송 노드와 규칙 DSL 의 `send` 동작이 발송 이력을 남기지 않고 수신거부를 확인하지 않던 문제
- dry run 요청이 응답 없이 멈추던 문제 (`skipIfDryRun` 이 응답을 보내지 않음)
- Bull 큐가 `REDIS_URL` 을 무시하고 항상 127.0.0.1:6379 로 접속하던 문제
- 예약 발송 시각이 서버 시간대에 따라 다르게 해석되던 문제 (UTC ISO 로 저장)
- AI 문안 생성이 Claude API 에 인증 헤더 없이 요청하던 문제 (`ANTHROPIC_API_KEY`, `AI_MODEL` 로 설정. 실제 호출은 미검증)

### Fixed — 컨테이너
- **컨테이너에서 서버가 시작되지 않던 문제**: 내보내기 디렉터리(`/app/exports`)를 비루트 사용자가 만들 수 없었음.
  내보내기 파일을 데이터 디렉터리 아래로 옮김 (`EXPORT_DIR`)
- Dockerfile 2단계 빌드(982MB → 347MB, 실행 이미지에 컴파일 도구 없음), 헬스체크가 `PORT` 를 따르고 `/healthz` 를 봄
- 발송사 설정이 빠졌을 때 무엇이 없는지 알려 주는 503 (`NOT_CONFIGURED`)

### Fixed — 집계·실험
- **A/B 테스트가 발송 없이 수치만 올리던 문제**: 변형별로 실제 발송하고(수신거부·한도·이력 적용), 발송–변형 대응을 기록해
  열람·클릭을 변형별로 집계 (`ab_sends`)
- 이메일 열람·클릭을 이벤트(`email.open`, `email.click`)로 발행 — 분석, 아웃바운드 웹훅, A/B 집계가 구독
- 발송 결과를 SLA 집계에 반영 (집계 함수를 부르는 곳이 없었음)
- 고급 예약의 cron 식을 예약의 `timezone` 으로 해석(서머타임 포함). 식·시간대 변경과 재개 시 다음 실행 시각 재계산
- 계정 없는 SMTP 릴레이 지원, Redis 가 없을 때 무한 재접속·로그 폭주 중단

### Fixed — 예약 실행
- **등록만 되고 실행되지 않던 기능들**을 주기적으로 실행 (`src/background/backgroundJobs.js`, `BACKGROUND_JOBS=false` 로 끔):
  고급 예약(cron·반복·1회), 다이제스트, 스마트 재시도, 알림 에스컬레이션, 예약 내보내기, 만료 데이터 정리
- cron 식을 표준대로 해석 (`*/5`, 범위, 목록, 일·월·요일). 잘못된 식은 등록 단계에서 거절 (`src/advschedule/cron.js`)
- 고급 예약: 변수 치환·템플릿·세그먼트/그룹 수신자 지원, 전부 실패한 실행은 실패로 기록하고 이유를 남김
- 스마트 재시도·재발송 규칙의 채널 전환이 연락처에서 같은 사람의 다른 주소를 찾아 실제로 발송 (`src/contacts/alternateAddress.js`)
- 다이제스트 발송 실패 시 항목을 대기 상태로 되돌림. 에스컬레이션은 단계별 대기 시간이 지날 때만 상승
- 연락처 가져오기: 형식이 틀린 주소 거절, 주소 모양으로 채널 결정, 엑셀 CSV 의 BOM 처리

### Fixed — 수신거부·자동화
- **수신자가 직접 한 수신거부(링크·API), 반송, 스팸 신고가 발송을 막지 않던 문제.** 발송 관문이 관리자 수신거부 목록만 확인했다.
  구독 기록이 없는 주소의 수신거부 요청이 버려지던 문제도 함께 수정
- 대체 발송 체인·플로우·고급 예약·다이제스트·파이프라인·스마트 재시도·옴니채널·GraphQL 발송이 이력을 남기지 않고
  일일 한도에도 잡히지 않던 문제 (`src/services/dispatch.js` 로 통일)
- 외부 이벤트 파이프라인이 JSON 본문을 읽지 못하던 문제, 플로우에 `end` 단계 추가(참 갈래 뒤에 거짓 갈래가 이어지던 문제)
- 세그먼트 계산: 비활성 연락처 제외. 조건의 모르는 연산자는 불일치로 처리 (세그먼트·발송 규칙·규칙 DSL·캠페인 빌더)
- **재발송 규칙이 실행되지 않던 문제**: 직접 발송의 실패를 규칙에 전달하고, 등록된 재발송을 30초마다 실행 (`src/retry/retryRunner.js`)
- 발송 성공 이벤트에 테넌트·건수를 실어 사용량·아웃바운드 웹훅·분석이 올바른 테넌트로 집계되게 함. 옴니채널 3중 집계 수정
- `/api/quota/plans` 한도를 직접 발송에도 적용
- 개인정보 삭제·열람 요청이 주소가 든 모든 표를 처리 (예약 발송 포함, 발송 이력의 제목·본문 삭제, 수신거부 기록은 보존)
- 템플릿 버전 생성이 `content`·`changeLog` 를 받고 생략 항목은 현재 템플릿에서 채움
- 없는 대상의 수정·삭제에 성공으로 답하던 경로 27개 → 404. 삭제한 워크스페이스가 계속 조회되던 문제

### Fixed — 안정성
- **try/catch 없는 async 핸들러의 오류가 Node 프로세스를 종료시키던 문제** (`src/utils/asyncRoutes.js`)
- 잘못된 입력에 500 으로 답하던 경로 79개: 숫자가 아닌 `limit`·`days`, 배열·객체로 들어온 쿼리 값, 형식이 틀린 본문 항목,
  빠진 필수 값. 깨진 JSON 본문은 400, DB 제약 위반은 400/404/409 로 답하고 내부 문구는 응답에서 가린다
- 협업 알림 댓글·에스컬레이션이 항상 실패하던 SQL, API Key·엔드포인트 사용 통계가 없는 컬럼을 조회하던 SQL
- 카카오 템플릿·상태 조회 실패는 500 대신 502

### Fixed — 라우팅·데이터
- v21~v33 라우터 35개가 `src/index.js` 에 연결되지 않아 404 를 반환하던 문제, `routes/ab.js` 미연결
- 스키마와 맞지 않던 SQL: `send_logs.channel`·`templates.channel`·`templates.body` 조회(6개 모듈), 과금·분석 백필·예측·
  템플릿 버전·A/B 분석·AI 작성·마켓플레이스·GraphQL 의 템플릿 INSERT
- FTS5 검색 테이블이 예약 컬럼명 `rowid` 때문에 생성되지 않던 문제, 재색인 쿼리
- `DB_PATH` 환경 변수가 무시되던 문제 — `src/db/dbPath.js` 로 경로 단일화
- Redis 없이 SIGTERM 을 받으면 예외로 종료되던 문제
- A/B 테스트: 발송이 없을 때 승자를 정하던 문제, 다국어 발송의 로캘 결정, 과금 v2 요금제 변경 시 구독 행이 없으면 실패
- 협업 알림을 본문 없이 만들면 DB 제약 오류 문구가 그대로 노출되던 문제
- `/health` 가 버전을 `10.0.0` 으로 보고하던 문제, 카카오 설정 여부를 잘못된 환경 변수로 판단하던 문제
- SDK v2·v3 가 서버에 없는 경로를 호출하던 문제 (리포트, 카카오, 대량발송), v3 가 항상 `X-Tenant-Id: default` 를 보내던 문제
- 관리 화면의 연락처 그룹 멤버 보기·캠페인 연동이 서버에 없는 경로를 호출하던 문제 (경로 추가)

### Security
- 마켓플레이스: 비공개로 돌린 목록을 번호만 알면 인증 없이 조회하고 다른 테넌트가 복제·평가할 수 있었다. 공개 목록이거나 만든 테넌트일 때만 보인다
- 배달 보고서: 다른 테넌트의 `messageId` 로 보고서를 만들면 그 보고서의 상태가 되돌려지고 내용이 응답으로 나왔다. 409 로 거절한다
- 연락처 그룹: 다른 테넌트의 연락처 번호를 자기 그룹에 넣어 주소·이름을 읽을 수 있었다. 그룹과 같은 테넌트의 연락처만 들어가고, 구성원 조회도 같은 테넌트의 연락처만 돌려준다
- 고급 예약·A/B 테스트의 수신자로 다른 테넌트의 그룹 번호를 지정하면 그 테넌트의 고객에게 발송됐다. 자기 테넌트의 그룹만 수신자로 풀린다
- 다이제스트: 본문의 `configId` 가 경로의 번호를 덮어써 다른 테넌트의 설정에 항목을 넣을 수 있었다. 경로의 값이 우선하고 서비스에서도 테넌트를 확인한다
- 연락처 가져오기의 `segmentId` 는 자기 테넌트의 세그먼트여야 한다
- **공개 기본 마스터 키 제거.** `MASTER_API_KEY` 가 없으면 production 에서는 시작을 거부하고, 그 밖에는 임시 키를 만든다
- **테넌트 분리.** API Key 를 테넌트에 묶고, 발송 이력·템플릿·수신거부·예약·키·리포트를 저장소 계층에서 분리.
  번호로 지목하는 부가 기능 자원 43종은 `src/tenant/ownershipGuard.js` 가 인증 직후 소유 테넌트를 확인한다.
  테넌트 관리 API 는 운영자 키만 쓸 수 있다
- **수신거부를 발송 서비스 안에서 확인** — 어떤 경로로 호출해도 수신거부 대상에게는 나가지 않는다
- 인증 추가: GraphQL, SSE, 웹훅 수신 이력, WebSocket (개발 모드 우회 제거)
- SQL 문자열 조립에 사용자 입력이 섞이던 6곳 수정 (대량발송·내보내기·추적의 LIMIT, 감사 로그 기간, 위젯, 발송 규칙)
- 잘못된 키에 401 을 돌려주고, 접속 로그에서 `api_key` 쿼리 값을 가림
- SMTP TLS 인증서 검증을 켬 (`SMTP_TLS_REJECT_UNAUTHORIZED=false` 로만 끌 수 있음)
- **SSRF 차단.** 웹훅·캠페인 webhook 노드·규칙 `call`·웹훅 디버거가 내부망 주소로 요청하지 않는다 (`src/utils/safeFetch.js`,
  사내 서버는 `WEBHOOK_ALLOWED_HOSTS`). 인증 없는 SNS 구독 확인 경로는 AWS SNS 주소만 호출한다
- 배달 결과 상태 변경(`PATCH /api/delivery/:messageId/status`)이 다른 테넌트의 것도 바꿀 수 있던 문제,
  마켓플레이스 설치가 다른 테넌트의 템플릿을 돌려줄 수 있던 문제
- 배달 결과 콜백 보호용 `DLR_WEBHOOK_TOKEN` (선택)
- **플러그인 등록으로 서버의 임의 파일을 `require` 할 수 있던 문제.** 운영자 키 전용, `plugins/` 안의 `.js` 로 제한
- 워크스페이스·시스템 모니터·수신 웹훅 이력은 운영자 키 전용 (테넌트 구분이 없는 데이터)
- 의존성: `nodemailer` 6 → 11, `multer` 1 → 2 (권고 해소). **Node.js 20 이상 필요**

### Security
- 마켓플레이스: 비공개로 돌린 목록을 번호만 알면 인증 없이 조회하고 다른 테넌트가 복제·평가할 수 있었다. 공개 목록이거나 만든 테넌트일 때만 보인다
- 배달 보고서: 다른 테넌트의 `messageId` 로 보고서를 만들면 그 보고서의 상태가 되돌려지고 내용이 응답으로 나왔다. 409 로 거절한다
- 연락처 그룹: 다른 테넌트의 연락처 번호를 자기 그룹에 넣어 주소·이름을 읽을 수 있었다. 그룹과 같은 테넌트의 연락처만 들어가고, 구성원 조회도 같은 테넌트의 연락처만 돌려준다
- 고급 예약·A/B 테스트의 수신자로 다른 테넌트의 그룹 번호를 지정하면 그 테넌트의 고객에게 발송됐다. 자기 테넌트의 그룹만 수신자로 풀린다
- 다이제스트: 본문의 `configId` 가 경로의 번호를 덮어써 다른 테넌트의 설정에 항목을 넣을 수 있었다. 경로의 값이 우선하고 서비스에서도 테넌트를 확인한다
- 연락처 가져오기의 `segmentId` 는 자기 테넌트의 세그먼트여야 한다
- 대시보드 위젯·커스텀 지표의 직접 적은 SQL: admin 범위의 키(테넌트 키 포함)가 SQL 을 등록해 다른 테넌트의 데이터를 읽거나 `DELETE … RETURNING` 으로 지울 수 있었다. 운영자 키로 default 테넌트에만 둘 수 있게 하고, 읽기 전용 연결로 조회 한 문장만 실행한다. 다른 테넌트에 남아 있는 SQL 위젯·지표는 실행하지 않는다
- 과금 v1: 단가 변경·인보이스 생성·상태 변경(수납·무효)은 운영자 키 전용
- 스트리밍 웹훅 구독 주소에 내부망 주소를 등록할 수 없다. 실패 목록(DLQ)은 자기 테넌트의 것만 보인다

### Performance
- **DB 연결 공유** (`src/db/connection.js`): 서비스 함수가 불릴 때마다 SQLite 파일을 새로 열던 것을 프로세스당 하나의 연결로 바꿨다. 연결을 열 때마다 스키마(표·인덱스 400여 개)를 다시 읽느라 조회 한 번에 1.2ms 가 들었다. 같은 측정에서 이메일 발송 초당 31 → 171건, `/api/analytics/summary` 306 → 2,012건, `/healthz` 512 → 3,078건
- 일간 한도 확인이 발송할 때마다 그 테넌트의 발송 이력 전체를 훑던 것을 날짜 색인을 타게 바꿨다 (이력 3만 건에서 3.0ms → 0.18ms)
- `SMTP_POOL=true` 로 SMTP 접속 재사용 (기본 꺼짐)
- 발송 이력 색인 4개 추가, 날짜 조건을 범위 비교로 변경: 이력 30만 건에서 대시보드·통계·과금 조회가 100~218ms → 12~23ms, 상태별 건수 92ms → 0.7ms
- `npm run bench` — 간이 부하 측정 도구

### Fixed
- NAVER SENS·카카오 중계사·웹훅·Slack·AI 호출에 시간 제한이 없어, 상대가 응답하지 않으면 요청이 끝없이 매달리던 문제 (`SENS_TIMEOUT_MS`, `KAKAO_TIMEOUT_MS`, `WEBHOOK_TIMEOUT_MS`, 기본 10초)
- 카카오 설정이 없을 때 템플릿·결과 조회가 "undefined" 키로 중계사를 호출하던 문제 (503 `NOT_CONFIGURED`)
- 서버가 뜬 직후 요청이 겹치면 Redis 가 있는데도 "없음"으로 판정해 큐를 쓰지 않던 문제
- 일간 한도의 "오늘"이 UTC 날짜로 계산돼, 서버 시간대가 UTC 가 아니면 발송 이력의 날짜(현지 시간)와 어긋나던 문제
- 수정 API 에 JSON 불리언(`{ "isActive": false }`)을 보내면 500 이 나던 문제. SQL 바인딩 직전에 true/false 를 1/0 으로 바꾼다 (`src/db/bindBooleans.js`)
- 같은 `messageId` 로 배달 보고서를 다시 보내면 400 이 나던 문제

### Changed
- 스트리밍: 웹훅 구독자에게 이벤트를 실제로 보낸다(이전에는 등록만 됨). 재생은 저장된 이벤트를 다시 보낼 뿐 새로 쌓지 않는다
- 참여 예측: 열람·클릭 이력을 반영한다(이전에는 항상 0건으로 계산). 성공한 발송만 받은 것으로 센다
- 콘텐츠 캘린더: 월별·기간 조회에 마지막 날 일정 포함, 일정을 옮기면 충돌 재계산, 매월 반복의 말일 처리, 날짜 검증
- 과금 v1: 알림톡을 KAKAO 단가로 계산, 인보이스 번호를 전체에서 유일하게, 수납·무효 인보이스의 상태 고정, 납기일이 지난 발행 인보이스를 하루 한 번 연체로 변경
- 알림톡·친구톡·대량 SMS 발송이 사용량·SLA·분석에 집계되고, 알림톡·친구톡도 수신거부(구독 해지·반송)·사용량 한도·테넌트 일간 한도(`dailyLimitKakao`)를 확인한다
- 테넌트 일간 한도 계산에서 알림톡을 SMS 와 분리했다 (알림톡은 KAKAO 한도, SMS 한도에서는 제외)
- 다이제스트·정기 내보내기·야간 정리의 시각을 `SCHEDULE_TIMEZONE` (기본 `Asia/Seoul`) 으로 해석한다. 정기 내보내기가 주기(매일·매주·매월)를 지킨다
- 과금 v2: 성공한 발송만 청구, 알림톡은 알림톡 단가로 계산, 금액은 원 단위 반올림, 엔터프라이즈는 보낸 만큼 청구. 플랜 변경·크레딧 지급·사용량 수동 기록은 운영자 키 전용
- 카카오 설정이 없으면 503 `NOT_CONFIGURED`
- 직접 발송 API 가 테넌트 일일 한도를 확인한다 (초과 시 429 `QUOTA_EXCEEDED`)
- 키 발급: `scopes` 는 배열·문자열 모두 받고, 응답의 정식 필드는 `data.key` (`rawKey` 는 호환용으로 유지)
- 템플릿 API 가 `channel`/`body` 를 `type`/`content` 의 별칭으로 받는다. `PATCH /api/templates/:id` 추가
- 요청 본문·쿼리의 `tenantId` 는 무시한다
- IP 요청 한도를 `RATE_LIMIT_PER_MINUTE`, 로그 수준을 `LOG_LEVEL` 로 설정할 수 있다
- 초기화 오류를 삼키던 빈 `catch` 59곳이 경고 로그를 남긴다
- CI: 구문·린트·SQL·문서 점검·전체 테스트·스모크를 모두 필수로. 비차단 잡과 `test:stable` 제거
- 배포 잡은 저장소 변수 `DEPLOY_ENABLED=true` 일 때만 실행, 서버 주소는 변수로 분리

### Added
- 발송사별 성공·실패·지연 집계(`/api/providers/metrics`, `/health`), API 게이트웨이 라우트별 호출 수·오류 수·응답 시간과 요청 기록(`/api/gateway`), SLA 평균 전송 시간, SLA 위반 알림(`alertRecipient`)
- 환경 변수 `SCHEDULE_TIMEZONE`, `GATEWAY_METRICS`, `GATEWAY_LOG_RETENTION_DAYS`
- 검증 도구: `npm run verify` (= `check` · `lint` · `check:sql` · `check:docs` · `test` · `smoke`)
  - `check:sql` — 코드의 모든 SQL 을 실제 스키마에 대해 준비해 본다 (조건부로 조립되는 쿼리의 없는 컬럼도 잡도록 보강)
  - `check:docs` — 문서·SDK·CLI·관리 화면의 경로와 환경 변수 이름을 실제 코드와 대조한다
- 테스트 298 → 685 (전부 통과). 본문에 적은 ID 로 다른 테넌트를 가리키는 경우를 확인하는 `crossRef.test.js` 추가. 집계·한도·시간대를 확인하는 `metrics.test.js`, 청구 금액을 확인하는 `billing.test.js`, 부가 기능의 결과를 확인하는 `features.test.js` 추가. 실제 Redis 로 큐 모드를 확인하는 `queue.redis.test.js` 추가. Node 20·22 에서 확인. 서버를 실제 프로세스로 띄우는 `process.e2e.test.js` 추가 실제 스키마를 쓰는 테스트 환경(`tests/helpers/`),
  전송 계층만 대체하는 `delivery.test.js`, 로컬 SMTP 서버로 실제 전송하는 `smtp.e2e.test.js`,
  테넌트 조회 누출 전수 검사 `tenantLeak.test.js`, `security.test.js`, `ownership.test.js`, `ssrf.test.js`, `jobScheduler.test.js`
- `GET /` 서버 정보, `GET /api/contacts/groups/:id/members`, `POST /api/contacts/groups/:id/broadcast`
- `package-lock.json` (없어서 `npm ci`, Docker 빌드, CI 가 실패했음)
- LICENSE, CONTRIBUTING, CODE_OF_CONDUCT, SECURITY, 이슈·PR 템플릿, Dependabot 설정, `docs/KNOWN-ISSUES.md`

### Docs
- 설치 문서의 환경 변수 절을 코드가 실제로 읽는 이름으로 다시 씀 (20개가 달랐음: `NAVER_SENS_*`, `ALIGO_*`, `SMTP_FROM` 등)
- 사용 문서·API 레퍼런스의 없는 경로 36곳 정정, 인증·발송 절을 실제 계약으로 다시 씀
- 측정한 적 없는 성능·커버리지·가용성 수치를 "목표" 또는 "미측정"으로 정정, 규모 수치를 실측값으로 정정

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

