// src/billing/billingService.js  (v16)
// 빌링 / 인보이스 — 채널·테넌트별 사용량 기반 요금 계산 및 인보이스 생성
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// 기본 단가 (원/건) — .env 또는 DB로 오버라이드 가능
const DEFAULT_UNIT_PRICES = {
  SMS  : 10,      // 10원/건
  EMAIL: 2,       //  2원/건
  KAKAO: 15,      // 15원/건
};

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initBillingTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS billing_plans (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id   TEXT    NOT NULL DEFAULT 'default',
      channel     TEXT    NOT NULL,             -- SMS|EMAIL|KAKAO|ALL
      unit_price  REAL    NOT NULL DEFAULT 0,   -- 원/건
      free_tier   INTEGER DEFAULT 0,            -- 무료 건수
      currency    TEXT    DEFAULT 'KRW',
      is_active   INTEGER DEFAULT 1,
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(tenant_id, channel)
    );

    CREATE TABLE IF NOT EXISTS invoices (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id     TEXT    NOT NULL DEFAULT 'default',
      invoice_no    TEXT    UNIQUE,              -- INV-20260314-001
      period_start  TEXT    NOT NULL,            -- YYYY-MM-DD
      period_end    TEXT    NOT NULL,
      status        TEXT    NOT NULL DEFAULT 'draft',  -- draft|issued|paid|overdue|void
      subtotal      REAL    DEFAULT 0,
      tax_rate      REAL    DEFAULT 0.1,         -- 10% 부가세
      tax_amount    REAL    DEFAULT 0,
      total_amount  REAL    DEFAULT 0,
      currency      TEXT    DEFAULT 'KRW',
      issued_at     DATETIME,
      due_date      TEXT,                        -- YYYY-MM-DD
      paid_at       DATETIME,
      notes         TEXT,
      line_items    TEXT,                        -- JSON [{channel, count, unitPrice, amount}]
      created_at    DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_bp_tenant ON billing_plans(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_inv_tenant ON invoices(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_inv_status ON invoices(status);
    CREATE INDEX IF NOT EXISTS idx_inv_period ON invoices(period_start);
  `);
  db.close();
  logger.info('[Billing] 테이블 초기화 완료');
}

// ── 단가 플랜 ─────────────────────────────────────────────────────
function listPlans(tenantId = 'default') {
  const db   = getDb();
  const rows = db.prepare('SELECT * FROM billing_plans WHERE tenant_id=? ORDER BY channel').all(tenantId);
  db.close();
  return rows;
}

function setPlan({ tenantId = 'default', channel, unitPrice, freeTier = 0, currency = 'KRW' }) {
  if (!channel) throw badRequest('channel 필수');
  if (!BILLING_CHANNELS.includes(String(channel).toUpperCase())) throw badRequest(`channel 은 ${BILLING_CHANNELS.join(', ')} 중 하나여야 합니다`);
  if (typeof unitPrice !== 'number' || !Number.isFinite(unitPrice) || unitPrice < 0) throw badRequest('unitPrice 는 0 이상의 숫자여야 합니다');
  if (!Number.isInteger(freeTier) || freeTier < 0) throw badRequest('freeTier 는 0 이상의 정수여야 합니다');
  const db = getDb();
  db.prepare(`
    INSERT INTO billing_plans(tenant_id,channel,unit_price,free_tier,currency)
    VALUES(?,?,?,?,?)
    ON CONFLICT(tenant_id,channel) DO UPDATE SET
      unit_price=excluded.unit_price,
      free_tier =excluded.free_tier,
      currency  =excluded.currency
  `).run(tenantId, channel.toUpperCase(), unitPrice, freeTier, currency);
  const plan = db.prepare('SELECT * FROM billing_plans WHERE tenant_id=? AND channel=?').get(tenantId, channel.toUpperCase());
  db.close();
  return plan;
}

function deletePlan(tenantId, channel) {
  const db = getDb();
  db.prepare('DELETE FROM billing_plans WHERE tenant_id=? AND channel=?').run(tenantId, channel.toUpperCase());
  db.close();
}

// ── 사용량·금액 계산 (미리보기와 인보이스가 같은 계산을 쓴다) ─────────
const BILLING_CHANNELS = ['SMS', 'EMAIL', 'KAKAO', 'ALL'];
const INVOICE_STATUSES = ['draft', 'issued', 'paid', 'overdue', 'void'];
const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

function badRequest(message) { const err = new Error(message); err.status = 400; return err; }

function assertPeriod(periodStart, periodEnd) {
  if (!periodStart || !periodEnd) throw badRequest('periodStart, periodEnd 필수');
  if (![periodStart, periodEnd].every(d => typeof d === 'string' && DATE_RE.test(d))) throw badRequest('periodStart, periodEnd 는 YYYY-MM-DD 형식이어야 합니다');
  if (periodStart > periodEnd) throw badRequest('periodStart 가 periodEnd 보다 늦습니다');
}

function computeLineItems(db, tenantId, periodStart, periodEnd) {
  const plans = {};
  db.prepare('SELECT * FROM billing_plans WHERE tenant_id=? AND is_active=1').all(tenantId)
    .forEach(p => { plans[p.channel] = p; });

  // 성공한 발송만 센다. 알림톡·친구톡은 이력에 type='SMS', provider='kakao_*' 로 남으므로 KAKAO 로 따로 센다
  // (이전에는 SMS 에 섞여 SMS 단가로 계산됐고, KAKAO 단가는 쓰이는 일이 없었다)
  const usage = db.prepare(`
    SELECT CASE WHEN provider LIKE 'kakao%' THEN 'KAKAO' ELSE UPPER(type) END AS channel, COUNT(*) AS count
    FROM send_logs
    WHERE tenant_id=? AND status='success'
      AND created_at >= ? AND created_at < date(?, '+1 day')
    GROUP BY 1 ORDER BY 1
  `).all(tenantId, periodStart, periodEnd);

  return usage.map(u => {
    const ch       = u.channel || 'UNKNOWN';
    const plan     = plans[ch] || plans['ALL'];
    const price    = plan?.unit_price ?? DEFAULT_UNIT_PRICES[ch] ?? 0;
    const freeTier = plan?.free_tier  ?? 0;
    const billable = Math.max(0, u.count - freeTier);
    const amount   = Math.round(billable * price);   // 원 단위
    return { channel: ch, count: u.count, freeTier, billable, unitPrice: price, amount, currency: plan?.currency || 'KRW' };
  });
}

// ── 인보이스 생성 ─────────────────────────────────────────────────
/**
 * 기간별 사용량에서 인보이스 자동 생성
 * @param {string} tenantId
 * @param {string} periodStart  YYYY-MM-DD
 * @param {string} periodEnd    YYYY-MM-DD
 * @param {object} [opts]  { taxRate, notes, status }
 */
async function generateInvoice(tenantId = 'default', periodStart, periodEnd, opts = {}) {
  assertPeriod(periodStart, periodEnd);
  const taxRate = opts.taxRate ?? 0.1;
  if (typeof taxRate !== 'number' || !(taxRate >= 0 && taxRate <= 1)) throw badRequest('taxRate 는 0~1 사이의 숫자여야 합니다');
  const status = opts.status || 'draft';
  if (!INVOICE_STATUSES.includes(status)) throw badRequest(`status 는 ${INVOICE_STATUSES.join(', ')} 중 하나여야 합니다`);

  const db        = getDb();
  const lineItems = computeLineItems(db, tenantId, periodStart, periodEnd);
  const subtotal  = lineItems.reduce((s, l) => s + l.amount, 0);
  const taxAmount = Math.round(subtotal * taxRate);
  const total     = subtotal + taxAmount;
  const dueDate   = new Date(Date.now() + 30*86400*1000).toISOString().slice(0,10);

  // 인보이스 번호는 전체에서 유일해야 한다 (invoice_no UNIQUE).
  // 이전에는 테넌트별로 001 부터 세어, 두 테넌트가 같은 기간의 인보이스를 만들면 두 번째가 실패했다.
  const prefix = `INV-${periodStart.replace(/-/g,'')}-`;
  const insert = db.prepare(`
    INSERT INTO invoices
      (tenant_id,invoice_no,period_start,period_end,status,subtotal,tax_rate,tax_amount,total_amount,currency,due_date,notes,line_items)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
  `);
  const id = db.transaction(() => {
    const last = db.prepare('SELECT invoice_no FROM invoices WHERE invoice_no LIKE ? ORDER BY LENGTH(invoice_no) DESC, invoice_no DESC LIMIT 1').get(prefix + '%');
    const seq  = last ? parseInt(last.invoice_no.slice(prefix.length), 10) + 1 : 1;
    return insert.run(tenantId, prefix + String(seq).padStart(3, '0'), periodStart, periodEnd, status,
      subtotal, taxRate, taxAmount, total, 'KRW', dueDate, opts.notes || null, JSON.stringify(lineItems)).lastInsertRowid;
  }).immediate();

  const inv = db.prepare('SELECT * FROM invoices WHERE id=?').get(id);
  db.close();
  return _parseInvoice(inv);
}

// ── 인보이스 조회 ─────────────────────────────────────────────────
function listInvoices({ tenantId = 'default', status, page = 1, limit = 30 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;
  const where  = status ? 'WHERE tenant_id=? AND status=?' : 'WHERE tenant_id=?';
  const params = status ? [tenantId, status] : [tenantId];
  const total  = db.prepare(`SELECT COUNT(*) AS cnt FROM invoices ${where}`).get(...params).cnt;
  const rows   = db.prepare(`SELECT * FROM invoices ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
    .all(...params, lim, off);
  db.close();
  return {
    data: rows.map(_parseInvoice),
    pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) },
  };
}

