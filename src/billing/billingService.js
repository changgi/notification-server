// src/billing/billingService.js  (v16)
// 빌링 / 인보이스 — 채널·테넌트별 사용량 기반 요금 계산 및 인보이스 생성
'use strict';

const Database = require('better-sqlite3');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = path.join(__dirname, '../../data/notifications.db');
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
  if (!channel) throw new Error('channel 필수');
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

// ── 인보이스 생성 ─────────────────────────────────────────────────
/**
 * 기간별 사용량에서 인보이스 자동 생성
 * @param {string} tenantId
 * @param {string} periodStart  YYYY-MM-DD
 * @param {string} periodEnd    YYYY-MM-DD
 * @param {object} [opts]  { taxRate, notes, status }
 */
async function generateInvoice(tenantId = 'default', periodStart, periodEnd, opts = {}) {
  if (!periodStart || !periodEnd) throw new Error('periodStart, periodEnd 필수');

  const db     = getDb();
  const plans  = {};
  db.prepare('SELECT * FROM billing_plans WHERE tenant_id=? AND is_active=1').all(tenantId)
    .forEach(p => { plans[p.channel] = p; });

  // 기간 내 send_logs 집계
  const usage = db.prepare(`
    SELECT channel, COUNT(*) AS count
    FROM send_logs
    WHERE tenant_id=? AND status='success'
      AND DATE(created_at) >= ? AND DATE(created_at) <= ?
    GROUP BY channel
  `).all(tenantId, periodStart, periodEnd);

  const lineItems = usage.map(u => {
    const ch       = (u.channel || 'UNKNOWN').toUpperCase();
    const plan     = plans[ch] || plans['ALL'];
    const price    = plan?.unit_price ?? DEFAULT_UNIT_PRICES[ch] ?? 0;
    const freeTier = plan?.free_tier  ?? 0;
    const billable = Math.max(0, u.count - freeTier);
    const amount   = billable * price;
    return { channel: ch, count: u.count, freeTier, billable, unitPrice: price, amount, currency: plan?.currency || 'KRW' };
  });

  const subtotal   = lineItems.reduce((s, l) => s + l.amount, 0);
  const taxRate    = opts.taxRate ?? 0.1;
  const taxAmount  = +(subtotal * taxRate).toFixed(0);
  const total      = +(subtotal + taxAmount).toFixed(0);

  // 인보이스 번호
  const seqRow  = db.prepare(`
    SELECT COUNT(*)+1 AS seq FROM invoices WHERE tenant_id=? AND period_start LIKE ?
  `).get(tenantId, periodStart.slice(0, 7) + '%');
  const invoiceNo = `INV-${periodStart.replace(/-/g,'').slice(0,8)}-${String(seqRow.seq).padStart(3,'0')}`;

  const dueDate = new Date(Date.now() + 30*86400*1000).toISOString().slice(0,10);

  const id = db.prepare(`
    INSERT INTO invoices
      (tenant_id,invoice_no,period_start,period_end,status,subtotal,tax_rate,tax_amount,total_amount,currency,due_date,notes,line_items)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    tenantId, invoiceNo, periodStart, periodEnd,
    opts.status || 'draft',
    subtotal, taxRate, taxAmount, total, 'KRW',
    dueDate, opts.notes || null,
    JSON.stringify(lineItems)
  ).lastInsertRowid;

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
  const db  = getDb();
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
  const db    = getDb();
  const plans = {};
  db.prepare('SELECT * FROM billing_plans WHERE tenant_id=? AND is_active=1').all(tenantId)
    .forEach(p => { plans[p.channel] = p; });

  const usage = db.prepare(`
    SELECT channel, COUNT(*) AS count
    FROM send_logs
    WHERE tenant_id=? AND status='success'
      AND DATE(created_at) >= ? AND DATE(created_at) <= ?
    GROUP BY channel
  `).all(tenantId, periodStart, periodEnd);

  db.close();
  return usage.map(u => {
    const ch       = (u.channel || 'UNKNOWN').toUpperCase();
    const plan     = plans[ch] || plans['ALL'];
    const price    = plan?.unit_price ?? DEFAULT_UNIT_PRICES[ch] ?? 0;
    const billable = Math.max(0, u.count - (plan?.free_tier || 0));
    return { channel: ch, count: u.count, billable, unitPrice: price, estimatedAmount: +(billable * price).toFixed(0) };
  });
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
  getBillingSummary, previewBilling,
};
