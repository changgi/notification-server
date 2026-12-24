#!/bin/bash
# setup.sh - 최초 설치 스크립트

set -e

echo "📨 Notification Server v4 설치 시작"
echo "======================================"

# .env 파일 생성
if [ ! -f .env ]; then
  cp .env.example .env
  echo "✅ .env 파일 생성됨 - 실제 키 값을 입력해주세요"
else
  echo "ℹ️  .env 파일 이미 존재함"
fi

# 마스터 키 자동 생성
MASTER_KEY=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
sed -i.bak "s/change-me-to-a-strong-random-secret/$MASTER_KEY/" .env
echo "🔑 MASTER_API_KEY 자동 생성: ${MASTER_KEY:0:16}..."

# 디렉토리 생성
mkdir -p data logs nginx/ssl

# npm 설치
echo "📦 패키지 설치 중..."
npm install

echo ""
echo "======================================"
echo "✅ 설치 완료!"
echo ""
echo "1️⃣  .env 파일에서 NAVER_*, SMTP_*, 등 API 키를 설정하세요"
echo "2️⃣  서버 실행: npm start  (또는 개발: npm run dev)"
echo "3️⃣  Docker 실행: docker compose up -d"
echo ""
echo "📊 대시보드: http://localhost:3000/admin"
echo "❤️  헬스체크: http://localhost:3000/health"
echo ""
echo "첫 API Key 발급 (마스터 키 필요):"
echo "  curl -X POST http://localhost:3000/api/keys \\"
echo "    -H 'Authorization: Bearer $MASTER_KEY' \\"
echo "    -H 'Content-Type: application/json' \\"
echo "    -d '{\"name\":\"내 앱\",\"scopes\":[\"sms\",\"email\"]}'"
