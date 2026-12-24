# Dockerfile
FROM node:20-alpine

# 빌드 의존성 (better-sqlite3 네이티브 모듈 컴파일용)
RUN apk add --no-cache python3 make g++

WORKDIR /app

# 패키지 먼저 복사 (캐시 최적화)
COPY package*.json ./
RUN npm ci --omit=dev

# 소스 복사 (CLI·스크립트 포함: 컨테이너 안에서 npm run admin / npm run smoke 가능)
COPY src/ ./src/
COPY cli/ ./cli/
COPY scripts/ ./scripts/

# 데이터/로그 볼륨 마운트 포인트
RUN mkdir -p /app/data /app/logs

# 비루트 유저
RUN addgroup -S appgroup && adduser -S appuser -G appgroup \
 && chown -R appuser:appgroup /app
USER appuser

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://localhost:3000/health || exit 1

CMD ["node", "src/index.js"]
