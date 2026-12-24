// src/inboundpipeline/pipelineService.js  (v24)
// 수신 웹훅 파이프라인 — 외부 이벤트를 수신해 내부 액션으로 변환
// Stripe/Shopify/GitHub/Slack 등 외부 서비스 → 자동 알림 트리거
'use strict';

const Database = require('better-sqlite3');
const path     = require('path');
const crypto   = require('crypto');
const logger   = require('../utils/logger');

const DB_PATH = path.join(__dirname, '../../data/notifications.db');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initPipelineTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS pipeline_endpoints (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      name         TEXT    NOT NULL,
      description  TEXT,
      slug         TEXT    UNIQUE NOT NULL,         -- URL 슬러그 (영소문자+하이픈)
      source       TEXT    DEFAULT 'generic',       -- stripe|shopify|github|slack|generic
      secret       TEXT,                            -- HMAC 서명 검증 시크릿
      verify_signature INTEGER DEFAULT 0,
      is_active    INTEGER DEFAULT 1,
      actions      TEXT    NOT NULL DEFAULT '[]',   -- JSON [{type,params}] 수신 시 실행할 액션
      filters      TEXT,                            -- JSON 이벤트 필터 조건
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS pipeline_events (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      endpoint_id  INTEGER NOT NULL,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      source       TEXT,
      event_type   TEXT,
      headers      TEXT,               -- JSON 요청 헤더 (민감정보 제거)
      payload      TEXT,               -- JSON 원문 페이로드
      status       TEXT    DEFAULT 'received',  -- received|processed|failed|filtered
      actions_taken TEXT,              -- JSON 실행된 액션 결과
      error        TEXT,
      received_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_pe_tenant  ON pipeline_endpoints(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_pe_slug    ON pipeline_endpoints(slug);
    CREATE INDEX IF NOT EXISTS idx_pev_ep     ON pipeline_events(endpoint_id);
    CREATE INDEX IF NOT EXISTS idx_pev_status ON pipeline_events(status);
  `);
  db.close();
  logger.info('[Pipeline] 테이블 초기화 완료');
}

// ── 엔드포인트 CRUD ───────────────────────────────────────────────
function listEndpoints(tenantId = 'default') {
  const db   = getDb();
  const rows = db.prepare(`
    SELECT ep.*,
      COUNT(ev.id) AS event_count,
      SUM(ev.status='processed') AS processed_count,
      SUM(ev.status='failed')    AS failed_count
    FROM pipeline_endpoints ep
    LEFT JOIN pipeline_events ev ON ev.endpoint_id=ep.id
    WHERE ep.tenant_id=?
    GROUP BY ep.id ORDER BY ep.created_at DESC
  `).all(tenantId);
  db.close();
  return rows.map(_parseEndpoint);
}

function getEndpointBySlug(slug) {
  const db = getDb();
  const ep = db.prepare('SELECT * FROM pipeline_endpoints WHERE slug=? AND is_active=1').get(slug);
  db.close();
  return ep ? _parseEndpoint(ep) : null;
}

function createEndpoint({ tenantId = 'default', name, description, slug, source = 'generic',
  secret, verifySignature = false, actions = [], filters = {} }) {
  if (!name) throw new Error('name 필수');
  const cleanSlug = (slug || name).toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-');
  const genSecret = secret || crypto.randomBytes(20).toString('hex');

  const db = getDb();
  const id = db.prepare(`
    INSERT INTO pipeline_endpoints(tenant_id,name,description,slug,source,secret,verify_signature,actions,filters)
    VALUES(?,?,?,?,?,?,?,?,?)
  `).run(tenantId, name, description || null, cleanSlug, source, genSecret,
         verifySignature ? 1 : 0, JSON.stringify(actions), JSON.stringify(filters)).lastInsertRowid;
  const ep = db.prepare('SELECT * FROM pipeline_endpoints WHERE id=?').get(id);
  db.close();
  return _parseEndpoint(ep);
}

function updateEndpoint(id, updates) {
  const db = getDb();
  const allowed = ['name','description','actions','filters','is_active','secret','verify_signature'];
  const sets = []; const vals = [];
  allowed.forEach(f => {
    const jk = f.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
    const v  = updates[jk] !== undefined ? updates[jk] : updates[f];
    if (v !== undefined) { sets.push(`${f}=?`); vals.push(typeof v === 'object' ? JSON.stringify(v) : v); }
  });
  if (sets.length) db.prepare(`UPDATE pipeline_endpoints SET ${sets.join(',')} WHERE id=?`).run(...vals, id);
  const ep = db.prepare('SELECT * FROM pipeline_endpoints WHERE id=?').get(id);
  db.close();
  return ep ? _parseEndpoint(ep) : null;
}

function deleteEndpoint(id) {
  const db = getDb();
  db.prepare('DELETE FROM pipeline_endpoints WHERE id=?').run(id);
  db.close();
}

// ── 수신 처리 ─────────────────────────────────────────────────────
/**
 * 웹훅 수신 → 파이프라인 처리
 */
async function processIncoming(slug, payload, headers = {}, rawBody = '') {
  const ep = getEndpointBySlug(slug);
  if (!ep) return { status: 'not_found' };

  // 서명 검증
  if (ep.verify_signature && ep.secret) {
    const valid = _verifySignature(ep.source, ep.secret, rawBody, headers);
    if (!valid) {
      _logEvent(ep.id, ep.tenant_id, ep.source, 'signature_invalid', headers, payload, 'failed', null, '서명 검증 실패');
      return { status: 'unauthorized', error: '서명 검증 실패' };
    }
  }

  // 이벤트 타입 추출
  const eventType = _extractEventType(ep.source, payload, headers);

  // 필터 평가
  if (ep.filters && Object.keys(ep.filters).length) {
    const pass = _evaluateFilters(ep.filters, { ...payload, event_type: eventType });
    if (!pass) {
      _logEvent(ep.id, ep.tenant_id, ep.source, eventType, headers, payload, 'filtered');
      return { status: 'filtered' };
    }
  }

  // 이벤트 로그 생성
  const evId = _logEvent(ep.id, ep.tenant_id, ep.source, eventType, headers, payload, 'received');

  // 액션 실행
  const actionResults = [];
  for (const action of (ep.actions || [])) {
    try {
      const result = await _executeAction(action, { payload, eventType, tenantId: ep.tenant_id });
      actionResults.push({ type: action.type, status: 'ok', result });
    } catch (err) {
      actionResults.push({ type: action.type, status: 'error', error: err.message });
      logger.error('[Pipeline] 액션 실패', { action: action.type, error: err.message });
    }
  }

  // 이벤트 상태 업데이트
  const db = getDb();
  db.prepare('UPDATE pipeline_events SET status=?, actions_taken=? WHERE id=?')
    .run('processed', JSON.stringify(actionResults), evId);
  db.close();

  return { status: 'processed', eventType, actions: actionResults };
}

// ── 지원 액션 ─────────────────────────────────────────────────────
async function _executeAction(action, { payload, eventType, tenantId }) {
  switch (action.type) {
    case 'send_email': {
      const emailSvc = require('../services/emailService');
      const { to, subject, template } = action.params || {};
      const body = template ? _renderTemplate(template, payload) : JSON.stringify(payload);
      return await emailSvc.sendEmail({ to: to || payload.email || payload.customer?.email, subject: subject || eventType, html: body });
    }
    case 'send_sms': {
      const smsSvc = require('../services/smsService');
      const { to, template } = action.params || {};
      const content = template ? _renderTemplate(template, payload) : eventType;
      return await smsSvc.sendSms({ to: to || payload.phone, content });
    }
    case 'trigger_flow': {
      const flowSvc = require('../flow/flowService');
      const { flowId, recipient } = action.params || {};
      const recip = recipient || payload.email || payload.customer?.email;
      if (!flowId || !recip) throw new Error('flowId, recipient 필수');
      return await flowSvc.startFlow(flowId, recip, payload, tenantId, async () => {});
    }
    case 'trigger_rule': {
      const ruleSvc = require('../sendrules/sendRulesService');
      const { event: ruleEvent, recipient } = action.params || {};
      const recip = recipient || payload.email;
      return await ruleSvc.trigger(ruleEvent || eventType, recip, payload, tenantId);
    }
    case 'update_subscription': {
      const subSvc = require('../subscription/subscriptionService');
      const { address, channel = 'EMAIL', status } = action.params || {};
      const addr = address || payload.email;
      if (status === 'unsubscribe') return subSvc.unsubscribe({ tenantId, address: addr, channel });
      return subSvc.subscribe({ tenantId, address: addr, channel });
    }
    case 'push_notification': {
      const centerSvc = require('../notificationcenter/centerService');
      const { recipient, title, body: bdy, type = 'info' } = action.params || {};
      return centerSvc.push({ tenantId, recipient: recipient || payload.userId, title: title || eventType, body: bdy || JSON.stringify(payload), type });
    }
    case 'log': {
      logger.info('[Pipeline Action:log]', { eventType, payload });
      return { logged: true };
    }
    default:
      throw new Error(`지원하지 않는 액션: ${action.type}`);
  }
}

// ── 이벤트 이력 ──────────────────────────────────────────────────
function listEvents(endpointId, { page = 1, limit = 30 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;
  const total = db.prepare('SELECT COUNT(*) AS cnt FROM pipeline_events WHERE endpoint_id=?').get(endpointId).cnt;
  const rows  = db.prepare('SELECT * FROM pipeline_events WHERE endpoint_id=? ORDER BY received_at DESC LIMIT ? OFFSET ?')
    .all(endpointId, lim, off);
  db.close();
  return {
    data: rows.map(r => ({ ...r, payload: tryParse(r.payload), actions_taken: tryParse(r.actions_taken, []) })),
    pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) },
  };
}

function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(DISTINCT ep.id) AS total_endpoints,
      SUM(ep.is_active) AS active_endpoints,
      COUNT(ev.id)             AS total_events,
      SUM(ev.status='processed') AS processed,
      SUM(ev.status='failed')    AS failed,
      SUM(ev.status='filtered')  AS filtered
    FROM pipeline_endpoints ep
    LEFT JOIN pipeline_events ev ON ev.endpoint_id=ep.id
    WHERE ep.tenant_id=?
  `).get(tenantId);
  db.close();
  return row;
}

// ── 유틸 ─────────────────────────────────────────────────────────
function _verifySignature(source, secret, rawBody, headers) {
  try {
    if (source === 'stripe') {
      const sig = headers['stripe-signature'] || '';
      const ts  = sig.match(/t=(\d+)/)?.[1];
      const v1  = sig.match(/v1=([a-f0-9]+)/)?.[1];
      if (!ts || !v1) return false;
      const expected = crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
      return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(v1));
    }
    // Generic HMAC-SHA256
    const sig      = headers['x-signature'] || headers['x-hub-signature-256']?.replace('sha256=', '') || '';
    const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    return sig.length > 0 && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(sig));
  } catch { return false; }
}

