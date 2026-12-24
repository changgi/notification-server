// src/sendtime/sendTimeService.js  (v22)
// 발송 시각 최적화 — 수신자별 과거 참여 패턴 분석 → 최적 발송 시각 추천
// 오픈·클릭 이력 기반 시간대별 참여율 행렬 계산
'use strict';

const Database = require('better-sqlite3');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = path.join(__dirname, '../../data/notifications.db');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initSendTimeTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS send_time_profiles (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      recipient    TEXT    NOT NULL,
      channel      TEXT    NOT NULL DEFAULT 'EMAIL',
      -- 24시간 × 7요일 참여율 행렬 (JSON, 168개 셀)
      engagement_matrix TEXT,
      -- 통계
      total_sent     INTEGER DEFAULT 0,
      total_opens    INTEGER DEFAULT 0,
      total_clicks   INTEGER DEFAULT 0,
      best_hour      INTEGER,   -- 최적 시간(0-23)
      best_dow       INTEGER,   -- 최적 요일(0=일)
      confidence     REAL DEFAULT 0,   -- 신뢰도 0~1
      last_updated   DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(tenant_id, recipient, channel)
    );

    CREATE TABLE IF NOT EXISTS send_time_recommendations (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      recipient    TEXT    NOT NULL,
      channel      TEXT    NOT NULL,
      recommended_hour INTEGER,
      recommended_dow  INTEGER,
      recommended_at   TEXT,     -- 'YYYY-MM-DDTHH:00' 형식의 다음 최적 시각
      score        REAL,
      reason       TEXT,
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_stp_tenant ON send_time_profiles(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_stp_recip  ON send_time_profiles(recipient);
  `);
  db.close();
  logger.info('[SendTime] 테이블 초기화 완료');
}

// ── 참여 이벤트 기록 ──────────────────────────────────────────────
/**
 * 이메일 오픈/클릭 발생 시 프로필 업데이트
 */
function recordEngagement(tenantId = 'default', recipient, channel = 'EMAIL', eventType, timestamp) {
  try {
    const ts  = timestamp ? new Date(timestamp) : new Date();
    const hod = ts.getHours();
    const dow = ts.getDay();

    const db      = getDb();
    const profile = db.prepare(
      'SELECT * FROM send_time_profiles WHERE tenant_id=? AND recipient=? AND channel=?'
    ).get(tenantId, recipient, channel.toUpperCase());

    let matrix = profile ? tryParse(profile.engagement_matrix, _emptyMatrix()) : _emptyMatrix();

    // 참여 카운트 증가
    if (!matrix[hod]) matrix[hod] = {};
    if (!matrix[hod][dow]) matrix[hod][dow] = { sends: 0, opens: 0, clicks: 0 };
    if (eventType === 'open')  matrix[hod][dow].opens++;
    if (eventType === 'click') matrix[hod][dow].clicks++;

    const totalOpens  = (profile?.total_opens  || 0) + (eventType === 'open'  ? 1 : 0);
    const totalClicks = (profile?.total_clicks || 0) + (eventType === 'click' ? 1 : 0);
    const { bestHour, bestDow, confidence } = _computeBest(matrix, profile?.total_sent || 0);

    db.prepare(`
      INSERT INTO send_time_profiles
        (tenant_id,recipient,channel,engagement_matrix,total_opens,total_clicks,best_hour,best_dow,confidence,last_updated)
      VALUES(?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)
      ON CONFLICT(tenant_id,recipient,channel) DO UPDATE SET
        engagement_matrix = excluded.engagement_matrix,
        total_opens       = excluded.total_opens,
        total_clicks      = excluded.total_clicks,
        best_hour         = excluded.best_hour,
        best_dow          = excluded.best_dow,
        confidence        = excluded.confidence,
        last_updated      = CURRENT_TIMESTAMP
    `).run(tenantId, recipient, channel.toUpperCase(),
           JSON.stringify(matrix), totalOpens, totalClicks, bestHour, bestDow, confidence);

    db.close();
  } catch (err) {
    logger.error('[SendTime] recordEngagement 오류', { error: err.message });
  }
}

/**
 * 발송 기록 (분모 증가)
 */
function recordSend(tenantId = 'default', recipient, channel = 'EMAIL', timestamp) {
  try {
    const ts  = timestamp ? new Date(timestamp) : new Date();
    const hod = ts.getHours();
    const dow = ts.getDay();
    const db  = getDb();

    const profile = db.prepare(
      'SELECT * FROM send_time_profiles WHERE tenant_id=? AND recipient=? AND channel=?'
    ).get(tenantId, recipient, channel.toUpperCase());

    let matrix = profile ? tryParse(profile.engagement_matrix, _emptyMatrix()) : _emptyMatrix();
    if (!matrix[hod]) matrix[hod] = {};
    if (!matrix[hod][dow]) matrix[hod][dow] = { sends: 0, opens: 0, clicks: 0 };
    matrix[hod][dow].sends++;

    const totalSent = (profile?.total_sent || 0) + 1;

    db.prepare(`
      INSERT INTO send_time_profiles(tenant_id,recipient,channel,engagement_matrix,total_sent,last_updated)
      VALUES(?,?,?,?,?,CURRENT_TIMESTAMP)
      ON CONFLICT(tenant_id,recipient,channel) DO UPDATE SET
        engagement_matrix = excluded.engagement_matrix,
        total_sent        = excluded.total_sent,
        last_updated      = CURRENT_TIMESTAMP
    `).run(tenantId, recipient, channel.toUpperCase(), JSON.stringify(matrix), totalSent);
    db.close();
  } catch {}
}

// ── 최적 발송 시각 추천 ────────────────────────────────────────────
/**
 * @returns {{ hour, dow, nextSendAt, score, reason, confidence }}
 */
function recommend(tenantId = 'default', recipient, channel = 'EMAIL', { lookAheadHours = 168 } = {}) {
  const db      = getDb();
  const profile = db.prepare(
    'SELECT * FROM send_time_profiles WHERE tenant_id=? AND recipient=? AND channel=?'
  ).get(tenantId, recipient, channel.toUpperCase());
  db.close();

  if (!profile || profile.total_sent < 5) {
    // 데이터 부족 — 전역 최적 시각 사용 (화·수·목 10-11시)
    return _fallbackRecommendation(lookAheadHours);
  }

  const matrix     = tryParse(profile.engagement_matrix, _emptyMatrix());
  const { bestHour, bestDow, confidence, topSlots } = _computeBest(matrix, profile.total_sent);

  const nextSendAt = _nextOccurrence(bestHour, bestDow, lookAheadHours);
  const score      = confidence;
  const reason     = confidence > 0.7
    ? `${_DOW_KO[bestDow]} ${bestHour}시가 오픈율 최고 (과거 ${profile.total_opens}회 오픈)`
    : `제한적 데이터 기반 추천 (발송 ${profile.total_sent}건)`;

  // 추천 이력 저장
  const db2 = getDb();
  db2.prepare(`
    INSERT INTO send_time_recommendations(tenant_id,recipient,channel,recommended_hour,recommended_dow,recommended_at,score,reason)
    VALUES(?,?,?,?,?,?,?,?)
  `).run(tenantId, recipient, channel.toUpperCase(), bestHour, bestDow, nextSendAt, score, reason);
  db2.close();

  return {
    hour: bestHour, dow: bestDow,
    nextSendAt, score: +score.toFixed(3),
    confidence: +confidence.toFixed(3),
    reason, topSlots,
    dataPoints: profile.total_sent,
  };
}

/**
 * 수신자 목록에 대한 일괄 추천 — 최적 발송 시각 기준 정렬
 */
function recommendBulk(tenantId = 'default', recipients, channel = 'EMAIL') {
  return recipients.map(recip => {
    const r = typeof recip === 'string' ? recip : (recip.recipient || recip.address);
    return { recipient: r, ...recommend(tenantId, r, channel) };
  });
}

/**
 * 추천 기반 발송 시각 분산 — 수신자를 최적 시각 버킷으로 그룹화
 */
function scheduleBuckets(tenantId = 'default', recipients, channel = 'EMAIL') {
  const recs    = recommendBulk(tenantId, recipients, channel);
  const buckets = {};  // nextSendAt → [recipient, ...]
  recs.forEach(r => {
    const key = r.nextSendAt || 'immediate';
    if (!buckets[key]) buckets[key] = [];
    buckets[key].push(r.recipient);
  });
  return Object.entries(buckets)
    .map(([sendAt, recips]) => ({ sendAt, recipients: recips, count: recips.length }))
    .sort((a, b) => a.sendAt.localeCompare(b.sendAt));
}

// ── 집계·통계 ─────────────────────────────────────────────────────
function getProfile(tenantId, recipient, channel = 'EMAIL') {
  const db = getDb();
  const p  = db.prepare('SELECT * FROM send_time_profiles WHERE tenant_id=? AND recipient=? AND channel=?')
    .get(tenantId, recipient, channel.toUpperCase());
  db.close();
  return p ? { ...p, engagement_matrix: tryParse(p.engagement_matrix, {}) } : null;
}

function getGlobalBestTimes(tenantId = 'default', channel = 'EMAIL') {
  const db   = getDb();
  const rows = db.prepare(`
    SELECT best_hour, best_dow, COUNT(*) AS cnt, AVG(confidence) AS avg_conf
    FROM send_time_profiles
    WHERE tenant_id=? AND channel=? AND best_hour IS NOT NULL
    GROUP BY best_hour, best_dow
    ORDER BY cnt DESC, avg_conf DESC
    LIMIT 10
  `).all(tenantId, channel.toUpperCase());
  db.close();
  return rows.map(r => ({
    hour: r.best_hour, dow: r.best_dow,
    label: `${_DOW_KO[r.best_dow]} ${r.best_hour}시`,
    recipients: r.cnt, avgConfidence: +r.avg_conf.toFixed(3),
  }));
}

function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(*) AS total_profiles,
      COUNT(DISTINCT recipient) AS recipients,
      AVG(confidence) AS avg_confidence,
      SUM(total_sent) AS total_sent,
      SUM(total_opens) AS total_opens
    FROM send_time_profiles WHERE tenant_id=?
  `).get(tenantId);
  db.close();
  return row;
}

