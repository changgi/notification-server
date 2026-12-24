// src/routes/failover.js  (v14)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  listChains, getChain, createChain, updateChain, deleteChain,
  executeChain, listExecutions, getChainStats,
} = require('../failover/failoverService');
const { sendSms }   = require('../services/smsService');
const { sendEmail } = require('../services/emailService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

/** GET /api/failover — 체인 목록 */
router.get('/', (req, res) => {
  res.json({ success: true, data: listChains(req.tenantId) });
});

/** GET /api/failover/stats */
router.get('/stats', (req, res) => {
  res.json({ success: true, data: getChainStats(req.tenantId) });
});

/** GET /api/failover/:id */
router.get('/:id', (req, res) => {
  const c = getChain(parseInt(req.params.id));
  if (!c) return res.status(404).json({ success: false, message: '체인 없음' });
  res.json({ success: true, data: c });
});

/** GET /api/failover/:id/executions */
router.get('/:id/executions', (req, res) => {
  const result = listExecutions(parseInt(req.params.id), req.query);
  res.json({ success: true, ...result });
});

/**
 * POST /api/failover
 * { name, description?, steps: [{channel, provider?, delaySec?, timeoutSec?}] }
 */
router.post('/', (req, res) => {
  try {
    const chain = createChain({ tenantId: req.tenantId, ...req.body });
    res.status(201).json({ success: true, data: chain });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/** PATCH /api/failover/:id */
router.patch('/:id', (req, res) => {
  const chain = updateChain(parseInt(req.params.id), req.body);
  if (!chain) return res.status(404).json({ success: false, message: '체인 없음' });
  res.json({ success: true, data: chain });
});

/** DELETE /api/failover/:id */
router.delete('/:id', (req, res) => {
  deleteChain(parseInt(req.params.id));
  res.json({ success: true, message: '삭제됨' });
});

/**
 * POST /api/failover/:id/execute
 * { recipient, subject?, content, html?, variables? }
 */
router.post('/:id/execute', async (req, res) => {
  try {
    const result = await executeChain(
      parseInt(req.params.id),
      req.body,
      req.tenantId,
      async (step, message) => {
        const ch = step.channel?.toUpperCase();
        if (ch === 'SMS') {
          return await sendSms({ to: message.recipient, content: message.content || message.body || '' });
        } else if (ch === 'EMAIL') {
          return await sendEmail({
            to     : message.recipient,
            subject: message.subject || '알림',
            html   : message.html || message.content || message.body || '',
          });
        }
        throw new Error(`지원하지 않는 채널: ${ch}`);
      }
    );
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

module.exports = router;
