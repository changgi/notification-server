// src/routes/outboundWebhooks.js  (v11)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  listWebhooks, getWebhook, createWebhook, updateWebhook, deleteWebhook,
  listWebhookLogs, testWebhook,
} = require('../outbound/outboundWebhookService');
const { requireApiKey } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));

/**
 * GET /api/outbound-webhooks
 * 발신 웹훅 목록
 */
router.get('/', (req, res) => {
  try {
    res.json({ success: true, data: listWebhooks(req.tenantId) });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/outbound-webhooks
 * 웹훅 생성
 * { name, url, secret?, events?, retryCount?, timeoutMs? }
 */
router.post('/', (req, res) => {
  try {
    const wh = createWebhook({ ...req.body, tenantId: req.tenantId });
    res.status(201).json({ success: true, data: wh });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/outbound-webhooks/:id
 */
router.get('/:id', (req, res) => {
  const wh = getWebhook(parseInt(req.params.id));
  if (!wh) return res.status(404).json({ success: false, message: '웹훅 없음' });
  res.json({ success: true, data: wh });
});

/**
 * PATCH /api/outbound-webhooks/:id
 * { name?, url?, secret?, events?, isActive?, retryCount?, timeoutMs? }
 */
router.patch('/:id', (req, res) => {
  try {
    const wh = updateWebhook(parseInt(req.params.id), req.body);
    res.json({ success: true, data: wh });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * DELETE /api/outbound-webhooks/:id
 */
router.delete('/:id', (req, res) => {
  try {
    deleteWebhook(parseInt(req.params.id));
    res.json({ success: true, message: '삭제됨' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/outbound-webhooks/:id/test
 * 테스트 전송
 */
router.post('/:id/test', async (req, res) => {
  try {
    const result = await testWebhook(parseInt(req.params.id));
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/outbound-webhooks/:id/logs
 * 전송 이력 (page, limit)
 */
router.get('/:id/logs', (req, res) => {
  try {
    const data = listWebhookLogs(parseInt(req.params.id), req.query);
    res.json({ success: true, ...data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
