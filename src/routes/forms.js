// src/routes/forms.js  (v29)
'use strict';

const express = require('express');
const router  = express.Router();
const {
  listForms, getForm, createForm, updateForm, deleteForm,
  renderFormHtml, submitForm, listSubmissions, getStats,
} = require('../formbuilder/formBuilderService');
const { requireApiKey } = require('../auth/apiKeyAuth');

// Host 헤더는 요청자가 정한다 — 렌더 HTML 의 스크립트에 그대로 들어가므로 공개 주소를 먼저 정한다.
// PUBLIC_BASE_URL 이 있으면 그것을 쓰고, 없으면 일반적인 호스트 형식일 때만 받는다.
function publicBaseUrl(req) {
  const configured = String(process.env.PUBLIC_BASE_URL || '').trim();
  if (configured) return configured.replace(/\/+$/, '');
  const host = String(req.get('host') || '');
  if (!/^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(host)) return '';
  return `${req.protocol}://${host}`;
}

// 공개 렌더링/제출 (인증 불필요)
router.get('/:formId/render', (req, res) => {
  const html = renderFormHtml(req.params.formId, { baseUrl: publicBaseUrl(req) });
  if (!html) return res.status(404).send('폼을 찾을 수 없습니다');
  res.setHeader('Content-Type', 'text/html;charset=utf-8');
  res.send(html);
});

router.post('/:formId/submit', async (req, res) => {
  try {
    const result = await submitForm(req.params.formId, req.body, {
      ip: req.ip, userAgent: req.headers['user-agent'],
    });
    res.json({ success: true, data: result });
  } catch (err) { res.status(400).json({ success: false, message: err.message }); }
});

// 관리 API (인증 필요)
router.use(requireApiKey('admin'));

router.get('/stats', (req, res) => res.json({ success: true, data: getStats(req.tenantId) }));
router.get('/',      (req, res) => res.json({ success: true, data: listForms(req.tenantId) }));

router.get('/:formId', (req, res) => {
  const f = getForm(req.params.formId);
  if (!f) return res.status(404).json({ success: false, message: '폼 없음' });
  res.json({ success: true, data: f });
});

router.get('/:formId/submissions', (req, res) => {
  const r = listSubmissions(req.params.formId, req.query);
  res.json({ success: true, ...r });
});

router.post('/', (req, res) => {
  try {
    const f = createForm({ tenantId: req.tenantId, ...req.body });
    res.status(201).json({ success: true, data: f });
  } catch (err) { res.status(400).json({ success: false, message: err.message }); }
});

router.patch('/:formId', (req, res) => {
  const f = updateForm(req.params.formId, req.body);
  if (!f) return res.status(404).json({ success: false, message: '폼 없음' });
  res.json({ success: true, data: f });
});

router.delete('/:formId', (req, res) => {
  deleteForm(req.params.formId);
  res.json({ success: true, message: '삭제됨' });
});

module.exports = router;


// src/routes/notifCenterV2.js  (v29)
const express2 = require('express');
const router2  = express2.Router();
const {
  push, broadcast, pushToSegment,
  list, markRead, toggleStar, archive,
  react, ALLOWED_REACTIONS,
  setPreference, getPreference, getBadgeCount, getStats: getStatsV2,
} = require('../notifcenterv2/centerV2Service');
const { requireApiKey: req2Auth } = require('../auth/apiKeyAuth');

router2.use(req2Auth('admin'));

router2.get('/stats',                    (req, res) => res.json({ success: true, data: getStatsV2(req.tenantId) }));
router2.get('/emojis',                   (req, res) => res.json({ success: true, data: ALLOWED_REACTIONS }));
router2.get('/badge/:recipient',         (req, res) => res.json({ success: true, data: { unreadCount: getBadgeCount(req.tenantId, req.params.recipient) } }));
router2.get('/preferences/:recipient',   (req, res) => res.json({ success: true, data: getPreference(req.tenantId, req.params.recipient, req.query.category) }));

router2.get('/:recipient', (req, res) => {
  try {
    const r = list({ tenantId: req.tenantId, recipient: req.params.recipient, ...req.query,
      isRead: req.query.isRead !== undefined ? req.query.isRead === 'true' : undefined });
    res.json({ success: true, ...r });
  } catch (err) { res.status(400).json({ success: false, message: err.message }); }
});

router2.post('/push',      (req, res) => { const r = push({ tenantId: req.tenantId, ...req.body }); res.json({ success: true, data: r }); });
router2.post('/broadcast', (req, res) => { const r = broadcast({ tenantId: req.tenantId, ...req.body }); res.json({ success: true, data: r }); });
router2.post('/segment/:segmentId', (req, res) => { const r = pushToSegment(parseInt(req.params.segmentId), req.tenantId, req.body); res.json({ success: true, data: r }); });

router2.post('/:recipient/read',    (req, res) => { const r = markRead(req.tenantId, req.params.recipient, req.body.ids || []); res.json({ success: true, ...r }); });
router2.post('/notification/:id/star',    (req, res) => { const r = toggleStar(req.tenantId, parseInt(req.params.id)); res.json({ success: true, data: r }); });
router2.post('/notification/:id/react',   (req, res) => { try { const r = react(parseInt(req.params.id), req.body.reactor, req.body.emoji); res.json({ success: true, data: r }); } catch (e) { res.status(400).json({ success: false, message: e.message }); } });
router2.post('/archive',                  (req, res) => { archive(req.tenantId, req.body.ids || []); res.json({ success: true }); });
router2.post('/preferences/:recipient',   (req, res) => { setPreference(req.tenantId, req.params.recipient, req.body.category || 'all', req.body); res.json({ success: true }); });

module.exports.formsRouter     = router;
module.exports.notifV2Router   = router2;