function getInvoice(id) {
  const db  = getDb();
  const inv = db.prepare('SELECT * FROM invoices WHERE id=?').get(id);
  db.close();
  return inv ? _parseInvoice(inv) : null;
}

function updateInvoiceStatus(id, status, { paidAt } = {}) {
  if (!INVOICE_STATUSES.includes(status)) throw badRequest(`status 는 ${INVOICE_STATUSES.join(', ')} 중 하나여야 합니다`);
  const db  = getDb();
  const cur = db.prepare('SELECT status FROM invoices WHERE id=?').get(id);
  if (!cur) { db.close(); return null; }
  // 수납(paid)·무효(void)는 끝난 상태다. 되돌리면 수납 기록이 사라진다.
  if ((cur.status === 'paid' || cur.status === 'void') && cur.status !== status) {
    db.close();
    const err = new Error(`${cur.status === 'paid' ? '수납한' : '무효화한'} 인보이스의 상태는 바꿀 수 없습니다`);
    err.status = 409;
    throw err;
  }
  const now = new Date().toISOString();
  db.prepare(`
    UPDATE invoices SET
      status    = ?,
      paid_at   = CASE WHEN ? = 'paid' THEN ? ELSE paid_at END,
      issued_at = CASE WHEN ? = 'issued' THEN ? ELSE issued_at END
    WHERE id = ?
  `).run(status, status, paidAt || now, status, now, id);
  const inv = db.prepare('SELECT * FROM invoices WHERE id=?').get(id);
  db.close();
  return _parseInvoice(inv);
}

