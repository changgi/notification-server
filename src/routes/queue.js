// src/routes/queue.js
const express = require('express');
const router  = express.Router();
const { getQueueStats, retryFailedJobs } = require('../queue/queueService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

/**
 * GET /api/queue/stats
 * 모든 큐 작업 현황
 */
router.get('/stats', async (req, res) => {
  try {
    const stats = await getQueueStats();
    res.json({ success: true, data: stats });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/queue/:name/retry-failed
 * 실패 작업 전체 재시도
 */
router.post('/:name/retry-failed', async (req, res) => {
  try {
    const result = await retryFailedJobs(req.params.name);
    res.json({ success: true, message: `${result.retried}개 작업 재시도 시작`, data: result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/queue/health
 * Redis 연결 상태
 */
router.get('/health', async (req, res) => {
  const { isRedisAvailable, getRedisClient } = require('../queue/queueConfig');
  const available = await isRedisAvailable();
  if (available) {
    try {
      const client = getRedisClient();
      const pong   = await client.ping();
      const info   = await client.info('server');
      const version = info.match(/redis_version:([^\r\n]+)/)?.[1] || 'unknown';
      res.json({ success: true, redis: { available: true, pong, version } });
    } catch (err) {
      res.json({ success: false, redis: { available: false, error: err.message } });
    }
  } else {
    res.json({ success: true, redis: { available: false, mode: 'direct-execution' } });
  }
});

module.exports = router;
