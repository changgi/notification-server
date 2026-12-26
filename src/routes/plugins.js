// src/routes/plugins.js  (v24)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  listPlugins, getPlugin, registerPlugin, loadPlugin, unloadPlugin,
  setPluginActive, getPluginLogs, createSamplePlugin,
} = require('../plugin/pluginManager');
const { requireApiKey, requireOperator } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));
router.use(requireOperator);   // 플러그인은 서버 프로세스 안에서 코드를 실행한다. 테넌트 키로는 다룰 수 없다.

/** GET /api/plugins — 플러그인 목록 */
router.get('/', (req, res) => {
  res.json({ success: true, data: listPlugins() });
});

/** GET /api/plugins/:pluginId */
router.get('/:pluginId', (req, res) => {
  const p = getPlugin(req.params.pluginId);
  if (!p) return res.status(404).json({ success: false, message: '플러그인 없음' });
  res.json({ success: true, data: p });
});

/** GET /api/plugins/:pluginId/logs */
router.get('/:pluginId/logs', (req, res) => {
  const logs = getPluginLogs(req.params.pluginId, req.query);
  res.json({ success: true, data: logs });
});

/**
 * POST /api/plugins/register
 * { pluginId, name, version?, description?, entryPoint, config? }
 */
router.post('/register', (req, res) => {
  try {
    const p = registerPlugin(req.body);
    res.status(201).json({ success: true, data: p });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/** POST /api/plugins/:pluginId/load */
router.post('/:pluginId/load', (req, res) => {
  try {
    const result = loadPlugin(req.params.pluginId, req.app);
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/** POST /api/plugins/:pluginId/unload */
router.post('/:pluginId/unload', (req, res) => {
  unloadPlugin(req.params.pluginId);
  res.json({ success: true, message: '언로드됨' });
});

/** PATCH /api/plugins/:pluginId/active */
router.patch('/:pluginId/active', (req, res) => {
  setPluginActive(req.params.pluginId, req.body.isActive !== false);
  res.json({ success: true });
});

/** POST /api/plugins/sample — 샘플 플러그인 생성 */
router.post('/sample', (req, res) => {
  const file = createSamplePlugin();
  res.json({ success: true, data: { file, pluginId: 'sample-plugin' } });
});

module.exports = router;
