// src/realtime/socketServer.js
const { Server } = require('socket.io');
const db         = require('../db/database');
const logger     = require('../utils/logger');

let io = null;

// ── 이벤트 타입 상수 ──────────────────────────
const EVENTS = {
  // 서버 → 클라이언트
  SEND_LOG:      'send:log',       // 새 발송 기록
  SEND_UPDATE:   'send:update',    // 발송 상태 변경
  STATS_UPDATE:  'stats:update',   // 실시간 통계 갱신
  ALERT:         'alert',          // 서버 경고 알림
  JOB_UPDATE:    'job:update',     // 예약 작업 상태 변경
  // 클라이언트 → 서버
  SUBSCRIBE:     'subscribe',      // 채널 구독
  UNSUBSCRIBE:   'unsubscribe',
  PING:          'ping',
};

// ── 실시간 통계 캐시 ──────────────────────────
let statsCache = null;
let statsTick  = 0;

function buildStats() {
  const today = new Date().toISOString().slice(0, 10);
  const rows   = db.prepare(`
    SELECT type, status, COUNT(*) as cnt
    FROM send_logs
    WHERE date(created_at) = ?
    GROUP BY type, status
  `).all(today);

  const scheduled = db.prepare(`
    SELECT COUNT(*) as cnt FROM scheduled_jobs WHERE status = 'pending'
  `).get();

  const stats = {
    today: { total: 0, success: 0, failed: 0, pending: 0, sms: 0, email: 0, kakao: 0 },
    scheduled: scheduled.cnt,
    ts: Date.now(),
  };

  rows.forEach(r => {
    stats.today.total  += r.cnt;
    stats.today[r.status] = (stats.today[r.status] || 0) + r.cnt;
    const typeKey = r.type?.toLowerCase();
    if (typeKey) stats.today[typeKey] = (stats.today[typeKey] || 0) + r.cnt;
  });

  stats.today.successRate = stats.today.total > 0
    ? ((stats.today.success / stats.today.total) * 100).toFixed(1)
    : '0.0';

  statsCache = stats;
  return stats;
}

// ── Socket.io 초기화 ──────────────────────────
function initSocketServer(httpServer) {
  io = new Server(httpServer, {
    cors: {
      origin: process.env.SOCKET_CORS_ORIGIN || '*',
      methods: ['GET', 'POST'],
    },
    path: '/socket.io',
  });

  // ── 인증 미들웨어 (API Key 검증) ──
  io.use((socket, next) => {
    const apiKey = socket.handshake.auth?.apiKey || socket.handshake.query?.apiKey;

    // 개발 모드에서는 key 없어도 허용
    if (process.env.NODE_ENV === 'development' && !apiKey) return next();

    const MASTER = process.env.MASTER_API_KEY;
    if (!apiKey || (apiKey !== MASTER && !verifyApiKey(apiKey))) {
      return next(new Error('WebSocket 인증 실패: 유효하지 않은 API Key'));
    }
    socket.apiKey = apiKey;
    next();
  });

  io.on('connection', (socket) => {
    const clientId = socket.id.slice(0, 8);
    logger.info(`[WS] 클라이언트 연결: ${clientId} (총 ${io.engine.clientsCount}명)`);

    // 연결 직후 현재 통계 전송
    socket.emit(EVENTS.STATS_UPDATE, buildStats());

    // ── 구독 처리 ──
    socket.on(EVENTS.SUBSCRIBE, (channels = []) => {
      channels.forEach(ch => {
        socket.join(ch);
        logger.debug(`[WS] ${clientId} 구독: ${ch}`);
      });
      socket.emit('subscribed', { channels });
    });

    socket.on(EVENTS.UNSUBSCRIBE, (channels = []) => {
      channels.forEach(ch => socket.leave(ch));
    });

    // ── Ping/Pong ──
    socket.on(EVENTS.PING, () => socket.emit('pong', { ts: Date.now() }));

    socket.on('disconnect', (reason) => {
      logger.info(`[WS] 클라이언트 해제: ${clientId} (${reason})`);
    });

    socket.on('error', (err) => {
      logger.error(`[WS] 소켓 에러: ${clientId}`, { error: err.message });
    });
  });

  // ── 주기적 통계 브로드캐스트 (5초) ──
  setInterval(() => {
    if (io.engine.clientsCount === 0) return;
    statsTick++;
    const stats = buildStats();
    io.emit(EVENTS.STATS_UPDATE, stats);

    // 30초마다 최근 10건 이력도 함께 전송
    if (statsTick % 6 === 0) {
      const recent = db.prepare(`
        SELECT id, type, provider, status, recipient, subject, error_msg, created_at
        FROM send_logs ORDER BY id DESC LIMIT 10
      `).all();
      io.emit('logs:recent', recent);
    }
  }, 5000);

  logger.info('[WS] Socket.io 서버 초기화 완료');
  return io;
}

// ── 외부 호출용 이벤트 발송 함수들 ──────────────

/** 새 발송 기록 브로드캐스트 */
function emitSendLog(logData) {
  if (!io) return;
  io.emit(EVENTS.SEND_LOG, { ...logData, ts: Date.now() });
  // 유형별 룸에도 전송
  if (logData.type) io.to(logData.type.toLowerCase()).emit(EVENTS.SEND_LOG, logData);
}

/** 발송 상태 변경 브로드캐스트 */
function emitSendUpdate(logId, update) {
  if (!io) return;
  io.emit(EVENTS.SEND_UPDATE, { logId, ...update, ts: Date.now() });
}

/** 예약 작업 상태 변경 */
function emitJobUpdate(jobId, update) {
  if (!io) return;
  io.to('schedule').emit(EVENTS.JOB_UPDATE, { jobId, ...update, ts: Date.now() });
}

/** 서버 경고 알림 */
function emitAlert({ level = 'warn', title, message }) {
  if (!io) return;
  io.emit(EVENTS.ALERT, { level, title, message, ts: Date.now() });
}

/** 강제 통계 갱신 브로드캐스트 */
function emitStatsNow() {
  if (!io) return;
  io.emit(EVENTS.STATS_UPDATE, buildStats());
}

// API Key 검증 헬퍼 (apiKeyAuth 순환 의존 방지)
function verifyApiKey(rawKey) {
  try {
    const crypto = require('crypto');
    const hash   = crypto.createHash('sha256').update(rawKey).digest('hex');
    const row    = db.prepare(`
      SELECT id FROM api_keys WHERE key_hash = ? AND is_active = 1
        AND (expires_at IS NULL OR expires_at > datetime('now','localtime'))
    `).get(hash);
    return !!row;
  } catch { return false; }
}

function getIo() { return io; }

module.exports = {
  initSocketServer, getIo,
  emitSendLog, emitSendUpdate, emitJobUpdate, emitAlert, emitStatsNow,
  EVENTS,
};
