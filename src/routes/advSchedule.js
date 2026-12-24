// src/routes/advSchedule.js  (v20)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  listSchedules, getSchedule, createSchedule, updateSchedule, deleteSchedule,
  pauseSchedule, resumeSchedule, executeSchedule, listRuns, getStats,
} = require('../advschedule/advScheduleService');
const { sendEmail } = require('../services/emailService');
const { sendSms }   = require('../services/smsService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

/** GET /api/adv-schedule/stats */
router.get('/stats', (req, res) => {
  res.json({ success: true, data: getStats(req.tenantId) });
});

/** GET /api/adv-schedule */
router.get('/', (req, res) => {
  const result = listSchedules({ tenantId: req.tenantId, ...req.query });
  res.json({ success: true, ...result });
});

/** GET /api/adv-schedule/:id */
router.get('/:id', (req, res) => {
  const sch = getSchedule(parseInt(req.params.id));
  if (!sch) return res.status(404).json({ success: false, message: '스케줄 없음' });
  res.json({ success: true, data: sch });
});

/** GET /api/adv-schedule/:id/runs */
router.get('/:id/runs', (req, res) => {
  const result = listRuns(parseInt(req.params.id), req.query);
  res.json({ success: true, ...result });
});

/**
 * POST /api/adv-schedule
 * { name, scheduleType, cronExpr?, runAt?, relativeOffset?, recurRule?,
 *   timezone?, channel, recipients, templateId?, subject?, content?,
 *   variables?, strategy?, maxRuns? }
 */
router.post('/', (req, res) => {
  try {
    const sch = createSchedule({ tenantId: req.tenantId, ...req.body });
    res.status(201).json({ success: true, data: sch });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/** PATCH /api/adv-schedule/:id */
router.patch('/:id', (req, res) => {
  const sch = updateSchedule(parseInt(req.params.id), req.body);
  if (!sch) return res.status(404).json({ success: false, message: '스케줄 없음' });
  res.json({ success: true, data: sch });
});

/** DELETE /api/adv-schedule/:id */
router.delete('/:id', (req, res) => {
  deleteSchedule(parseInt(req.params.id));
  res.json({ success: true, message: '삭제됨' });
});

/** POST /api/adv-schedule/:id/pause */
router.post('/:id/pause', (req, res) => {
  const sch = pauseSchedule(parseInt(req.params.id));
  res.json({ success: true, data: sch });
});

/** POST /api/adv-schedule/:id/resume */
router.post('/:id/resume', (req, res) => {
  const sch = resumeSchedule(parseInt(req.params.id));
  res.json({ success: true, data: sch });
});

/**
 * POST /api/adv-schedule/:id/run
 * 즉시 실행 (테스트)
 */
router.post('/:id/run', async (req, res) => {
  try {
    const result = await executeSchedule(
      parseInt(req.params.id),
      req.tenantId,
      async ({ schedule, recipient }) => {
        const ch = (schedule.channel || 'EMAIL').toUpperCase();
        const body = schedule.content || '테스트 발송';
        if (ch === 'SMS')   return await sendSms({ to: recipient, content: body });
        return await sendEmail({ to: recipient, subject: schedule.subject || '알림', html: body });
      }
    );
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

module.exports = router;
