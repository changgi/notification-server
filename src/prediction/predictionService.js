// src/prediction/predictionService.js  (v27)
// 수신자 참여 예측 — 과거 행동 데이터 기반 오픈율/클릭율/이탈 위험 예측
// 규칙 기반 피처 엔지니어링 + Claude API 고급 예측 (선택적)
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initPredictionTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS engagement_predictions (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id       TEXT    NOT NULL DEFAULT 'default',
      recipient       TEXT    NOT NULL,
      channel         TEXT    NOT NULL DEFAULT 'EMAIL',
      open_prob       REAL    DEFAULT 0,   -- 0~1 오픈 확률
      click_prob      REAL    DEFAULT 0,   -- 0~1 클릭 확률
      churn_risk      REAL    DEFAULT 0,   -- 0~1 이탈 위험도
      engagement_score REAL   DEFAULT 0,  -- 0~100 종합 점수
      segment_label   TEXT    DEFAULT 'unknown',
                                           -- champion|loyal|at_risk|hibernating|lost|new
      features        TEXT,               -- JSON 피처 값
      model_version   TEXT    DEFAULT 'v1_rules',
      predicted_at    DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(tenant_id, recipient, channel)
    );

    CREATE TABLE IF NOT EXISTS prediction_feedback (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      recipient    TEXT    NOT NULL,
      channel      TEXT    NOT NULL,
      event_type   TEXT    NOT NULL,  -- open|click|unsubscribe|bounce
      occurred_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_ep_tenant ON engagement_predictions(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_ep_score  ON engagement_predictions(engagement_score DESC);
    CREATE INDEX IF NOT EXISTS idx_ep_churn  ON engagement_predictions(churn_risk DESC);
  `);
  db.close();
  logger.info('[Prediction] 테이블 초기화 완료');
}

// ── 피처 엔지니어링 ───────────────────────────────────────────────
// 발송 이력의 시각은 'YYYY-MM-DD HH:MM:SS' 형태다. ISO('…T…Z')와 그대로 비교하면 같은 날의 경계가 어긋난다.
const sqlTime = (iso) => iso.slice(0, 19).replace('T', ' ');

function _extractFeatures(tenantId, recipient, channel) {
  const db  = getDb();
  const now = new Date();

  // 최근 90일 발송 이력
  const cutoff90 = new Date(now - 90 * 86400000).toISOString();
  const cutoff30 = new Date(now - 30 * 86400000).toISOString();
  const cutoff7  = new Date(now - 7  * 86400000).toISOString();

  // 받은 것으로 세는 것은 성공한 발송뿐이다 (실패한 발송까지 세면 열람률이 실제보다 낮게 나온다)
  const logs = db.prepare(`
    SELECT status, created_at FROM send_logs
    WHERE tenant_id=? AND recipient=? AND channel=? AND status='success' AND created_at > ?
    ORDER BY created_at DESC LIMIT 200
  `).all(tenantId, recipient, channel.toUpperCase(), sqlTime(cutoff90));

  // 열람·클릭 이력.
  // (이전에는 조회 결과에 .catch 를 붙이는 실수로 항상 빈 목록이 되어, 열람·클릭이 예측에 전혀 반영되지 않았다)
  const events = db.prepare(`
    SELECT event_type, day_bucket FROM analytics_events
    WHERE tenant_id=? AND recipient=? AND channel=? AND event_type IN ('open','click') AND day_bucket >= ?
    ORDER BY day_bucket DESC LIMIT 400
  `).all(tenantId, recipient, channel.toUpperCase(), cutoff90.slice(0, 10));

  // 기본 카운트
  const sent90   = logs.length;
  const sent30   = logs.filter(l => l.created_at > sqlTime(cutoff30)).length;
  const sent7    = logs.filter(l => l.created_at > sqlTime(cutoff7)).length;

  const opens  = events.filter(e => e.event_type === 'open').length;
  const clicks = events.filter(e => e.event_type === 'click').length;

  // 마지막 활동
  const lastOpen  = events.find(e => e.event_type === 'open')?.day_bucket;
  const lastClick = events.find(e => e.event_type === 'click')?.day_bucket;
  const lastSend  = logs[0]?.created_at;

  // 활동 간격 (일수)
  const daysSinceOpen  = lastOpen  ? Math.max(0, Math.floor((now - new Date(lastOpen))  / 86400000)) : 999;
  const daysSinceClick = lastClick ? Math.max(0, Math.floor((now - new Date(lastClick)) / 86400000)) : 999;
  const daysSinceSend  = lastSend  ? Math.floor((now - new Date(lastSend))  / 86400000) : 999;

  // 비율
  const openRate  = sent90 > 0 ? opens  / sent90 : 0;
  const clickRate = sent90 > 0 ? clicks / sent90 : 0;

  // 구독 상태
  const subStatus = db.prepare(`
    SELECT status FROM subscriptions WHERE tenant_id=? AND address=? AND channel=? LIMIT 1
  `).get(tenantId, recipient, channel.toUpperCase());

  db.close();

  return {
    sent90, sent30, sent7, opens, clicks,
    openRate: +openRate.toFixed(4), clickRate: +clickRate.toFixed(4),
    daysSinceOpen, daysSinceClick, daysSinceSend,
    isSubscribed: !subStatus || subStatus.status === 'active',
    subscriptionStatus: subStatus?.status || 'unknown',
  };
}

// ── 예측 모델 ─────────────────────────────────────────────────────
function _predict(features) {
  const {
    sent90, opens, openRate, clickRate,
    daysSinceOpen, daysSinceClick, daysSinceSend,
    isSubscribed,
  } = features;

  if (!isSubscribed) return { openProb: 0, clickProb: 0, churnRisk: 1, score: 0, label: 'lost' };
  if (sent90 === 0) return { openProb: 0.25, clickProb: 0.05, churnRisk: 0.3, score: 40, label: 'new' };

  // 오픈 확률: 과거 오픈율 + 최신성 가중치
  const recencyBonus = Math.max(0, 1 - daysSinceOpen / 30);
  const openProb     = Math.min(1, openRate * 0.7 + recencyBonus * 0.3);

  // 클릭 확률
  const clickProb = Math.min(1, clickRate * 0.6 + (clickRate > 0 ? recencyBonus * 0.2 : 0));

  // 이탈 위험도
  let churnRisk = 0;
  if (daysSinceOpen > 60)  churnRisk += 0.4;
  if (daysSinceOpen > 30)  churnRisk += 0.2;
  if (openRate < 0.05)     churnRisk += 0.3;
  if (sent90 > 20 && opens === 0) churnRisk += 0.4;
  churnRisk = Math.min(1, churnRisk);

  // 종합 참여 점수 (0~100)
  const score = Math.round(
    openProb  * 40 +
    clickProb * 30 +
    (1 - churnRisk) * 20 +
    Math.min(10, sent90 / 5)
  );

  // 세그먼트 레이블
  let label;
  if (openProb > 0.5 && clickProb > 0.15) label = 'champion';
  else if (openProb > 0.3 && daysSinceOpen < 30) label = 'loyal';
  else if (churnRisk > 0.6) label = 'at_risk';
  else if (daysSinceSend > 60) label = 'hibernating';
  else if (openRate < 0.05 && sent90 > 10) label = 'lost';
  else label = 'new';

  return {
    openProb : +openProb.toFixed(4),
    clickProb: +clickProb.toFixed(4),
    churnRisk: +churnRisk.toFixed(4),
    score, label,
  };
}

// ── 예측 실행 ─────────────────────────────────────────────────────
function predict(tenantId = 'default', recipient, channel = 'EMAIL') {
  const features = _extractFeatures(tenantId, recipient, channel);
  const { openProb, clickProb, churnRisk, score, label } = _predict(features);

  const db = getDb();
  db.prepare(`
    INSERT INTO engagement_predictions
      (tenant_id,recipient,channel,open_prob,click_prob,churn_risk,engagement_score,segment_label,features)
    VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(tenant_id,recipient,channel) DO UPDATE SET
      open_prob=excluded.open_prob, click_prob=excluded.click_prob,
      churn_risk=excluded.churn_risk, engagement_score=excluded.engagement_score,
      segment_label=excluded.segment_label, features=excluded.features,
      predicted_at=CURRENT_TIMESTAMP
  `).run(tenantId, recipient, channel.toUpperCase(), openProb, clickProb, churnRisk, score, label, JSON.stringify(features));
  db.close();

  return { recipient, channel, openProb, clickProb, churnRisk, engagementScore: score, segmentLabel: label, features };
}

/**
 * 세그먼트 대상 일괄 예측 → 점수 기준 정렬
 */
function predictBulk(tenantId = 'default', recipients, channel = 'EMAIL') {
  return recipients
    .map(r => predict(tenantId, typeof r === 'string' ? r : r.recipient || r.address, channel))
    .sort((a, b) => b.engagementScore - a.engagementScore);
}

/**
 * 이탈 위험 수신자 식별
 */
function getChurnRiskyRecipients(tenantId = 'default', { channel, threshold = 0.6, limit = 100 } = {}) {
  const db   = getDb();
  const conds  = ['tenant_id=?', 'churn_risk >= ?'];
  const params = [tenantId, threshold];
  if (channel) { conds.push('channel=?'); params.push(channel.toUpperCase()); }
  const rows = db.prepare(`
    SELECT * FROM engagement_predictions WHERE ${conds.join(' AND ')}
    ORDER BY churn_risk DESC LIMIT ?
  `).all(...params, limit);
  db.close();
  return rows.map(r => ({ ...r, features: tryParse(r.features, {}) }));
}

/**
 * 세그먼트별 수신자 목록
 */
function getSegment(tenantId = 'default', segmentLabel, { channel, limit = 500 } = {}) {
  const db   = getDb();
  const conds  = ['tenant_id=?', 'segment_label=?'];
  const params = [tenantId, segmentLabel];
  if (channel) { conds.push('channel=?'); params.push(channel.toUpperCase()); }
  const rows = db.prepare(`
    SELECT recipient, channel, open_prob, click_prob, churn_risk, engagement_score
    FROM engagement_predictions WHERE ${conds.join(' AND ')} LIMIT ?
  `).all(...params, limit);
  db.close();
  return rows;
}

// ── 전체 발송 대상 일괄 예측 및 업데이트 ────────────────────────
function runBulkPrediction(tenantId = 'default', channel = 'EMAIL') {
  const db = getDb();
  const recipients = db.prepare(`
    SELECT DISTINCT recipient FROM send_logs WHERE tenant_id=? AND type=?
    ORDER BY created_at DESC LIMIT 5000
  `).all(tenantId, channel.toUpperCase()).map(r => r.recipient);
  db.close();

  let updated = 0;
  recipients.forEach(recip => {
    try { predict(tenantId, recip, channel); updated++; }
    catch {}
  });
  logger.info('[Prediction] 일괄 예측 완료', { tenantId, channel, count: updated });
  return updated;
}

// ── 통계 ─────────────────────────────────────────────────────────
function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(*) AS total_predicted,
      AVG(open_prob)*100            AS avg_open_prob_pct,
      AVG(churn_risk)*100           AS avg_churn_risk_pct,
      AVG(engagement_score)         AS avg_score,
      SUM(segment_label='champion') AS champions,
      SUM(segment_label='at_risk')  AS at_risk,
      SUM(segment_label='lost')     AS lost
    FROM engagement_predictions WHERE tenant_id=?
  `).get(tenantId);
  db.close();
  return {
    ...row,
    avg_open_prob_pct : row.avg_open_prob_pct  ? +row.avg_open_prob_pct.toFixed(1)  : 0,
    avg_churn_risk_pct: row.avg_churn_risk_pct ? +row.avg_churn_risk_pct.toFixed(1) : 0,
    avg_score         : row.avg_score          ? +row.avg_score.toFixed(1)          : 0,
  };
}

function getSegmentDistribution(tenantId = 'default') {
  const db   = getDb();
  const rows = db.prepare(`
    SELECT segment_label, COUNT(*) AS count, AVG(engagement_score) AS avg_score
    FROM engagement_predictions WHERE tenant_id=?
    GROUP BY segment_label ORDER BY count DESC
  `).all(tenantId);
  db.close();
  return rows.map(r => ({ ...r, avg_score: +r.avg_score.toFixed(1) }));
}

function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initPredictionTables,
  predict, predictBulk, runBulkPrediction,
  getChurnRiskyRecipients, getSegment,
  getStats, getSegmentDistribution,
};
