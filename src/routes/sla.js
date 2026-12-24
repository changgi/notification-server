// src/routes/sla.js  (v21)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  setConfig, listConfigs,
  getSlaStatus, listIncidents, resolveIncident, getStats,
} = require('../sla/slaService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

/** GET /api/sla/stats */
router.get('/stats', (req, res) => {
  res.json({ success: true, data: getStats(req.tenantId) });
});

/** GET /api/sla/status — 채널별 SLA 현황 */
router.get('/status', (req, res) => {
  const data = getSlaStatus(req.tenantId);
  res.json({ success: true, data });
});

/** GET /api/sla/configs — 설정 목록 */
router.get('/configs', (req, res) => {
  res.json({ success: true, data: listConfigs(req.tenantId) });
});

/**
 * PUT /api/sla/configs
 * { channel, successRateTarget?, avgDeliveryMsTarget?, p99DeliveryMsTarget?, alertRecipient? }
 */
router.put('/configs', (req, res) => {
  try {
    const cfg = setConfig({ tenantId: req.tenantId, ...req.body });
    res.json({ success: true, data: cfg });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/** GET /api/sla/incidents */
router.get('/incidents', (req, res) => {
  const result = listIncidents({ tenantId: req.tenantId, ...req.query });
  res.json({ success: true, ...result });
});

/** POST /api/sla/incidents/:id/resolve */
router.post('/incidents/:id/resolve', (req, res) => {
  const inc = resolveIncident(parseInt(req.params.id), req.apiKeyName);
  if (!inc) return res.status(404).json({ success: false, message: '인시던트 없음' });
  res.json({ success: true, data: inc });
});

module.exports = router;
