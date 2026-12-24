// src/streaming/streamingService.js  (v28)
// 이벤트 스트리밍 파이프라인 — 토픽 기반 Pub/Sub, 필터링, 이벤트 재생(Replay)
// 외부 웹훅·내부 이벤트를 모두 처리하는 중앙 스트림 버스
'use strict';

const Database = require('better-sqlite3');
const path     = require('path');
const crypto   = require('crypto');
const logger   = require('../utils/logger');

const DB_PATH = path.join(__dirname, '../../data/notifications.db');
const getDb   = () => new Database(DB_PATH);

// 인메모리 구독 레지스트리: Map<topic, [{subscriptionId, handler, filter}]>
const subscriptions = new Map();
// 순환 이벤트 버퍼 (최근 5000건)
const eventBuffer   = [];
const MAX_EVENTS    = 5000;
// 처리 통계
const stats = { published: 0, delivered: 0, failed: 0, filtered: 0 };

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initStreamingTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS stream_topics (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id   TEXT    NOT NULL DEFAULT 'default',
      name        TEXT    NOT NULL,
      description TEXT,
      schema      TEXT,             -- JSON 스키마 (선택)
      retention_h INTEGER DEFAULT 24, -- 이벤트 보존 시간(시)
      is_active   INTEGER DEFAULT 1,
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(tenant_id, name)
    );

    CREATE TABLE IF NOT EXISTS stream_events (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id    TEXT    UNIQUE NOT NULL,
      tenant_id   TEXT    NOT NULL DEFAULT 'default',
      topic       TEXT    NOT NULL,
      payload     TEXT    NOT NULL,
      headers     TEXT,             -- JSON 메타데이터
      partition   INTEGER DEFAULT 0,
      sequence    INTEGER NOT NULL,
      published_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      expires_at  DATETIME
    );

    CREATE TABLE IF NOT EXISTS stream_subscriptions (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id       TEXT    NOT NULL DEFAULT 'default',
      subscription_id TEXT    UNIQUE NOT NULL,
      topic           TEXT    NOT NULL,
      name            TEXT    NOT NULL,
      filter_expr     TEXT,          -- JSON 필터 조건
      delivery_type   TEXT    DEFAULT 'webhook',  -- webhook|sse|internal
      endpoint        TEXT,          -- webhook URL 또는 핸들러 이름
      offset          INTEGER DEFAULT 0,   -- 마지막 처리된 sequence
      is_active       INTEGER DEFAULT 1,
      created_at      DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS stream_dlq (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id    TEXT    NOT NULL,
      topic       TEXT    NOT NULL,
      sub_id      TEXT,
      error       TEXT,
      retry_count INTEGER DEFAULT 0,
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_se_tenant ON stream_events(tenant_id, topic);
    CREATE INDEX IF NOT EXISTS idx_se_seq    ON stream_events(topic, sequence);
    CREATE INDEX IF NOT EXISTS idx_ss_topic  ON stream_subscriptions(topic);
  `);

  // 기본 토픽 시드
  _seedDefaultTopics(db);
  db.close();
  logger.info('[Streaming] 테이블 초기화 완료');
}

// ── 토픽 관리 ─────────────────────────────────────────────────────
function createTopic({ tenantId = 'default', name, description, retentionH = 24, schema }) {
  const db = getDb();
  db.prepare(`
    INSERT INTO stream_topics(tenant_id,name,description,retention_h,schema)
    VALUES(?,?,?,?,?)
    ON CONFLICT(tenant_id,name) DO UPDATE SET description=excluded.description
  `).run(tenantId, name, description || null, retentionH, schema ? JSON.stringify(schema) : null);
  const topic = db.prepare('SELECT * FROM stream_topics WHERE tenant_id=? AND name=?').get(tenantId, name);
  db.close();
  return topic;
}

function listTopics(tenantId = 'default') {
  const db   = getDb();
  const rows = db.prepare(`
    SELECT st.*,
      COUNT(se.id)               AS event_count,
      MAX(se.published_at)       AS last_event_at,
      COUNT(ss.id)               AS subscription_count
    FROM stream_topics st
    LEFT JOIN stream_events se ON se.topic=st.name AND se.tenant_id=st.tenant_id
    LEFT JOIN stream_subscriptions ss ON ss.topic=st.name AND ss.tenant_id=st.tenant_id
    WHERE st.tenant_id=?
    GROUP BY st.id ORDER BY st.created_at
  `).all(tenantId);
  db.close();
  return rows;
}

// ── 이벤트 발행 ───────────────────────────────────────────────────
/**
 * 토픽에 이벤트 발행
 */
async function publish(topic, payload, { tenantId = 'default', headers = {}, partition = 0 } = {}) {
  const eventId = 'evt_' + crypto.randomBytes(8).toString('hex');

  // 시퀀스 번호
  const db       = getDb();
  const lastSeq  = db.prepare('SELECT MAX(sequence) AS s FROM stream_events WHERE topic=? AND tenant_id=?')
    .get(topic, tenantId);
  const sequence = (lastSeq?.s || 0) + 1;

  // 토픽 보존 시간
  const topicRow = db.prepare('SELECT retention_h FROM stream_topics WHERE name=? AND tenant_id=?').get(topic, tenantId);
  const retH     = topicRow?.retention_h || 24;
  const expiresAt = new Date(Date.now() + retH * 3600000).toISOString();

  db.prepare(`
    INSERT INTO stream_events(event_id,tenant_id,topic,payload,headers,partition,sequence,expires_at)
    VALUES(?,?,?,?,?,?,?,?)
  `).run(eventId, tenantId, topic,
         typeof payload === 'object' ? JSON.stringify(payload) : payload,
         JSON.stringify(headers), partition, sequence, expiresAt);
  db.close();

  // 인메모리 버퍼
  const event = { eventId, topic, payload, headers, sequence, tenantId, publishedAt: new Date().toISOString() };
  eventBuffer.unshift(event);
  if (eventBuffer.length > MAX_EVENTS) eventBuffer.pop();
  stats.published++;

  // 구독자에게 배달
  const subs = subscriptions.get(topic) || [];
  for (const sub of subs) {
    if (!_matchFilter(payload, sub.filter)) { stats.filtered++; continue; }
    try {
      if (typeof sub.handler === 'function') {
        await sub.handler(event);
        stats.delivered++;
      }
    } catch (err) {
      stats.failed++;
      logger.warn('[Streaming] 배달 실패', { subscriptionId: sub.subscriptionId, error: err.message });
      _toDlq(eventId, topic, sub.subscriptionId, err.message);
    }
  }

  // SSE 브로드캐스트
  setImmediate(() => {
    try {
      const sseSvc = require('../sse/sseService');
      sseSvc.broadcast(`stream.${topic}`, event, tenantId);
    } catch {}
  });

  return { eventId, topic, sequence };
}

// ── 구독 ─────────────────────────────────────────────────────────
/**
 * 인메모리 구독 (내부 핸들러)
 */
function subscribe(topic, name, handler, { filter, tenantId = 'default' } = {}) {
  const subscriptionId = `sub_${crypto.randomBytes(4).toString('hex')}`;
  if (!subscriptions.has(topic)) subscriptions.set(topic, []);
  subscriptions.get(topic).push({ subscriptionId, name, handler, filter: filter || null });

  // DB에 기록
  const db = getDb();
  db.prepare(`
    INSERT OR IGNORE INTO stream_subscriptions(tenant_id,subscription_id,topic,name,delivery_type,endpoint)
    VALUES(?,?,?,?,'internal',?)
  `).run(tenantId, subscriptionId, topic, name, name);
  db.close();

  return subscriptionId;
}

/**
 * 웹훅 구독 등록 (DB만, 실제 배달은 processWebhookSubs에서)
 */
function subscribeWebhook({ tenantId = 'default', topic, name, endpointUrl, filterExpr }) {
  const subscriptionId = `wsub_${crypto.randomBytes(4).toString('hex')}`;
  const db = getDb();
  db.prepare(`
    INSERT INTO stream_subscriptions(tenant_id,subscription_id,topic,name,filter_expr,delivery_type,endpoint)
    VALUES(?,?,?,?,?,'webhook',?)
  `).run(tenantId, subscriptionId, topic, name, filterExpr ? JSON.stringify(filterExpr) : null, endpointUrl);
  db.close();
  return subscriptionId;
}

function listSubscriptions(tenantId = 'default') {
  const db   = getDb();
  const rows = db.prepare('SELECT * FROM stream_subscriptions WHERE tenant_id=? ORDER BY created_at').all(tenantId);
  db.close();
  return rows;
}

// ── 이벤트 조회 ───────────────────────────────────────────────────
function getEvents(topic, { tenantId = 'default', fromSeq = 0, limit = 100 } = {}) {
  const db   = getDb();
  const rows = db.prepare(`
    SELECT * FROM stream_events WHERE topic=? AND tenant_id=? AND sequence > ?
    ORDER BY sequence ASC LIMIT ?
  `).all(topic, tenantId, fromSeq, limit);
  db.close();
  return rows.map(r => ({ ...r, payload: tryParse(r.payload, r.payload), headers: tryParse(r.headers, {}) }));
}

/**
 * 이벤트 재생 — 지정 시점부터 구독자에게 재전송
 */
async function replay(topic, { tenantId = 'default', fromSeq = 0, toSeq, limit = 1000 }) {
  const db  = getDb();
  const cond = toSeq ? 'AND sequence <= ?' : '';
  const params = toSeq ? [topic, tenantId, fromSeq, toSeq, limit] : [topic, tenantId, fromSeq, limit];
  const rows = db.prepare(`
    SELECT * FROM stream_events WHERE topic=? AND tenant_id=? AND sequence > ? ${cond}
    ORDER BY sequence ASC LIMIT ?
  `).all(...params);
  db.close();

  let replayed = 0;
  for (const row of rows) {
    await publish(topic, tryParse(row.payload, row.payload), { tenantId, headers: tryParse(row.headers, {}) });
    replayed++;
  }
  return { replayed, topic, fromSeq };
}

// ── DLQ ──────────────────────────────────────────────────────────
function getDlq({ tenantId = 'default', page = 1, limit = 30 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;
  const total = db.prepare('SELECT COUNT(*) AS cnt FROM stream_dlq').get().cnt;
  const rows  = db.prepare('SELECT * FROM stream_dlq ORDER BY created_at DESC LIMIT ? OFFSET ?').all(lim, off);
  db.close();
  return { data: rows, pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

// ── 만료 이벤트 정리 ──────────────────────────────────────────────
function purgeExpired() {
  const db  = getDb();
  const res = db.prepare("DELETE FROM stream_events WHERE expires_at < datetime('now')").run();
  db.close();
  return res.changes;
}

// ── 통계 ─────────────────────────────────────────────────────────
function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(*) AS total_events, COUNT(DISTINCT topic) AS topics
    FROM stream_events WHERE tenant_id=?
  `).get(tenantId);
  db.close();
  return { ...row, ...stats, bufferSize: eventBuffer.length, subscriptions: subscriptions.size };
}

