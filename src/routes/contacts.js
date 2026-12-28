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
const { getCampaign, addRecipients } = require('../broadcast/broadcastService');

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
  const added = addContactsToGroup(parseInt(req.params.id), contactIds, req.tenantId);
  res.json({ success:true, message:`${added}명 추가됨`, added, skipped: contactIds.length - added });
});

// DELETE /api/contacts/groups/:id/members/:contactId
router.delete('/groups/:id/members/:contactId', (req, res) => {
  removeContactFromGroup(parseInt(req.params.id), parseInt(req.params.contactId));
  res.json({ success:true, message:'제거됨' });
});

// GET /api/contacts/groups/:id/recipients — 브로드캐스트 수신자용
router.get('/groups/:id/recipients', (req, res) => {
  const r = getGroupRecipients(parseInt(req.params.id), req.tenantId);
  res.json({ success:true, data:r, count:r.length });
});

// GET /api/contacts/groups/:id/members — 그룹에 속한 연락처 (관리 화면용)
router.get('/groups/:id/members', (req, res) => {
  const members = getGroupRecipients(parseInt(req.params.id), req.tenantId).map(m => ({
    name: m.name, channel: m.channel, address: m.recipient,
    email: m.channel === 'EMAIL' ? m.recipient : null,
    phone: m.channel === 'EMAIL' ? null : m.recipient,
  }));
  res.json({ success:true, data:members, total:members.length });
});

// POST /api/contacts/groups/:id/broadcast  { campaignId, channel? }
// 그룹의 연락처를 대량발송 캠페인의 수신자로 넣는다. (초안 상태의 자기 테넌트 캠페인만)
router.post('/groups/:id/broadcast', (req, res) => {
  const campaignId = parseInt(req.body.campaignId);
  if (!campaignId) return res.status(400).json({ success:false, message:'campaignId 필수' });
  const campaign = getCampaign(campaignId);
  if (!campaign || (campaign.tenant_id || 'default') !== (req.tenantId || 'default'))
    return res.status(404).json({ success:false, message:'캠페인 없음' });
  if (campaign.status !== 'draft')
    return res.status(400).json({ success:false, message:'draft 상태에서만 수신자 추가 가능' });

  const channel = String(req.body.channel || campaign.type || '').toUpperCase();
  const recipients = getGroupRecipients(parseInt(req.params.id), req.tenantId)
    .filter(m => !channel || m.channel === channel)
    .map(m => ({ recipient: m.recipient, variables: { name: m.name, ...m.variables } }));
  if (!recipients.length)
    return res.status(400).json({ success:false, message:`그룹에 ${channel || ''} 연락처가 없습니다` });

  addRecipients(campaignId, recipients);
  res.json({ success:true, message:`${recipients.length}명을 캠페인 #${campaignId} 수신자로 등록했습니다`, count:recipients.length });
});

module.exports = router;
