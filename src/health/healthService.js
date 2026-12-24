// src/health/healthService.js  (v15)
// 헬스체크 고도화 — DB·Redis·외부 API·큐·디스크 종합 점검
'use strict';

const fs     = require('fs');
const path   = require('path');
const logger = require('../utils/logger');

const DB_PATH   = path.join(__dirname, '../../data/notifications.db');
const START_TIME = Date.now();

// ── 개별 체크 함수 ─────────────────────────────────────────────────

async function checkDatabase() {
  const t = Date.now();
  try {
    const Database = require('better-sqlite3');
    const db = new Database(DB_PATH);
    const row = db.prepare("SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type='table'").get();
    db.close();
    return { status: 'ok', tables: row.cnt, latencyMs: Date.now() - t };
  } catch (err) {
    return { status: 'error', error: err.message, latencyMs: Date.now() - t };
  }
}

async function checkRedis() {
  const t = Date.now();
  try {
    const { queueConfig } = require('../queue/queueConfig');
    if (!queueConfig?.client) return { status: 'skip', reason: 'Redis 미설정' };
    await queueConfig.client.ping();
    return { status: 'ok', latencyMs: Date.now() - t };
  } catch (err) {
    return { status: 'degraded', error: err.message, latencyMs: Date.now() - t };
  }
}

async function checkDisk() {
  const t = Date.now();
  try {
    const stat = fs.statSync(DB_PATH);
    const dir  = path.dirname(DB_PATH);
    // 디스크 여유 공간 (Node.js fs.statfsSync — Node 19+)
    let free = null;
    if (fs.statfsSync) {
      const fsInfo = fs.statfsSync(dir);
      free = fsInfo.bfree * fsInfo.bsize;
    }
    return {
      status    : 'ok',
      dbSizeBytes : stat.size,
      dbSizeMB    : +(stat.size / 1024 / 1024).toFixed(2),
      freeSpaceMB : free != null ? +(free / 1024 / 1024).toFixed(0) : null,
      latencyMs   : Date.now() - t,
    };
  } catch (err) {
    return { status: 'error', error: err.message, latencyMs: Date.now() - t };
  }
}

async function checkSensApi() {
  const t = Date.now();
  if (!process.env.NAVER_ACCESS_KEY) return { status: 'skip', reason: '환경변수 미설정' };
  try {
    const axios = require('axios');
    const r = await axios.get('https://sens.apigw.ntruss.com', { timeout: 3000, validateStatus: () => true });
    return { status: r.status < 500 ? 'ok' : 'degraded', httpStatus: r.status, latencyMs: Date.now() - t };
  } catch (err) {
    return { status: 'error', error: err.message, latencyMs: Date.now() - t };
  }
}

async function checkSmtpConfig() {
  if (!process.env.SMTP_HOST) return { status: 'skip', reason: '환경변수 미설정' };
  return {
    status: 'configured',
    host  : process.env.SMTP_HOST,
    port  : process.env.SMTP_PORT || 587,
    secure: process.env.SMTP_SECURE === 'true',
  };
}

async function checkQueue() {
  const t = Date.now();
  try {
    const { getQueue } = require('../queue/queueService');
    const q = getQueue();
    if (!q) return { status: 'skip', reason: 'Bull 큐 미사용' };
    const counts = await q.getJobCounts();
    return { status: 'ok', counts, latencyMs: Date.now() - t };
  } catch (err) {
    return { status: 'degraded', error: err.message, latencyMs: Date.now() - t };
  }
}

function getMemoryUsage() {
  const m = process.memoryUsage();
  return {
    rss        : +(m.rss       / 1024 / 1024).toFixed(1),
    heapUsed   : +(m.heapUsed  / 1024 / 1024).toFixed(1),
    heapTotal  : +(m.heapTotal / 1024 / 1024).toFixed(1),
    external   : +(m.external  / 1024 / 1024).toFixed(1),
    unit       : 'MB',
  };
}

function getUptimeInfo() {
  const uptimeSec  = Math.floor((Date.now() - START_TIME) / 1000);
  const procUptime = Math.floor(process.uptime());
  return {
    serverUptimeSec : uptimeSec,
    processUptimeSec: procUptime,
    startedAt       : new Date(START_TIME).toISOString(),
    nodeVersion     : process.version,
    platform        : process.platform,
    pid             : process.pid,
  };
}

function getEnvSummary() {
  return {
    nodeEnv    : process.env.NODE_ENV || 'development',
    port       : process.env.PORT     || 3000,
    providers  : {
      sms  : !!process.env.NAVER_ACCESS_KEY ? 'SENS' : 'none',
      email: process.env.SENDGRID_API_KEY ? 'SendGrid'
           : process.env.SMTP_HOST ? 'SMTP'
           : process.env.AWS_ACCESS_KEY_ID ? 'SES' : 'none',
      kakao: !!process.env.ALIGO_API_KEY ? 'Aligo' : 'none',
    },
    features: {
      redis   : !!process.env.REDIS_URL,
      tracking: process.env.TRACKING_ENABLED === 'true',
      swagger : true,
    },
  };
}

// ── 메인 헬스체크 ──────────────────────────────────────────────────
async function fullHealth() {
  const start = Date.now();

  const [db, redis, disk, sens, smtp, queue] = await Promise.allSettled([
    checkDatabase(),
    checkRedis(),
    checkDisk(),
    checkSensApi(),
    checkSmtpConfig(),
    checkQueue(),
  ]);

  const checks = {
    database: db.value    || { status: 'error', error: db.reason?.message },
    redis   : redis.value || { status: 'error', error: redis.reason?.message },
    disk    : disk.value  || { status: 'error', error: disk.reason?.message },
    sensApi : sens.value  || { status: 'error', error: sens.reason?.message },
    smtp    : smtp.value  || { status: 'skip' },
    queue   : queue.value || { status: 'skip' },
  };

  // 전체 상태 판정
  const critical = ['database'];
  const hasCriticalError = critical.some(k => checks[k]?.status === 'error');
  const hasDegraded      = Object.values(checks).some(c => c?.status === 'degraded');

  const overallStatus = hasCriticalError ? 'unhealthy'
    : hasDegraded ? 'degraded' : 'healthy';

  return {
    status      : overallStatus,
    version     : 'v15',
    timestamp   : new Date().toISOString(),
    responseMs  : Date.now() - start,
    uptime      : getUptimeInfo(),
    memory      : getMemoryUsage(),
    environment : getEnvSummary(),
    checks,
  };
}

/** 간단한 liveness probe (k8s용) */
async function liveness() {
  const db = await checkDatabase();
  return {
    alive    : db.status === 'ok',
    timestamp: new Date().toISOString(),
    uptime   : Math.floor((Date.now() - START_TIME) / 1000),
  };
}

/** readiness probe */
async function readiness() {
  const db = await checkDatabase();
  return {
    ready    : db.status === 'ok',
    timestamp: new Date().toISOString(),
    database : db.status,
  };
}

module.exports = { fullHealth, liveness, readiness, checkDatabase, checkRedis, checkDisk, getMemoryUsage, getUptimeInfo };
