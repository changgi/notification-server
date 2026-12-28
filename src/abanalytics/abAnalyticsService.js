// src/abanalytics/abAnalyticsService.js  (v31)
// A/B 분석 고도화 — 통계적 유의성, 베이지안 추론, 자동 승자 선택
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initAbAnalyticsTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS ab_analysis_results (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      test_id      INTEGER NOT NULL,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      analyzed_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
      -- 통계
      control_n    INTEGER, control_conversions INTEGER,
      variant_n    INTEGER, variant_conversions INTEGER,
      control_rate REAL,    variant_rate REAL,
      lift_pct     REAL,
      -- 통계 유의성
      z_score      REAL,
      p_value      REAL,
      confidence   REAL,   -- 0~1
      is_significant INTEGER DEFAULT 0,
      -- 베이지안
      bayesian_prob REAL,  -- variant가 control보다 좋을 확률
      expected_loss REAL,  -- 기대 손실
      -- 결론
      winner       TEXT,   -- control|variant|inconclusive
      recommendation TEXT,
      auto_applied INTEGER DEFAULT 0,
      UNIQUE(test_id, analyzed_at)
    );

    CREATE TABLE IF NOT EXISTS ab_auto_actions (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      test_id     INTEGER NOT NULL,
      tenant_id   TEXT    NOT NULL DEFAULT 'default',
      action      TEXT    NOT NULL, -- promote_winner|extend_test|stop_test
      winner      TEXT,
      reason      TEXT,
      executed_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_aar_test ON ab_analysis_results(test_id);
  `);
  db.close();
  logger.info('[ABAnalytics] 테이블 초기화 완료');
}

// ── 핵심 분석 함수 ────────────────────────────────────────────────
/**
 * A/B 테스트 통계 분석
 * @returns {object} 분석 결과
 */
function analyze(testId, tenantId = 'default') {
  const db   = getDb();
  const test = db.prepare('SELECT * FROM ab_tests WHERE id=? AND tenant_id=?').get(testId, tenantId);
  if (!test) { db.close(); return null; }

  const variants = db.prepare('SELECT * FROM ab_variants WHERE test_id=?').all(testId);
  db.close();
  if (variants.length < 2) return { error: '변형이 2개 이상 필요합니다' };

  // 컨트롤 = 첫 번째, 변형 = 두 번째 (확장 가능)
  const control = variants[0];
  const variant = variants[1];

  const cN    = control.impressions || 0;
  const cConv = control.conversions || (control.clicks || 0);
  const vN    = variant.impressions || 0;
  const vConv = variant.conversions || (variant.clicks || 0);

  if (cN === 0 || vN === 0) return { error: '데이터 부족' };

  const cRate = cConv / cN;
  const vRate = vConv / vN;
  const lift  = cRate > 0 ? ((vRate - cRate) / cRate) * 100 : 0;

  // ── 빈도주의: Z-test ─────────────────────────────────────────────
  const pPool  = (cConv + vConv) / (cN + vN);
  const se     = Math.sqrt(pPool * (1 - pPool) * (1/cN + 1/vN));
  const zScore = se > 0 ? (vRate - cRate) / se : 0;
  const pValue = _zToPValue(Math.abs(zScore));
  const confidence = 1 - pValue;
  const isSignificant = pValue < 0.05;

  // ── 베이지안: Beta 분포 시뮬레이션 ──────────────────────────────
  const { bayesianProb, expectedLoss } = _bayesianAnalysis(cN, cConv, vN, vConv);

  // 승자 결정
  let winner = 'inconclusive';
  let recommendation = '아직 충분한 데이터가 없습니다. 테스트를 계속하세요.';
  if (isSignificant || bayesianProb > 0.95) {
    winner = vRate > cRate ? 'variant' : 'control';
    recommendation = `${winner === 'variant' ? '변형' : '컨트롤'}이 통계적으로 ${(confidence*100).toFixed(1)}% 신뢰도로 우수합니다. 승자를 적용하세요.`;
  } else if (cN + vN > 10000 && Math.abs(lift) < 2) {
    winner = 'inconclusive';
    recommendation = '실질적 차이 없음. 다른 가설을 테스트하세요.';
  }

  const result = {
    testId, tenantId, control_n: cN, control_conversions: cConv,
    variant_n: vN, variant_conversions: vConv,
    control_rate: +cRate.toFixed(4), variant_rate: +vRate.toFixed(4),
    lift_pct: +lift.toFixed(2), z_score: +zScore.toFixed(3),
    p_value: +pValue.toFixed(4), confidence: +confidence.toFixed(4),
    is_significant: isSignificant ? 1 : 0,
    bayesian_prob: +bayesianProb.toFixed(4),
    expected_loss: +expectedLoss.toFixed(4),
    winner, recommendation,
  };

  // DB 저장
  const db2 = getDb();
  try {
    db2.prepare(`
      INSERT INTO ab_analysis_results
        (test_id,tenant_id,control_n,control_conversions,variant_n,variant_conversions,
         control_rate,variant_rate,lift_pct,z_score,p_value,confidence,is_significant,
         bayesian_prob,expected_loss,winner,recommendation)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(testId, tenantId, cN, cConv, vN, vConv, result.control_rate, result.variant_rate,
           lift, result.z_score, result.p_value, result.confidence, result.is_significant,
           result.bayesian_prob, result.expected_loss, winner, recommendation);
  } catch {}
  db2.close();

  return result;
}

