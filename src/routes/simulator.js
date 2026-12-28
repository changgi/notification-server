// src/routes/simulator.js  (v32)
'use strict';

const express  = require('express');
const router   = express.Router();
const { runSimulation, listRuns, getRun, getStats, CHANNEL_COSTS } = require('../simulator/sendSimulatorService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

router.get('/stats',    (req, res) => res.json({ success: true, data: getStats(req.tenantId) }));
router.get('/costs',    (req, res) => res.json({ success: true, data: CHANNEL_COSTS }));
router.get('/runs',     (req, res) => { const r = listRuns({ tenantId: req.tenantId, ...req.query }); res.json({ success: true, ...r }); });
router.get('/runs/:simId', (req, res) => {
  const r = getRun(req.params.simId);
  if (!r) return res.status(404).json({ success: false, message: '시뮬레이션 없음' });
  res.json({ success: true, data: r });
});

/** POST /api/simulator/run */
router.post('/run', async (req, res) => {
  try {
    const result = await runSimulation({ tenantId: req.tenantId, ...req.body });
    res.json({ success: true, data: result });
  } catch (err) { res.status(400).json({ success: false, message: err.message }); }
});

module.exports = router;


// src/routes/widgetEngine.js  (v32)
const express2 = require('express');
const router2  = express2.Router();
const {
  listWidgets, createWidget, deleteWidget,
  fetchWidgetData, fetchDashboardData, getStats: getWStats, WIDGET_TYPES,
} = require('../widgetengine/widgetEngineService');
const { requireApiKey: req2 } = require('../auth/apiKeyAuth');

router2.use(req2('admin'));

router2.get('/stats',        (req, res) => res.json({ success: true, data: getWStats(req.tenantId) }));
router2.get('/types',        (req, res) => res.json({ success: true, data: WIDGET_TYPES }));
router2.get('/widgets',      (req, res) => res.json({ success: true, data: listWidgets(req.tenantId, req.query.dashboard || 'main') }));
router2.get('/dashboard',    (req, res) => res.json({ success: true, data: fetchDashboardData(req.tenantId, req.query.dashboard || 'main') }));

router2.get('/widgets/:widgetId/data', (req, res) => {
  const data = fetchWidgetData(req.params.widgetId, req.tenantId);
  if (!data) return res.status(404).json({ success: false, message: '위젯 없음' });
  res.json({ success: true, data });
});

router2.post('/widgets', (req, res) => {
  try {
    const w = createWidget({ ...req.body, tenantId: req.tenantId, allowCustomSql: require('../utils/readOnlySql').mayUseCustomSql(req) });
    res.status(201).json({ success: true, data: w });
  } catch (err) { res.status(err.status || 400).json({ success: false, message: err.message }); }
});

router2.delete('/widgets/:widgetId', (req, res) => {
  deleteWidget(req.params.widgetId);
  res.json({ success: true, message: '삭제됨' });
});

module.exports.simulatorRouter    = router;
module.exports.widgetEngineRouter = router2;
