// src/routes/contentCalendar.js  (v32)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  listEntries, getEntry, createEntry, updateEntry, deleteEntry,
  detectConflicts, getConflicts, resolveConflict,
  createRecurrence, getStats,
} = require('../contentcalendar/contentCalendarService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

router.get('/stats',     (req, res) => res.json({ success: true, data: getStats(req.tenantId) }));
router.get('/conflicts', (req, res) => res.json({ success: true, data: getConflicts(req.tenantId, req.query) }));

router.get('/', (req, res) => {
  try {
    const result = listEntries({ tenantId: req.tenantId, ...req.query });
    res.json({ success: true, ...result });
  } catch (err) { res.status(err.status || 500).json({ success: false, message: err.message }); }
});

router.get('/:entryId', (req, res) => {
  const e = getEntry(req.params.entryId);
  if (!e) return res.status(404).json({ success: false, message: '항목 없음' });
  res.json({ success: true, data: e });
});

router.post('/', (req, res) => {
  try {
    const e = createEntry({ tenantId: req.tenantId, createdBy: req.apiKeyName, ...req.body });
    res.status(201).json({ success: true, data: e });
  } catch (err) { res.status(400).json({ success: false, message: err.message }); }
});

router.patch('/:entryId', (req, res) => {
  try {
    const e = updateEntry(req.params.entryId, req.body);
    if (!e) return res.status(404).json({ success: false, message: '항목 없음' });
    res.json({ success: true, data: e });
  } catch (err) { res.status(err.status || 500).json({ success: false, message: err.message }); }
});

router.delete('/:entryId', (req, res) => {
  deleteEntry(req.params.entryId);
  res.json({ success: true, message: '삭제됨' });
});

router.post('/:entryId/recurrence', (req, res) => {
  try {
    const result = createRecurrence({ ...req.body, tenantId: req.tenantId, entryId: req.params.entryId });
    res.json({ success: true, data: result });
  } catch (err) { res.status(err.status || 400).json({ success: false, message: err.message }); }
});

router.post('/conflicts/:id/resolve', (req, res) => {
  resolveConflict(parseInt(req.params.id));
  res.json({ success: true });
});

module.exports = router;
