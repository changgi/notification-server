// src/analytics/analyticsService.js  (v13)
// 통합 분석 서비스 — 발송 통계·시간대 히트맵·채널 추이·참여율 집계
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initAnalyticsTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS analytics_events (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id   TEXT    NOT NULL DEFAULT 'default',
      event_type  TEXT    NOT NULL,   -- send.success|send.failed|open|click
      channel     TEXT,               -- EMAIL|SMS|KAKAO
      recipient   TEXT,
      log_id      INTEGER,
      hour_bucket TEXT,               -- YYYY-MM-DDTHH
      day_bucket  TEXT,               -- YYYY-MM-DD
      week_bucket TEXT,               -- YYYY-WW
      month_bucket TEXT,              -- YYYY-MM
      dow         INTEGER,            -- 요일 0=일~6=토
      hod         INTEGER,            -- 시간 0~23
      metadata    TEXT,               -- JSON
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS analytics_daily (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      day_bucket   TEXT    NOT NULL,
      channel      TEXT    NOT NULL DEFAULT 'ALL',
      sent         INTEGER DEFAULT 0,
      delivered    INTEGER DEFAULT 0,
      failed       INTEGER DEFAULT 0,
      opens        INTEGER DEFAULT 0,
      clicks       INTEGER DEFAULT 0,
      unsubscribes INTEGER DEFAULT 0,
      bounces      INTEGER DEFAULT 0,
      UNIQUE(tenant_id, day_bucket, channel)
    );

    CREATE INDEX IF NOT EXISTS idx_ae_tenant  ON analytics_events(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_ae_day     ON analytics_events(day_bucket);
    CREATE INDEX IF NOT EXISTS idx_ae_type    ON analytics_events(event_type);
    CREATE INDEX IF NOT EXISTS idx_ae_hod     ON analytics_events(hod);
    CREATE INDEX IF NOT EXISTS idx_ad_tenant  ON analytics_daily(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_ad_day     ON analytics_daily(day_bucket);
  `);
  db.close();
  logger.info('[Analytics] 테이블 초기화 완료');
}

// ── 이벤트 기록 ────────────────────────────────────────────────────
function recordSendEvent(status, { tenantId = 'default', channel, recipient, logId, metadata } = {}) {
  try {
    const db    = getDb();
    const now   = new Date();
    const hb    = now.toISOString().slice(0, 13);
    const db_   = now.toISOString().slice(0, 10);
    const wb    = getISOWeek(now);
    const mb    = now.toISOString().slice(0, 7);
    const dow   = now.getDay();
    const hod   = now.getHours();
    const evType = `send.${status}`;
    const ch     = (channel || 'UNKNOWN').toUpperCase();

    db.prepare(`
      INSERT INTO analytics_events
        (tenant_id,event_type,channel,recipient,log_id,hour_bucket,day_bucket,week_bucket,month_bucket,dow,hod,metadata)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(tenantId, evType, ch, recipient || null, logId || null, hb, db_, wb, mb, dow, hod,
           metadata ? JSON.stringify(metadata) : null);

    // 일별 집계 업데이트
    const col = status === 'success' ? 'sent' : 'failed';
    _upsertDaily(db, tenantId, db_, ch, col, 1);
    _upsertDaily(db, tenantId, db_, 'ALL', col, 1);
    db.close();
  } catch (err) {
    logger.error('[Analytics] recordSendEvent 오류', { error: err.message });
  }
}

function recordEngagementEvent(type, { tenantId = 'default', channel, logId, recipient, metadata } = {}) {
  try {
    const db  = getDb();
    const now = new Date();
    const hb  = now.toISOString().slice(0, 13);
    const db_ = now.toISOString().slice(0, 10);
    const wb  = getISOWeek(now);
    const mb  = now.toISOString().slice(0, 7);
    const ch  = (channel || 'EMAIL').toUpperCase();

    db.prepare(`
      INSERT INTO analytics_events
        (tenant_id,event_type,channel,recipient,log_id,hour_bucket,day_bucket,week_bucket,month_bucket,dow,hod,metadata)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(tenantId, type, ch, recipient || null, logId || null, hb, db_, wb, mb, now.getDay(), now.getHours(),
           metadata ? JSON.stringify(metadata) : null);   // recipient: 누가 열었는지 (참여 예측이 수신자별로 센다)

    const col = type === 'open' ? 'opens' : 'clicks';
    _upsertDaily(db, tenantId, db_, ch, col, 1);
    _upsertDaily(db, tenantId, db_, 'ALL', col, 1);
    db.close();
  } catch (err) {
    logger.error('[Analytics] recordEngagementEvent 오류', { error: err.message });
  }
}

function _upsertDaily(db, tenantId, day, channel, col, val) {
  db.prepare(`
    INSERT INTO analytics_daily(tenant_id,day_bucket,channel,${col})
    VALUES(?,?,?,?)
    ON CONFLICT(tenant_id,day_bucket,channel) DO UPDATE SET ${col} = ${col} + ?
  `).run(tenantId, day, channel, val, val);
}

// ── 집계 쿼리 ─────────────────────────────────────────────────────

/** 전체 요약 */
function getSummary(tenantId = 'default', { from, to } = {}) {
  const db = getDb();
  const { where, params } = _dateWhere(tenantId, from, to, 'day_bucket');
  const row = db.prepare(`
    SELECT
      SUM(sent)         AS total_sent,
      SUM(delivered)    AS total_delivered,
      SUM(failed)       AS total_failed,
      SUM(opens)        AS total_opens,
      SUM(clicks)       AS total_clicks,
      SUM(unsubscribes) AS total_unsubs,
      SUM(bounces)      AS total_bounces,
      COUNT(DISTINCT day_bucket) AS active_days
    FROM analytics_daily
    WHERE ${where} AND channel='ALL'
  `).get(...params);

  const sent    = row.total_sent || 0;
  const opens   = row.total_opens || 0;
  const clicks  = row.total_clicks || 0;
  const failed  = row.total_failed || 0;
  db.close();
  return {
    ...row,
    open_rate    : sent > 0 ? +(opens  / sent * 100).toFixed(2) : 0,
    click_rate   : sent > 0 ? +(clicks / sent * 100).toFixed(2) : 0,
    fail_rate    : sent > 0 ? +(failed / sent * 100).toFixed(2) : 0,
  };
}

/** 채널별 현황 */
function getChannelBreakdown(tenantId = 'default', { from, to } = {}) {
  const db = getDb();
  const { where, params } = _dateWhere(tenantId, from, to, 'day_bucket');
  const rows = db.prepare(`
    SELECT channel,
      SUM(sent) AS sent, SUM(failed) AS failed,
      SUM(opens) AS opens, SUM(clicks) AS clicks
    FROM analytics_daily
    WHERE ${where} AND channel != 'ALL'
    GROUP BY channel ORDER BY sent DESC
  `).all(...params);
  db.close();
  return rows.map(r => ({
    ...r,
    open_rate : r.sent > 0 ? +(r.opens  / r.sent * 100).toFixed(2) : 0,
    click_rate: r.sent > 0 ? +(r.clicks / r.sent * 100).toFixed(2) : 0,
    fail_rate : r.sent > 0 ? +(r.failed / r.sent * 100).toFixed(2) : 0,
  }));
}

/** 일별 추이 */
function getDailyTrend(tenantId = 'default', { from, to, channel = 'ALL', last = 30 } = {}) {
  const db = getDb();
  const rows = db.prepare(`
    SELECT day_bucket AS date,
      sent, failed, opens, clicks, unsubscribes
    FROM analytics_daily
    WHERE tenant_id=? AND channel=?
      ${from ? "AND day_bucket >= ?" : ""}
      ${to   ? "AND day_bucket <= ?" : ""}
    ORDER BY day_bucket DESC LIMIT ?
  `).all(...[tenantId, channel, ...(from ? [from] : []), ...(to ? [to] : []), last]);
  db.close();
  return rows.reverse();
}

/** 시간대별 히트맵 (0–23시 × 0–6요일) */
function getHeatmap(tenantId = 'default', { from, to, eventType = 'send.success' } = {}) {
  const db = getDb();
  const { where, params } = _dateWhere(tenantId, from, to, 'day_bucket');
  const rows = db.prepare(`
    SELECT hod, dow, COUNT(*) AS cnt
    FROM analytics_events
    WHERE tenant_id=? AND event_type=?
      ${from ? "AND day_bucket >= ?" : ""}
      ${to   ? "AND day_bucket <= ?" : ""}
    GROUP BY hod, dow
  `).all(tenantId, eventType, ...(from ? [from] : []), ...(to ? [to] : []));
  db.close();

  // 24×7 행렬 초기화
  const matrix = Array.from({ length: 24 }, (_, h) =>
    Array.from({ length: 7 }, (_, d) => ({ hod: h, dow: d, cnt: 0 }))
  );
  rows.forEach(r => { if (r.hod < 24 && r.dow < 7) matrix[r.hod][r.dow].cnt = r.cnt; });
  return matrix;
}

/** 월별 추이 */
function getMonthlyTrend(tenantId = 'default', { channel = 'ALL', last = 12 } = {}) {
  const db   = getDb();
  const rows = db.prepare(`
    SELECT month_bucket AS month, COUNT(*) AS events,
      SUM(CASE WHEN event_type='send.success' THEN 1 ELSE 0 END) AS sent,
      SUM(CASE WHEN event_type='send.failed'  THEN 1 ELSE 0 END) AS failed,
      SUM(CASE WHEN event_type='open'         THEN 1 ELSE 0 END) AS opens,
      SUM(CASE WHEN event_type='click'        THEN 1 ELSE 0 END) AS clicks
    FROM analytics_events
    WHERE tenant_id=? AND (channel=? OR ?='ALL')
    GROUP BY month_bucket ORDER BY month_bucket DESC LIMIT ?
  `).all(tenantId, channel, channel, last);
  db.close();
  return rows.reverse();
}

/** 상위 참여 수신자 (클릭 기준) */
function getTopRecipients(tenantId = 'default', { limit = 10, from, to } = {}) {
  const db   = getDb();
  const rows = db.prepare(`
    SELECT recipient,
      COUNT(*) AS total_events,
      SUM(event_type='send.success') AS sent,
      SUM(event_type='open')         AS opens,
      SUM(event_type='click')        AS clicks
    FROM analytics_events
    WHERE tenant_id=? AND recipient IS NOT NULL
      ${from ? "AND day_bucket >= ?" : ""}
      ${to   ? "AND day_bucket <= ?" : ""}
    GROUP BY recipient ORDER BY clicks DESC LIMIT ?
  `).all(tenantId, ...(from ? [from] : []), ...(to ? [to] : []), limit);
  db.close();
  return rows;
}

/** API Key별 사용 통계 */
function getApiKeyStats(tenantId = 'default', { from, to } = {}) {
  const db = getDb();
  const rows = db.prepare(`
    SELECT ak.name AS key_name, ak.key_prefix,
      COUNT(u.id)  AS total_calls,
      COUNT(DISTINCT DATE(u.created_at)) AS active_days,
      MAX(u.created_at) AS last_used
    FROM api_keys ak
    LEFT JOIN api_key_usage u ON u.key_id = ak.id
      ${from ? "AND DATE(u.created_at) >= ?" : ""}
      ${to   ? "AND DATE(u.created_at) <= ?" : ""}
    WHERE ak.tenant_id = ?
    GROUP BY ak.id ORDER BY total_calls DESC
  `).all(...(from ? [from] : []), ...(to ? [to] : []), tenantId);
  db.close();
  return rows;
}

/** 엔드포인트별 호출 빈도 */
function getEndpointStats(tenantId = 'default', { from, to, limit = 20 } = {}) {
  const db = getDb();
  const rows = db.prepare(`
    SELECT endpoint,
      COUNT(*) AS total_calls,
      SUM(CASE WHEN status < 400 THEN 1 ELSE 0 END) AS success_calls,
      COUNT(DISTINCT DATE(created_at))            AS active_days,
      MAX(created_at) AS last_called
    FROM api_key_usage
    WHERE key_id IN (SELECT id FROM api_keys WHERE tenant_id=?)
      ${from ? "AND DATE(created_at) >= ?" : ""}
      ${to   ? "AND DATE(created_at) <= ?" : ""}
    GROUP BY endpoint ORDER BY total_calls DESC LIMIT ?
  `).all(tenantId, ...(from ? [from] : []), ...(to ? [to] : []), limit);
  db.close();
  return rows;
}

// ── 유틸 ───────────────────────────────────────────────────────────
function _dateWhere(tenantId, from, to, col) {
  const conds  = ['tenant_id = ?'];
  const params = [tenantId];
  if (from) { conds.push(`${col} >= ?`); params.push(from); }
  if (to)   { conds.push(`${col} <= ?`); params.push(to); }
  return { where: conds.join(' AND '), params };
}

function getISOWeek(d) {
  const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  date.setUTCDate(date.getUTCDate() + 4 - (date.getUTCDay() || 7));
  const year = date.getUTCFullYear();
  const start = new Date(Date.UTC(year, 0, 1));
  const week  = Math.ceil((((date - start) / 86400000) + 1) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

// ── 백필: 기존 send_logs → analytics_daily 마이그레이션 ────────────
function backfillFromSendLogs(tenantId = 'default') {
  try {
    const db   = getDb();
    const rows = db.prepare(`
      SELECT DATE(created_at) AS day, channel,
        COUNT(*) AS total,
        SUM(CASE WHEN status='success' THEN 1 ELSE 0 END) AS sent,
        SUM(CASE WHEN status='failed'  THEN 1 ELSE 0 END) AS failed
      FROM send_logs
      WHERE tenant_id=?
      GROUP BY day, channel
    `).all(tenantId);

    rows.forEach(r => {
      _upsertDaily(db, tenantId, r.day, r.channel || 'UNKNOWN', 'sent',   r.sent   || 0);
      _upsertDaily(db, tenantId, r.day, r.channel || 'UNKNOWN', 'failed', r.failed || 0);
      _upsertDaily(db, tenantId, r.day, 'ALL',                  'sent',   r.sent   || 0);
      _upsertDaily(db, tenantId, r.day, 'ALL',                  'failed', r.failed || 0);
    });
    db.close();
    logger.info('[Analytics] 백필 완료', { tenantId, days: rows.length });
    return rows.length;
  } catch (err) {
    logger.error('[Analytics] 백필 오류', { error: err.message });
    return 0;
  }
}

module.exports = {
  initAnalyticsTables,
  recordSendEvent, recordEngagementEvent,
  getSummary, getChannelBreakdown, getDailyTrend, getHeatmap,
  getMonthlyTrend, getTopRecipients,
  getApiKeyStats, getEndpointStats,
  backfillFromSendLogs,
};
