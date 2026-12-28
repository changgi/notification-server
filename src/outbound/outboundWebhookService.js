// src/outbound/outboundWebhookService.js
// 발신 웹훅 — 발송 결과/이벤트를 외부 URL 로 POST 알림 (v11)
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const crypto   = require('crypto');
const logger   = require('../utils/logger');
const { safeFetch } = require('../utils/safeFetch');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initOutboundWebhookTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS outbound_webhooks (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id   TEXT    NOT NULL DEFAULT 'default',
      name        TEXT    NOT NULL,
      url         TEXT    NOT NULL,
      secret      TEXT,
      events      TEXT    NOT NULL DEFAULT '["send.success","send.failed"]',
      is_active   INTEGER DEFAULT 1,
      retry_count INTEGER DEFAULT 3,
      timeout_ms  INTEGER DEFAULT 5000,
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS outbound_webhook_logs (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      webhook_id    INTEGER NOT NULL REFERENCES outbound_webhooks(id) ON DELETE CASCADE,
      event         TEXT    NOT NULL,
      payload       TEXT,
      response_code INTEGER,
      response_body TEXT,
      attempt       INTEGER DEFAULT 1,
      success       INTEGER DEFAULT 0,
      error_msg     TEXT,
      sent_at       DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_owh_tenant  ON outbound_webhooks(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_owhl_wh     ON outbound_webhook_logs(webhook_id);
    CREATE INDEX IF NOT EXISTS idx_owhl_event  ON outbound_webhook_logs(event);
  `);
  db.close();
  logger.info('[OutboundWebhook] 테이블 초기화 완료');
}

// ── 웹훅 CRUD ─────────────────────────────────────────────────────
function listWebhooks(tenantId = 'default') {
  const db = getDb();
  const rows = db.prepare(`
    SELECT w.*,
      COUNT(wl.id)   AS total_calls,
      SUM(wl.success) AS success_calls,
      MAX(wl.sent_at) AS last_called_at
    FROM outbound_webhooks w
    LEFT JOIN outbound_webhook_logs wl ON wl.webhook_id = w.id
    WHERE w.tenant_id = ?
    GROUP BY w.id ORDER BY w.created_at DESC
  `).all(tenantId);
  db.close();
  return rows.map(r => ({ ...r, events: tryParse(r.events, []) }));
}

function getWebhook(id) {
  const db = getDb();
  const r  = db.prepare('SELECT * FROM outbound_webhooks WHERE id = ?').get(id);
  db.close();
  return r ? { ...r, events: tryParse(r.events, []) } : null;
}

function createWebhook({ tenantId = 'default', name, url, secret, events = [], retryCount = 3, timeoutMs = 5000 }) {
  if (!name) throw new Error('name 필수');
  if (!url)  throw new Error('url 필수');
  if (!url.startsWith('http')) throw new Error('url은 http(s)://로 시작해야 합니다');
  const db         = getDb();
  const autoSecret = secret || crypto.randomBytes(20).toString('hex');
  const evList     = events.length ? events : ['send.success', 'send.failed'];
  const id         = db.prepare(`
    INSERT INTO outbound_webhooks(tenant_id,name,url,secret,events,retry_count,timeout_ms)
    VALUES(?,?,?,?,?,?,?)
  `).run(tenantId, name, url, autoSecret, JSON.stringify(evList), retryCount, timeoutMs).lastInsertRowid;
  const wh = db.prepare('SELECT * FROM outbound_webhooks WHERE id=?').get(id);
  db.close();
  return { ...wh, events: tryParse(wh.events, []), secret: autoSecret };
}

function updateWebhook(id, { name, url, secret, events, isActive, retryCount, timeoutMs } = {}) {
  const db = getDb();
  const wh = db.prepare('SELECT * FROM outbound_webhooks WHERE id=?').get(id);
  if (!wh) { db.close(); throw new Error('웹훅 없음'); }
  db.prepare(`
    UPDATE outbound_webhooks SET
      name        = COALESCE(?, name),
      url         = COALESCE(?, url),
      secret      = COALESCE(?, secret),
      events      = COALESCE(?, events),
      is_active   = COALESCE(?, is_active),
      retry_count = COALESCE(?, retry_count),
      timeout_ms  = COALESCE(?, timeout_ms)
    WHERE id = ?
  `).run(
    name ?? null, url ?? null, secret ?? null,
    events ? JSON.stringify(events) : null,
    isActive !== undefined ? (isActive ? 1 : 0) : null,
    retryCount ?? null, timeoutMs ?? null,
    id
  );
  const updated = db.prepare('SELECT * FROM outbound_webhooks WHERE id=?').get(id);
  db.close();
  return { ...updated, events: tryParse(updated.events, []) };
}

function deleteWebhook(id) {
  const db = getDb();
  db.prepare('DELETE FROM outbound_webhooks WHERE id=?').run(id);
  db.close();
}

// ── 웹훅 로그 조회 ─────────────────────────────────────────────────
function listWebhookLogs(webhookId, { page = 1, limit = 30 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, Math.max(1, parseInt(limit)));
  const off = (pg - 1) * lim;
  const total = db.prepare(
    'SELECT COUNT(*) AS cnt FROM outbound_webhook_logs WHERE webhook_id=?'
  ).get(webhookId).cnt;
  const rows = db.prepare(`
    SELECT * FROM outbound_webhook_logs WHERE webhook_id=?
    ORDER BY sent_at DESC LIMIT ? OFFSET ?
  `).all(webhookId, lim, off);
  db.close();
  return { data: rows, pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

// ── 이벤트 발화 ────────────────────────────────────────────────────
/**
 * 특정 이벤트 발생 시 구독 웹훅 전체에 POST 전송
 * events: 'send.success' | 'send.failed' | 'open' | 'click' | 'campaign.done' | 'ab.winner'
 */
async function fireEvent(event, payload, tenantId = 'default') {
  const db    = getDb();
  const hooks = db.prepare(`
    SELECT * FROM outbound_webhooks
    WHERE tenant_id=? AND is_active=1 AND events LIKE ?
  `).all(tenantId, `%${event}%`);
  db.close();

  if (!hooks.length) return;

  const body = JSON.stringify({
    event,
    timestamp: new Date().toISOString(),
    tenantId,
    data: payload,
  });

  await Promise.allSettled(hooks.map(wh => sendWithRetry(wh, event, body)));
}

async function sendWithRetry(wh, event, body) {
  const maxRetries = wh.retry_count || 3;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const result = await deliverWebhook(wh, body);
      logWebhookCall(wh.id, event, body, result.status, result.text, attempt, true);
      logger.info('[OutboundWebhook] 전송 성공', { webhookId: wh.id, event, attempt });
      return;
    } catch (err) {
      logWebhookCall(wh.id, event, body, null, null, attempt, false, err.message);
      if (attempt === maxRetries) {
        logger.error('[OutboundWebhook] 최종 실패', { webhookId: wh.id, event, error: err.message });
      } else {
        await sleep(1000 * Math.pow(2, attempt - 1)); // 지수 백오프
      }
    }
  }
}

async function deliverWebhook(wh, body) {
  const controller = new AbortController();
  const timer      = setTimeout(() => controller.abort(), wh.timeout_ms || 5000);
  const headers    = {
    'Content-Type' : 'application/json',
    'User-Agent'   : 'NotificationServer/11',
    'X-Webhook-ID' : String(wh.id),
  };
  if (wh.secret) {
    const sig = crypto.createHmac('sha256', wh.secret).update(body).digest('hex');
    headers['X-Webhook-Signature'] = `sha256=${sig}`;
  }
  try {
    const res  = await safeFetch(wh.url, { method: 'POST', headers, body, signal: controller.signal });
    const text = await res.text().catch(() => '');
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
    return { status: res.status, text: text.slice(0, 500) };
  } finally {
    clearTimeout(timer);
  }
}

function logWebhookCall(webhookId, event, payload, responseCode, responseBody, attempt, success, errorMsg = null) {
  try {
    const db = getDb();
    db.prepare(`
      INSERT INTO outbound_webhook_logs
        (webhook_id,event,payload,response_code,response_body,attempt,success,error_msg)
      VALUES(?,?,?,?,?,?,?,?)
    `).run(webhookId, event, payload, responseCode, responseBody, attempt, success ? 1 : 0, errorMsg);
    db.close();
  } catch {}
}

// ── 테스트 전송 ────────────────────────────────────────────────────
async function testWebhook(id) {
  const wh = getWebhook(id);
  if (!wh) throw new Error('웹훅 없음');
  const body = JSON.stringify({
    event     : 'test',
    timestamp : new Date().toISOString(),
    data      : { message: '웹훅 테스트 전송입니다.', webhookId: id },
  });
  return deliverWebhook(wh, body);
}

function tryParse(str, fb = []) { try { return JSON.parse(str); } catch { return fb; } }
const sleep = ms => new Promise(r => setTimeout(r, ms));

module.exports = {
  initOutboundWebhookTables,
  listWebhooks, getWebhook, createWebhook, updateWebhook, deleteWebhook,
  listWebhookLogs, fireEvent, testWebhook,
};