// ── 내부 유틸 ────────────────────────────────────────────────────
function _computeBest(matrix, totalSent) {
  let best = { hour: 10, dow: 2, score: -1 }; // 기본: 화요일 10시
  const topSlots = [];

  for (let h = 0; h < 24; h++) {
    for (let d = 0; d < 7; d++) {
      const cell  = matrix[h]?.[d] || { sends: 0, opens: 0, clicks: 0 };
      const sends = cell.sends || 0;
      if (sends < 2) continue;
      // 점수 = 오픈율 × 0.6 + 클릭율 × 0.4
      const openRate  = sends > 0 ? cell.opens  / sends : 0;
      const clickRate = sends > 0 ? cell.clicks / sends : 0;
      const score     = openRate * 0.6 + clickRate * 0.4;
      topSlots.push({ hour: h, dow: d, score: +score.toFixed(3), sends });
      if (score > best.score) { best = { hour: h, dow: d, score }; }
    }
  }

  const confidence = Math.min(1, totalSent / 50); // 50건 이상이면 신뢰도 1.0
  topSlots.sort((a, b) => b.score - a.score);

  return { bestHour: best.hour, bestDow: best.dow, confidence, topSlots: topSlots.slice(0, 5) };
}

function _emptyMatrix() {
  const m = {};
  for (let h = 0; h < 24; h++) {
    m[h] = {};
    for (let d = 0; d < 7; d++) m[h][d] = { sends: 0, opens: 0, clicks: 0 };
  }
  return m;
}