// ── 자동 승자 적용 ────────────────────────────────────────────────
async function autoApplyWinner(testId, tenantId = 'default', { threshold = 0.95 } = {}) {
  const analysis = analyze(testId, tenantId);
  if (!analysis || analysis.error) return { applied: false, reason: analysis?.error || '분석 실패' };

  if (analysis.bayesian_prob < threshold && analysis.winner === 'inconclusive') {
    return { applied: false, reason: `베이지안 확률 부족 (${(analysis.bayesian_prob*100).toFixed(1)}% < ${threshold*100}%)` };
  }

  const winner = analysis.winner;
  if (winner === 'inconclusive') return { applied: false, reason: '결론 없음' };

  // ab_tests 테이블에 승자 기록
  const db = getDb();
  try {
    db.prepare("UPDATE ab_tests SET winner_variant=?, status='done', ended_at=CURRENT_TIMESTAMP WHERE id=?").run(winner, testId);
    db.prepare('INSERT INTO ab_auto_actions(test_id,tenant_id,action,winner,reason) VALUES(?,?,?,?,?)').run(testId, tenantId, 'promote_winner', winner, analysis.recommendation);
  } catch (err) {
    logger.warn('[ABAnalytics] 승자 기록 실패', { testId, error: err.message });
  }
  db.close();

  logger.info('[ABAnalytics] 자동 승자 적용', { testId, winner });
  return { applied: true, winner, recommendation: analysis.recommendation };
}

// ── 과거 분석 이력 ───────────────────────────────────────────────
function getHistory(testId) {
  const db   = getDb();
  const rows = db.prepare('SELECT * FROM ab_analysis_results WHERE test_id=? ORDER BY analyzed_at DESC LIMIT 30').all(testId);
  db.close();
  return rows;
}

function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(DISTINCT test_id) AS analyzed_tests,
      SUM(is_significant) AS significant_tests,
      SUM(auto_applied)   AS auto_applied,
      AVG(confidence)     AS avg_confidence
    FROM ab_analysis_results WHERE tenant_id=?
  `).get(tenantId);
  db.close();
  return { ...row, avg_confidence: row.avg_confidence ? +row.avg_confidence.toFixed(3) : 0 };
}

// ── 통계 함수 ─────────────────────────────────────────────────────
/** Z-score → p-value (근사) */
function _zToPValue(z) {
  // 정규분포 누적분포함수 근사 (Abramowitz & Stegun)
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp(-z * z / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.7814779 + t * (-1.8212560 + t * 1.3302744))));
  return Math.min(1, Math.max(0, 2 * p));
}

/** 베이지안 분석: Beta 분포 몬테카를로 시뮬레이션 */
function _bayesianAnalysis(cN, cConv, vN, vConv, samples = 10000) {
  // Beta(α, β) 샘플링 — Johnk 방법 근사
  const sampleBeta = (a, b) => {
    let x, y;
    do {
      x = Math.pow(Math.random(), 1 / a);
      y = Math.pow(Math.random(), 1 / b);
    } while (x + y > 1);
    return x / (x + y);
  };

  const cAlpha = cConv + 1, cBeta = cN - cConv + 1;
  const vAlpha = vConv + 1, vBeta = vN - vConv + 1;

  let variantWins = 0;
  let totalLoss   = 0;
  for (let i = 0; i < samples; i++) {
    const cP = sampleBeta(cAlpha, cBeta);
    const vP = sampleBeta(vAlpha, vBeta);
    if (vP > cP) variantWins++;
    else totalLoss += cP - vP;
  }

  return {
    bayesianProb : variantWins / samples,
    expectedLoss : variantWins / samples < 0.5 ? (totalLoss / (samples - variantWins)) || 0 : 0,
  };
}

module.exports = {
  initAbAnalyticsTables,
  analyze, autoApplyWinner, getHistory, getStats,
};
