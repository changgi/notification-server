// src/middlewares/perKeyRateLimit.js  (v15)
// API Key별 독립 Rate Limiting (메모리 슬라이딩 윈도우)
'use strict';

const logger = require('../utils/logger');

// 메모리 카운터: Map<key, { count, windowStart }>
const counters  = new Map();
const CLEANUP_INTERVAL = 60 * 1000; // 1분마다 만료 항목 정리

// 설정 기본값 (환경변수 또는 DB 플랜으로 오버라이드 가능)
const DEFAULT_LIMITS = {
  admin  : { windowMs: 60_000, max: 600  },   // 1분 600건
  send   : { windowMs: 60_000, max: 300  },   // 1분 300건
  read   : { windowMs: 60_000, max: 1200 },   // 1분 1200건
  default: { windowMs: 60_000, max: 200  },
};

// 주기적 정리
setInterval(() => {
  const now = Date.now();
  for (const [key, val] of counters) {
    if (now - val.windowStart > val.windowMs * 2) counters.delete(key);
  }
}, CLEANUP_INTERVAL);

/**
 * 미들웨어 팩토리
 * @param {'admin'|'send'|'read'|'default'} tier
 * @param {object} [customLimit]  { windowMs, max }
 */
function perKeyRateLimit(tier = 'default', customLimit = null) {
  return (req, res, next) => {
    const apiKey = req.apiKey || req.headers?.authorization?.replace('Bearer ', '') || req.ip;
    const limit  = customLimit || DEFAULT_LIMITS[tier] || DEFAULT_LIMITS.default;
    const now    = Date.now();

    const cacheKey = `${tier}:${apiKey}`;
    let entry      = counters.get(cacheKey);

    if (!entry || now - entry.windowStart >= limit.windowMs) {
      entry = { count: 1, windowStart: now, windowMs: limit.windowMs };
    } else {
      entry.count++;
    }
    counters.set(cacheKey, entry);

    const remaining = Math.max(0, limit.max - entry.count);
    const resetAt   = new Date(entry.windowStart + limit.windowMs).toISOString();

    // 헤더 설정
    res.setHeader('X-RateLimit-Limit',     limit.max);
    res.setHeader('X-RateLimit-Remaining', remaining);
    res.setHeader('X-RateLimit-Reset',     resetAt);
    res.setHeader('X-RateLimit-Tier',      tier);

    if (entry.count > limit.max) {
      logger.warn('[RateLimit] 한도 초과', { apiKey: apiKey?.slice(0, 8), tier, count: entry.count, max: limit.max });
      return res.status(429).json({
        success  : false,
        message  : `Rate limit 초과 (${tier}: ${limit.max}건/${limit.windowMs / 1000}초)`,
        resetAt,
        retryAfter: Math.ceil((entry.windowStart + limit.windowMs - now) / 1000),
      });
    }

    next();
  };
}

/** 현재 모든 카운터 현황 (관리자용) */
function getRateLimitStats() {
  const now    = Date.now();
  const result = [];
  for (const [key, val] of counters) {
    const [tier, ...keyParts] = key.split(':');
    result.push({
      key       : keyParts.join(':').slice(0, 16) + '...',
      tier,
      count     : val.count,
      windowStart: new Date(val.windowStart).toISOString(),
      expiresIn : Math.max(0, Math.ceil((val.windowStart + val.windowMs - now) / 1000)),
    });
  }
  return result.sort((a, b) => b.count - a.count).slice(0, 50);
}

module.exports = { perKeyRateLimit, getRateLimitStats, DEFAULT_LIMITS };
