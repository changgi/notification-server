// src/routes/tenants.js
const express = require('express');
const router  = express.Router();
const {
  createTenant, getTenant, listTenants, updateTenant,
  deleteTenant, getTenantStats,
} = require('../tenant/tenantService');
const { requireApiKey, requireOperator } = require('../auth/apiKeyAuth');

// 모든 테넌트 관리는 admin 스코프 필요
router.use(requireApiKey('admin'));
router.use(requireOperator);   // 테넌트 관리는 운영자만

/**
 * GET /api/tenants
 * 테넌트(조직) 목록
 */
router.get('/', (req, res) => {
  const { include_inactive } = req.query;
  const list = listTenants({ includeInactive: include_inactive === 'true' });
  res.json({ success: true, data: list, total: list.length });
});

/**
 * POST /api/tenants
 * 테넌트 생성
 *
 * Body:
 * {
 *   "name": "국가기록원 교육센터",
 *   "description": "교육 발송 전용 테넌트",
 *   "dailyLimitSms":   5000,
 *   "dailyLimitEmail": 20000,
 *   "dailyLimitKakao": 5000,
 *   "allowedProviders": ["sens", "smtp"],
 *   "allowedChannels":  ["SMS", "EMAIL"]
 * }
 */
router.post('/', (req, res) => {
  const { name } = req.body;
  if (typeof name !== 'string' || !name.trim()) return res.status(400).json({ success: false, message: 'name 필드 필수' });

  try {
    const tenant = createTenant(req.body);
    res.status(201).json({ success: true, message: '테넌트 생성 완료', data: tenant });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/tenants/:id
 * 테넌트 단건 조회
 */
router.get('/:id', (req, res) => {
  const tenant = getTenant(req.params.id);
  if (!tenant) return res.status(404).json({ success: false, message: '테넌트를 찾을 수 없습니다' });
  res.json({ success: true, data: tenant });
});

/**
 * PATCH /api/tenants/:id
 * 테넌트 정보 수정
 */
router.patch('/:id', (req, res) => {
  try {
    const updated = updateTenant(req.params.id, req.body);
    if (!updated) return res.status(404).json({ success: false, message: '테넌트를 찾을 수 없습니다' });
    res.json({ success: true, message: '수정 완료', data: updated });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * DELETE /api/tenants/:id
 * 테넌트 비활성화 (소프트 삭제)
 */
router.delete('/:id', (req, res) => {
  try {
    deleteTenant(req.params.id);
    res.json({ success: true, message: '테넌트가 비활성화되었습니다' });
  } catch (err) {
    res.status(/없음/.test(err.message) ? 404 : 400).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/tenants/:id/stats
 * 테넌트별 발송 통계
 *
 * Query: from=2025-01-01&to=2025-12-31
 */
router.get('/:id/stats', (req, res) => {
  try {
    const stats = getTenantStats(req.params.id, {
      from: req.query.from,
      to:   req.query.to,
    });
    res.json({ success: true, data: stats });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/tenants/:id/quota
 * 오늘 잔여 발송 한도
 */
router.get('/:id/quota', (req, res) => {
  const db     = require('../db/database');
  const tenant = getTenant(req.params.id);
  if (!tenant) return res.status(404).json({ success: false, message: '테넌트 없음' });

  const today = new Date().toISOString().slice(0, 10);
  const usage = db.prepare(`
    SELECT type, COUNT(*) as used FROM send_logs
    WHERE tenant_id = ? AND created_at >= ? AND created_at < date(?, '+1 day')
    GROUP BY type
  `).all(req.params.id, today, today);

  const usageMap = Object.fromEntries(usage.map(r => [r.type, r.used]));
  const quota = {
    SMS: {
      limit:     tenant.daily_limit_sms,
      used:      usageMap.SMS   || 0,
      remaining: Math.max(0, tenant.daily_limit_sms   - (usageMap.SMS   || 0)),
    },
    EMAIL: {
      limit:     tenant.daily_limit_email,
      used:      usageMap.EMAIL || 0,
      remaining: Math.max(0, tenant.daily_limit_email - (usageMap.EMAIL || 0)),
    },
    KAKAO: {
      limit:     tenant.daily_limit_kakao,
      used:      usageMap.KAKAO || 0,
      remaining: Math.max(0, tenant.daily_limit_kakao - (usageMap.KAKAO || 0)),
    },
  };

  res.json({ success: true, data: { tenantId: req.params.id, date: today, quota } });
});

module.exports = router;
