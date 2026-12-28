// src/subscription/subscriptionService.js  (v12)
// 수신자별 채널별 구독/수신 동의 관리
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const crypto   = require('crypto');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initSubscriptionTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS subscriptions (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id   TEXT    NOT NULL DEFAULT 'default',
      address     TEXT    NOT NULL,           -- 이메일 or 전화번호
      channel     TEXT    NOT NULL,           -- EMAIL|SMS|KAKAO
      category    TEXT    NOT NULL DEFAULT 'all',  -- 카테고리(마케팅/공지/교육 등)
      status      TEXT    NOT NULL DEFAULT 'active',  -- active|unsubscribed|bounced|complained
      opt_in_at   DATETIME,
      opt_out_at  DATETIME,
      opt_in_ip   TEXT,
      opt_in_source TEXT,                     -- web|api|import|admin
      token       TEXT    UNIQUE,             -- 수신거부 링크용 토큰
      metadata    TEXT,                       -- JSON 추가 정보
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(tenant_id, address, channel, category)
    );

    CREATE TABLE IF NOT EXISTS subscription_events (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      subscription_id INTEGER NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
      event           TEXT    NOT NULL,       -- subscribe|unsubscribe|bounce|complaint|resubscribe
      reason          TEXT,
      ip_address      TEXT,
      user_agent      TEXT,
      source          TEXT,
      created_at      DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_sub_tenant   ON subscriptions(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_sub_addr     ON subscriptions(address, channel);
    CREATE INDEX IF NOT EXISTS idx_sub_token    ON subscriptions(token);
    CREATE INDEX IF NOT EXISTS idx_sub_status   ON subscriptions(status);
    CREATE INDEX IF NOT EXISTS idx_sev_sub      ON subscription_events(subscription_id);
  `);
  db.close();
  logger.info('[Subscription] 테이블 초기화 완료');
}

// ── 구독 조회 ─────────────────────────────────────────────────────
function listSubscriptions({
  tenantId = 'default', channel, status, category,
  search, page = 1, limit = 30,
} = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(200, Math.max(1, parseInt(limit)));
  const off = (pg - 1) * lim;

  const conds  = ['tenant_id = ?'];
  const params = [tenantId];
  if (channel)  { conds.push('channel = ?');          params.push(channel.toUpperCase()); }
  if (status)   { conds.push('status = ?');           params.push(status); }
  if (category) { conds.push('category = ?');         params.push(category); }
  if (search)   { conds.push('address LIKE ?');       params.push(`%${search}%`); }

  const where = 'WHERE ' + conds.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS cnt FROM subscriptions ${where}`).get(...params).cnt;
  const rows  = db.prepare(`SELECT * FROM subscriptions ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
    .all(...params, lim, off);
  db.close();
  return { data: rows, pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

function getSubscription(id) {
  const db = getDb();
  const r  = db.prepare('SELECT * FROM subscriptions WHERE id=?').get(id);
  db.close();
  return r || null;
}

function getByToken(token) {
  const db = getDb();
  const r  = db.prepare('SELECT * FROM subscriptions WHERE token=?').get(token);
  db.close();
  return r || null;
}

function getSubscriptionStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT
      COUNT(*)                                              AS total,
      SUM(CASE WHEN status='active'       THEN 1 ELSE 0 END) AS active,
      SUM(CASE WHEN status='unsubscribed' THEN 1 ELSE 0 END) AS unsubscribed,
      SUM(CASE WHEN status='bounced'      THEN 1 ELSE 0 END) AS bounced,
      SUM(CASE WHEN status='complained'   THEN 1 ELSE 0 END) AS complained,
      COUNT(DISTINCT address)                               AS unique_addresses,
      COUNT(DISTINCT category)                              AS categories
    FROM subscriptions WHERE tenant_id=?
  `).get(tenantId);
  // 채널별 분포
  const byChannel = db.prepare(`
    SELECT channel, COUNT(*) AS cnt, SUM(status='active') AS active_cnt
    FROM subscriptions WHERE tenant_id=? GROUP BY channel
  `).all(tenantId);
  db.close();
  return { ...row, byChannel };
}

