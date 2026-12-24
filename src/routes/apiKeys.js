// src/routes/apiKeys.js
const express = require('express');
const router = express.Router();
const { createApiKey, revokeApiKey, listApiKeys, requireApiKey } = require('../auth/apiKeyAuth');

// 모든 키 관리 엔드포인트는 master 권한 필요
router.use(requireApiKey('admin'));

/**
 * GET /api/keys
 * API Key 목록
 */
router.get('/', (req, res) => {
  const keys = listApiKeys();
  res.json({ success: true, data: keys });
});

/**
 * POST /api/keys
 * 새 API Key 발급
 *
 * Body:
 * {
 *   "name": "교육센터 발송 서버",
 *   "scopes": ["sms", "email"],
 *   "rateLimit": 50,
 *   "expiresAt": "2026-12-31T23:59:59"
 * }
 *
 * 발급된 rawKey는 이 응답에서만 확인 가능 (이후 재확인 불가)
 */
router.post('/', (req, res) => {
  const { name, scopes, rateLimit, expiresAt } = req.body;
  if (!name) return res.status(400).json({ success: false, message: 'name은 필수입니다' });

  const result = createApiKey({ name, scopes, rateLimit, expiresAt });
  res.status(201).json({
    success: true,
    message: '⚠️ API Key는 이 응답에서만 확인 가능합니다. 안전하게 보관하세요.',
    data: result,
  });
});

/**
 * DELETE /api/keys/:id
 * API Key 폐기
 */
router.delete('/:id', (req, res) => {
  revokeApiKey(Number(req.params.id));
  res.json({ success: true, message: `API Key #${req.params.id} 폐기 완료` });
});

module.exports = router;
