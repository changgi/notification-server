// src/blocklist/blocklistService.js
const db = require('../db/database');
const logger = require('../utils/logger');
const { currentTenantId } = require('../tenant/tenantContext');

// 주소 표기를 하나로 맞춘다: 전화번호는 숫자만(010-1234-5678 → 01012345678), 이메일은 소문자.
// 등록할 때와 대조할 때 같은 함수를 써야 표기 차이로 수신거부가 빗나가지 않는다.
function normalizeAddress(address) {
  const a = String(address || '').trim();
  if (a.includes('@')) return a.toLowerCase();
  return /^[\d\s+().-]+$/.test(a) ? a.replace(/\D/g, '').replace(/^82(?=10)/, '0') : a;
}

// 수신거부는 테넌트별로 따로 관리한다. (A 기관에 대한 수신거부가 B 기관 발송까지 막지 않는다.)

/**
 * 주소가 수신거부 목록에 있는지 확인
 * @param {string} address - 전화번호 또는 이메일
 * @param {string} channel - 'SMS' | 'EMAIL'
 * @returns {boolean}
 */
function isBlocked(address, channel) {
  const row = db.prepare(`
    SELECT 1 FROM blocklist
    WHERE tenant_id = ? AND address = ? AND (channel = ? OR channel = 'ALL') AND is_active = 1
    LIMIT 1
  `).get(currentTenantId(), normalizeAddress(address), channel);
  return !!row;
}

/**
 * 수신거부 등록
 */
function block({ address, channel = 'ALL', reason = 'user_request', blockedBy = 'admin' }) {
  try {
    const stmt = db.prepare(`
      INSERT INTO blocklist (tenant_id, channel, address, reason, blocked_by)
      VALUES (@tenantId, @channel, @address, @reason, @blockedBy)
      ON CONFLICT(tenant_id, channel, address) DO UPDATE SET is_active = 1, reason = @reason, blocked_by = @blockedBy
    `);
    stmt.run({ tenantId: currentTenantId(), channel, address: normalizeAddress(address), reason, blockedBy });
    logger.info('수신거부 등록', { address, channel, reason });
    return true;
  } catch (err) {
    logger.error('수신거부 등록 실패', { error: err.message });
    return false;
  }
}

/**
 * 수신거부 해제
 */
function unblock({ address, channel }) {
  const where = channel
    ? 'WHERE tenant_id = @tenantId AND address = @address AND channel = @channel'
    : 'WHERE tenant_id = @tenantId AND address = @address';
  const params = { tenantId: currentTenantId(), address: normalizeAddress(address) };
  if (channel) params.channel = channel;
  db.prepare(`UPDATE blocklist SET is_active = 0 ${where}`).run(params);
  logger.info('수신거부 해제', { address, channel });
}

/**
 * 목록 조회
 */
function findAll({ channel, page = 1, limit = 20 } = {}) {
  const where = channel
    ? 'WHERE tenant_id = @tenantId AND channel = @channel AND is_active = 1'
    : 'WHERE tenant_id = @tenantId AND is_active = 1';
  const params = { tenantId: currentTenantId(), ...(channel ? { channel } : {}) };
  const offset = (page - 1) * limit;

  const data = db.prepare(
    `SELECT * FROM blocklist ${where} ORDER BY created_at DESC LIMIT @limit OFFSET @offset`
  ).all({ ...params, limit, offset });

  const { total } = db.prepare(
    `SELECT COUNT(*) as total FROM blocklist ${where}`
  ).get(params);

  return { data, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

/**
 * Express 미들웨어: SMS/이메일 발송 전 수신거부 체크
 * req.body.to 가 차단된 경우 429 반환
 */
function blocklistMiddleware(channel) {
  return (req, res, next) => {
    const to = req.body.to;
    if (!to) return next();

    const recipients = Array.isArray(to) ? to : [to];
    const blocked = recipients.filter(addr => isBlocked(addr, channel));

    if (blocked.length > 0) {
      logger.warn('수신거부 대상 발송 차단', { blocked, channel });
      return res.status(403).json({
        success: false,
        message: '수신거부 처리된 수신자가 포함되어 있습니다',
        blocked,
      });
    }
    next();
  };
}

module.exports = { isBlocked, block, unblock, findAll, blocklistMiddleware, normalizeAddress };
