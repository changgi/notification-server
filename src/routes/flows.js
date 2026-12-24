// src/routes/flows.js  (v14)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  listFlows, getFlow, createFlow, updateFlow, deleteFlow,
  startFlow, listRuns, getRun, stopRun, getFlowStats,
} = require('../flow/flowService');
const { sendSms }   = require('../services/smsService');
const { sendEmail } = require('../services/emailService');
const { render }    = require('../personalization/personalizationService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

/** GET /api/flows — 플로우 목록 */
router.get('/', (req, res) => {
  res.json({ success: true, data: listFlows(req.tenantId) });
});

/** GET /api/flows/stats */
router.get('/stats', (req, res) => {
  res.json({ success: true, data: getFlowStats(req.tenantId) });
});

/** GET /api/flows/:id */
router.get('/:id', (req, res) => {
  const f = getFlow(parseInt(req.params.id));
  if (!f) return res.status(404).json({ success: false, message: '플로우 없음' });
  res.json({ success: true, data: f });
});

/** GET /api/flows/:id/runs */
router.get('/:id/runs', (req, res) => {
  const result = listRuns(parseInt(req.params.id), req.query);
  res.json({ success: true, ...result });
});

/** GET /api/flows/runs/:runId */
router.get('/runs/:runId', (req, res) => {
  const run = getRun(parseInt(req.params.runId));
  if (!run) return res.status(404).json({ success: false, message: '실행 없음' });
  res.json({ success: true, data: run });
});

/**
 * POST /api/flows
 * {
 *   name, description?, trigger?,
 *   steps: [
 *     { stepType:'send', channel:'EMAIL', subject:'...', body:'...', delayValue:0, delayUnit:'minutes' },
 *     { stepType:'wait', delayValue:1, delayUnit:'hours' },
 *     { stepType:'condition', conditionKey:'opened', conditionOp:'eq', conditionValue:'true', trueStep:4, falseStep:5 },
 *   ]
 * }
 */
router.post('/', (req, res) => {
  try {
    const flow = createFlow({ tenantId: req.tenantId, ...req.body });
    res.status(201).json({ success: true, data: flow });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/** PATCH /api/flows/:id */
router.patch('/:id', (req, res) => {
  const flow = updateFlow(parseInt(req.params.id), req.body);
  if (!flow) return res.status(404).json({ success: false, message: '플로우 없음' });
  res.json({ success: true, data: flow });
});

/** DELETE /api/flows/:id */
router.delete('/:id', (req, res) => {
  deleteFlow(parseInt(req.params.id));
  res.json({ success: true, message: '삭제됨' });
});

/**
 * POST /api/flows/:id/start
 * { recipient, context?: { name, ... } }
 */
router.post('/:id/start', async (req, res) => {
  try {
    const { recipient, context = {} } = req.body;
    if (!recipient) return res.status(400).json({ success: false, message: 'recipient 필수' });

    const run = await startFlow(
      parseInt(req.params.id),
      recipient,
      context,
      req.tenantId,
      async (step, recip, ctx) => {
        const ch = step.channel?.toUpperCase();
        const body = step.body ? render(step.body, { ...ctx, recipient: recip }) : '';
        const subj = step.subject ? render(step.subject, ctx) : '알림';

        if (ch === 'SMS') {
          return await sendSms({ to: recip, content: body });
        } else if (ch === 'EMAIL') {
          return await sendEmail({ to: recip, subject: subj, html: body });
        }
        throw new Error(`지원하지 않는 채널: ${ch}`);
      }
    );
    res.status(202).json({ success: true, data: run });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/flows/runs/:runId/stop
 */
router.post('/runs/:runId/stop', (req, res) => {
  stopRun(parseInt(req.params.runId));
  res.json({ success: true, message: '중지됨' });
});

module.exports = router;
