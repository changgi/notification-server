// src/routes/healthz.js  (v15)
'use strict';

const express = require('express');
const router  = express.Router();
const { fullHealth, liveness, readiness } = require('../health/healthService');

/** GET /healthz — 간단 liveness (인증 불필요) */
router.get('/', async (req, res) => {
  const result = await liveness();
  res.status(result.alive ? 200 : 503).json(result);
});

/** GET /healthz/ready — readiness probe */
router.get('/ready', async (req, res) => {
  const result = await readiness();
  res.status(result.ready ? 200 : 503).json(result);
});

/** GET /healthz/full — 전체 상세 헬스체크 */
router.get('/full', async (req, res) => {
  const result = await fullHealth();
  const code   = result.status === 'healthy' ? 200
               : result.status === 'degraded' ? 200 : 503;
  res.status(code).json(result);
});

module.exports = router;
