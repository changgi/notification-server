// src/simulator/sendSimulatorService.js  (v32)
// 발송 시뮬레이터 — 실제 발송 없이 비용·전달률·개인화 미리보기
'use strict';

const Database = require('better-sqlite3');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = path.join(__dirname, '../../data/notifications.db');
const getDb   = () => new Database(DB_PATH);

// 채널별 단가 설정 (원화)
const CHANNEL_COSTS = {
  EMAIL : { unit: 3,   name: '이메일',    deliveryRate: 0.97 },
  SMS   : { unit: 8,   name: 'SMS',       deliveryRate: 0.99 },
  LMS   : { unit: 15,  name: 'LMS',       deliveryRate: 0.99 },
  MMS   : { unit: 30,  name: 'MMS',       deliveryRate: 0.98 },
  KAKAO : { unit: 12,  name: '카카오알림톡', deliveryRate: 0.98 },
  INAPP : { unit: 0,   name: '인앱알림',   deliveryRate: 1.0  },
};

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initSimulatorTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS sim_runs (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      sim_id       TEXT    UNIQUE NOT NULL,
      name         TEXT    NOT NULL,
      channel      TEXT    NOT NULL,
      template_id  INTEGER,
      segment_id   INTEGER,
      recipients   TEXT,              -- JSON 수신자 목록 or 샘플
      variables    TEXT,              -- JSON 개인화 변수
      -- 결과
      recipient_count INTEGER DEFAULT 0,
      estimated_cost REAL    DEFAULT 0,
      estimated_delivered INTEGER DEFAULT 0,
      estimated_opens INTEGER DEFAULT 0,
      estimated_clicks INTEGER DEFAULT 0,
      spam_score   REAL    DEFAULT 0,
      deliverability_score REAL DEFAULT 0,
      issues       TEXT,              -- JSON 발견된 문제들
      previews     TEXT,              -- JSON 샘플 렌더링 결과
      status       TEXT    DEFAULT 'pending',  -- pending|done|failed
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_sr_tenant ON sim_runs(tenant_id);
  `);
  db.close();
  logger.info('[Simulator] 테이블 초기화 완료');
}

// ── 시뮬레이션 실행 ───────────────────────────────────────────────
async function runSimulation({
  tenantId = 'default', name, channel = 'EMAIL',
  templateId, segmentId, recipients = [],
  variables = {}, content, subject,
  sampleSize = 3,
}) {
  const crypto = require('crypto');
  const simId  = 'sim_' + crypto.randomBytes(5).toString('hex');

  // 수신자 목록 결정
  let recipientList = recipients;
  if (!recipientList.length && segmentId) {
    try {
      const segSvc  = require('../segment/segmentService');
      recipientList = segSvc.getRecipients(segmentId, { tenantId });
    } catch {}
  }

  const count = recipientList.length;

  // ── 비용 계산 ─────────────────────────────────────────────────
  const msgType = _detectMsgType(channel, content || '');
  const costCfg = CHANNEL_COSTS[msgType] || CHANNEL_COSTS[channel] || CHANNEL_COSTS.EMAIL;
  const estimatedCost      = count * costCfg.unit;
  const estimatedDelivered = Math.round(count * costCfg.deliveryRate);

  // ── 참여율 예측 ────────────────────────────────────────────────
  let openRate = 0.22, clickRate = 0.035;
  try {
    const stSvc    = require('../sendtime/sendTimeService');
    const sts      = stSvc.getStats(tenantId);
    if (sts.total_opens && sts.total_sent) {
      openRate  = sts.total_opens / sts.total_sent;
      clickRate = openRate * 0.16;
    }
  } catch {}
  const estimatedOpens  = Math.round(estimatedDelivered * openRate);
  const estimatedClicks = Math.round(estimatedDelivered * clickRate);

  // ── 스팸 점수 분석 ─────────────────────────────────────────────
  let spamScore = 0;
  const issues  = [];
  const bodyText = content || '';
  if (bodyText) {
    try {
      const sentSvc = require('../sentiment/sentimentService');
      const analysis = sentSvc.analyzeSentiment(bodyText, tenantId);
      spamScore = analysis.spamScore;
      if (analysis.issues?.length) issues.push(...analysis.issues.map(i => `스팸: ${i}`));
    } catch {}
  }

  // ── 전달률 점수 ────────────────────────────────────────────────
  let delivScore = 1.0;
  if (channel === 'EMAIL') {
    // 바운스율 확인
    try {
      const db  = getDb();
      const sub = db.prepare(`SELECT COUNT(*) AS cnt FROM subscriptions WHERE tenant_id=? AND channel='EMAIL' AND status='bounced'`).get(tenantId);
      const tot = db.prepare(`SELECT COUNT(*) AS cnt FROM subscriptions WHERE tenant_id=? AND channel='EMAIL'`).get(tenantId);
      db.close();
      const bounceRate = tot.cnt > 0 ? sub.cnt / tot.cnt : 0;
      delivScore = Math.max(0, 1 - bounceRate * 2);
      if (bounceRate > 0.05) issues.push(`반송율 ${(bounceRate*100).toFixed(1)}% 주의`);
    } catch {}
  }

  // ── 개인화 미리보기 ────────────────────────────────────────────
  const previews = [];
  const sample   = recipientList.slice(0, sampleSize);
  const tplSvc   = require('../templates/templateEngine');

  for (const recip of sample) {
    const recipVars = { ...variables, recipient: recip, name: recip.split('@')[0] || recip };
    try {
      const rendered = tplSvc.render(bodyText, recipVars);
      const rendSubj = subject ? tplSvc.render(subject, recipVars) : '';
      previews.push({ recipient: recip, subject: rendSubj, preview: rendered.slice(0, 200) });
    } catch (err) {
      previews.push({ recipient: recip, error: err.message });
      issues.push(`개인화 오류 (${recip}): ${err.message}`);
    }
  }

  // ── 결과 저장 ─────────────────────────────────────────────────
  const db = getDb();
  db.prepare(`
    INSERT INTO sim_runs
      (tenant_id,sim_id,name,channel,template_id,segment_id,recipients,variables,
       recipient_count,estimated_cost,estimated_delivered,estimated_opens,estimated_clicks,
       spam_score,deliverability_score,issues,previews,status)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'done')
  `).run(tenantId, simId, name, channel.toUpperCase(), templateId || null, segmentId || null,
         JSON.stringify(recipientList.slice(0, 100)), // 최대 100개만 저장
         JSON.stringify(variables), count, estimatedCost, estimatedDelivered,
         estimatedOpens, estimatedClicks, spamScore, delivScore,
         JSON.stringify(issues), JSON.stringify(previews));
  db.close();

  logger.info('[Simulator] 시뮬레이션 완료', { simId, count, estimatedCost });

  return {
    simId, name, channel: channel.toUpperCase(),
    recipientCount     : count,
    cost               : { unit: costCfg.unit, total: estimatedCost, currency: 'KRW', msgType },
    delivery           : { estimated: estimatedDelivered, rate: costCfg.deliveryRate, score: +delivScore.toFixed(3) },
    engagement         : { opens: estimatedOpens, openRate: +openRate.toFixed(3), clicks: estimatedClicks, clickRate: +clickRate.toFixed(3) },
    quality            : { spamScore: +spamScore.toFixed(3), deliverabilityScore: +delivScore.toFixed(3), issues },
    previews,
    recommendation     : _buildRecommendation({ spamScore, delivScore, count, issues }),
  };
}

function _buildRecommendation({ spamScore, delivScore, count, issues }) {
  const recs = [];
  if (spamScore > 0.5)  recs.push('⚠️ 스팸 점수가 높습니다. 발송 내용을 검토하세요.');
  if (delivScore < 0.9) recs.push('⚠️ 전달률이 낮습니다. 반송된 주소를 정리하세요.');
  if (count > 10000)    recs.push('💡 대용량 발송은 시간대를 분산하면 성능이 향상됩니다.');
  if (issues.length === 0 && spamScore < 0.3 && delivScore > 0.95) {
    recs.push('✅ 발송 준비가 완료되었습니다.');
  }
  return recs;
}

function _detectMsgType(channel, content) {
  if (channel !== 'SMS') return channel;
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > 2000) return 'MMS';
  if (bytes > 90)   return 'LMS';
  return 'SMS';
}

// ── 이력 조회 ─────────────────────────────────────────────────────
function listRuns({ tenantId = 'default', page = 1, limit = 20 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;
  const total = db.prepare('SELECT COUNT(*) AS cnt FROM sim_runs WHERE tenant_id=?').get(tenantId).cnt;
  const rows  = db.prepare('SELECT * FROM sim_runs WHERE tenant_id=? ORDER BY created_at DESC LIMIT ? OFFSET ?').all(tenantId, lim, off);
  db.close();
  return { data: rows.map(r => ({ ...r, issues: tryParse(r.issues,[]), previews: tryParse(r.previews,[]) })), pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

function getRun(simId) {
  const db = getDb();
  const r  = db.prepare('SELECT * FROM sim_runs WHERE sim_id=?').get(simId);
  db.close();
  return r ? { ...r, issues: tryParse(r.issues,[]), previews: tryParse(r.previews,[]) } : null;
}

function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(*) AS total, AVG(spam_score) AS avg_spam,
      AVG(deliverability_score) AS avg_deliv, SUM(estimated_cost) AS total_estimated_cost,
      SUM(recipient_count) AS total_simulated
    FROM sim_runs WHERE tenant_id=?
  `).get(tenantId);
  db.close();
  return {
    ...row,
    avg_spam : row.avg_spam  ? +row.avg_spam.toFixed(3)  : 0,
    avg_deliv: row.avg_deliv ? +row.avg_deliv.toFixed(3) : 0,
    channelCosts: CHANNEL_COSTS,
  };
}

function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initSimulatorTables,
  runSimulation, listRuns, getRun, getStats, CHANNEL_COSTS,
};
