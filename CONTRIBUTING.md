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

Redis 가 없어도 서버는 뜹니다(큐 대신 직접 발송). Node.js 18 이상이 필요합니다.

## 변경 전에 돌려 볼 것

| 명령 | 무엇을 확인하나 | 소요 |
|------|----------------|------|
| `npm run check` | 모든 JS 파일의 구문 | 수 초 |
| `npm run smoke` | 서버를 실제로 띄워 79개 경로 그룹이 응답하는지, 인증이 걸려 있는지 | 10초 안팎 |
| `npm run test:stable` | 항상 통과해야 하는 5개 테스트 스위트 | 수 초 |
| `npm test` | 전체 테스트. 현재 일부가 실패합니다 → [docs/KNOWN-ISSUES.md](docs/KNOWN-ISSUES.md) | 3~4분 |

앞의 세 가지는 CI 에서 **필수**입니다. PR 이 이 셋을 깨면 병합되지 않습니다.

## 가장 도움이 되는 기여

[docs/KNOWN-ISSUES.md](docs/KNOWN-ISSUES.md) 의 실패 테스트 84개를 줄이는 일입니다.
대부분 테스트가 예전 API 형식을 기준으로 쓰여 있어 생긴 불일치입니다. 한 스위트씩 고쳐서
`package.json` 의 `test:stable` 목록에 옮겨 주시면 됩니다.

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
