// src/queue/queueConfig.js
const Bull   = require('bull');
const Redis  = require('ioredis');
const logger = require('../utils/logger');

// ── Redis 연결 설정 ─────────────────────────────
const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';

// Bull 은 접속 주소를 생성자의 두 번째 인자(URL 문자열)로 받는다.
// redis 옵션 객체 안의 url 키는 무시되어 127.0.0.1:6379 로 붙으므로 쓰면 안 된다.
// rediss:// (TLS) 일 때만 tls 옵션을 더한다.
const BULL_REDIS_EXTRA = REDIS_URL.startsWith('rediss://') ? { tls: {} } : {};

// 헬스체크용 단일 Redis 클라이언트
let redisClient = null;
function getRedisClient() {
  if (!redisClient) {
    redisClient = new Redis(REDIS_URL, {
      maxRetriesPerRequest: 3,
      lazyConnect: true,
      enableOfflineQueue: false,
      // Redis 가 없을 때 끝없이 다시 붙으려 하지 않는다: 세 번(약 3초) 해 보고 멈춘다.
      // (기본 설정은 무한 재접속이라, Redis 없이 띄운 서버의 로그가 접속 오류로 가득 찼다)
      retryStrategy: (times) => (times > 3 ? null : 1000),
    });
    // 같은 오류는 1분에 한 번만 적는다
    let lastError = '', lastAt = 0;
    redisClient.on('error', err => {
      if (err.message === lastError && Date.now() - lastAt < 60000) return;
      lastError = err.message; lastAt = Date.now();
      logger.warn('[Redis] 연결 오류', { error: err.message });
    });
    redisClient.on('connect', () => logger.info('[Redis] 연결 성공'));
  }
  return redisClient;
}

// ── Redis 사용 가능 여부 ────────────────────────
let _redisAvailable = null;
let _probe = null;   // 진행 중인 판정

/**
 * Redis 를 쓸 수 있는지. 처음 한 번만 접속해 보고 결과를 기억한다.
 * 판정이 끝나기 전에 여러 요청이 동시에 물으면 같은 판정을 함께 기다린다.
 * (이전에는 각자 connect() 를 불렀고, 두 번째부터는 "already connecting" 오류가 나서 Redis 가 있는데도
 *  "없음"으로 판정했다. 서버가 뜬 직후 요청이 겹치면 그 서버가 큐를 쓰지 않고 직접 발송하게 될 수 있었다)
 */
function isRedisAvailable() {
  if (_redisAvailable !== null) return Promise.resolve(_redisAvailable);
  if (_probe) return _probe;
  _probe = (async () => {
    try {
      const client = getRedisClient();
      await client.connect();
      await client.ping();
      _redisAvailable = true;
      logger.info('[Queue] Redis 사용 가능 - Bull Queue 모드 활성화');
    } catch {
      _redisAvailable = false;
      logger.warn('[Queue] Redis 없음 - 인메모리 폴백 모드로 동작');
    }
    _probe = null;
    return _redisAvailable;
  })();
  return _probe;
}

// ── Bull Queue 팩토리 ───────────────────────────
const queues = {};

function createQueue(name, opts = {}) {
  if (queues[name]) return queues[name];

  const queue = new Bull(name, REDIS_URL, {
    redis: BULL_REDIS_EXTRA,
    defaultJobOptions: {
      attempts:    3,
      backoff:     { type: 'exponential', delay: 5000 },   // 5s → 10s → 20s
      removeOnComplete: { count: 500 },   // 성공 최근 500개 유지
      removeOnFail:     { count: 200 },   // 실패 최근 200개 유지
      timeout:     30000,                 // 30초 타임아웃
      ...opts,
    },
  });

  queue.on('error',   err  => logger.error(`[Queue:${name}] 에러`, { error: err.message }));
  queue.on('stalled', job  => logger.warn(`[Queue:${name}] Stall`, { jobId: job.id }));
  queue.on('failed',  (job, err) => logger.error(`[Queue:${name}] 실패`, { jobId: job.id, error: err.message, attemptsMade: job.attemptsMade }));
  queue.on('completed',(job, result) => logger.info(`[Queue:${name}] 완료`, { jobId: job.id }));

  queues[name] = queue;
  return queue;
}

// ── 큐 이름 상수 ────────────────────────────────
const QUEUE_NAMES = {
  SMS:    'notification:sms',
  EMAIL:  'notification:email',
  KAKAO:  'notification:kakao',
  REPORT: 'notification:report',
};

// ── 큐 인스턴스 (지연 초기화) ──────────────────
function getSmsQueue()    { return createQueue(QUEUE_NAMES.SMS); }
function getEmailQueue()  { return createQueue(QUEUE_NAMES.EMAIL); }
function getKakaoQueue()  { return createQueue(QUEUE_NAMES.KAKAO); }
function getReportQueue() { return createQueue(QUEUE_NAMES.REPORT,  { defaultJobOptions: { attempts: 2 } }); }

// ── Graceful Shutdown ────────────────────────────
async function closeAllQueues() {
  const all = Object.values(queues);
  await Promise.all(all.map(q => q.close()));
  if (redisClient) await redisClient.quit();
  logger.info('[Queue] 모든 큐 종료 완료');
}

module.exports = {
  getRedisClient, isRedisAvailable,
  getSmsQueue, getEmailQueue, getKakaoQueue, getReportQueue,
  QUEUE_NAMES, closeAllQueues,
};
