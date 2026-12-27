// src/tracking/trackingService.js
/**
 * 이메일 Open / Click 추적
 *
 * 동작 원리:
 * 1. 이메일 발송 시 HTML body에 1px 투명 이미지(픽셀) + 래핑된 링크 삽입
 * 2. 수신자가 이메일 열기 → 픽셀 이미지 요청 → GET /track/open/:id
 * 3. 링크 클릭 → GET /track/click/:id → 원본 URL로 301 리다이렉트
 * 4. 추적 이벤트는 DB 저장 + WebSocket 브로드캐스트
 */

const crypto = require('crypto');
const db     = require('../db/database');
const logger = require('../utils/logger');

const BASE_URL = () => process.env.TRACKING_BASE_URL || `http://localhost:${process.env.PORT || 3000}`;

// ── 추적 ID 생성 ─────────────────────────────
function generateTrackingId() {
  return crypto.randomBytes(16).toString('hex');
}

// ── HTML 주입 ────────────────────────────────

/**
 * 이메일 HTML에 오픈 픽셀 + 클릭 추적 링크 삽입
 * @param {string}  html     - 원본 HTML
 * @param {number}  logId    - send_logs.id
 * @param {string}  tenantId
 * @returns {{ html: string, openTrackingId: string, clickTrackingIds: string[] }}
 */
function injectTracking(html, logId, tenantId = 'default') {
  if (!html || !process.env.TRACKING_ENABLED || process.env.TRACKING_ENABLED === 'false') {
    return { html, openTrackingId: null, clickTrackingIds: [] };
  }

  // ── 오픈 픽셀 등록 ──
  const openId = generateTrackingId();
  db.prepare(`
    INSERT INTO email_tracking (id, log_id, tenant_id, type)
    VALUES (?, ?, ?, 'open')
  `).run(openId, logId, tenantId);

  const pixelUrl  = `${BASE_URL()}/track/open/${openId}`;
  const pixelHtml = `<img src="${pixelUrl}" width="1" height="1" style="display:none" alt="" />`;

  // ── 클릭 링크 래핑 ──
  const clickTrackingIds = [];
  const wrappedHtml = html.replace(/<a\s+([^>]*?)href=["']([^"']+)["']([^>]*?)>/gi, (match, before, url, after) => {
    // 내부 추적 링크는 재래핑 방지
    if (url.includes('/track/')) return match;
    // mailto / tel 스킵
    if (url.startsWith('mailto:') || url.startsWith('tel:')) return match;

    const clickId = generateTrackingId();
    db.prepare(`
      INSERT INTO email_tracking (id, log_id, tenant_id, type, url, redirect_url)
      VALUES (?, ?, ?, 'click', ?, ?)
    `).run(clickId, logId, tenantId, url, url);

    clickTrackingIds.push(clickId);
    const trackUrl = `${BASE_URL()}/track/click/${clickId}`;
    return `<a ${before}href="${trackUrl}"${after}>`;
  });

  // </body> 앞에 픽셀 삽입, 없으면 맨 뒤에
  const finalHtml = wrappedHtml.includes('</body>')
    ? wrappedHtml.replace('</body>', `${pixelHtml}</body>`)
    : wrappedHtml + pixelHtml;

  return { html: finalHtml, openTrackingId: openId, clickTrackingIds };
}

// ── 오픈 이벤트 기록 ─────────────────────────

/**
 * 이메일 오픈 이벤트 처리
 * @returns {boolean} 첫 오픈 여부
 */
// 열람·클릭을 이벤트로 알린다. 구독자: 분석, 아웃바운드 웹훅, A/B 테스트 집계.
// (이전에는 추적 표에만 적고 알리지 않아, 이 이벤트를 기다리는 기능들이 한 번도 불리지 않았다)
function announceEngagement(event, logId, extra = {}) {
  try {
    const log = db.prepare('SELECT tenant_id, recipient, type FROM send_logs WHERE id = ?').get(logId);
    require('../eventbus/eventBus').publish(event, {
      logId, tenantId: log ? log.tenant_id : 'default', recipient: log ? log.recipient : null, channel: log ? log.type : 'EMAIL', ...extra,
    });
  } catch (err) {
    logger.warn('[Tracking] 이벤트 알림 실패', { event, error: err.message });
  }
}

