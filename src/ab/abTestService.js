// src/ab/abTestService.js — A/B 테스트 서비스 (v10)
'use strict';

const Database = require('better-sqlite3');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
function getDb() { return new Database(DB_PATH); }
function tryParse(str, fb = {}) { try { return JSON.parse(str); } catch { return fb; } }

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initAbTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS ab_tests (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      campaign_id   INTEGER REFERENCES broadcast_campaigns(id) ON DELETE CASCADE,
      tenant_id     TEXT    NOT NULL DEFAULT 'default',
      name          TEXT    NOT NULL,
      status        TEXT    NOT NULL DEFAULT 'draft',  -- draft|running|paused|done
      split_method  TEXT    NOT NULL DEFAULT 'random', -- random|sequential
      winner_metric TEXT    NOT NULL DEFAULT 'open',   -- open|click|conversion
      auto_send_winner INTEGER DEFAULT 0,
      created_at    DATETIME DEFAULT CURRENT_TIMESTAMP,
      started_at    DATETIME,
      ended_at      DATETIME
    );
    CREATE TABLE IF NOT EXISTS ab_variants (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      test_id     INTEGER NOT NULL REFERENCES ab_tests(id) ON DELETE CASCADE,
      name        TEXT    NOT NULL,             -- e.g. "A", "B", "Control"
      subject     TEXT,
      content     TEXT,
      html        TEXT,
      split_pct   REAL    NOT NULL DEFAULT 50,  -- 수신자 비율 (%)
      sent_count  INTEGER DEFAULT 0,
      open_count  INTEGER DEFAULT 0,
      click_count INTEGER DEFAULT 0,
      conv_count  INTEGER DEFAULT 0,
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_ab_tests_tenant   ON ab_tests(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_ab_tests_campaign ON ab_tests(campaign_id);
    CREATE INDEX IF NOT EXISTS idx_ab_variants_test  ON ab_variants(test_id);
  `);
  // 자동 승자 적용(abanalytics)이 기록하는 승자 변형 이름
  if (!db.prepare("SELECT 1 FROM pragma_table_info('ab_tests') WHERE name='winner_variant'").get()) {
    db.exec('ALTER TABLE ab_tests ADD COLUMN winner_variant TEXT');
  }
  db.close();
  logger.info('[ABTest] 테이블 초기화 완료');
}

// ── A/B 테스트 CRUD ────────────────────────────────────────────────
function listTests({ tenantId='default', status, page=1, limit=20 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, Math.max(1, parseInt(limit)));
  const off = (pg - 1) * lim;

  const where  = ['t.tenant_id = ?'];
  const params = [tenantId];
  if (status) { where.push('t.status = ?'); params.push(status); }

  const ws    = where.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS cnt FROM ab_tests t WHERE ${ws}`).get(...params).cnt;
  const rows  = db.prepare(`
    SELECT t.*,
      COUNT(v.id) AS variant_count,
      SUM(v.sent_count) AS total_sent,
      SUM(v.open_count) AS total_opens,
      SUM(v.click_count) AS total_clicks
    FROM ab_tests t
    LEFT JOIN ab_variants v ON v.test_id = t.id
    WHERE ${ws}
    GROUP BY t.id ORDER BY t.created_at DESC LIMIT ? OFFSET ?
  `).all(...params, lim, off);
  db.close();
  return { data:rows, pagination:{ page:pg, limit:lim, total, totalPages:Math.ceil(total/lim) } };
}

function getTest(id) {
  const db = getDb();
  const t  = db.prepare('SELECT * FROM ab_tests WHERE id=?').get(id);
  if (!t) { db.close(); return null; }
  const variants = db.prepare('SELECT * FROM ab_variants WHERE test_id=? ORDER BY id').all(id);
  db.close();
  return { ...t, variants: variants.map(v => ({ ...v, openRate: calcRate(v.open_count, v.sent_count),
    clickRate: calcRate(v.click_count, v.sent_count) })) };
}

function createTest({ tenantId='default', name, campaignId, splitMethod='random',
                      winnerMetric='open', autoSendWinner=false, variants=[] }) {
  if (!name)    throw new Error('name 필수');
  if (!variants.length) throw new Error('변형(variants)이 최소 2개 필요합니다');
  if (variants.length < 2) throw new Error('A/B 테스트는 최소 2개 변형이 필요합니다');

  // 비율 합계 검증
  const totalPct = variants.reduce((s, v) => s + (v.splitPct || 50), 0);
  if (Math.abs(totalPct - 100) > 0.01) throw new Error(`변형 비율 합계가 100%여야 합니다 (현재 ${totalPct}%)`);

  const db = getDb();
  const testId = db.prepare(`INSERT INTO ab_tests(tenant_id,name,campaign_id,split_method,winner_metric,auto_send_winner)
                              VALUES(?,?,?,?,?,?)`).run(tenantId, name, campaignId||null,
    splitMethod, winnerMetric, autoSendWinner?1:0).lastInsertRowid;

  const stmtV = db.prepare('INSERT INTO ab_variants(test_id,name,subject,content,html,split_pct) VALUES(?,?,?,?,?,?)');
  variants.forEach(v => stmtV.run(testId, v.name||'Variant', v.subject||null, v.content||null, v.html||null, v.splitPct||50));

  const test = db.prepare('SELECT * FROM ab_tests WHERE id=?').get(testId);
  const vars = db.prepare('SELECT * FROM ab_variants WHERE test_id=?').all(testId);
  db.close();
  return { ...test, variants: vars };
}