// ── 이벤트 버스 연동 ──────────────────────────────────────────────
function bridgeEventBus() {
  try {
    const eb     = require('../eventbus/eventBus');
    const topics = ['send.success','send.failed','email.open','email.click',
      'subscription.bounce','campaign.done','collab.alert'];
    topics.forEach(t => {
      eb.register(t, `stream-bridge:${t}`, async (payload) => {
        await publish(t, payload, { tenantId: payload?.tenantId || 'default' }).catch(() => {});
      });
    });
    logger.info('[Streaming] 이벤트 버스 브리지 완료');
  } catch {}
}

// ── 유틸 ─────────────────────────────────────────────────────────
function _matchFilter(payload, filter) {
  if (!filter) return true;
  if (typeof payload !== 'object') return true;
  return Object.entries(filter).every(([k, v]) => {
    const pv = k.split('.').reduce((o, p) => o?.[p], payload);
    return pv === v || String(pv) === String(v);
  });
}

function _toDlq(eventId, topic, subId, error) {
  try {
    const db = getDb();
    db.prepare('INSERT INTO stream_dlq(event_id,topic,sub_id,error) VALUES(?,?,?,?)').run(eventId, topic, subId, error);
    db.close();
  } catch {}
}

function _seedDefaultTopics(db) {
  const defaults = [
    { name: 'send.success',   description: '발송 성공 이벤트',  retentionH: 48 },
    { name: 'send.failed',    description: '발송 실패 이벤트',  retentionH: 72 },
    { name: 'email.open',     description: '이메일 오픈 이벤트', retentionH: 24 },
    { name: 'email.click',    description: '이메일 클릭 이벤트', retentionH: 24 },
    { name: 'user.lifecycle', description: '사용자 생명주기 이벤트', retentionH: 168 },
    { name: 'campaign.event', description: '캠페인 이벤트',    retentionH: 48 },
    { name: 'system.alert',   description: '시스템 알림',      retentionH: 168 },
  ];
  const ins = db.prepare(`INSERT OR IGNORE INTO stream_topics(tenant_id,name,description,retention_h) VALUES('default',?,?,?)`);
  defaults.forEach(t => ins.run(t.name, t.description, t.retentionH));
}

function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initStreamingTables, bridgeEventBus,
  createTopic, listTopics,
  publish, subscribe, subscribeWebhook, listSubscriptions,
  getEvents, replay, getDlq, purgeExpired, getStats,
};
