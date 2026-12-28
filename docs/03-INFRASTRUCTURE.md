# 🚀 인프라 문서 (Infrastructure Document)

> Notification API Server v33 인프라 구성, 배포 전략, 운영 아키텍처

---

## 목차

1. [인프라 구성 개요](#1-인프라-구성-개요)
2. [Docker 컨테이너 구성](#2-docker-컨테이너-구성)
3. [Nginx 리버스 프록시](#3-nginx-리버스-프록시)
4. [Redis 큐 시스템](#4-redis-큐-시스템)
5. [Prometheus + Grafana 모니터링](#5-prometheus--grafana-모니터링)
6. [CI/CD 파이프라인](#6-cicd-파이프라인)
7. [로그 관리](#7-로그-관리)
8. [백업 및 복구](#8-백업-및-복구)
9. [보안 구성](#9-보안-구성)
10. [확장 및 로드 밸런싱](#10-확장-및-로드-밸런싱)

---

## 1. 인프라 구성 개요

### 1.1 프로덕션 배포 토폴로지

```
                    Internet
                       │
                       ▼
              ┌────────────────┐
              │  Load Balancer │ (선택적, 멀티 인스턴스 시)
              │   (Nginx/ALB)  │
              └────────┬───────┘
                       │
         ┌─────────────┼─────────────┐
         ▼             ▼             ▼
    ┌────────┐   ┌────────┐    ┌────────┐
    │ App 1  │   │ App 2  │    │ App 3  │ (Node.js 서버)
    └───┬────┘   └───┬────┘    └───┬────┘
        │            │             │
        └────────────┼─────────────┘
                     │
        ┌────────────┼────────────┐
        ▼            ▼            ▼
   ┌─────────┐  ┌─────────┐  ┌──────────┐
   │ SQLite  │  │  Redis  │  │ External │
   │   DB    │  │  Queue  │  │ Services │
   │ (공유)  │  │         │  │ (SENS)   │
   └─────────┘  └─────────┘  └──────────┘
                     │
                     ▼
              ┌──────────────┐
              │ Queue Worker │ (비동기 발송)
              │   Process    │
              └──────────────┘
```

### 1.2 최소/권장/엔터프라이즈 사양

| 항목 | 최소 (소규모) | 권장 (중규모) | 엔터프라이즈 |
|------|-------------|-------------|------------|
| CPU | 2 vCPU | 4 vCPU | 8+ vCPU |
| RAM | 2 GB | 8 GB | 16+ GB |
| 디스크 | 20 GB SSD | 100 GB SSD | 500 GB+ SSD |
| 네트워크 | 100 Mbps | 1 Gbps | 10 Gbps |
| 일일 발송량 | 1만 건 | 10만 건 | 100만+ 건 |

### 1.3 성능 — 간이 측정값

> ⚠️ 아래는 **개발용 기계(2 vCPU)에서 `npm run bench` 로 잰 값**입니다. 측정 프로그램과 테스트용 SMTP 수신 서버가
> 같은 기계에서 CPU 를 나눠 썼고, 메일은 외부로 나가지 않았습니다. 실제 서버의 한계치가 아니라
> "어느 경로가 느린지"와 "변경 전후 비교"를 보는 값입니다. 도입 전에는 대상 환경에서 직접 측정하세요.
> 이전 판에 있던 "500 RPS · 평균 45ms · 분당 5,000건" 표는 측정한 적이 없는 설계 목표여서 지웠습니다.

조건: 동시 요청 20, 경로마다 5초, 발송 이력 3만 건, Node 22, 큐 없이(직접 발송), SMTP 접속 재사용 끔.

| 경로 | 초당 처리 | 응답 시간 p50 | p95 |
|------|-----------|---------------|-----|
| `GET /healthz` | 3,900 | 3.9ms | 10.2ms |
| `GET /api/templates` | 3,347 | 5.3ms | 9.6ms |
| `GET /api/logs?limit=20` | 888 | 21.8ms | 26.0ms |
| `GET /api/contacts?limit=50` | 1,789 | 10.6ms | 13.8ms |
| `GET /api/analytics/summary` | 2,747 | 6.5ms | 10.8ms |
| `GET /api/sla/status` | 2,818 | 6.3ms | 12.8ms |
| `POST /api/email/send` | 182 (분당 약 1만 통) | 105ms | 128ms |
| `POST /api/email/send-template` | 185 | 105ms | 122ms |

같은 기계에서 다시 재면 ±20% 정도 흔들립니다. `SMTP_POOL=true` 로 SMTP 접속을 재사용하면 이메일 발송이 초당 약 225건이었습니다.

**메모리.** 서버 프로세스는 시작 직후 약 150MB, 부하가 걸리면 310~340MB 에서 멈췄습니다. 조회 39만 건, 발송 2만 8천 건(수신자가 모두 다름)을
연달아 보내는 동안 계속 늘지는 않았습니다 (`BENCH_ROUNDS` 로 되풀이). 몇 시간 단위의 장시간 부하는 재지 않았습니다.

**발송 이력이 30만 건일 때** 요청 한 번에 걸리는 시간 (서버 안에서 한 번씩 호출):

| 경로 | 이전 | 이후 |
|------|------|------|
| `GET /api/custom-metrics/evaluate` | 218ms | 23ms |
| `GET /api/logs/stats/summary` | 207ms | 23ms |
| `GET /api/widgets/dashboard` | 148ms | 12ms |
| `GET /api/metrics/summary` | 132ms | 23ms |
| `GET /api/billing-v2/dashboard` | 100ms | 23ms |
| "실패한 발송만" 건수 세기 | 92ms | 0.7ms |
| `GET /api/logs` (필터 없음) | 9ms | 9ms |

서버는 한 번에 한 조회만 처리하므로, 100ms 짜리 조회는 그동안 다른 모든 요청을 100ms 기다리게 합니다.
인증된 `GET` 경로 158개를 같은 조건에서 한 번씩 호출했을 때 위 표의 경로 말고는 모두 10ms 아래였습니다.

알아 둘 것:

- **발송 처리량은 메일 서버가 정합니다.** 위 값은 같은 기계의 테스트용 SMTP 서버로 보낸 것이라 네트워크·상대 서버의 지연이 없습니다.
  실제로는 메일 서버의 응답 시간과 초당 허용량이 상한입니다.
- **목록 조회는 이력이 쌓일수록 느려집니다.** `GET /api/logs` 는 페이지 정보의 전체 건수를 매번 세기 때문에(색인만 읽지만 건수에 비례),
  발송 이력 2천 건에서 초당 1,845건이던 것이 3만 건에서 888건이 됐습니다. 30만 건에서는 건수 세기에만 6ms 가 듭니다.
  수백만 건이 되면 보존 기간을 두거나 전체 건수 계산을 빼야 합니다.
- **이미 운영 중인 DB 는 처음 한 번 시작이 느릴 수 있습니다.** 발송 이력에 색인 네 개를 새로 만듭니다 (이력이 많을수록 오래 걸림).
- **일간 한도 확인은 그 테넌트의 "오늘" 발송 건수에 비례합니다.** 하루 수십만 건을 보내는 테넌트는 발송마다 이 비용이 커집니다.
- **프로세스 하나가 CPU 하나를 씁니다.** SQLite 는 쓰기를 한 번에 하나씩 처리하므로 서버를 여러 대로 늘려도 쓰기 처리량은 늘지 않습니다.
- SMS·알림톡 발송, 큐 모드(Redis + 워커), 동시 접속 수백 이상, 장시간 부하에서의 메모리 증가는 측정하지 않았습니다.

---

## 2. Docker 컨테이너 구성

### 2.1 docker-compose.yml 구조

```yaml
version: '3.8'

services:
  # 메인 애플리케이션
  app:
    build: .
    ports:
      - "3000:3000"
    environment:
      - NODE_ENV=production
      - REDIS_URL=redis://redis:6379
      - DB_PATH=/app/data/notifications.db
    volumes:
      - ./data:/app/data
      - ./logs:/app/logs
      - ./exports:/app/exports
      - ./plugins:/app/plugins
    depends_on:
      - redis
    restart: unless-stopped
    healthcheck:
      test: ["CMD", "wget", "-q", "--spider", "http://localhost:3000/healthz"]
      interval: 30s
      timeout: 10s
      retries: 3

  # Redis (Bull 큐용)
  redis:
    image: redis:7-alpine
    ports:
      - "6379:6379"
    volumes:
      - redis_data:/data
    command: redis-server --appendonly yes --maxmemory 512mb --maxmemory-policy allkeys-lru
    restart: unless-stopped

  # Nginx (리버스 프록시)
  nginx:
    image: nginx:alpine
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./nginx/nginx.conf:/etc/nginx/nginx.conf:ro
      - ./nginx/ssl:/etc/nginx/ssl:ro
    depends_on:
      - app
    restart: unless-stopped

volumes:
  redis_data:
```

### 2.2 Dockerfile 구성

```dockerfile
# 1단계: 빌드 환경
FROM node:20-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci --only=production
COPY . .

# 2단계: 실행 환경
FROM node:20-alpine
WORKDIR /app

# 시스템 패키지
RUN apk add --no-cache tini tzdata curl

# 한국 시간대 설정
ENV TZ=Asia/Seoul

# 빌드 결과 복사
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/src ./src
COPY --from=builder /app/sdk ./sdk
COPY --from=builder /app/cli ./cli
COPY --from=builder /app/package.json ./

# 비root 사용자로 실행
RUN addgroup -g 1001 -S nodejs && \
    adduser -S nodejs -u 1001
USER nodejs

# 작업 디렉토리
RUN mkdir -p /app/data /app/logs /app/exports

EXPOSE 3000

# tini를 PID 1로 사용 (좀비 프로세스 방지)
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "src/index.js"]
```

### 2.3 멀티 스테이지 빌드 이점

- 최종 이미지 크기: ~150MB (vs 일반 빌드 ~400MB)
- 빌드 도구(build-essential) 런타임 제외
- 보안: 불필요한 패키지 미포함

### 2.4 컨테이너 리소스 제한

```yaml
services:
  app:
    deploy:
      resources:
        limits:
          cpus: '2.0'
          memory: 2G
        reservations:
          cpus: '1.0'
          memory: 1G
```

---

## 3. Nginx 리버스 프록시

### 3.1 nginx.conf 주요 설정

```nginx
worker_processes auto;
worker_rlimit_nofile 65535;

events {
  worker_connections 4096;
  use epoll;
  multi_accept on;
}

http {
  include mime.types;
  default_type application/octet-stream;

  # 로그 형식
  log_format main '$remote_addr - $remote_user [$time_local] "$request" '
                   '$status $body_bytes_sent "$http_referer" '
                   '"$http_user_agent" "$http_x_forwarded_for" '
                   'rt=$request_time uct="$upstream_connect_time"';

  access_log /var/log/nginx/access.log main buffer=32k flush=5s;
  error_log  /var/log/nginx/error.log warn;

  # 성능 튜닝
  sendfile on;
  tcp_nopush on;
  tcp_nodelay on;
  keepalive_timeout 65;
  client_max_body_size 10M;

  # 압축
  gzip on;
  gzip_vary on;
  gzip_min_length 1024;
  gzip_types application/json application/javascript text/css text/plain;

  # Rate Limiting (Nginx 레벨, 추가 방어선)
  limit_req_zone $binary_remote_addr zone=api_limit:10m rate=100r/s;
  limit_req_zone $binary_remote_addr zone=auth_limit:10m rate=10r/s;

  # 업스트림 정의
  upstream notification_backend {
    least_conn;
    server app:3000 max_fails=3 fail_timeout=30s;
    # 멀티 인스턴스:
    # server app2:3000 max_fails=3 fail_timeout=30s;
    # server app3:3000 max_fails=3 fail_timeout=30s;
    keepalive 32;
  }

  # HTTP → HTTPS 리다이렉트
  server {
    listen 80;
    server_name notifications.example.com;
    return 301 https://$server_name$request_uri;
  }

  # HTTPS 서버
  server {
    listen 443 ssl http2;
    server_name notifications.example.com;

    # SSL 인증서
    ssl_certificate /etc/nginx/ssl/fullchain.pem;
    ssl_certificate_key /etc/nginx/ssl/privkey.pem;

    # SSL 성능
    ssl_session_timeout 1d;
    ssl_session_cache shared:MozSSL:10m;
    ssl_session_tickets off;

    # 모던 TLS 설정
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers 'ECDHE+AESGCM:ECDHE+CHACHA20:DHE+AESGCM:DHE+CHACHA20';
    ssl_prefer_server_ciphers off;

    # OCSP Stapling
    ssl_stapling on;
    ssl_stapling_verify on;

    # HSTS
    add_header Strict-Transport-Security "max-age=63072000" always;

    # 보안 헤더
    add_header X-Frame-Options "SAMEORIGIN" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header X-XSS-Protection "1; mode=block" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;

    # API 라우트
    location /api/ {
      limit_req zone=api_limit burst=50 nodelay;
      
      proxy_pass http://notification_backend;
      proxy_http_version 1.1;
      proxy_set_header Host $host;
      proxy_set_header X-Real-IP $remote_addr;
      proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
      proxy_set_header X-Forwarded-Proto $scheme;
      
      proxy_connect_timeout 10s;
      proxy_send_timeout 60s;
      proxy_read_timeout 60s;
    }

    # SSE 엔드포인트 (긴 연결)
    location /api/sse {
      proxy_pass http://notification_backend;
      proxy_http_version 1.1;
      proxy_set_header Connection "";
      proxy_buffering off;
      proxy_cache off;
      proxy_read_timeout 24h;
    }

    # WebSocket
    location /socket.io/ {
      proxy_pass http://notification_backend;
      proxy_http_version 1.1;
      proxy_set_header Upgrade $http_upgrade;
      proxy_set_header Connection "upgrade";
      proxy_read_timeout 3600s;
    }

    # 정적 자산 (대시보드)
    location /admin {
      proxy_pass http://notification_backend;
      expires 1h;
      add_header Cache-Control "public, immutable";
    }

    # 헬스체크 (Rate Limit 제외)
    location /healthz {
      proxy_pass http://notification_backend;
      access_log off;
    }
  }
}
```

### 3.2 SSL/TLS 인증서

#### Let's Encrypt 자동 발급/갱신

```bash
# 인증서 발급
certbot certonly --webroot -w /var/www/certbot \
  -d notifications.example.com \
  --email admin@example.com \
  --agree-tos --non-interactive

# 자동 갱신 크론 (Let's Encrypt 기본 90일 유효)
0 3 * * * certbot renew --quiet && systemctl reload nginx
```

---

## 4. Redis 큐 시스템

### 4.1 Redis 구성

```bash
# redis.conf 주요 설정
maxmemory 512mb
maxmemory-policy allkeys-lru
appendonly yes
appendfsync everysec

# 보안
requirepass your-strong-password-here
protected-mode yes
```

### 4.2 Bull 큐 아키텍처

```
producer (API 서버)
    │
    │ add job
    ▼
┌──────────┐
│  Redis   │ ← 작업 저장
└────┬─────┘
     │
     │ pick job
     ▼
consumer (Worker 프로세스)
    │
    ├─ SMS 발송 (NAVER SENS)
    ├─ 이메일 발송 (SMTP)
    └─ 카카오 발송 (알리고)
```

### 4.3 큐 종류

| 큐 이름 | 용도 | 동시 실행 |
|--------|------|----------|
| `sms-queue` | SMS 발송 | 5 |
| `email-queue` | 이메일 발송 | 10 |
| `kakao-queue` | 카카오 발송 | 3 |
| `broadcast-queue` | 대량 발송 배치 | 2 |
| `retry-queue` | 재시도 | 5 |

### 4.4 Worker 별도 프로세스로 분리

```bash
# 프로덕션에서 권장
# 메인 서버
PORT=3000 node src/index.js

# Worker 서버 (별도)
WORKER_MODE=true node src/index.js
```

---

## 5. Prometheus + Grafana 모니터링

### 5.1 docker-compose.monitoring.yml

```yaml
services:
  prometheus:
    image: prom/prometheus:latest
    ports:
      - "9090:9090"
    volumes:
      - ./prometheus/prometheus.yml:/etc/prometheus/prometheus.yml
      - prometheus_data:/prometheus
    command:
      - '--config.file=/etc/prometheus/prometheus.yml'
      - '--storage.tsdb.retention.time=30d'

  grafana:
    image: grafana/grafana:latest
    ports:
      - "3001:3000"
    environment:
      - GF_SECURITY_ADMIN_PASSWORD=admin
      - GF_USERS_ALLOW_SIGN_UP=false
    volumes:
      - grafana_data:/var/lib/grafana
      - ./grafana/dashboards:/var/lib/grafana/dashboards
      - ./grafana/provisioning:/etc/grafana/provisioning

  node_exporter:
    image: prom/node-exporter:latest
    ports:
      - "9100:9100"

volumes:
  prometheus_data:
  grafana_data:
```

### 5.2 Prometheus 스크래핑 설정

```yaml
# prometheus/prometheus.yml
global:
  scrape_interval: 15s
  evaluation_interval: 15s

scrape_configs:
  - job_name: 'notification-server'
    metrics_path: '/metrics'
    static_configs:
      - targets: ['app:3000']

  - job_name: 'node'
    static_configs:
      - targets: ['node_exporter:9100']
```

### 5.3 주요 메트릭 (prom-client)

```javascript
// src/metrics/metricsService.js에서 자동 수집

// 카운터
http_requests_total{method, route, status}
notifications_sent_total{channel, status}
queue_jobs_total{queue, status}

// 히스토그램
http_request_duration_seconds{method, route}
notification_send_duration_seconds{channel}

// 게이지
queue_active_jobs{queue}
queue_waiting_jobs{queue}
active_subscriptions
```

### 5.4 기본 Grafana 대시보드

프로젝트에 포함된 대시보드:

| 대시보드 | 패널 | 용도 |
|---------|------|------|
| 개요 | 6 | 전체 시스템 상태 |
| HTTP API | 8 | 요청 수, 응답 시간, 에러율 |
| 알림 발송 | 10 | 채널별 발송 통계 |
| 큐 상태 | 6 | Bull 큐 메트릭 |
| 시스템 리소스 | 12 | CPU, 메모리, 디스크, 네트워크 |

### 5.5 알림 규칙

```yaml
# grafana/provisioning/alerting/rules.yml

groups:
  - name: notification-server
    rules:
      - alert: HighErrorRate
        expr: rate(http_requests_total{status=~"5.."}[5m]) > 0.05
        for: 5m
        labels:
          severity: critical
        annotations:
          summary: "에러율 5% 초과"

      - alert: HighResponseTime
        expr: histogram_quantile(0.95, rate(http_request_duration_seconds_bucket[5m])) > 2
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: "P95 응답 시간 2초 초과"

      - alert: QueueBacklog
        expr: queue_waiting_jobs > 10000
        for: 10m
        labels:
          severity: warning
        annotations:
          summary: "큐 적체 1만 건 초과"
```

---

## 6. CI/CD 파이프라인

### 6.1 GitHub Actions 워크플로우

```yaml
# .github/workflows/deploy.yml
name: Build and Deploy

on:
  push:
    branches: [main]
  pull_request:
    branches: [main]

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      
      - uses: actions/setup-node@v4
        with:
          node-version: '20'
          cache: 'npm'
      
      - run: npm ci
      - run: npm run lint
      - run: npm test
      
      - name: Upload coverage
        uses: codecov/codecov-action@v3

  build:
    needs: test
    if: github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      
      - name: Build Docker image
        run: |
          docker build -t ghcr.io/changgi/notification-server:${{ github.sha }} .
          docker tag ghcr.io/changgi/notification-server:${{ github.sha }} \
                     ghcr.io/changgi/notification-server:latest
      
      - name: Push to Registry
        run: |
          echo ${{ secrets.GITHUB_TOKEN }} | docker login ghcr.io -u ${{ github.actor }} --password-stdin
          docker push ghcr.io/changgi/notification-server:${{ github.sha }}
          docker push ghcr.io/changgi/notification-server:latest

  deploy:
    needs: build
    if: github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    steps:
      - name: Deploy to Production
        uses: appleboy/ssh-action@v1
        with:
          host: ${{ secrets.PROD_HOST }}
          username: ${{ secrets.PROD_USER }}
          key: ${{ secrets.SSH_KEY }}
          script: |
            cd /opt/notification-server
            docker compose pull
            docker compose up -d --no-deps app
            docker system prune -f
```

### 6.2 배포 전략

#### Rolling Update (기본)

```bash
# 무중단 배포 (단일 인스턴스)
docker compose pull
docker compose up -d --no-deps --scale app=2 app  # 일시적 2개 실행
# 헬스체크 후
docker compose up -d --no-deps --scale app=1 app  # 1개로 축소
```

#### Blue-Green Deployment (멀티 인스턴스)

```
Blue (현재 운영)  ←── Nginx 라우팅 100%
Green (신규 배포) ←── 테스트 트래픽

→ 검증 완료 후 ←

Blue (이전 버전)  ←── Nginx 라우팅 0% (대기)
Green (운영)     ←── Nginx 라우팅 100%
```

---

## 7. 로그 관리

### 7.1 로그 구조

```
logs/
├── combined.log        # 모든 로그 (Info 이상)
├── error.log           # 에러 로그만
├── access.log          # HTTP 액세스 로그
├── security.log        # 인증 관련
└── archive/
    └── YYYYMMDD/       # 일별 로테이션
```

### 7.2 Winston 설정

```javascript
// src/utils/logger.js 구성
const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  transports: [
    // 콘솔 (개발용)
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.simple()
      ),
    }),
    
    // 파일 로테이션
    new DailyRotateFile({
      filename: 'logs/combined-%DATE%.log',
      datePattern: 'YYYY-MM-DD',
      maxSize: '20m',
      maxFiles: '30d',
    }),
    
    // 에러 전용
    new DailyRotateFile({
      filename: 'logs/error-%DATE%.log',
      level: 'error',
      datePattern: 'YYYY-MM-DD',
      maxSize: '10m',
      maxFiles: '60d',
    }),
  ],
});
```

### 7.3 중앙 로그 수집 (선택)

#### ELK Stack (대규모)

```
Node.js 앱
    │ winston-elasticsearch
    ▼
Elasticsearch
    │
    ▼
Kibana (시각화)
```

#### Loki (경량)

```
Node.js 앱
    │ Promtail
    ▼
Grafana Loki
    │
    ▼
Grafana (통합 조회)
```

---

## 8. 백업 및 복구

### 8.1 백업 전략

| 항목 | 주기 | 보관 기간 | 방식 |
|------|------|----------|------|
| SQLite DB | 일 1회 (새벽 3시) | 30일 | `.bak` 파일 |
| 로그 파일 | 일 1회 | 30-60일 | 압축 아카이브 |
| 템플릿 | 주 1회 | 90일 | JSON 내보내기 |
| 설정 파일 | 변경 시 | 영구 | Git 버전 관리 |

### 8.2 백업 스크립트

```bash
#!/bin/bash
# /opt/notification-server/backup.sh

DATE=$(date +%Y%m%d_%H%M%S)
BACKUP_DIR="/backups/notification-server"
DB_PATH="/opt/notification-server/data/notifications.db"

mkdir -p $BACKUP_DIR

# SQLite 백업 (WAL 모드에서도 안전)
sqlite3 $DB_PATH ".backup $BACKUP_DIR/db_$DATE.bak"

# 압축
gzip $BACKUP_DIR/db_$DATE.bak

# 30일 지난 백업 삭제
find $BACKUP_DIR -name "db_*.bak.gz" -mtime +30 -delete

# S3 업로드 (선택)
aws s3 cp $BACKUP_DIR/db_$DATE.bak.gz s3://your-backup-bucket/
```

### 8.3 복구 절차

```bash
# 1. 서버 중지
docker compose stop app

# 2. 현재 DB 이름 변경
mv data/notifications.db data/notifications.db.broken

# 3. 백업에서 복원
gunzip -c /backups/db_20260301_030000.bak.gz > data/notifications.db

# 4. 권한 설정
chmod 644 data/notifications.db

# 5. 서버 재시작
docker compose start app

# 6. 헬스체크
curl http://localhost:3000/healthz/full
```

### 8.4 재난 복구 (DR)

| 시나리오 | 대응 시간 | 데이터 손실 |
|---------|----------|-----------|
| 단일 서버 장애 | 30분 | 0 (이중화 시) |
| 데이터 센터 장애 | 2시간 | 24시간 (일일 백업) |
| 완전 복구 | 4시간 | 24시간 |

---

## 9. 보안 구성

### 9.1 네트워크 보안

```
Internet
   │
   ▼
┌─────────────┐
│  WAF        │ (CloudFlare, AWS WAF 등 선택)
└─────┬───────┘
      ▼
┌─────────────┐
│  방화벽     │ (UFW, Security Group)
│  ─────────  │
│  22  (SSH)  │ ← IP 화이트리스트
│  80  (HTTP) │ ← 전체 개방
│  443 (HTTPS)│ ← 전체 개방
│  6379 (차단)│ ← 외부 차단
│  3306 (차단)│ ← 외부 차단
└─────┬───────┘
      ▼
 내부 네트워크
```

### 9.2 컨테이너 보안

```dockerfile
# 비root 사용자 실행
RUN addgroup -g 1001 -S nodejs && adduser -S nodejs -u 1001
USER nodejs

# 읽기 전용 파일시스템 (선택)
docker run --read-only --tmpfs /tmp --tmpfs /app/logs ...

# 능력 제한
docker run --cap-drop=ALL --cap-add=NET_BIND_SERVICE ...
```

### 9.3 시크릿 관리

| 환경 | 권장 방식 |
|------|----------|
| 개발 | `.env` 파일 (Git 제외) |
| 스테이징 | Docker secrets |
| 프로덕션 | AWS Secrets Manager / HashiCorp Vault |

```yaml
# docker-compose.secrets.yml
services:
  app:
    secrets:
      - api_secret
      - smtp_password
    environment:
      - API_SECRET_FILE=/run/secrets/api_secret

secrets:
  api_secret:
    file: ./secrets/api_secret.txt
```

### 9.4 보안 감사 체크리스트

- [ ] 모든 HTTP 트래픽 HTTPS 리다이렉트
- [ ] TLS 1.2 이상만 허용
- [ ] Strong Cipher Suite 설정
- [ ] HSTS 헤더 적용
- [ ] CSP 정책 설정
- [ ] 의존성 취약점 점검 (`npm audit`)
- [ ] 이미지 취약점 스캔 (Trivy, Snyk)
- [ ] 비root 컨테이너 실행
- [ ] 시크릿 외부 저장소 사용
- [ ] 방화벽 최소 포트만 개방
- [ ] 정기 백업 검증
- [ ] 감사 로그 활성화

---

## 10. 확장 및 로드 밸런싱

### 10.1 수평 확장 아키텍처

```
                  Load Balancer
                  ┌──────────┐
                  │ Nginx LB │
                  └─────┬────┘
                        │
         ┌──────────────┼──────────────┐
         ▼              ▼              ▼
   ┌────────┐     ┌────────┐      ┌────────┐
   │ Node 1 │     │ Node 2 │      │ Node 3 │
   └───┬────┘     └───┬────┘      └───┬────┘
       │              │                │
       └──────────────┼────────────────┘
                      │
            ┌─────────┴──────────┐
            ▼                    ▼
       ┌─────────┐          ┌─────────┐
       │PostgreSQL│          │ Redis   │
       │ (Master) │          │ Cluster │
       └────┬─────┘          └─────────┘
            │ (Replication)
            ▼
       ┌─────────┐
       │PostgreSQL│
       │ (Read   │
       │ Replica)│
       └─────────┘
```

### 10.2 확장 시 필수 변경

**SQLite → PostgreSQL 전환 필요** (여러 인스턴스 공유 DB 필수)

```javascript
// 드라이버 교체 (예시)
// before: const db = require('better-sqlite3')('file.db');
// after:
const { Pool } = require('pg');
const pool = new Pool({
  host: 'postgres-master',
  database: 'notifications',
  user: 'app_user',
  password: process.env.DB_PASSWORD,
  max: 20,  // 연결 풀
});
```

### 10.3 세션 공유 (Redis)

```javascript
// Express 세션을 Redis에 저장
const session = require('express-session');
const RedisStore = require('connect-redis').default;

app.use(session({
  store: new RedisStore({ client: redisClient }),
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: { secure: true, maxAge: 86400000 },
}));
```

### 10.4 Sticky Session (선택)

SSE/WebSocket 연결 유지를 위해 Sticky Session이 필요할 수 있습니다.

```nginx
upstream notification_backend {
  ip_hash;  # 같은 IP는 같은 서버로 라우팅
  server app1:3000;
  server app2:3000;
  server app3:3000;
}
```

### 10.5 Auto Scaling (Kubernetes)

```yaml
# k8s/hpa.yml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: notification-server-hpa
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: notification-server
  minReplicas: 2
  maxReplicas: 10
  metrics:
    - type: Resource
      resource:
        name: cpu
        target:
          type: Utilization
          averageUtilization: 70
    - type: Resource
      resource:
        name: memory
        target:
          type: Utilization
          averageUtilization: 80
```

---

## 운영 체크리스트

### 일일 점검

- [ ] 헬스체크 응답 확인 (`/healthz/full`)
- [ ] 에러 로그 리뷰
- [ ] 큐 적체 확인 (`queue_waiting_jobs`)
- [ ] 디스크 사용률 (<80%)

### 주간 점검

- [ ] Grafana 대시보드 검토
- [ ] 발송 통계 및 전달률
- [ ] 보안 알림 검토
- [ ] 백업 파일 검증

### 월간 점검

- [ ] 의존성 업데이트 (`npm audit`, `npm outdated`)
- [ ] SSL 인증서 만료 확인
- [ ] 성능 벤치마크 — 대상 환경에서 `npm run bench` 와 실제 메일 서버로 측정 (개발용 기계의 간이 측정값은 1.3절)
- [ ] 장애 훈련 (DR Drill)

---

## 관련 문서

- 🏗 [설계 문서](./01-DESIGN.md) — 시스템 아키텍처 배경
- 📦 [설치 문서](./04-INSTALLATION.md) — 초기 설치
- 📖 [사용 문서](./05-USAGE.md) — 운영 명령어

---

*Soli Deo Gloria* 🙏
