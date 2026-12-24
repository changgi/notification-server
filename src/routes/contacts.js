// src/routes/contacts.js — 연락처/그룹 REST API (v10)
'use strict';

const express  = require('express');
const router   = express.Router();
const multer   = require('multer');
const { requireApiKey } = require('../auth/apiKeyAuth');
const {
  listContacts, getContact, upsertContact, deactivateContact, importContactsCsv,
  listGroups, createGroup, deleteGroup,
  addContactsToGroup, removeContactFromGroup, getGroupRecipients,
} = require('../contacts/contactService');

router.use(requireApiKey('admin'));

const csvUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20*1024*1024 },
  fileFilter: (_, f, cb) => cb(null, f.mimetype==='text/csv'||f.originalname.endsWith('.csv')) });

// ── 연락처 ──────────────────────────────────────────────────────────
// GET /api/contacts
router.get('/', (req, res) => {
  const r = listContacts({ tenantId: req.tenantId, ...req.query });
  res.json({ success: true, ...r });
});

// GET /api/contacts/:id
router.get('/:id', (req, res) => {
  const c = getContact(parseInt(req.params.id));
  if (!c) return res.status(404).json({ success:false, message:'연락처 없음' });
  res.json({ success:true, data:c });
});

// POST /api/contacts   — 단건 생성/업데이트
router.post('/', (req, res) => {
  try {
    const c = upsertContact({ tenantId: req.tenantId, ...req.body });
    res.status(201).json({ success:true, message:'저장됨', data:c });
  } catch(e) { res.status(400).json({ success:false, message:e.message }); }
});

// DELETE /api/contacts/:id
router.delete('/:id', (req, res) => {
  deactivateContact(parseInt(req.params.id));
  res.json({ success:true, message:'비활성화됨' });
});

// POST /api/contacts/import/csv — CSV 일괄 임포트
router.post('/import/csv', csvUpload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ success:false, message:'CSV 파일 필수 (field: file)' });
  try {
    const result = importContactsCsv(req.file.buffer.toString('utf-8'), { tenantId: req.tenantId });
    res.json({ success:true, message:`${result.imported}건 임포트 완료`, data:result });
  } catch(e) { res.status(400).json({ success:false, message:e.message }); }
});

// ── 그룹 ────────────────────────────────────────────────────────────
// GET /api/contacts/groups
router.get('/groups/list', (req, res) => {
  res.json({ success:true, data: listGroups(req.tenantId) });
});

// POST /api/contacts/groups
router.post('/groups', (req, res) => {
  try {
    const g = createGroup({ tenantId: req.tenantId, ...req.body });
    res.status(201).json({ success:true, data:g });
  } catch(e) { res.status(400).json({ success:false, message:e.message }); }
});

// DELETE /api/contacts/groups/:id
router.delete('/groups/:id', (req, res) => {
  deleteGroup(parseInt(req.params.id));
  res.json({ success:true, message:'그룹 삭제됨' });
});

// POST /api/contacts/groups/:id/members  { contactIds:[1,2,3] }
router.post('/groups/:id/members', (req, res) => {
  const { contactIds } = req.body;
  if (!Array.isArray(contactIds)||!contactIds.length)
    return res.status(400).json({ success:false, message:'contactIds 배열 필수' });
  addContactsToGroup(parseInt(req.params.id), contactIds);
  res.json({ success:true, message:`${contactIds.length}명 추가됨` });
});

// DELETE /api/contacts/groups/:id/members/:contactId
router.delete('/groups/:id/members/:contactId', (req, res) => {
  removeContactFromGroup(parseInt(req.params.id), parseInt(req.params.contactId));
  res.json({ success:true, message:'제거됨' });
});

// GET /api/contacts/groups/:id/recipients — 브로드캐스트 수신자용
router.get('/groups/:id/recipients', (req, res) => {
  const r = getGroupRecipients(parseInt(req.params.id));
  res.json({ success:true, data:r, count:r.length });
});

module.exports = router;