// ── 구독 등록/업데이트 ─────────────────────────────────────────────
function subscribe({
  tenantId = 'default', address, channel, category = 'all',
  ipAddress, source = 'api', metadata,
}) {
  if (!address) throw new Error('address 필수');
  if (!channel) throw new Error('channel 필수');
  const db    = getDb();
  const token = crypto.randomBytes(24).toString('hex');
  const now   = new Date().toISOString();

  const existing = db.prepare(
    'SELECT * FROM subscriptions WHERE tenant_id=? AND address=? AND channel=? AND category=?'
  ).get(tenantId, address, channel.toUpperCase(), category);

  let subId;
  if (existing) {
    // 재구독
    db.prepare(`
      UPDATE subscriptions SET status='active', opt_in_at=?, opt_in_ip=?, opt_in_source=?,
        updated_at=? WHERE id=?
    `).run(now, ipAddress || null, source, now, existing.id);
    subId = existing.id;
    if (existing.status !== 'active') {
      _addEvent(db, subId, 'resubscribe', null, ipAddress, source);
    }
  } else {
    subId = db.prepare(`
      INSERT INTO subscriptions
        (tenant_id,address,channel,category,status,opt_in_at,opt_in_ip,opt_in_source,token,metadata)
      VALUES(?,?,?,?,?,?,?,?,?,?)
    `).run(tenantId, address, channel.toUpperCase(), category, 'active',
           now, ipAddress || null, source, token,
           metadata ? JSON.stringify(metadata) : null).lastInsertRowid;
    _addEvent(db, subId, 'subscribe', null, ipAddress, source);
  }

  const sub = db.prepare('SELECT * FROM subscriptions WHERE id=?').get(subId);
  db.close();
  return sub;
}

function unsubscribe({ tenantId = 'default', address, channel, category = 'all', reason, ipAddress, token } = {}) {
  const db = getDb();
  let sub;
  if (token) {
    sub = db.prepare('SELECT * FROM subscriptions WHERE token=?').get(token);
  } else {
    sub = db.prepare(
      'SELECT * FROM subscriptions WHERE tenant_id=? AND address=? AND channel=? AND category=?'
    ).get(tenantId, address, channel?.toUpperCase() || 'EMAIL', category);
    // 구독한 적 없는 주소의 수신거부도 반드시 기록한다. (기록이 없다는 이유로 거부 의사를 버리지 않는다)
    if (!sub && address) sub = _createOptOutRow(db, tenantId, address, channel?.toUpperCase() || 'EMAIL', category);
  }
  if (!sub) { db.close(); return null; }
  const now = new Date().toISOString();
  db.prepare(`
    UPDATE subscriptions SET status='unsubscribed', opt_out_at=?, updated_at=? WHERE id=?
  `).run(now, now, sub.id);
  _addEvent(db, sub.id, 'unsubscribe', reason, ipAddress);
  const updated = db.prepare('SELECT * FROM subscriptions WHERE id=?').get(sub.id);
  db.close();
  return updated;
}

// 구독 기록이 없는 주소에 수신거부·반송·스팸 신고가 들어왔을 때 만드는 행
function _createOptOutRow(db, tenantId, address, channel, category = 'all') {
  if (!address) return null;
  const id = db.prepare(`
    INSERT INTO subscriptions(tenant_id,address,channel,category,status,opt_in_source,token)
    VALUES(?,?,?,?,?,?,?)
  `).run(tenantId, address, channel, category, 'active', 'opt_out', crypto.randomBytes(24).toString('hex')).lastInsertRowid;
  return db.prepare('SELECT * FROM subscriptions WHERE id=?').get(id);
}

/**
 * 이 주소로 보내면 안 되는가 — 전체 수신거부(category='all')했거나 반송·스팸 신고된 주소.
 * 발송 직전 관문(optOutGate)이 수신거부 목록(blocklist)과 함께 확인한다.
 * 특정 분류만 거부한 경우(category 가 'all' 이 아님)는 여기서 막지 않는다.
 */
function isOptedOut(address, channel, tenantId = 'default') {
  if (!address) return false;
  const raw = String(address).trim();
  const db = getDb();
  const row = db.prepare(`
    SELECT 1 FROM subscriptions
    WHERE tenant_id=? AND channel=?
      AND (lower(address) = ? OR replace(replace(replace(replace(address,'-',''),' ',''),'(',''),')','') = ?)
      AND ((status='unsubscribed' AND category='all') OR status IN ('bounced','complained'))
    LIMIT 1
  `).get(tenantId, String(channel).toUpperCase(), raw.toLowerCase(), raw.replace(/[-\s()]/g, ''));   // 전화번호는 하이픈·공백 표기가 달라도 같은 번호
  db.close();
  return !!row;
}