function voidInvoice(id) { return updateInvoiceStatus(id, 'void'); }

/** 납기일이 지난 발행(issued) 인보이스를 연체(overdue)로 바꾼다. 하루 한 번 실행된다. */
function markOverdueInvoices(today = new Date().toISOString().slice(0, 10)) {
  const db = getDb();
  const n  = db.prepare("UPDATE invoices SET status='overdue' WHERE status='issued' AND due_date IS NOT NULL AND due_date < ?").run(today).changes;
  db.close();
  if (n) logger.info('[Billing] 연체 처리', { count: n });
  return n;
}

// ── 청구 요약 ─────────────────────────────────────────────────────
function getBillingSummary(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT
      COUNT(*)                        AS total_invoices,
      SUM(status='draft')             AS draft,
      SUM(status='issued')            AS issued,
      SUM(status='paid')              AS paid,
      SUM(status='overdue')           AS overdue,
      SUM(total_amount)               AS total_billed,
      SUM(CASE WHEN status='paid' THEN total_amount ELSE 0 END) AS total_paid,
      SUM(CASE WHEN status IN ('issued','overdue') THEN total_amount ELSE 0 END) AS outstanding
    FROM invoices WHERE tenant_id=?
  `).get(tenantId);
  db.close();
  return row;
}

// ── 사용량 미리보기 (청구 전 확인) ────────────────────────────────
function previewBilling(tenantId = 'default', periodStart, periodEnd) {
  assertPeriod(periodStart, periodEnd);
  const db    = getDb();
  const items = computeLineItems(db, tenantId, periodStart, periodEnd);
  db.close();
  return items.map(l => ({ channel: l.channel, count: l.count, billable: l.billable, unitPrice: l.unitPrice, estimatedAmount: l.amount }));
}

function _parseInvoice(inv) {
  if (!inv) return null;
  return { ...inv, line_items: tryParse(inv.line_items, []) };
}

function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initBillingTables,
  listPlans, setPlan, deletePlan,
  generateInvoice, listInvoices, getInvoice, updateInvoiceStatus, voidInvoice,
  getBillingSummary, previewBilling, markOverdueInvoices,
};