function _nextOccurrence(hour, dow, lookAheadHours = 168) {
  const now    = new Date();
  const target = new Date(now);
  target.setMinutes(0, 0, 0);
  target.setHours(hour);

  // 오늘 같은 요일, 같은 시각이 지났으면 다음 주
  let diff = dow - now.getDay();
  if (diff < 0 || (diff === 0 && now.getHours() >= hour)) diff += 7;
  target.setDate(target.getDate() + diff);

  // lookAheadHours 초과 시 즉시 발송
  const hoursAway = (target - now) / 3600000;
  if (hoursAway > lookAheadHours) return new Date(now.getTime() + 3600000).toISOString().slice(0, 13) + ':00';

  return target.toISOString().slice(0, 13) + ':00';
}

function _fallbackRecommendation(lookAheadHours) {
  // 글로벌 최적: 화요일(2) 10시 또는 수요일(3) 10시
  const best = [{ hour: 10, dow: 2 }, { hour: 14, dow: 3 }, { hour: 9, dow: 2 }];
  const pick = best[0];
  return {
    hour: pick.hour, dow: pick.dow,
    nextSendAt: _nextOccurrence(pick.hour, pick.dow, lookAheadHours),
    score: 0, confidence: 0,
    reason: '기본 추천 (데이터 부족 — 화요일 10시)',
    dataPoints: 0,
  };
}

const _DOW_KO = ['일', '월', '화', '수', '목', '금', '토'];
function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initSendTimeTables,
  recordEngagement, recordSend,
  recommend, recommendBulk, scheduleBuckets,
  getProfile, getGlobalBestTimes, getStats,
};
