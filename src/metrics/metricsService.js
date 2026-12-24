// src/metrics/metricsService.js
const client = require('prom-client');
const db     = require('../db/database');
const logger = require('../utils/logger');

// ── 기본 설정 ────────────────────────────────
const register = new client.Registry();

// Node.js 기본 메트릭 (CPU, 메모리, GC 등)
client.collectDefaultMetrics({
  register,
  prefix: 'notification_',
  gcDurationBuckets: [0.001, 0.01, 0.1, 1, 2, 5],
});

// ── 커스텀 메트릭 정의 ───────────────────────

/** 발송 요청 총 건수 (Counter) */
const sendTotal = new client.Counter({
  name:    'notification_send_total',
  help:    '총 발송 요청 건수',
  labelNames: ['type', 'provider', 'status'],
  registers: [register],
});

/** 발송 소요 시간 (Histogram) */
const sendDuration = new client.Histogram({
  name:    'notification_send_duration_seconds',
  help:    '발송 API 처리 소요 시간 (초)',
  labelNames: ['type', 'provider'],
  buckets: [0.05, 0.1, 0.3, 0.5, 1, 2, 5, 10],
  registers: [register],
});

/** 현재 큐 대기 건수 (Gauge) */
const queueSize = new client.Gauge({
  name:    'notification_queue_size',
  help:    '큐 대기 중인 작업 건수',
  labelNames: ['queue', 'status'],
  registers: [register],
});

/** API Key별 분당 요청 수 (Gauge) */
const apiKeyRpm = new client.Gauge({
  name:    'notification_api_key_rpm',
  help:    'API Key별 분당 요청 수',
  labelNames: ['key_name'],
  registers: [register],
});

/** 수신거부 건수 (Gauge) */
const blocklistSize = new client.Gauge({
  name:    'notification_blocklist_total',
  help:    '수신거부 목록 건수',
  labelNames: ['channel'],
  registers: [register],
});

/** 발송 실패율 (Gauge) */
const failureRate = new client.Gauge({
  name:    'notification_failure_rate',
  help:    '최근 1시간 발송 실패율 (0~1)',
  labelNames: ['type'],
  registers: [register],
});

/** 예약 발송 대기 건수 (Gauge) */
const scheduledPending = new client.Gauge({
  name:    'notification_scheduled_pending',
  help:    '예약 발송 대기 건수',
  registers: [register],
});

/** 템플릿 수 (Gauge) */
const templateCount = new client.Gauge({
  name:    'notification_templates_total',
  help:    '등록된 템플릿 수',
  labelNames: ['type'],
  registers: [register],
});

/** HTTP 요청 지연 (Histogram) - 전체 API */
const httpRequestDuration = new client.Histogram({
  name:    'notification_http_request_duration_seconds',
  help:    'HTTP 요청 처리 시간',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [0.01, 0.05, 0.1, 0.3, 0.5, 1, 2],
  registers: [register],
});

/** 테넌트별 발송 건수 (Counter) */
const tenantSendTotal = new client.Counter({
  name:    'notification_tenant_send_total',
  help:    '테넌트별 발송 건수',
  labelNames: ['tenant_id', 'type'],
  registers: [register],
});

// ── DB 기반 게이지 주기 갱신 (30초) ──────────
function refreshDbMetrics() {
  try {
    // 수신거부 건수
    const blockRows = db.prepare(`
      SELECT channel, COUNT(*) as cnt FROM blocklist WHERE is_active = 1 GROUP BY channel
    `).all();
    blockRows.forEach(r => blocklistSize.set({ channel: r.channel }, r.cnt));

    // 예약 발송 대기
    const sched = db.prepare(`SELECT COUNT(*) as cnt FROM scheduled_jobs WHERE status = 'pending'`).get();
    scheduledPending.set(sched.cnt);

    // 템플릿 수
    const tplRows = db.prepare(`SELECT type, COUNT(*) as cnt FROM templates WHERE is_active = 1 GROUP BY type`).all();
    tplRows.forEach(r => templateCount.set({ type: r.type || 'UNKNOWN' }, r.cnt));

    // 최근 1시간 실패율
    const hourStats = db.prepare(`
      SELECT type,
        SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) * 1.0 / COUNT(*) as rate
      FROM send_logs
      WHERE created_at >= datetime('now', '-1 hour', 'localtime')
      GROUP BY type
    `).all();
    hourStats.forEach(r => failureRate.set({ type: r.type }, parseFloat(r.rate?.toFixed(4) || 0)));

  } catch (err) {
    logger.debug('[Metrics] DB 갱신 실패', { error: err.message });
  }
}

setInterval(refreshDbMetrics, 30_000);
refreshDbMetrics(); // 시작 즉시 1회 실행

// ── Express 미들웨어 ─────────────────────────

/**
 * HTTP 요청 시간 측정 미들웨어
 */
function httpMetricsMiddleware(req, res, next) {
  // /metrics 엔드포인트 자체는 측정 제외
  if (req.path === '/metrics') return next();

  const end = httpRequestDuration.startTimer();
  res.on('finish', () => {
    const route = req.route?.path || req.path.replace(/\/\d+/g, '/:id');
    end({ method: req.method, route, status_code: res.statusCode });
  });
  next();
}

// ── 발송 결과 기록 헬퍼 ──────────────────────

/**
 * 발송 성공/실패 카운터 증가
 * @param {{ type, provider, status, durationMs, tenantId? }} params
 */
function recordSend({ type, provider, status, durationMs, tenantId }) {
  sendTotal.inc({ type, provider, status });
  if (durationMs !== undefined) {
    sendDuration.observe({ type, provider }, durationMs / 1000);
  }
  if (tenantId) {
    tenantSendTotal.inc({ tenant_id: tenantId, type });
  }
}

/**
 * 큐 크기 업데이트
 * @param {{ queue, waiting, active, failed }} params
 */
function updateQueueMetrics({ queue, waiting = 0, active = 0, failed = 0 }) {
  queueSize.set({ queue, status: 'waiting' }, waiting);
  queueSize.set({ queue, status: 'active' },  active);
  queueSize.set({ queue, status: 'failed' },  failed);
}

/**
 * 메트릭 레지스트리 반환 (Prometheus scrape용)
 */
function getMetrics() {
  return register.metrics();
}

function getContentType() {
  return register.contentType;
}

module.exports = {
  register, recordSend, updateQueueMetrics,
  httpMetricsMiddleware, getMetrics, getContentType,
  // 개별 메트릭 직접 접근용
  sendTotal, sendDuration, queueSize, apiKeyRpm,
  blocklistSize, failureRate, scheduledPending, templateCount,
};
