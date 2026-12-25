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
// 운영자 키(마스터 키 또는 'default' 테넌트 키)는 X-Tenant-ID 로 고른 테넌트의 키를,
// 테넌트 전용 키는 자기 테넌트의 키만 다룬다.
router.get('/', (req, res) => {
  const all = req.apiKey.isOperator && !req.headers['x-tenant-id'];   // 운영자가 테넌트를 지정하지 않으면 전체
  res.json({ success: true, data: listApiKeys(all ? null : req.tenantId) });
});

/**
 * POST /api/keys
 * { name, scopes?, rateLimit?, expiresAt? }
 * 새 키는 요청의 테넌트(X-Tenant-ID, 전용 키라면 그 키의 테넌트)에 묶인다.
 */
router.post('/', (req, res) => {
  const { name, scopes, rateLimit, expiresAt } = req.body;
  if (!name) return res.status(400).json({ success: false, message: 'name은 필수입니다' });

  const result = createApiKey({ name, scopes, rateLimit, expiresAt, tenantId: req.tenantId });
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
  const id = Number(req.params.id);
  const all = req.apiKey.isOperator && !req.headers['x-tenant-id'];
  const revoked = revokeApiKey(id, all ? null : req.tenantId);
  if (!revoked) return res.status(404).json({ success: false, message: `API Key #${id} 를 찾을 수 없습니다` });
  res.json({ success: true, message: `API Key #${id} 폐기 완료` });
});

module.exports = router;
