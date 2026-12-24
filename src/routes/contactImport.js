// src/routes/contactImport.js  (v29)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  runImport, preview, listJobs, getJobErrors, getStats, exportContacts,
} = require('../contactimport/contactImportService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

router.get('/stats', (req, res) => res.json({ success: true, data: getStats(req.tenantId) }));
router.get('/jobs',  (req, res) => { const r = listJobs(req.tenantId, req.query); res.json({ success: true, ...r }); });
router.get('/jobs/:jobId/errors', (req, res) => res.json({ success: true, data: getJobErrors(req.params.jobId) }));

/** POST /api/contact-import/preview — 미리보기 */
router.post('/preview', (req, res) => {
  const { rawData, sourceType = 'csv', rows = 5 } = req.body;
  if (!rawData) return res.status(400).json({ success: false, message: 'rawData 필수' });
  const result = preview(rawData, sourceType, { rows });
  res.json({ success: true, data: result });
});

/** POST /api/contact-import/run */
router.post('/run', async (req, res) => {
  try {
    const result = await runImport({ tenantId: req.tenantId, ...req.body });
    res.status(201).json({ success: true, data: result });
  } catch (err) { res.status(400).json({ success: false, message: err.message }); }
});

/** GET /api/contact-import/export */
router.get('/export', (req, res) => {
  const { channel, format = 'csv' } = req.query;
  const data = exportContacts(req.tenantId, { channel, format });
  const mime = format === 'json' ? 'application/json' : 'text/csv';
  res.setHeader('Content-Type', mime + ';charset=utf-8');
  res.setHeader('Content-Disposition', `attachment;filename=contacts.${format}`);
  res.send(data);
});

module.exports = router;
