// src/journey/journeyService.js  (v31)
// 수신자 여정 맵 — 개별 수신자의 모든 채널 접점을 타임라인으로 추적
'use strict';

const Database = require('better-sqlite3');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = path.join(__dirname, '../../data/notifications.db');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initJourneyTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS journey_touchpoints (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      recipient    TEXT    NOT NULL,
      touchpoint_type TEXT NOT NULL, -- send|open|click|reply|unsubscribe|conversion|custom
      channel      TEXT,
      source       TEXT,  -- campaign_id, flow_id, broadcast_id, manual 등
      title        TEXT,
      detail       TEXT,  -- JSON 상세 데이터
      sentiment    TEXT,  -- positive|neutral|negative
      value        REAL,  -- 전환 가치 등
      occurred_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS journey_milestones (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      recipient    TEXT    NOT NULL,
      milestone    TEXT    NOT NULL,  -- first_send|first_open|first_click|subscriber|power_user|churned|reactivated
      achieved_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
      detail       TEXT,
      UNIQUE(tenant_id, recipient, milestone)
    );

    CREATE INDEX IF NOT EXISTS idx_jt_tenant  ON journey_touchpoints(tenant_id, recipient);
    CREATE INDEX IF NOT EXISTS idx_jt_time    ON journey_touchpoints(recipient, occurred_at DESC);
    CREATE INDEX IF NOT EXISTS idx_jm_recip   ON journey_milestones(tenant_id, recipient);
  `);
  db.close();
  logger.info('[Journey] 테이블 초기화 완료');
}

// ── 접점 기록 ─────────────────────────────────────────────────────
function recordTouchpoint({
  tenantId = 'default', recipient, touchpointType, channel,
  source, title, detail, sentiment, value, occurredAt,
}) {
  if (!recipient || !touchpointType) return;
  try {
    const db = getDb();
    db.prepare(`
      INSERT INTO journey_touchpoints(tenant_id,recipient,touchpoint_type,channel,source,title,detail,sentiment,value,occurred_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)
    `).run(tenantId, recipient, touchpointType, channel || null, source || null, title || null,
           detail ? JSON.stringify(detail) : null, sentiment || null, value ?? null,
           occurredAt || new Date().toISOString());
    db.close();

    // 마일스톤 체크
    setImmediate(() => _checkMilestones(tenantId, recipient, touchpointType));
  } catch (err) {
    logger.warn('[Journey] 접점 기록 실패', { error: err.message });
  }
}

// ── 수신자 여정 조회 ──────────────────────────────────────────────
function getJourney(tenantId = 'default', recipient, { days = 90, limit = 200 } = {}) {
  const db      = getDb();
  const cutoff  = new Date(Date.now() - days * 86400000).toISOString();
  const points  = db.prepare(`
    SELECT * FROM journey_touchpoints WHERE tenant_id=? AND recipient=? AND occurred_at > ?
    ORDER BY occurred_at DESC LIMIT ?
  `).all(tenantId, recipient, cutoff, limit);
  const milestones = db.prepare('SELECT * FROM journey_milestones WHERE tenant_id=? AND recipient=? ORDER BY achieved_at').all(tenantId, recipient);
  db.close();

  // 채널별 집계
  const byChannel = {};
  const byType    = {};
  let totalValue  = 0;
  points.forEach(p => {
    byChannel[p.channel || 'unknown'] = (byChannel[p.channel || 'unknown'] || 0) + 1;
    byType[p.touchpoint_type]         = (byType[p.touchpoint_type] || 0) + 1;
    totalValue                        += p.value || 0;
  });

  return {
    recipient, days,
    touchpoints : points.map(p => ({ ...p, detail: tryParse(p.detail) })),
    milestones,
    summary: {
      total: points.length, byChannel, byType,
      totalValue: +totalValue.toFixed(2),
      firstTouch: points[points.length - 1]?.occurred_at,
      lastTouch : points[0]?.occurred_at,
    },
  };
}

// ── 여정 비교 (코호트) ────────────────────────────────────────────
function compareJourneys(tenantId = 'default', recipients, { days = 30 } = {}) {
  return recipients.map(r => {
    const j = getJourney(tenantId, r, { days, limit: 50 });
    return {
      recipient : r,
      touchpoints: j.summary.total,
      channels   : Object.keys(j.summary.byChannel).length,
      lastTouch  : j.summary.lastTouch,
      milestones : j.milestones.map(m => m.milestone),
      totalValue : j.summary.totalValue,
    };
  });
}

// ── 마일스톤 ─────────────────────────────────────────────────────
function _checkMilestones(tenantId, recipient, touchpointType) {
  try {
    const db = getDb();
    const counts = db.prepare('SELECT touchpoint_type, COUNT(*) AS cnt FROM journey_touchpoints WHERE tenant_id=? AND recipient=? GROUP BY touchpoint_type').all(tenantId, recipient);
    const map    = {};
    counts.forEach(c => { map[c.touchpoint_type] = c.cnt; });

    const toAchieve = [];
    if ((map.send || 0) >= 1  && !_hasMilestone(db, tenantId, recipient, 'first_send'))   toAchieve.push('first_send');
    if ((map.open || 0) >= 1  && !_hasMilestone(db, tenantId, recipient, 'first_open'))   toAchieve.push('first_open');
    if ((map.click || 0) >= 1 && !_hasMilestone(db, tenantId, recipient, 'first_click'))  toAchieve.push('first_click');
    if ((map.open || 0) >= 10 && !_hasMilestone(db, tenantId, recipient, 'power_user'))   toAchieve.push('power_user');
    if (touchpointType === 'unsubscribe' && !_hasMilestone(db, tenantId, recipient, 'churned')) toAchieve.push('churned');
    if (touchpointType === 'conversion') toAchieve.push('conversion');

    const ins = db.prepare('INSERT OR IGNORE INTO journey_milestones(tenant_id,recipient,milestone) VALUES(?,?,?)');
    toAchieve.forEach(m => ins.run(tenantId, recipient, m));
    db.close();
  } catch {}
}

function _hasMilestone(db, tenantId, recipient, milestone) {
  return !!db.prepare('SELECT id FROM journey_milestones WHERE tenant_id=? AND recipient=? AND milestone=?').get(tenantId, recipient, milestone);
}

// ── 이벤트 버스 연동 ──────────────────────────────────────────────
function connectEventBus() {
  try {
    const eb = require('../eventbus/eventBus');
    eb.register('send.success', 'journey-send', p => {
      if (p.recipient) recordTouchpoint({ tenantId: p.tenantId, recipient: p.recipient, touchpointType: 'send', channel: p.channel, source: p.campaignId || p.source, title: '메시지 발송' });
    });
    eb.register('email.open', 'journey-open', p => {
      if (p.recipient) recordTouchpoint({ tenantId: p.tenantId, recipient: p.recipient, touchpointType: 'open', channel: 'EMAIL', title: '이메일 오픈' });
    });
    eb.register('email.click', 'journey-click', p => {
      if (p.recipient) recordTouchpoint({ tenantId: p.tenantId, recipient: p.recipient, touchpointType: 'click', channel: 'EMAIL', title: '링크 클릭' });
    });
    logger.info('[Journey] 이벤트 버스 연결 완료');
  } catch {}
}

function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(DISTINCT recipient) AS recipients,
      COUNT(*) AS total_touchpoints,
      SUM(value) AS total_value,
      COUNT(DISTINCT touchpoint_type) AS event_types
    FROM journey_touchpoints WHERE tenant_id=?
  `).get(tenantId);
  const milestoneStats = db.prepare('SELECT milestone, COUNT(*) AS cnt FROM journey_milestones WHERE tenant_id=? GROUP BY milestone ORDER BY cnt DESC').all(tenantId);
  db.close();
  return { ...row, total_value: +(row.total_value || 0).toFixed(2), milestones: milestoneStats };
}

function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initJourneyTables, connectEventBus,
  recordTouchpoint, getJourney, compareJourneys, getStats,
};
