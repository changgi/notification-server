// src/routes/workspaces.js  (v25)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  listWorkspaces, getWorkspace, getWorkspaceBySlug, createWorkspace, updateWorkspace, deleteWorkspace,
  addMember, removeMember, updateMemberRole,
  inviteMember, acceptInvitation,
  getUsage, getStats,
} = require('../workspace/workspaceService');
const { requireApiKey, requireOperator } = require('../auth/apiKeyAuth');

router.use(requireApiKey('admin'));
// 워크스페이스 표에는 테넌트 구분이 없다(서버 전체가 공유). 멤버·초대 토큰까지 담고 있으므로 운영자 키만 다룬다.
router.use(requireOperator);

/** GET /api/workspaces/stats */
router.get('/stats', (req, res) => {
  res.json({ success: true, data: getStats() });
});

/** GET /api/workspaces */
router.get('/', (req, res) => {
  const result = listWorkspaces(req.query);
  res.json({ success: true, ...result });
});

/** GET /api/workspaces/:workspaceId */
router.get('/:workspaceId', (req, res) => {
  const ws = getWorkspace(req.params.workspaceId);
  if (!ws) return res.status(404).json({ success: false, message: '워크스페이스 없음' });
  res.json({ success: true, data: ws });
});

/** GET /api/workspaces/:workspaceId/usage */
router.get('/:workspaceId/usage', (req, res) => {
  const data = getUsage(req.params.workspaceId);
  if (!data) return res.status(404).json({ success: false, message: '워크스페이스 없음' });
  res.json({ success: true, data });
});

/**
 * POST /api/workspaces
 * { name, slug?, description?, plan?, timezone?, locale?, color?, features? }
 */
router.post('/', (req, res) => {
  try {
    const ws = createWorkspace({ ownerKey: req.apiKeyPrefix, ...req.body });
    res.status(201).json({ success: true, data: ws });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/** PATCH /api/workspaces/:workspaceId */
router.patch('/:workspaceId', (req, res) => {
  const ws = updateWorkspace(req.params.workspaceId, req.body);
  if (!ws) return res.status(404).json({ success: false, message: '워크스페이스 없음' });
  res.json({ success: true, data: ws });
});

/** DELETE /api/workspaces/:workspaceId */
router.delete('/:workspaceId', (req, res) => {
  deleteWorkspace(req.params.workspaceId);
  res.json({ success: true, message: '삭제됨' });
});

// ── 멤버 관리 ─────────────────────────────────────────────────────
/**
 * POST /api/workspaces/:workspaceId/members
 * { email, role? }
 */
router.post('/:workspaceId/members', (req, res) => {
  const { email, role = 'member' } = req.body;
  if (!email) return res.status(400).json({ success: false, message: 'email 필수' });
  const result = addMember(req.params.workspaceId, email, role, req.apiKeyName);
  res.json({ success: true, data: result });
});

/**
 * PATCH /api/workspaces/:workspaceId/members/:email
 * { role }
 */
router.patch('/:workspaceId/members/:email', (req, res) => {
  updateMemberRole(req.params.workspaceId, req.params.email, req.body.role);
  res.json({ success: true });
});

/** DELETE /api/workspaces/:workspaceId/members/:email */
router.delete('/:workspaceId/members/:email', (req, res) => {
  removeMember(req.params.workspaceId, req.params.email);
  res.json({ success: true, message: '제거됨' });
});

// ── 초대 ─────────────────────────────────────────────────────────
/**
 * POST /api/workspaces/:workspaceId/invite
 * { email, role? }
 */
router.post('/:workspaceId/invite', (req, res) => {
  const { email, role = 'member' } = req.body;
  if (!email) return res.status(400).json({ success: false, message: 'email 필수' });
  const inv = inviteMember(req.params.workspaceId, email, role, req.apiKeyName);
  res.status(201).json({ success: true, data: inv });
});

/**
 * POST /api/workspaces/accept-invite
 * { token }
 */
router.post('/accept-invite', (req, res) => {
  const result = acceptInvitation(req.body.token);
  if (!result) return res.status(404).json({ success: false, message: '유효하지 않은 초대' });
  if (result.error) return res.status(400).json({ success: false, message: result.error });
  res.json({ success: true, data: result });
});

module.exports = router;
