// src/routes/campaignBuilder.js  (v31)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  listCampaigns, getCampaign, createCampaign, updateCampaign,
  enroll, getCampaignStats, getStats, NODE_TYPES,
} = require('../campaignbuilder/campaignBuilderService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

router.get('/stats',      (req, res) => res.json({ success: true, data: getStats(req.tenantId) }));
router.get('/node-types', (req, res) => res.json({ success: true, data: NODE_TYPES }));
router.get('/',           (req, res) => { const r = listCampaigns({ tenantId: req.tenantId, ...req.query }); res.json({ success: true, ...r }); });

router.get('/:campaignId', (req, res) => {
  const c = getCampaign(req.params.campaignId);
  if (!c) return res.status(404).json({ success: false, message: '캠페인 없음' });
  res.json({ success: true, data: c });
});

router.get('/:campaignId/stats', (req, res) => {
  const data = getCampaignStats(req.params.campaignId);
  if (!data) return res.status(404).json({ success: false, message: '캠페인 없음' });
  res.json({ success: true, data });
});

router.post('/', (req, res) => {
  try {
    const c = createCampaign({ tenantId: req.tenantId, ...req.body });
    res.status(201).json({ success: true, data: c });
  } catch (err) { res.status(400).json({ success: false, message: err.message }); }
});

router.patch('/:campaignId', (req, res) => {
  const c = updateCampaign(req.params.campaignId, req.body);
  if (!c) return res.status(404).json({ success: false, message: '캠페인 없음' });
  res.json({ success: true, data: c });
});

router.post('/:campaignId/enroll', (req, res) => {
  const { recipient, variables = {} } = req.body;
  if (!recipient) return res.status(400).json({ success: false, message: 'recipient 필수' });
  const result = enroll(req.params.campaignId, recipient, variables, req.tenantId);
  res.json({ success: true, data: result });
});

// 캠페인 활성화
router.post('/:campaignId/activate', (req, res) => {
  const c = updateCampaign(req.params.campaignId, { status: 'active', startAt: new Date().toISOString() });
  res.json({ success: true, data: c });
});

// 캠페인 일시정지
router.post('/:campaignId/pause', (req, res) => {
  const c = updateCampaign(req.params.campaignId, { status: 'paused' });
  res.json({ success: true, data: c });
});

module.exports = router;