function updateTestStatus(id, status) {
  const db = getDb();
  const ts = status === 'running' ? ', started_at=CURRENT_TIMESTAMP' :
             status === 'done'    ? ', ended_at=CURRENT_TIMESTAMP'   : '';
  db.prepare(`UPDATE ab_tests SET status=?${ts} WHERE id=?`).run(status, id);
  db.close();
}

function deleteTest(id) {
  const db = getDb();
  db.prepare('DELETE FROM ab_tests WHERE id=?').run(id);   // 변형은 ON DELETE CASCADE 로 함께 삭제
  db.close();
}

// ── 변형 통계 기록 ─────────────────────────────────────────────────
function recordVariantSend(variantId, count = 1) {
  const db = getDb();
  db.prepare('UPDATE ab_variants SET sent_count=sent_count+? WHERE id=?').run(count, variantId);
  db.close();
}

function recordVariantEvent(variantId, eventType) {
  const col = { open:'open_count', click:'click_count', conversion:'conv_count' }[eventType];
  if (!col) return;
  const db = getDb();
  db.prepare(`UPDATE ab_variants SET ${col}=${col}+1 WHERE id=?`).run(variantId);
  db.close();
}

// ── 승자 판정 ──────────────────────────────────────────────────────
function determineWinner(testId) {
  const test = getTest(testId);
  if (!test || !test.variants.length) return null;
  // 발송 기록이 전혀 없으면 비교할 데이터가 없으므로 승자를 정하지 않는다
  if (!test.variants.some(v => v.sent_count > 0)) return null;

  const metric = { open: 'openRate', click: 'clickRate', conversion: v => v.conv_count / Math.max(1, v.sent_count) };
  const key    = metric[test.winner_metric] || 'openRate';
  const winner = test.variants.reduce((best, v) => {
    const score = typeof key === 'function' ? key(v) : v[key];
    return score > (best.score || -1) ? { ...v, score } : best;
  }, {});

  logger.info('[ABTest] 승자 판정', { testId, winner: winner.name, metric: test.winner_metric, score: winner.score });
  return winner;
}

/**
 * 수신자 배열을 변형별로 분배
 * @param {Array} recipients 전체 수신자 목록
 * @param {Array} variants   { id, name, split_pct } 배열
 * @param {string} method    'random' | 'sequential'
 */
function distributeRecipients(recipients, variants, method = 'random') {
  const list  = method === 'random' ? shuffle([...recipients]) : [...recipients];
  const total = list.length;
  const result = variants.map(v => ({ ...v, recipients: [] }));

  let offset = 0;
  variants.forEach((v, i) => {
    const count = i === variants.length - 1
      ? total - offset
      : Math.round(total * v.split_pct / 100);
    result[i].recipients = list.slice(offset, offset + count);
    offset += count;
  });
  return result;
}

// ── 유틸 ───────────────────────────────────────────────────────────
function calcRate(num, den) { return den > 0 ? Math.round(num / den * 10000) / 100 : 0; }
function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}


// ── 구버전 API 호환 alias ────────────────────────────────────────────
const createAbTest       = createTest;
const getAbTest          = getTest;
const listAbTests        = ({ tenantId, status, page, limit } = {}) =>
  listTests({ tenantId, status, page, limit }).data;
const startAbTest        = async (id, recipients) => {
  const { distributeRecipients: dist } = module.exports;
  const test = getTest(id);
  if (!test) throw new Error('테스트 없음');
  updateTestStatus(id, 'running');
  // recipients를 변형별로 분배하여 각각 발송 카운트 기록
  const distributed = dist(recipients, test.variants, test.split_method);
  distributed.forEach(v => { if (v.id) recordVariantSend(v.id, v.recipients.length); });
  updateTestStatus(id, 'done');
  return getTest(id);
};
const selectWinner       = async (id) => ({ winner: determineWinner(id) });
const getAbTestResults   = getTest;

module.exports = {
  initAbTables,
  initAbTestTables: initAbTables,   // index.js 호환 alias
  listTests, getTest, createTest, updateTestStatus, deleteTest,
  recordVariantSend, recordVariantEvent,
  determineWinner, distributeRecipients,
  createAbTest, getAbTest, listAbTests, startAbTest, selectWinner, getAbTestResults,
};
