# 기여 가이드

기여를 환영합니다. 버그 신고, 문서 수정, 테스트 보강처럼 작은 것부터 좋습니다.

## 시작하기

```bash
git clone https://github.com/changgi/notification-server.git
cd notification-server
npm ci
cp .env.example .env      # MASTER_API_KEY 는 꼭 바꾸세요
npm run dev               # http://localhost:3000/admin
```

Redis 가 없어도 서버는 뜹니다(큐 대신 직접 발송). Node.js 20 이상이 필요합니다.

## 변경 전에 돌려 볼 것

```bash
npm run verify     # 아래 여섯 가지를 차례로 실행. 2~3분
```

| 명령 | 무엇을 확인하나 |
|------|----------------|
| `npm run check` | 모든 JS 파일의 구문 |
| `npm run lint` | 정의되지 않은 변수·함수 사용 |
| `npm run check:sql` | 코드의 모든 SQL 이 실제 스키마와 맞는지 |
| `npm run check:docs` | 문서·SDK·CLI·관리 화면에 적힌 경로와 환경 변수가 실제 코드에 있는지 |
| `npm test` | 전체 테스트 |
| `npm run smoke` | 서버를 실제로 띄워 모든 API 그룹이 응답하고 인증이 걸려 있는지 |

여섯 가지 모두 CI 에서 **필수**입니다. 하나라도 깨지면 병합되지 않습니다.

## 테스트를 쓸 때

- DB 스키마를 손으로 흉내 내지 마세요. `tests/helpers/setupEnv.js` 가 파일마다 임시 SQLite 를 만들고,
  서버 코드가 실제 스키마를 올립니다.
- 발송 서비스(`smsService`, `emailService`)를 통째로 가짜로 바꾸면 그 안의 결함이 보이지 않습니다.
  발송 결과가 중요한 테스트는 `tests/delivery.test.js` 처럼 **전송 계층(axios, nodemailer)만** 바꾸세요.
- 번호로 지목하는 새 자원 경로를 추가하면 `src/tenant/ownershipGuard.js` 의 표에 한 줄 추가하세요.
  `tests/ownership.test.js` 가 표 전체를 자동으로 검사합니다.

## 가장 도움이 되는 기여

[docs/KNOWN-ISSUES.md](docs/KNOWN-ISSUES.md) 의 "미확인" 항목을 확인해 테스트로 고정하는 일입니다.
특히 실제 발송사 계정으로의 발송 확인과, 부가 기능의 결과가 맞는지 확인하는 테스트가 필요합니다.

## 새 기능을 추가할 때

1. 서비스는 `src/<도메인>/`, 라우터는 `src/routes/` 에 둡니다.
2. **라우터를 `src/index.js` 에 `app.use('/api/...', router)` 로 연결합니다.** 파일만 만들고 연결을 빠뜨리면 404 가 납니다(실제로 있었던 사고입니다).
3. `scripts/smoke.js` 의 `AUTHED` 목록에 대표 GET 경로를 하나 추가합니다.
4. DB 경로는 직접 쓰지 말고 `require('../db/dbPath')` 를 씁니다.
5. 테이블에는 `tenant_id` 를 두고 모든 쿼리에서 걸러 냅니다.
6. 라우터 안에서 `router.use(requireApiKey('admin'))` 등으로 인증을 겁니다.
7. `send_logs` 의 채널 컬럼은 `type`, `templates` 의 본문 컬럼은 `content` 입니다.

설계 배경은 [docs/01-DESIGN.md](docs/01-DESIGN.md) 를 참고하세요.

## 커밋과 PR

- 브랜치: `feat/…`, `fix/…`, `docs/…`
- 커밋 메시지: `fix: 검색 재색인 쿼리의 컬럼명 수정` 처럼 유형을 앞에 붙입니다 (`feat`, `fix`, `docs`, `test`, `refactor`, `chore`, `ci`).
- PR 하나에는 한 가지 주제만 담습니다.
- 사용자에게 보이는 변화는 `CHANGELOG.md` 에 적습니다.

## 하지 말아야 할 것

- 실제 API Key, 비밀번호, 전화번호, 이메일 주소를 코드·테스트·로그·이슈에 넣지 않습니다.
- 테스트에서 실제 SMS·이메일·알림톡을 발송하지 않습니다. `dryRun` 을 쓰세요.
- 보안 취약점은 공개 이슈로 올리지 말고 [SECURITY.md](SECURITY.md) 의 절차를 따릅니다.

## 라이선스

기여한 내용은 이 저장소의 [MIT 라이선스](LICENSE)로 배포됩니다.