function markBounce(address, channel = 'EMAIL', reason, tenantId = 'default') {
  const db  = getDb();
  const now = new Date().toISOString();
  const sub = db.prepare(
    'SELECT * FROM subscriptions WHERE tenant_id=? AND address=? AND channel=?'
  ).get(tenantId, address, channel.toUpperCase())
    || _createOptOutRow(db, tenantId, address, channel.toUpperCase(), 'all');   // 구독 기록이 없어도 반송·신고는 남긴다
  if (!sub) { db.close(); return null; }
  db.prepare(`UPDATE subscriptions SET status='bounced', updated_at=? WHERE id=?`).run(now, sub.id);
  _addEvent(db, sub.id, 'bounce', reason);
  db.close();
  return true;
}

function markComplaint(address, channel = 'EMAIL', reason, tenantId = 'default') {
  const db  = getDb();
  const now = new Date().toISOString();
  const sub = db.prepare(
    'SELECT * FROM subscriptions WHERE tenant_id=? AND address=? AND channel=?'
  ).get(tenantId, address, channel.toUpperCase())
    || _createOptOutRow(db, tenantId, address, channel.toUpperCase(), 'all');   // 구독 기록이 없어도 반송·신고는 남긴다
  if (!sub) { db.close(); return null; }
  db.prepare(`UPDATE subscriptions SET status='complained', updated_at=? WHERE id=?`).run(now, sub.id);
  _addEvent(db, sub.id, 'complaint', reason);
  db.close();
  return true;
}

// ── 발송 전 구독 확인 ─────────────────────────────────────────────
function isSubscribed(address, channel, tenantId = 'default', category = 'all') {
  const db  = getDb();
  const sub = db.prepare(`
    SELECT status FROM subscriptions
    WHERE tenant_id=? AND address=? AND channel=?
      AND (category=? OR category='all')
    ORDER BY CASE WHEN category=? THEN 0 ELSE 1 END LIMIT 1
  `).get(tenantId, address, channel.toUpperCase(), category, category);
  db.close();
  return !sub || sub.status === 'active'; // 구독 레코드 없으면 기본 허용
}

// 수신자 목록 필터링 (구독 해제자 제거)
function filterSubscribed(recipients, channel, tenantId = 'default', category = 'all') {
  return recipients.filter(r => {
    const addr = r.recipient || r.address || r;
    return isSubscribed(addr, channel, tenantId, category);
  });
}

// ── 이벤트 이력 ───────────────────────────────────────────────────
function listEvents(subscriptionId, { page = 1, limit = 20 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, Math.max(1, parseInt(limit)));
  const off = (pg - 1) * lim;
  const total = db.prepare(
    'SELECT COUNT(*) AS cnt FROM subscription_events WHERE subscription_id=?'
  ).get(subscriptionId).cnt;
  const rows = db.prepare(`
    SELECT * FROM subscription_events WHERE subscription_id=?
    ORDER BY created_at DESC LIMIT ? OFFSET ?
  `).all(subscriptionId, lim, off);
  db.close();
  return { data: rows, pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

// ── CSV 일괄 임포트 ────────────────────────────────────────────────
function importSubscriptionsCsv(csvText, { tenantId = 'default', channel = 'EMAIL', category = 'all', source = 'import' } = {}) {
  const lines = csvText.replace(/\r/g, '').split('\n').filter(Boolean);
  if (!lines.length) throw new Error('CSV 데이터 없음');
  const headers = lines[0].split(',').map(h => h.trim().toLowerCase());
  const addrIdx = headers.indexOf('address') >= 0 ? headers.indexOf('address')
    : headers.indexOf('email') >= 0 ? headers.indexOf('email')
    : headers.indexOf('phone') >= 0 ? headers.indexOf('phone') : 0;

  let imported = 0, skipped = 0;
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',');
    const address = (cols[addrIdx] || '').trim().replace(/"/g, '');
    if (!address) { skipped++; continue; }
    try {
      subscribe({ tenantId, address, channel, category, source });
      imported++;
    } catch { skipped++; }
  }
  return { imported, skipped, total: lines.length - 1 };
}

function _addEvent(db, subId, event, reason = null, ip = null, source = null) {
  db.prepare(`
    INSERT INTO subscription_events(subscription_id,event,reason,ip_address,source)
    VALUES(?,?,?,?,?)
  `).run(subId, event, reason, ip, source);
}

module.exports = {
  initSubscriptionTables,
  listSubscriptions, getSubscription, getByToken, getSubscriptionStats,
  subscribe, unsubscribe, markBounce, markComplaint,
  isSubscribed, isOptedOut, filterSubscribed,
  listEvents, importSubscriptionsCsv,
};
