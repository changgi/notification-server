// src/routes/tracking.js
const express = require('express');
const router  = express.Router();
const path    = require('path');
const { recordOpen, recordClick, getTrackingStats } = require('../tracking/trackingService');
const { requireApiKey } = require('../auth/apiKeyAuth');

// ── 1x1 투명 GIF 픽셀 (Base64) ───────────────
const PIXEL_GIF = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'base64'
);

/**
 * GET /track/open/:id
 * 오픈 픽셀 요청 처리 → 1x1 투명 GIF 반환
 */
router.get('/open/:id', (req, res) => {
  const { id } = req.params;
  const ua     = req.headers['user-agent'] || '';
  const ip     = req.ip || req.connection?.remoteAddress || '';

  // 봇/프리뷰어 필터링 (Gmail Image Proxy, Outlook 등)
  const isBot = /bot|crawler|spider|preview|prefetch|feedfetcher|mediapartners/i.test(ua);

  if (!isBot) {
    recordOpen(id, { userAgent: ua, ip });
  }

  // 캐시 무력화 헤더 + 투명 픽셀 반환
  res.set({
    'Content-Type':  'image/gif',
    'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
    'Pragma':        'no-cache',
    'Expires':       '0',
  });
  res.end(PIXEL_GIF);
});

/**
 * GET /track/click/:id
 * 클릭 추적 → 원본 URL로 301 리다이렉트
 */
router.get('/click/:id', (req, res) => {
  const { id } = req.params;
  const ua     = req.headers['user-agent'] || '';
  const ip     = req.ip || '';

  const redirectUrl = recordClick(id, { userAgent: ua, ip });

  if (!redirectUrl) {
    return res.status(404).send('링크를 찾을 수 없습니다.');
  }

  res.redirect(301, redirectUrl);
});

/**
 * GET /api/tracking/:logId
 * 특정 발송 건의 추적 통계
 */
router.get('/:logId', requireApiKey('admin'), (req, res) => {
  const logId = parseInt(req.params.logId);
  if (isNaN(logId)) return res.status(400).json({ success: false, message: '유효하지 않은 logId' });

  const stats = getTrackingStats(logId);
  res.json({ success: true, data: stats });
});

/**
 * GET /api/tracking
 * 전체 추적 목록 (기간 필터)
 */
router.get('/', requireApiKey('admin'), (req, res) => {
  const { from, to, type, page = 1, limit = 20 } = req.query;
  const tenant_id = req.tenantId;   // 테넌트는 인증에서 결정된 값만 쓴다
  const db = require('../db/database');

  const conditions = ['1=1'];
  const params     = {};
  if (from)      { conditions.push('date(t.created_at) >= @from');  params.from = from; }
  if (to)        { conditions.push('date(t.created_at) <= @to');    params.to   = to;   }
  if (type)      { conditions.push('t.type = @type');               params.type = type; }
  if (tenant_id) { conditions.push('t.tenant_id = @tenantId');      params.tenantId = tenant_id; }

  const lim    = Math.min(200, Math.max(1, parseInt(limit) || 20));
  const offset = (Math.max(1, parseInt(page) || 1) - 1) * lim;
  const rows   = db.prepare(`
    SELECT t.*, l.recipient, l.subject
    FROM email_tracking t
    LEFT JOIN send_logs l ON t.log_id = l.id
    WHERE ${conditions.join(' AND ')}
    ORDER BY t.created_at DESC
    LIMIT @lim OFFSET @offset
  `).all({ ...params, lim, offset });

  const total = db.prepare(`
    SELECT COUNT(*) as cnt FROM email_tracking t WHERE ${conditions.join(' AND ')}
  `).get(params).cnt;

  res.json({
    success: true, data: rows,
    pagination: { page: Math.max(1, parseInt(page) || 1), limit: lim, total, totalPages: Math.ceil(total / lim) },
  });
});

module.exports = router;
