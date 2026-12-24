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
git clone https://github.com/your-org/notification-server.git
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

`.env` 파일의 주요 설정 항목입니다.

### 5.1 서버 기본 설정

```bash
# 서버 포트 (기본 3000)
PORT=3000

# 실행 환경 (development | production | test)
NODE_ENV=development

# 서버 공개 URL (이메일 링크, 웹훅 URL 생성에 사용)
PUBLIC_URL=http://localhost:3000

# 로그 레벨 (error | warn | info | debug)
LOG_LEVEL=info
```

### 5.2 데이터베이스

```bash
# SQLite 파일 경로
DB_PATH=./data/notifications.db

# WAL 모드 활성화 (동시성 향상)
DB_WAL=true
```

### 5.3 Redis (Bull 큐용)

```bash
REDIS_HOST=localhost
REDIS_PORT=6379
REDIS_PASSWORD=
REDIS_DB=0
```

### 5.4 SMS 발송 (NAVER Cloud SENS)

```bash
NAVER_SENS_ACCESS_KEY=your-access-key
NAVER_SENS_SECRET_KEY=your-secret-key
NAVER_SENS_SERVICE_ID=ncp:sms:kr:...
NAVER_SENS_FROM=01012345678
```

가입 및 설정 방법은 [6.1 NAVER Cloud SENS](#61-naver-cloud-sens)를 참고하세요.

### 5.5 이메일 발송

#### 옵션 A: SMTP (Nodemailer)

```bash
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=your-email@gmail.com
SMTP_PASS=your-app-password
SMTP_FROM=noreply@your-domain.com
```

#### 옵션 B: SendGrid

```bash
SENDGRID_API_KEY=SG.your-api-key
SENDGRID_FROM=noreply@your-domain.com
```

#### 옵션 C: AWS SES

```bash
AWS_REGION=ap-northeast-2
AWS_ACCESS_KEY_ID=your-access-key
AWS_SECRET_ACCESS_KEY=your-secret-key
AWS_SES_FROM=noreply@your-domain.com
```

### 5.6 카카오 알림톡 (알리고)

```bash
ALIGO_API_KEY=your-api-key
ALIGO_USER_ID=your-user-id
ALIGO_SENDER_KEY=your-sender-key
ALIGO_SENDER=01012345678
```

### 5.7 API Key

```bash
# 마스터 API Key (관리자용, 초기 세팅)
MASTER_API_KEY=change-this-to-long-random-string-32chars

# 토큰 서명용 시크릿
API_SECRET=change-this-secret-for-hmac
```

### 5.8 AI (Claude API)

```bash
ANTHROPIC_API_KEY=sk-ant-...
AI_MODEL=claude-sonnet-4-20250514
```

### 5.9 CORS 및 Rate Limit

```bash
# CORS 허용 도메인 (콤마 구분)
CORS_ORIGINS=http://localhost:3000,https://your-domain.com

# 전역 Rate Limit (분당 요청 수)
RATE_LIMIT_WINDOW_MS=60000
RATE_LIMIT_MAX=600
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
4. `ANTHROPIC_API_KEY` 환경 변수 설정

---

## 7. 데이터베이스 초기화

서버 시작 시 모든 테이블이 자동으로 초기화됩니다. 수동 초기화가 필요한 경우:

### 7.1 자동 초기화

서버 시작 시 `index.js`에서 `init*Tables()` 함수들이 실행되어 **144개 테이블**을 생성합니다.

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
PUBLIC_URL=https://notifications.your-domain.com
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

- GitHub Issues: https://github.com/your-org/notification-server/issues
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
