// src/billingv2/billingV2Service.js  (v33)
// 멀티테넌트 과금 대시보드 v2 — 종량제 과금, 사용량 기반 요금, 인보이스 자동 생성
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const crypto   = require('crypto');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 요금제 정의 ───────────────────────────────────────────────────
const PRICING_PLANS = {
  free: {
    name: '무료 플랜', price: 0, currency: 'KRW',
    limits: { email: 1000, sms: 100, kakao: 100, inapp: 10000, apiCalls: 10000 },
    unitCosts: { email: 0, sms: 0, kakao: 0, inapp: 0 },
    overageMultiplier: 1.5,
  },
  starter: {
    name: '스타터', price: 29000, currency: 'KRW',
    limits: { email: 10000, sms: 1000, kakao: 1000, inapp: 100000, apiCalls: 100000 },
    unitCosts: { email: 2, sms: 7, kakao: 10, inapp: 0 },
    overageMultiplier: 1.2,
  },
  pro: {
    name: '프로', price: 99000, currency: 'KRW',
    limits: { email: 100000, sms: 10000, kakao: 10000, inapp: 1000000, apiCalls: 1000000 },
    unitCosts: { email: 1.5, sms: 6, kakao: 8, inapp: 0 },
    overageMultiplier: 1.0,
  },
  enterprise: {
    name: '엔터프라이즈', price: 0, currency: 'KRW',
    limits: { email: -1, sms: -1, kakao: -1, inapp: -1, apiCalls: -1 }, // -1 = 무제한
    unitCosts: { email: 1, sms: 5, kakao: 7, inapp: 0 },
    overageMultiplier: 0.9,
  },
};

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initBillingV2Tables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS bv2_subscriptions (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    UNIQUE NOT NULL,
      plan         TEXT    NOT NULL DEFAULT 'free',
      billing_cycle TEXT   DEFAULT 'monthly',  -- monthly|annual
      cycle_start  TEXT    NOT NULL,            -- YYYY-MM-DD
      cycle_end    TEXT    NOT NULL,
      custom_limits TEXT,   -- JSON 커스텀 한도 (엔터프라이즈)
      custom_prices TEXT,   -- JSON 커스텀 단가
      discount_pct  REAL   DEFAULT 0,
      status       TEXT    DEFAULT 'active',   -- active|suspended|cancelled
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS bv2_usage (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL,
      period_key   TEXT    NOT NULL,   -- YYYY-MM
      channel      TEXT    NOT NULL,   -- EMAIL|SMS|KAKAO|INAPP|API
      quantity     INTEGER DEFAULT 0,
      overage      INTEGER DEFAULT 0,  -- 한도 초과 수량
      cost         REAL    DEFAULT 0,  -- 계산된 비용
      updated_at   DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(tenant_id, period_key, channel)
    );

    CREATE TABLE IF NOT EXISTS bv2_invoices (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL,
      invoice_id   TEXT    UNIQUE NOT NULL,
      period       TEXT    NOT NULL,   -- YYYY-MM
      plan         TEXT    NOT NULL,
      base_amount  REAL    DEFAULT 0,
      usage_amount REAL    DEFAULT 0,
      discount     REAL    DEFAULT 0,
      tax_rate     REAL    DEFAULT 0.1,  -- 10% 부가세
      tax_amount   REAL    DEFAULT 0,
      total_amount REAL    DEFAULT 0,
      currency     TEXT    DEFAULT 'KRW',
      line_items   TEXT,   -- JSON [{description, qty, unit, amount}]
      status       TEXT    DEFAULT 'draft', -- draft|sent|paid|overdue|cancelled
      due_date     TEXT,
      paid_at      DATETIME,
      notes        TEXT,
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS bv2_payments (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL,
      invoice_id   TEXT    NOT NULL,
      amount       REAL    NOT NULL,
      method       TEXT    DEFAULT 'card', -- card|transfer|coupon
      status       TEXT    DEFAULT 'pending', -- pending|completed|failed|refunded
      reference    TEXT,   -- 결제 참조번호
      paid_at      DATETIME,
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS bv2_credits (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id  TEXT  NOT NULL,
      amount     REAL  NOT NULL,
      reason     TEXT,
      expires_at DATETIME,
      used       REAL  DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_bv2s_tenant  ON bv2_subscriptions(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_bv2u_tenant  ON bv2_usage(tenant_id, period_key);
    CREATE INDEX IF NOT EXISTS idx_bv2i_tenant  ON bv2_invoices(tenant_id);
  `);

  db.close();
  logger.info('[BillingV2] 테이블 초기화 완료');
}

// ── 구독 관리 ─────────────────────────────────────────────────────
function getSubscription(tenantId) {
  const db  = getDb();
  const sub = db.prepare('SELECT * FROM bv2_subscriptions WHERE tenant_id=?').get(tenantId);
  db.close();
  if (!sub) return _createDefaultSubscription(tenantId);
  return { ...sub, customLimits: tryParse(sub.custom_limits), customPrices: tryParse(sub.custom_prices) };
}

function _createDefaultSubscription(tenantId) {
  const now   = new Date();
  const start = now.toISOString().slice(0, 10);
  const end   = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().slice(0, 10);
  const db    = getDb();
  db.prepare('INSERT OR IGNORE INTO bv2_subscriptions(tenant_id,plan,cycle_start,cycle_end) VALUES(?,?,?,?)').run(tenantId, 'free', start, end);
  const sub = db.prepare('SELECT * FROM bv2_subscriptions WHERE tenant_id=?').get(tenantId);
  db.close();
  return sub;
}

function changePlan(tenantId, plan) {
  if (!PRICING_PLANS[plan]) throw new Error(`알 수 없는 플랜: ${plan}`);
  getSubscription(tenantId);   // 구독 행이 아직 없으면 기본(free)으로 만든 뒤 바꾼다
  const db = getDb();
  db.prepare('UPDATE bv2_subscriptions SET plan=? WHERE tenant_id=?').run(plan, tenantId);
  db.close();
  return getSubscription(tenantId);
}

// ── 사용량 기록 ───────────────────────────────────────────────────
function recordUsage(tenantId, channel, quantity = 1) {
  const period = new Date().toISOString().slice(0, 7);
  const db     = getDb();
  db.prepare(`
    INSERT INTO bv2_usage(tenant_id,period_key,channel,quantity)
    VALUES(?,?,?,?)
    ON CONFLICT(tenant_id,period_key,channel) DO UPDATE SET quantity=quantity+?, updated_at=CURRENT_TIMESTAMP
  `).run(tenantId, period, channel.toUpperCase(), quantity, quantity);
  db.close();

  // 한도 초과 체크
  setImmediate(() => _checkLimitExceeded(tenantId, channel, period));
}

function _checkLimitExceeded(tenantId, channel, period) {
  try {
    const sub   = getSubscription(tenantId);
    const plan  = PRICING_PLANS[sub.plan] || PRICING_PLANS.free;
    const db    = getDb();
    const usage = db.prepare('SELECT quantity FROM bv2_usage WHERE tenant_id=? AND period_key=? AND channel=?').get(tenantId, period, channel.toUpperCase());
    db.close();
    const qty   = usage?.quantity || 0;
    const limit = plan.limits[channel.toLowerCase()];
    if (limit > 0 && qty > limit) {
      const overage = qty - limit;
      const db2     = getDb();
      db2.prepare('UPDATE bv2_usage SET overage=? WHERE tenant_id=? AND period_key=? AND channel=?').run(overage, tenantId, period, channel.toUpperCase());
      db2.close();
    }
  } catch {}
}

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const BILLABLE_CHANNELS = ['EMAIL', 'SMS', 'KAKAO', 'INAPP'];
const isValidPeriod = (p) => typeof p === 'string' && PERIOD_RE.test(p);

function getUsage(tenantId, period) {
  const p  = period || new Date().toISOString().slice(0, 7);
  const db = getDb();
  const rows = db.prepare('SELECT * FROM bv2_usage WHERE tenant_id=? AND period_key=?').all(tenantId, p);

  // 실제 발송 이력에서 집계한다.
  //  - 성공한 발송만 센다 (실패했거나 아직 나가지 않은 예약·대기 건은 청구 대상이 아니다)
  //  - 알림톡·친구톡은 이력에 type='SMS', provider='kakao_*' 로 남으므로 KAKAO 로 따로 센다
  const actual = db.prepare(`
    SELECT CASE WHEN provider LIKE 'kakao%' THEN 'KAKAO' ELSE UPPER(type) END AS channel, COUNT(*) AS cnt
    FROM send_logs
    WHERE tenant_id=? AND status='success' AND created_at >= ? AND created_at < date(?, '+1 month')
    GROUP BY 1
  `).all(tenantId, `${p}-01`, `${p}-01`);   // 날짜를 범위로 비교해야 색인을 탄다
  db.close();

  const usage = {};
  actual.forEach(r => { usage[r.channel] = r.cnt; });
  rows.forEach(r => { if (r.quantity > 0) usage[r.channel] = Math.max(usage[r.channel] || 0, r.quantity); });
  return { period: p, usage, rows };
}

// ── 인보이스 생성 ─────────────────────────────────────────────────
/**
 * 청구 규칙
 *  - 플랜 요금(price)에는 채널별 포함량(limits)이 들어 있다. 포함량까지는 추가 청구가 없다.
 *  - 포함량을 넘긴 만큼은 단가(unitCosts) × 초과 배수(overageMultiplier)로 청구한다.
 *  - 포함량이 없는 플랜(limits = -1, 엔터프라이즈)은 보낸 전부를 단가 × 배수로 청구한다.
 *  - 할인율은 (플랜 요금 + 사용량 청구액)에 적용하고, 부가세 10% 는 할인 뒤 금액에 붙인다.
 *  - 금액은 원 단위로 반올림한다. 청구서 항목(lineItems)의 합계는 사용량 청구액(usageAmount)과 같다.
 */
function generateInvoice(tenantId, period) {
  const p    = period || new Date().toISOString().slice(0, 7);
  if (!isValidPeriod(p)) { const err = new Error('period 는 YYYY-MM 형식이어야 합니다'); err.status = 400; throw err; }
  const sub  = getSubscription(tenantId);
  const plan = PRICING_PLANS[sub.plan] || PRICING_PLANS.free;
  const { usage } = getUsage(tenantId, p);

  const lineItems = [];
  Object.entries(usage).sort(([a], [b]) => a.localeCompare(b)).forEach(([channel, qty]) => {
    const ch        = channel.toLowerCase();
    const limit     = plan.limits[ch] ?? 0;
    const unitPrice = (plan.unitCosts?.[ch] || 0) * plan.overageMultiplier;
    const included  = limit < 0 ? 0 : Math.min(qty, limit);
    const billable  = qty - included;

    if (included > 0) lineItems.push({ description: `${channel} 포함 발송`, qty: included, unit: 0, amount: 0 });
    if (billable > 0) {
      lineItems.push({ description: limit < 0 ? `${channel} 발송` : `${channel} 초과 발송`, qty: billable, unit: unitPrice, amount: Math.round(billable * unitPrice) });
    }
  });

  const usageAmount = lineItems.reduce((sum, l) => sum + l.amount, 0);
  const baseAmount  = plan.price;
  const discount    = Math.round((baseAmount + usageAmount) * ((sub.discount_pct || 0) / 100));
  const subtotal    = baseAmount + usageAmount - discount;
  const taxAmount   = Math.round(subtotal * 0.1);
  const total       = subtotal + taxAmount;
  const dueDate     = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);

  const db = getDb();
  // 그 달의 초안이 있으면 같은 번호로 갱신하고, 없으면 새 번호로 만든다
  const existing = db.prepare("SELECT id, invoice_id FROM bv2_invoices WHERE tenant_id=? AND period=? AND status='draft'").get(tenantId, p);
  const invoiceId = existing ? existing.invoice_id : `INV-${p.replace('-', '')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  if (existing) {
    db.prepare(`UPDATE bv2_invoices SET plan=?,base_amount=?,usage_amount=?,discount=?,tax_amount=?,total_amount=?,line_items=?,due_date=? WHERE id=?`)
      .run(sub.plan, baseAmount, usageAmount, discount, taxAmount, total, JSON.stringify(lineItems), dueDate, existing.id);
  } else {
    db.prepare(`INSERT INTO bv2_invoices(tenant_id,invoice_id,period,plan,base_amount,usage_amount,discount,tax_amount,total_amount,line_items,due_date) VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
      .run(tenantId, invoiceId, p, sub.plan, baseAmount, usageAmount, discount, taxAmount, total, JSON.stringify(lineItems), dueDate);
  }
  db.close();

  return { invoiceId, period: p, plan: sub.plan, baseAmount, usageAmount, discount, taxAmount, totalAmount: total, lineItems, dueDate };
}

// ── 인보이스 조회 ─────────────────────────────────────────────────
function listInvoices(tenantId, { page = 1, limit = 12 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;
  const total = db.prepare('SELECT COUNT(*) AS cnt FROM bv2_invoices WHERE tenant_id=?').get(tenantId).cnt;
  const rows  = db.prepare('SELECT * FROM bv2_invoices WHERE tenant_id=? ORDER BY period DESC LIMIT ? OFFSET ?').all(tenantId, lim, off);
  db.close();
  return { data: rows.map(r => ({ ...r, lineItems: tryParse(r.line_items, []) })), pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

// ── 크레딧 ────────────────────────────────────────────────────────
function addCredit(tenantId, amount, reason, expiresInDays = 90) {
  const db      = getDb();
  const expires = new Date(Date.now() + expiresInDays * 86400000).toISOString();
  db.prepare('INSERT INTO bv2_credits(tenant_id,amount,reason,expires_at) VALUES(?,?,?,?)').run(tenantId, amount, reason || null, expires);
  db.close();
  return { tenantId, amount, reason, expiresAt: expires };
}

function getCreditBalance(tenantId) {
  const db  = getDb();
  const row = db.prepare("SELECT COALESCE(SUM(amount-used),0) AS balance FROM bv2_credits WHERE tenant_id=? AND (expires_at IS NULL OR expires_at > datetime('now'))").get(tenantId);
  db.close();
  return row?.balance || 0;
}

// ── 통계 ─────────────────────────────────────────────────────────
function getDashboard(tenantId) {
  const sub     = getSubscription(tenantId);
  const plan    = PRICING_PLANS[sub.plan] || PRICING_PLANS.free;
  const period  = new Date().toISOString().slice(0, 7);
  const usage   = getUsage(tenantId, period);
  const credit  = getCreditBalance(tenantId);
  const db      = getDb();
  const unpaid  = db.prepare("SELECT COALESCE(SUM(total_amount),0) AS amt FROM bv2_invoices WHERE tenant_id=? AND status NOT IN ('paid','cancelled')").get(tenantId);
  db.close();

  // 사용률
  const usagePct = {};
  Object.entries(usage.usage || {}).forEach(([ch, qty]) => {
    const limit = plan.limits[ch.toLowerCase()];
    usagePct[ch] = limit > 0 ? Math.min(100, +(qty / limit * 100).toFixed(1)) : 0;
  });

  return { subscription: sub, plan: { ...plan, id: sub.plan }, period, usage: usage.usage, usagePct, creditBalance: credit, unpaidAmount: unpaid.amt };
}

function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(*) AS total_invoices,
      SUM(status='paid') AS paid, SUM(status='overdue') AS overdue,
      SUM(total_amount) AS total_billed, SUM(CASE WHEN status='paid' THEN total_amount END) AS total_collected
    FROM bv2_invoices WHERE tenant_id=?
  `).get(tenantId);
  db.close();
  return { ...row, plans: Object.keys(PRICING_PLANS) };
}

function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  isValidPeriod, BILLABLE_CHANNELS,
  initBillingV2Tables, PRICING_PLANS,
  getSubscription, changePlan,
  recordUsage, getUsage,
  generateInvoice, listInvoices,
  addCredit, getCreditBalance,
  getDashboard, getStats,
};
