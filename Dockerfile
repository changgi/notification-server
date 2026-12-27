# Dockerfile
# 2단계 빌드: 네이티브 모듈(better-sqlite3)을 컴파일하는 도구는 빌드 단계에만 두고, 실행 이미지에는 넣지 않는다.

# ── 1단계: 운영 의존성 설치 ─────────────────────────────
FROM node:20-alpine AS deps
RUN apk add --no-cache python3 make g++
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

# ── 2단계: 실행 이미지 ──────────────────────────────────
FROM node:20-alpine
ENV NODE_ENV=production
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY package*.json ./
# CLI·스크립트 포함: 컨테이너 안에서 npm run admin / npm run smoke 가능
COPY src/ ./src/
COPY cli/ ./cli/
COPY scripts/ ./scripts/

# 데이터·로그·플러그인 디렉터리, 비루트 사용자
RUN mkdir -p /app/data /app/logs /app/plugins \
 && addgroup -S appgroup && adduser -S appuser -G appgroup \
 && chown -R appuser:appgroup /app/data /app/logs /app/plugins
USER appuser

EXPOSE 3000

# PORT 를 바꿔 띄워도 맞는 포트를 본다
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-3000}/healthz" > /dev/null || exit 1

CMD ["node", "src/index.js"]