function recordOpen(trackingId, { userAgent, ip } = {}) {
  const row = db.prepare('SELECT * FROM email_tracking WHERE id = ? AND type = ?').get(trackingId, 'open');
  if (!row) return false;

  const isFirst = row.open_count === 0;

  db.prepare(`
    UPDATE email_tracking
    SET open_count = open_count + 1,
        opened_at  = COALESCE(opened_at, datetime('now','localtime')),
        user_agent = COALESCE(user_agent, ?),
        ip_address = COALESCE(ip_address, ?)
    WHERE id = ?
  `).run(userAgent || null, ip || null, trackingId);

  if (isFirst) {
    logger.info('[Tracking] 이메일 오픈', { logId: row.log_id, trackingId, ip });
    announceEngagement('email.open', row.log_id);
    // WebSocket 브로드캐스트
    try {
      const { emitSendUpdate } = require('../realtime/socketServer');
      emitSendUpdate(row.log_id, { event: 'email_open', trackingId, ip, userAgent });
    } catch {}
  }

  return isFirst;
}

// ── 클릭 이벤트 기록 ─────────────────────────

/**
 * 링크 클릭 이벤트 처리
 * @returns {string|null} 리다이렉트 URL
 */
function recordClick(trackingId, { userAgent, ip } = {}) {
  const row = db.prepare('SELECT * FROM email_tracking WHERE id = ? AND type = ?').get(trackingId, 'click');
  if (!row) return null;

  db.prepare(`
    UPDATE email_tracking
    SET click_count = click_count + 1,
        clicked_at  = COALESCE(clicked_at, datetime('now','localtime')),
        user_agent  = COALESCE(user_agent, ?),
        ip_address  = COALESCE(ip_address, ?)
    WHERE id = ?
  `).run(userAgent || null, ip || null, trackingId);

  logger.info('[Tracking] 링크 클릭', { logId: row.log_id, url: row.url, ip });
  announceEngagement('email.click', row.log_id, { url: row.redirect_url || row.url, first: row.click_count === 0 });

  try {
    const { emitSendUpdate } = require('../realtime/socketServer');
    emitSendUpdate(row.log_id, { event: 'email_click', url: row.url, trackingId, ip });
  } catch {}

  return row.redirect_url || row.url;
}

// ── 추적 통계 조회 ───────────────────────────

function getTrackingStats(logId) {
  const rows = db.prepare(`
    SELECT type,
      COUNT(*)             as total,
      SUM(open_count)      as open_count,
      SUM(click_count)     as click_count,
      MIN(opened_at)       as first_open,
      MIN(clicked_at)      as first_click
    FROM email_tracking
    WHERE log_id = ?
    GROUP BY type
  `).all(logId);

  const opens  = rows.find(r => r.type === 'open')  || { open_count: 0 };
  const clicks = rows.find(r => r.type === 'click') || { click_count: 0, total: 0 };

  return {
    logId,
    opens:       opens.open_count  || 0,
    clicks:      clicks.click_count || 0,
    linkCount:   clicks.total       || 0,
    firstOpen:   opens.first_open   || null,
    firstClick:  clicks.first_click || null,
  };
}

function getCampaignTrackingStats(logIds) {
  if (!logIds?.length) return { opens: 0, clicks: 0, openRate: '0%', clickRate: '0%' };

  const placeholders = logIds.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT
      SUM(CASE WHEN type='open'  AND open_count  > 0 THEN 1 ELSE 0 END) as unique_opens,
      SUM(CASE WHEN type='click' AND click_count > 0 THEN 1 ELSE 0 END) as unique_clicks,
      SUM(open_count)  as total_opens,
      SUM(click_count) as total_clicks
    FROM email_tracking
    WHERE log_id IN (${placeholders})
  `).get(...logIds);

  const total     = logIds.length;
  const openRate  = total > 0 ? ((rows.unique_opens  / total) * 100).toFixed(1) + '%' : '0%';
  const clickRate = total > 0 ? ((rows.unique_clicks / total) * 100).toFixed(1) + '%' : '0%';

  return {
    totalSent:    total,
    uniqueOpens:  rows.unique_opens  || 0,
    uniqueClicks: rows.unique_clicks || 0,
    totalOpens:   rows.total_opens   || 0,
    totalClicks:  rows.total_clicks  || 0,
    openRate, clickRate,
  };
}

module.exports = {
  injectTracking, recordOpen, recordClick,
  getTrackingStats, getCampaignTrackingStats,
};
