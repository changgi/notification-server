# 📦 설치 문서 (Installation Guide)

> Notification API Server v33 설치 및 초기 설정 가이드

---

## 목차

1. [사전 요구 사항](#1-사전-요구-사항)
2. [설치 방법 선택](#2-설치-방법-선택)
3. [로컬 개발 환경 설치](#3-로컬-개발-환경-설치)
4. [Docker 설치](#4-docker-설치)
5. [환경 변수 설정](#5-환경-변수-설정)
6. [외부 서비스 연동](#6-외부-서비스-연동)
7. [데이터베이스 초기화](#7-데이터베이스-초기화)
8. [프로덕션 배포](#8-프로덕션-배포)
9. [모니터링 스택 설치](#9-모니터링-스택-설치)
10. [설치 확인 및 문제 해결](#10-설치-확인-및-문제-해결)

---

## 1. 사전 요구 사항

### 필수 환경

| 항목 | 최소 버전 | 권장 버전 |
|------|----------|----------|
| Node.js | 18.0 | 20 LTS |
| npm | 9.0 | 10.0 |
| OS | Linux, macOS, Windows 10+ | Ubuntu 22.04 LTS |
| RAM | 2GB | 4GB 이상 |
| 디스크 | 1GB 여유 공간 | 5GB 이상 |

### 선택적 요구 사항

| 항목 | 용도 | 설치 필요 시점 |
|------|------|---------------|
| Redis 7.0+ | Bull 큐, 세션 | 프로덕션 배포 시 |
| Docker 24.0+ | 컨테이너 배포 | Docker 방식 사용 시 |
| Nginx | 리버스 프록시, SSL | 프로덕션 배포 시 |
| Prometheus + Grafana | 메트릭 모니터링 | 모니터링 스택 사용 시 |

---

## 2. 설치 방법 선택

세 가지 설치 방법 중 환경에 맞게 선택하세요.

| 방법 | 적합한 상황 | 난이도 |
|------|-----------|--------|
| 로컬 개발 환경 | 개발, 테스트, 학습 | ⭐ 쉬움 |
| Docker 설치 | 단일 서버 배포, QA 환경 | ⭐⭐ 보통 |
| Kubernetes 배포 | 대규모 프로덕션 | ⭐⭐⭐⭐ 어려움 |

---

## 3. 로컬 개발 환경 설치

### 3.1 프로젝트 클론

```bash
git clone https://github.com/changgi/notification-server.git
cd notification-server
```

### 3.2 Node.js 의존성 설치

```bash
npm install
```

주요 의존성이 자동 설치됩니다.

| 패키지 | 용도 |
|--------|------|
| express | 웹 프레임워크 |
| better-sqlite3 | SQLite 드라이버 |
| bull | 메시지 큐 |
| ioredis | Redis 클라이언트 |
| nodemailer | 이메일 발송 |
| winston | 로깅 |
| joi | 요청 검증 |
| jest | 테스트 프레임워크 |

### 3.3 환경 변수 파일 생성

```bash
cp .env.example .env
```

생성된 `.env` 파일을 편집하여 값을 채워 넣으세요. 자세한 설정은 [5. 환경 변수 설정](#5-환경-변수-설정) 참고.

### 3.4 데이터 디렉토리 생성

```bash
mkdir -p data logs exports plugins
```

### 3.5 개발 서버 시작

```bash
npm run dev
```

정상 시작 시 다음 메시지가 표시됩니다.

```
🚀 Notification Server v33 → http://localhost:3000
✅ 모든 테이블 초기화 완료
```

### 3.6 접근 확인

브라우저에서 다음 URL을 열어 확인합니다.

- 관리자 대시보드: http://localhost:3000/admin
- API 문서: http://localhost:3000/api/docs
- 헬스체크: http://localhost:3000/healthz/full

---

## 4. Docker 설치

### 4.1 Docker Compose로 전체 스택 실행

```bash
docker compose up -d
```

세 개의 컨테이너가 시작됩니다.

| 서비스 | 포트 | 용도 |
|--------|------|------|
| app | 3000 | Node.js 서버 |
| redis | 6379 | Bull 큐 |
| nginx | 80, 443 | 리버스 프록시 |

### 4.2 로그 확인

```bash
docker compose logs -f app
```

### 4.3 서비스 중지

```bash
docker compose down
```

### 4.4 컨테이너 재빌드

코드 변경 시 재빌드가 필요합니다.

```bash
docker compose build --no-cache
docker compose up -d
```

### 4.5 데이터 영속성

`docker-compose.yml`에 정의된 볼륨에 데이터가 저장됩니다.

```yaml
volumes:
  - ./data:/app/data        # SQLite DB
  - ./logs:/app/logs        # 로그 파일
  - ./exports:/app/exports  # 내보내기 파일
  - redis_data:/data        # Redis 데이터
```

---

## 5. 환경 변수 설정

`.env` 파일의 설정 항목입니다. **아래 이름은 코드가 실제로 읽는 이름**이며, `.env.example` 과 같습니다.
쓰지 않는 발송 채널의 값은 비워 두면 됩니다 (해당 채널로 보낼 때만 오류가 납니다).

### 5.1 서버 기본 설정

```bash
PORT=3000                    # 서버 포트
NODE_ENV=development         # development | production | test
LOG_LEVEL=info               # error | warn | info | debug
RATE_LIMIT_PER_MINUTE=300    # IP 당 분당 요청 한도 (/api/*)
```

### 5.2 마스터 API Key

```bash
MASTER_API_KEY=여기에-32자-이상의-무작위-문자열
```

- 생성 예: `openssl rand -hex 32`
- `NODE_ENV=production` 에서 이 값이 없거나 예시 값 그대로면 **서버가 시작되지 않습니다.**
- 개발 환경에서 비워 두면 시작할 때마다 임시 키를 만들어 콘솔에 한 번 출력합니다.

### 5.3 데이터베이스

```bash
DB_PATH=./data/notifications.db   # SQLite 파일 경로 (생략 시 이 값)
EXPORT_DIR=./data/exports         # 내보내기 파일 위치 (생략 시 DB 와 같은 디렉터리의 exports/)
```

### 5.4 Redis (Bull 큐용, 선택)

```bash
REDIS_URL=redis://localhost:6379      # 비밀번호·DB 번호는 URL 에: redis://:password@host:6379/0
QUEUE_CONCURRENCY=5                   # 워커 동시 처리 수
INLINE_WORKER=true                    # true: 서버 프로세스가 워커를 겸함 / false: npm run worker 를 따로 실행
```

Redis 가 없어도 서버는 뜹니다. 이때 큐를 쓰는 경로는 곧바로 발송합니다.

### 5.5 SMS 발송 (NAVER Cloud SENS)

```bash
NAVER_ACCESS_KEY=your-access-key
NAVER_SECRET_KEY=your-secret-key
NAVER_SERVICE_ID=ncp:sms:kr:...
NAVER_SENDER_PHONE=01012345678      # 사전 등록된 발신번호
```

### 5.6 이메일 발송

요청의 `provider` 값(`smtp` 기본 / `sendgrid` / `ses`)에 따라 해당 설정을 씁니다.

#### 옵션 A: SMTP (Nodemailer)

```bash
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_SECURE=false                    # 465 포트면 true
SMTP_USER=your-email@gmail.com        # 인증 없이 받는 사내 릴레이면 비워 둡니다
SMTP_PASS=your-app-password
SMTP_FROM_NAME=보내는 이름
SMTP_FROM_EMAIL=noreply@your-domain.com
# SMTP_TLS_REJECT_UNAUTHORIZED=false # 사설 인증서를 쓰는 내부 릴레이에서만. 기본은 인증서를 검증합니다.
# SMTP_POOL=true                    # 접속을 열어 두고 여러 통을 보냄 (기본 false). 메일 서버의 접속 정책을 확인한 뒤 켤 것
# SMTP_POOL_MAX_CONNECTIONS=5        # SMTP_POOL 일 때 동시에 열어 둘 접속 수
# SMTP_POOL_MAX_MESSAGES=100         # SMTP_POOL 일 때 접속 하나로 보낼 최대 통수
```

#### 옵션 B: SendGrid

```bash
SENDGRID_API_KEY=SG.your-api-key
SENDGRID_FROM_EMAIL=noreply@your-domain.com
SENDGRID_FROM_NAME=보내는 이름
SENDGRID_WEBHOOK_KEY=                # 수신 웹훅 서명 검증용 (선택)
```

#### 옵션 C: AWS SES

```bash
AWS_REGION=ap-northeast-2
AWS_ACCESS_KEY_ID=your-access-key
AWS_SECRET_ACCESS_KEY=your-secret-key
AWS_SES_FROM_EMAIL=noreply@your-domain.com
AWS_SES_FROM_NAME=보내는 이름
```

### 5.7 카카오 알림톡 (알리고 중계)

```bash
KAKAO_API_KEY=your-aligo-api-key
KAKAO_USER_ID=your-aligo-user-id
KAKAO_SENDER_KEY=your-kakao-sender-key
KAKAO_SENDER_PHONE=01012345678
```

### 5.8 AI 문안 생성 (Claude API, 선택)

```bash
ANTHROPIC_API_KEY=sk-ant-...
AI_MODEL=claude-sonnet-5-6           # 생략 시 이 값
```

키가 없으면 외부로 요청하지 않고 내장 기본 문안으로 대신합니다.

### 5.9 알림·리포트·추적·메트릭 (선택)

```bash
ALERT_SLACK_WEBHOOK=                 # 발송 실패가 임계치를 넘으면 알릴 Slack 웹훅
ALERT_EMAIL=                         # 같은 알림을 받을 메일
ALERT_FAIL_THRESHOLD=5
REPORT_EMAIL=                        # 일간·주간 리포트 수신 메일
TRACKING_ENABLED=true                # 이메일 오픈·클릭 추적
TRACKING_BASE_URL=https://your-domain.com   # 추적 링크에 쓰일, 외부에서 접근 가능한 서버 주소
METRICS_ALLOWED_IPS=127.0.0.1,::1    # /metrics 에 접근할 수 있는 IP
METRICS_AUTH_TOKEN=                  # 설정하면 Bearer 토큰으로도 /metrics 접근 허용
SOCKET_CORS_ORIGIN=*                 # WebSocket 허용 출처. 운영에서는 실제 도메인으로 좁히세요.
WEBHOOK_ALLOWED_HOSTS=               # 웹훅을 보낼 수 있는 내부망 호스트 (쉼표 구분). 기본은 내부망 주소 전부 거부
WEBHOOK_TIMEOUT_MS=10000             # 웹훅 등 외부로 보내는 요청의 시간 제한(밀리초)
SENS_TIMEOUT_MS=10000                # NAVER SENS 호출 시간 제한(밀리초)
KAKAO_TIMEOUT_MS=10000               # 카카오 중계사 호출 시간 제한(밀리초)
BACKGROUND_JOBS=true                 # 고급 예약·재발송·다이제스트 등의 주기 실행. 서버가 여러 대면 한 대에서만 true
BACKGROUND_INTERVAL_MS=30000         # 예약·재발송 점검 주기(밀리초)
SCHEDULE_TIMEZONE=Asia/Seoul         # 다이제스트·정기 내보내기·야간 정리의 "몇 시"를 해석할 시간대 (서버 시계와 무관)
GATEWAY_METRICS=true                 # API 게이트웨이 통계·요청 기록. false 로 끔
GATEWAY_LOG_RETENTION_DAYS=30        # 게이트웨이 요청 기록 보존 기간(일)
DLR_WEBHOOK_TOKEN=                   # 배달 결과 콜백(/api/delivery/dlr/:provider) 보호용. 설정하면 ?token=값 이 있어야 받음
```

---

## 6. 외부 서비스 연동

### 6.1 NAVER Cloud SENS

1. https://www.ncloud.com 회원가입
2. Console → Simple & Easy Notification Service (SENS)
3. 서비스 생성 → Project → 프로젝트 생성
4. **Access Key**, **Secret Key** 발급 (계정 페이지)
5. **Service ID** 확인 (SENS Dashboard)
6. 발신번호 등록 및 승인 대기 (최대 1-2일)

### 6.2 SendGrid

1. https://sendgrid.com 회원가입
2. Settings → API Keys → Create API Key
3. Full Access 권한 선택
4. Sender Authentication → Domain Authentication 설정
5. DNS 레코드 등록 (DKIM, SPF)

### 6.3 알리고 카카오 알림톡

1. https://smartsms.aligo.in 회원가입
2. 카카오 알림톡 서비스 신청 (심사 필요)
3. 발신 프로필 등록 및 승인
4. 템플릿 등록 및 승인 (메시지 유형별로)
5. API Key 및 Sender Key 발급

### 6.4 Anthropic Claude API

1. https://console.anthropic.com 계정 생성
2. API Keys → Create Key
3. 크레딧 충전 (최소 $5)
4. `ANTHROPIC_API_KEY` 환경 변수 설정 (실제 키로 호출해 본 적은 없습니다 → [KNOWN-ISSUES](KNOWN-ISSUES.md))

---

## 7. 데이터베이스 초기화

서버 시작 시 모든 테이블이 자동으로 초기화됩니다. 수동 초기화가 필요한 경우:

### 7.1 자동 초기화

서버 시작 시 `index.js`에서 `init*Tables()` 함수들이 실행되어 **137개 테이블**을 생성합니다(FTS5 가상 테이블 2개와 SQLite 그림자 테이블 10개·`sqlite_sequence` 는 별도).

### 7.2 초기 데이터 생성 (시드)

일부 서비스는 기본 데이터를 자동 생성합니다.

| 서비스 | 자동 생성 데이터 |
|--------|-----------------|
| 폼 빌더 | 뉴스레터 구독 폼, 만족도 설문 |
| API Gateway | 5개 기본 라우트 |
| Rate Limit v2 | 4개 기본 규칙 |
| Widget Engine | 8개 기본 위젯 |

### 7.3 데이터베이스 백업

```bash
npm run admin db:backup
```

또는 수동으로:

```bash
cp data/notifications.db data/notifications_$(date +%Y%m%d).db
```

### 7.4 SQLite → PostgreSQL 마이그레이션 (선택)

대용량 운영 시 PostgreSQL로 마이그레이션할 수 있습니다. 자세한 방법은 [설계 문서 - 마이그레이션 전략](./01-DESIGN.md#데이터베이스-마이그레이션) 참고.

---

## 8. 프로덕션 배포

### 8.1 프로덕션 환경 변수 설정

```bash
NODE_ENV=production
LOG_LEVEL=warn
MASTER_API_KEY=<openssl rand -hex 32 로 만든 값>
TRACKING_BASE_URL=https://notifications.your-domain.com
```

### 8.2 SSL/TLS 설정 (Nginx + Let's Encrypt)

```bash
# certbot 설치
sudo apt install certbot python3-certbot-nginx

# 인증서 발급
sudo certbot --nginx -d notifications.your-domain.com

# 자동 갱신 크론 등록됨
```

### 8.3 PM2로 실행 (비 Docker)

```bash
npm install -g pm2

pm2 start src/index.js --name notification-server --instances max
pm2 startup  # 시스템 부팅 시 자동 시작
pm2 save
```

### 8.4 방화벽 설정

```bash
# UFW 기본 방화벽
sudo ufw allow 22/tcp   # SSH
sudo ufw allow 80/tcp   # HTTP
sudo ufw allow 443/tcp  # HTTPS
sudo ufw enable
```

### 8.5 로그 로테이션

`/etc/logrotate.d/notification-server` 파일을 생성합니다.

```
/var/log/notification-server/*.log {
  daily
  rotate 30
  compress
  delaycompress
  notifempty
  missingok
  copytruncate
}
```

---

## 9. 모니터링 스택 설치

Prometheus + Grafana로 메트릭 모니터링을 구축합니다.

### 9.1 모니터링 스택 실행

```bash
docker compose -f docker-compose.monitoring.yml up -d
```

세 개의 추가 컨테이너가 실행됩니다.

| 서비스 | 포트 | URL |
|--------|------|-----|
| Prometheus | 9090 | http://localhost:9090 |
| Grafana | 3001 | http://localhost:3001 |
| Node Exporter | 9100 | — |

### 9.2 Grafana 초기 로그인

```
URL: http://localhost:3001
ID: admin
PW: admin (최초 로그인 시 변경)
```

### 9.3 대시보드 Import

`grafana/dashboards/` 디렉토리에 사전 구성된 대시보드가 있습니다.

1. Grafana → Dashboards → Import
2. JSON 파일 업로드
3. 데이터 소스: Prometheus 선택

### 9.4 알림 규칙 설정

`grafana/alerts/` 디렉토리에 미리 설정된 알림 규칙이 있습니다.

| 알림 | 임계치 | 심각도 |
|------|--------|--------|
| 발송 실패율 초과 | 5% 이상 (5분 평균) | High |
| API 응답 시간 초과 | 2초 이상 (5분 평균) | Warning |
| 메모리 사용률 | 85% 이상 | Warning |
| Redis 연결 실패 | 1분 이상 | Critical |

---

## 10. 설치 확인 및 문제 해결

### 10.1 설치 확인 체크리스트

```bash
# 1. 서버 상태 확인
curl http://localhost:3000/healthz

# 2. 상세 헬스체크
curl http://localhost:3000/healthz/full | jq

# 3. 메트릭 조회
curl http://localhost:3000/metrics | head -20

# 4. API 문서 접근
curl http://localhost:3000/api/docs.json | jq '.info'

# 5. CLI로 상태 확인
npm run admin status
```

### 10.2 자주 발생하는 문제

#### 문제 1: `EADDRINUSE: 3000 포트 사용 중`

```bash
# 사용 중인 프로세스 확인
lsof -i :3000

# 다른 포트 사용
PORT=3001 npm start
```

#### 문제 2: `better-sqlite3 빌드 실패`

```bash
# Node.js 빌드 도구 설치
sudo apt install build-essential python3

# 재설치
npm rebuild better-sqlite3
```

#### 문제 3: Windows에서 한글 깨짐

Windows CMD의 인코딩 문제입니다.

```bash
# CMD에서 UTF-8 활성화
chcp 65001

# 또는 PowerShell 사용 권장
```

#### 문제 4: `Redis 연결 거부`

```bash
# Redis 서버 확인
redis-cli ping  # PONG 응답 필요

# Docker로 Redis 실행
docker run -d -p 6379:6379 redis:7-alpine
```

#### 문제 5: `SMS 발송 실패 - 403`

- NAVER Cloud SENS 발신번호 등록 상태 확인
- Access Key, Secret Key 재확인
- Service ID가 올바른 형식인지 확인 (`ncp:sms:kr:...`)

### 10.3 로그 확인

```bash
# 실시간 로그
tail -f logs/combined.log

# 에러 로그만
tail -f logs/error.log

# 특정 키워드 검색
grep "SMS 발송 실패" logs/combined.log
```

### 10.4 지원 및 도움말

- GitHub Issues: https://github.com/changgi/notification-server/issues
- 이메일: support@your-domain.com
- Swagger 문서: http://localhost:3000/api/docs

---

## 다음 단계

설치가 완료되었다면 다음 문서를 참고하세요.

- 📖 [사용 문서](./05-USAGE.md) — API 사용 방법, SDK 활용
- 🏗 [설계 문서](./01-DESIGN.md) — 시스템 아키텍처 이해
- 🚀 [인프라 문서](./03-INFRASTRUCTURE.md) — 확장 및 운영

---

*Soli Deo Gloria* 🙏
