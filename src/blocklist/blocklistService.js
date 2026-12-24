// src/blocklist/blocklistService.js
const db = require('../db/database');
const logger = require('../utils/logger');

/**
 * 주소가 수신거부 목록에 있는지 확인
 * @param {string} address - 전화번호 또는 이메일
 * @param {string} channel - 'SMS' | 'EMAIL'
 * @returns {boolean}
 */
function isBlocked(address, channel) {
  const row = db.prepare(`
    SELECT 1 FROM blocklist
    WHERE address = ? AND (channel = ? OR channel = 'ALL') AND is_active = 1
    LIMIT 1
  `).get(address.trim(), channel);
  return !!row;
}

/**
 * 수신거부 등록
 */
function block({ address, channel = 'ALL', reason = 'user_request', blockedBy = 'admin' }) {
  try {
    const stmt = db.prepare(`
      INSERT INTO blocklist (channel, address, reason, blocked_by)
      VALUES (@channel, @address, @reason, @blockedBy)
      ON CONFLICT(channel, address) DO UPDATE SET is_active = 1, reason = @reason, blocked_by = @blockedBy
    `);
    stmt.run({ channel, address: address.trim(), reason, blockedBy });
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
    ? 'WHERE address = @address AND channel = @channel'
    : 'WHERE address = @address';
  db.prepare(`UPDATE blocklist SET is_active = 0 ${where}`)
    .run({ address: address.trim(), channel: channel || undefined });
  logger.info('수신거부 해제', { address, channel });
}

/**
 * 목록 조회
 */
function findAll({ channel, page = 1, limit = 20 } = {}) {
  const where = channel ? 'WHERE channel = @channel AND is_active = 1' : 'WHERE is_active = 1';
  const params = channel ? { channel } : {};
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

module.exports = { isBlocked, block, unblock, findAll, blocklistMiddleware };