function _extractEventType(source, payload, headers) {
  if (source === 'stripe')   return payload.type || 'stripe.event';
  if (source === 'shopify')  return headers['x-shopify-topic'] || 'shopify.event';
  if (source === 'github')   return headers['x-github-event'] || 'github.event';
  if (source === 'slack')    return payload.event?.type || 'slack.event';
  return payload.event || payload.type || payload.event_type || 'generic.event';
}

function _evaluateFilters(filters, ctx) {
  return Object.entries(filters).every(([key, val]) => {
    const parts = key.split('.');
    let v = ctx;
    parts.forEach(p => { v = v?.[p]; });
    return String(v) === String(val);
  });
}

function _renderTemplate(template, vars) {
  return template.replace(/\{\{(\w+(?:\.\w+)*)\}\}/g, (_, key) => {
    const parts = key.split('.');
    let v = vars;
    parts.forEach(p => { v = v?.[p]; });
    return v ?? '';
  });
}

function _logEvent(endpointId, tenantId, source, eventType, headers, payload, status, actions = null, error = null) {
  const db = getDb();
  // 민감 헤더 제거
  const safeHeaders = { ...headers };
  ['authorization', 'x-api-key', 'cookie'].forEach(h => delete safeHeaders[h]);
  const id = db.prepare(`
    INSERT INTO pipeline_events(endpoint_id,tenant_id,source,event_type,headers,payload,status,actions_taken,error)
    VALUES(?,?,?,?,?,?,?,?,?)
  `).run(endpointId, tenantId, source || null, eventType || null,
         JSON.stringify(safeHeaders), JSON.stringify(payload),
         status, actions ? JSON.stringify(actions) : null, error).lastInsertRowid;
  db.close();
  return id;
}

function _parseEndpoint(ep) {
  return { ...ep, actions: tryParse(ep.actions, []), filters: tryParse(ep.filters, {}),
    verify_signature: !!ep.verify_signature };
}

function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initPipelineTables,
  listEndpoints, getEndpointBySlug, createEndpoint, updateEndpoint, deleteEndpoint,
  processIncoming, listEvents, getStats,
};
