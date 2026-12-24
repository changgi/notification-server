// src/routes/apiGateway.js  (v30)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  listRoutes, getRoute, createRoute, updateRoute, deleteRoute,
  getLogs, getStats, getCircuitState,
} = require('../apigateway/gatewayService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

router.get('/stats',  (req, res) => res.json({ success: true, data: getStats(req.tenantId) }));
router.get('/routes', (req, res) => res.json({ success: true, data: listRoutes(req.tenantId) }));
router.get('/logs',   (req, res) => { const r = getLogs({ tenantId: req.tenantId, ...req.query }); res.json({ success: true, ...r }); });

router.get('/routes/:routeId', (req, res) => {
  const r = getRoute(req.params.routeId);
  if (!r) return res.status(404).json({ success: false, message: '라우트 없음' });
  res.json({ success: true, data: { ...r, circuitState: getCircuitState(r.route_id) } });
});

router.post('/routes', (req, res) => {
  try {
    const r = createRoute({ tenantId: req.tenantId, ...req.body });
    res.status(201).json({ success: true, data: r });
  } catch (err) { res.status(400).json({ success: false, message: err.message }); }
});

router.patch('/routes/:routeId', (req, res) => {
  const r = updateRoute(req.params.routeId, req.body);
  if (!r) return res.status(404).json({ success: false, message: '라우트 없음' });
  res.json({ success: true, data: r });
});

router.delete('/routes/:routeId', (req, res) => {
  deleteRoute(req.params.routeId);
  res.json({ success: true, message: '삭제됨' });
});

module.exports = router;
