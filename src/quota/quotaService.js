// src/quota/quotaService.js  (v12)
// 테넌트·채널별 발송 할당량 관리 (일/월)
'use strict';

const Database = require('better-sqlite3');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = path.join(__dirname, '../../data/notifications.db');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initQuotaTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS quota_plans (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id   TEXT    NOT NULL DEFAULT 'default',
      channel     TEXT    NOT NULL,            -- EMAIL|SMS|KAKAO|ALL
      daily_limit   INTEGER DEFAULT 0,         -- 0 = 무제한
      monthly_limit INTEGER DEFAULT 0,
      hourly_limit  INTEGER DEFAULT 0,
      alert_pct   INTEGER DEFAULT 80,          -- % 도달 시 알림
      is_active   INTEGER DEFAULT 1,
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(tenant_id, channel)
    );

    CREATE TABLE IF NOT EXISTS quota_usage (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id   TEXT    NOT NULL DEFAULT 'default',
      channel     TEXT    NOT NULL,
      period_type TEXT    NOT NULL,            -- hourly|daily|monthly
      period_key  TEXT    NOT NULL,            -- YYYY-MM-DD | YYYY-MM | YYYY-MM-DDTHH
      count       INTEGER DEFAULT 0,
      updated_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(tenant_id, channel, period_type, period_key)
    );

    CREATE TABLE IF NOT EXISTS quota_alerts (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id   TEXT    NOT NULL,
      channel     TEXT    NOT NULL,
      period_type TEXT    NOT NULL,
      period_key  TEXT    NOT NULL,
      alert_pct   INTEGER NOT NULL,
      current_count INTEGER,
      limit_value INTEGER,
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_qp_tenant  ON quota_plans(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_qu_lookup  ON quota_usage(tenant_id, channel, period_type, period_key);
  `);
  db.close();
  logger.info('[Quota] 테이블 초기화 완료');
}

// ── 할당량 플랜 CRUD ───────────────────────────────────────────────
function listPlans(tenantId = 'default') {
  const db   = getDb();
  const rows = db.prepare('SELECT * FROM quota_plans WHERE tenant_id=? ORDER BY channel').all(tenantId);
  db.close();
  return rows;
}

function setPlan({ tenantId = 'default', channel, dailyLimit = 0, monthlyLimit = 0, hourlyLimit = 0, alertPct = 80 }) {
  if (!channel) throw new Error('channel 필수');
  const db  = getDb();
  db.prepare(`
    INSERT INTO quota_plans(tenant_id,channel,daily_limit,monthly_limit,hourly_limit,alert_pct)
    VALUES(?,?,?,?,?,?)
    ON CONFLICT(tenant_id,channel) DO UPDATE SET
      daily_limit   = excluded.daily_limit,
      monthly_limit = excluded.monthly_limit,
      hourly_limit  = excluded.hourly_limit,
      alert_pct     = excluded.alert_pct
  `).run(tenantId, channel.toUpperCase(), dailyLimit, monthlyLimit, hourlyLimit, alertPct);
  const plan = db.prepare('SELECT * FROM quota_plans WHERE tenant_id=? AND channel=?').get(tenantId, channel.toUpperCase());
  db.close();
  return plan;
}

function deletePlan(tenantId, channel) {
  const db = getDb();
  db.prepare('DELETE FROM quota_plans WHERE tenant_id=? AND channel=?').run(tenantId, channel.toUpperCase());
  db.close();
}

// ── 사용량 기록 ────────────────────────────────────────────────────
function recordUsage(tenantId = 'default', channel, count = 1) {
  const db    = getDb();
  const ch    = channel.toUpperCase();
  const now   = new Date();
  const daily = now.toISOString().slice(0, 10);               // YYYY-MM-DD
  const monthly = now.toISOString().slice(0, 7);             // YYYY-MM
  const hourly  = now.toISOString().slice(0, 13);            // YYYY-MM-DDTHH

  for (const [type, key] of [['daily', daily], ['monthly', monthly], ['hourly', hourly]]) {
    db.prepare(`
      INSERT INTO quota_usage(tenant_id,channel,period_type,period_key,count,updated_at)
      VALUES(?,?,?,?,?,CURRENT_TIMESTAMP)
      ON CONFLICT(tenant_id,channel,period_type,period_key) DO UPDATE SET
        count      = count + ?,
        updated_at = CURRENT_TIMESTAMP
    `).run(tenantId, ch, type, key, count, count);
  }

  // ALL 채널 합산
  for (const [type, key] of [['daily', daily], ['monthly', monthly], ['hourly', hourly]]) {
    db.prepare(`
      INSERT INTO quota_usage(tenant_id,channel,period_type,period_key,count,updated_at)
      VALUES(?,?,?,?,?,CURRENT_TIMESTAMP)
      ON CONFLICT(tenant_id,channel,period_type,period_key) DO UPDATE SET
        count = count + ?, updated_at = CURRENT_TIMESTAMP
    `).run(tenantId, 'ALL', type, key, count, count);
  }
  db.close();

  // 알림 체크 (비동기)
  setImmediate(() => checkAlert(tenantId, ch));
}

// ── 사용량 조회 ────────────────────────────────────────────────────
function getUsage(tenantId = 'default', channel) {
  const db     = getDb();
  const ch     = (channel || 'ALL').toUpperCase();
  const now    = new Date();
  const daily  = now.toISOString().slice(0, 10);
  const monthly= now.toISOString().slice(0, 7);
  const hourly = now.toISOString().slice(0, 13);

  const get = (type, key) => db.prepare(
    'SELECT count FROM quota_usage WHERE tenant_id=? AND channel=? AND period_type=? AND period_key=?'
  ).get(tenantId, ch, type, key)?.count || 0;

  const usage  = { hourly: get('hourly', hourly), daily: get('daily', daily), monthly: get('monthly', monthly) };
  const plan   = db.prepare('SELECT * FROM quota_plans WHERE tenant_id=? AND channel=? AND is_active=1')
    .get(tenantId, ch);
  db.close();

  return {
    channel: ch,
    usage,
    plan: plan || null,
    limits: plan ? {
      hourly : plan.hourly_limit,
      daily  : plan.daily_limit,
      monthly: plan.monthly_limit,
    } : null,
    pct: plan ? {
      hourly : plan.hourly_limit  > 0 ? Math.round(usage.hourly  / plan.hourly_limit  * 100) : 0,
      daily  : plan.daily_limit   > 0 ? Math.round(usage.daily   / plan.daily_limit   * 100) : 0,
      monthly: plan.monthly_limit > 0 ? Math.round(usage.monthly / plan.monthly_limit * 100) : 0,
    } : null,
  };
}

function getAllUsage(tenantId = 'default') {
  const db     = getDb();
  const now    = new Date();
  const daily  = now.toISOString().slice(0, 10);
  const monthly= now.toISOString().slice(0, 7);
  const hourly = now.toISOString().slice(0, 13);

  const rows = db.prepare(`
    SELECT u.channel,
      SUM(CASE WHEN u.period_type='hourly'   AND u.period_key=? THEN u.count ELSE 0 END) AS hourly_count,
      SUM(CASE WHEN u.period_type='daily'    AND u.period_key=? THEN u.count ELSE 0 END) AS daily_count,
      SUM(CASE WHEN u.period_type='monthly'  AND u.period_key=? THEN u.count ELSE 0 END) AS monthly_count
    FROM quota_usage u
    WHERE u.tenant_id=?
    GROUP BY u.channel
  `).all(hourly, daily, monthly, tenantId);

  const plans = {};
  db.prepare('SELECT * FROM quota_plans WHERE tenant_id=? AND is_active=1').all(tenantId)
    .forEach(p => { plans[p.channel] = p; });
  db.close();

  return rows.map(r => {
    const p = plans[r.channel] || {};
    return {
      ...r,
      daily_limit  : p.daily_limit   || 0,
      monthly_limit: p.monthly_limit || 0,
      hourly_limit : p.hourly_limit  || 0,
      daily_pct    : p.daily_limit   > 0 ? Math.round(r.daily_count   / p.daily_limit   * 100) : 0,
      monthly_pct  : p.monthly_limit > 0 ? Math.round(r.monthly_count / p.monthly_limit * 100) : 0,
    };
  });
}

// ── 발송 전 할당량 체크 ────────────────────────────────────────────
/**
 * @returns {{ allowed: boolean, reason?: string }}
 */
function checkQuota(tenantId = 'default', channel, count = 1) {
  const db  = getDb();
  const ch  = channel.toUpperCase();
  const now = new Date();

  // 해당 채널 플랜 또는 ALL 플랜
  const plan = db.prepare(`
    SELECT * FROM quota_plans
    WHERE tenant_id=? AND channel IN (?, 'ALL') AND is_active=1
    ORDER BY CASE WHEN channel=? THEN 0 ELSE 1 END LIMIT 1
  `).get(tenantId, ch, ch);
  db.close();

  if (!plan) return { allowed: true };

  const u = getUsage(tenantId, ch);

  if (plan.hourly_limit > 0 && u.usage.hourly + count > plan.hourly_limit) {
    return { allowed: false, reason: `시간당 발송 한도 초과 (${u.usage.hourly}/${plan.hourly_limit})` };
  }
  if (plan.daily_limit > 0 && u.usage.daily + count > plan.daily_limit) {
    return { allowed: false, reason: `일일 발송 한도 초과 (${u.usage.daily}/${plan.daily_limit})` };
  }
  if (plan.monthly_limit > 0 && u.usage.monthly + count > plan.monthly_limit) {
    return { allowed: false, reason: `월간 발송 한도 초과 (${u.usage.monthly}/${plan.monthly_limit})` };
  }
  return { allowed: true };
}

// ── 알림 체크 ─────────────────────────────────────────────────────
function checkAlert(tenantId, channel) {
  try {
    const db  = getDb();
    const now = new Date();
    const daily = now.toISOString().slice(0, 10);
    const plan  = db.prepare(
      'SELECT * FROM quota_plans WHERE tenant_id=? AND channel=? AND is_active=1 AND daily_limit > 0'
    ).get(tenantId, channel);
    if (!plan) { db.close(); return; }

    const usage = db.prepare(`
      SELECT count FROM quota_usage
      WHERE tenant_id=? AND channel=? AND period_type='daily' AND period_key=?
    `).get(tenantId, channel, daily)?.count || 0;

    const pct     = Math.round(usage / plan.daily_limit * 100);
    const alerted = db.prepare(`
      SELECT id FROM quota_alerts
      WHERE tenant_id=? AND channel=? AND period_type='daily' AND period_key=? AND alert_pct<=?
    `).get(tenantId, channel, daily, pct);

    if (pct >= plan.alert_pct && !alerted) {
      db.prepare(`
        INSERT INTO quota_alerts(tenant_id,channel,period_type,period_key,alert_pct,current_count,limit_value)
        VALUES(?,?,?,?,?,?,?)
      `).run(tenantId, channel, 'daily', daily, pct, usage, plan.daily_limit);
      logger.warn('[Quota] 사용량 경고', { tenantId, channel, pct, usage, limit: plan.daily_limit });
    }
    db.close();
  } catch {}
}

// 이력 조회
function listAlerts({ tenantId = 'default', page = 1, limit = 30 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;
  const total = db.prepare('SELECT COUNT(*) AS cnt FROM quota_alerts WHERE tenant_id=?').get(tenantId).cnt;
  const rows  = db.prepare(`
    SELECT * FROM quota_alerts WHERE tenant_id=?
    ORDER BY created_at DESC LIMIT ? OFFSET ?
  `).all(tenantId, lim, off);
  db.close();
  return { data: rows, pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

function getUsageHistory({ tenantId = 'default', channel = 'ALL', periodType = 'daily', last = 30 } = {}) {
  const db   = getDb();
  const rows = db.prepare(`
    SELECT period_key, count FROM quota_usage
    WHERE tenant_id=? AND channel=? AND period_type=?
    ORDER BY period_key DESC LIMIT ?
  `).all(tenantId, channel.toUpperCase(), periodType, last);
  db.close();
  return rows.reverse();
}

module.exports = {
  initQuotaTables,
  listPlans, setPlan, deletePlan,
  recordUsage, getUsage, getAllUsage, checkQuota,
  listAlerts, getUsageHistory,
};
