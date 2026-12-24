// src/routes/ruleDsl.js  (v33)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  listRules, createRule, updateRule, deleteRule,
  validateDsl, triggerRules, getStats,
} = require('../ruledsl/ruleDslService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

router.get('/stats', (req, res) => res.json({ success: true, data: getStats(req.tenantId) }));
router.get('/rules', (req, res) => res.json({ success: true, data: listRules(req.tenantId) }));

router.post('/validate', (req, res) => {
  const { dslText } = req.body;
  if (!dslText) return res.status(400).json({ success: false, message: 'dslText 필수' });
  const result = validateDsl(dslText);
  res.json({ success: true, data: result });
});

router.post('/rules', (req, res) => {
  try {
    const r = createRule({ tenantId: req.tenantId, ...req.body });
    res.status(201).json({ success: true, data: r });
  } catch (err) { res.status(400).json({ success: false, message: err.message }); }
});

router.patch('/rules/:ruleId', (req, res) => {
  const r = updateRule(req.params.ruleId, req.body);
  if (!r) return res.status(404).json({ success: false, message: '규칙 없음' });
  res.json({ success: true, data: r });
});

router.delete('/rules/:ruleId', (req, res) => {
  deleteRule(req.params.ruleId);
  res.json({ success: true, message: '삭제됨' });
});

router.post('/trigger', async (req, res) => {
  const { eventType, context = {} } = req.body;
  if (!eventType) return res.status(400).json({ success: false, message: 'eventType 필수' });
  const results = await triggerRules(req.tenantId, eventType, context);
  res.json({ success: true, data: results, triggered: results.filter(r => r.status !== 'skip').length });
});

module.exports = router;


// src/routes/openApi.js  (v33)
const express2 = require('express');
const router2  = express2.Router();
const { generateSpec, toJson, toYaml, getStats: getApiStats } = require('../openapiGen/openApiService');

// OpenAPI는 공개 접근 허용 (API 문서)
router2.get('/spec.json', (req, res) => {
  const baseUrl = `${req.protocol}://${req.get('host')}`;
  const spec    = generateSpec(baseUrl);
  res.setHeader('Content-Type', 'application/json');
  res.send(toJson(spec));
});

router2.get('/spec.yaml', (req, res) => {
  const baseUrl = `${req.protocol}://${req.get('host')}`;
  const spec    = generateSpec(baseUrl);
  res.setHeader('Content-Type', 'text/yaml');
  res.send(toYaml(spec));
});

router2.get('/stats', (req, res) => res.json({ success: true, data: getApiStats() }));

// Swagger UI 내장 페이지
router2.get('/', (req, res) => {
  const specUrl = `${req.protocol}://${req.get('host')}/api/openapi/spec.json`;
  res.setHeader('Content-Type', 'text/html');
  res.send(`<!DOCTYPE html>
<html lang="ko">
<head><meta charset="UTF-8"><title>API Docs — Notification Server v33</title>
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/5.11.0/swagger-ui.min.css">
</head><body>
<div id="swagger-ui"></div>
<script src="https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/5.11.0/swagger-ui-bundle.min.js"></script>
<script>
SwaggerUIBundle({
  url: '${specUrl}',
  dom_id: '#swagger-ui',
  presets: [SwaggerUIBundle.presets.apis, SwaggerUIBundle.SwaggerUIStandalonePreset],
  layout: 'BaseLayout',
  deepLinking: true,
  tryItOutEnabled: true,
});
</script></body></html>`);
});

module.exports.ruleDslRouter = router;
module.exports.openApiRouter = router2;
