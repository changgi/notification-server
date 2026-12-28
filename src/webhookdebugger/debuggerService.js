// src/webhookdebugger/debuggerService.js  (v26)
// 웹훅 디버거 — 수신 웹훅 캡처, 재전송, 응답 검사, 라이브 인스펙터
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const logger   = require('../utils/logger');
const { safeFetch } = require('../utils/safeFetch');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// 인메모리 라이브 캡처 버퍼 (최근 200건)
const liveBuffer = [];
const MAX_BUFFER = 200;

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initDebuggerTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS webhook_captures (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      capture_id   TEXT    UNIQUE,          -- wh_xxxx
      endpoint     TEXT    NOT NULL,        -- 수신 경로
      method       TEXT    DEFAULT 'POST',
      headers      TEXT,                    -- JSON
      query        TEXT,                    -- JSON
      body         TEXT,                    -- 원문 바디
      content_type TEXT,
      ip           TEXT,
      status_code  INTEGER,                 -- 응답 코드
      response_ms  INTEGER,                 -- 처리 시간
      replayed     INTEGER DEFAULT 0,       -- 재전송 횟수
      notes        TEXT,                    -- 사용자 메모
      tags         TEXT,                    -- JSON
      is_starred   INTEGER DEFAULT 0,
      received_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS webhook_replays (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      capture_id   TEXT    NOT NULL,
      target_url   TEXT    NOT NULL,
      method       TEXT    DEFAULT 'POST',
      headers      TEXT,
      body         TEXT,
      status_code  INTEGER,
      response_body TEXT,
      response_ms  INTEGER,
      error        TEXT,
      replayed_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_wc_tenant   ON webhook_captures(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_wc_endpoint ON webhook_captures(endpoint);
    CREATE INDEX IF NOT EXISTS idx_wr_capture  ON webhook_replays(capture_id);
  `);
  db.close();
  logger.info('[WebhookDebugger] 테이블 초기화 완료');
}

// ── 웹훅 캡처 ────────────────────────────────────────────────────
function capture({ tenantId = 'default', endpoint, method = 'POST', headers = {}, query = {},
  body, contentType, ip, statusCode, responseMs }) {
  const crypto   = require('crypto');
  const captureId = 'wh_' + crypto.randomBytes(6).toString('hex');

  // 민감 헤더 제거
  const safeHeaders = { ...headers };
  ['authorization','cookie','x-api-key'].forEach(h => delete safeHeaders[h]);

  const db = getDb();
  const id = db.prepare(`
    INSERT INTO webhook_captures
      (tenant_id,capture_id,endpoint,method,headers,query,body,content_type,ip,status_code,response_ms)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)
  `).run(tenantId, captureId, endpoint, method,
         JSON.stringify(safeHeaders), JSON.stringify(query),
         typeof body === 'object' ? JSON.stringify(body) : (body || ''),
         contentType || null, ip || null, statusCode || null, responseMs || null).lastInsertRowid;
  const cap = db.prepare('SELECT * FROM webhook_captures WHERE id=?').get(id);
  db.close();

  // 라이브 버퍼에 추가
  const parsed = _parseCap(cap);
  liveBuffer.unshift(parsed);
  if (liveBuffer.length > MAX_BUFFER) liveBuffer.pop();

  // SSE 브로드캐스트
  setImmediate(() => {
    try {
      const sseSvc = require('../sse/sseService');
      sseSvc.broadcast('webhook.captured', { ...parsed, tenantId }, tenantId);
    } catch {}
  });

  return parsed;
}

// ── 목록 조회 ─────────────────────────────────────────────────────
function listCaptures({ tenantId = 'default', endpoint, method, isStarred,
  search, page = 1, limit = 50 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(200, parseInt(limit));
  const off = (pg - 1) * lim;

  const conds  = ['tenant_id=?'];
  const params = [tenantId];
  if (endpoint)  { conds.push('endpoint LIKE ?'); params.push(`%${endpoint}%`); }
  if (method)    { conds.push('method=?');         params.push(method.toUpperCase()); }
  if (isStarred) { conds.push('is_starred=1'); }
  if (search)    { conds.push('(body LIKE ? OR endpoint LIKE ?)'); params.push(`%${search}%`, `%${search}%`); }

  const where = 'WHERE ' + conds.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS cnt FROM webhook_captures ${where}`).get(...params).cnt;
  const rows  = db.prepare(`SELECT * FROM webhook_captures ${where} ORDER BY received_at DESC LIMIT ? OFFSET ?`)
    .all(...params, lim, off);
  db.close();
  return { data: rows.map(_parseCap), pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

function getCapture(captureId) {
  const db  = getDb();
  const cap = db.prepare('SELECT * FROM webhook_captures WHERE capture_id=?').get(captureId);
  if (!cap) { db.close(); return null; }
  const replays = db.prepare('SELECT * FROM webhook_replays WHERE capture_id=? ORDER BY replayed_at DESC').all(captureId);
  db.close();
  return { ..._parseCap(cap), replays };
}

/** 라이브 버퍼 — 메모리에서 즉시 반환 */
function getLiveBuffer(tenantId = 'default', limit = 50) {
  return liveBuffer.filter(c => !tenantId || c.tenant_id === tenantId).slice(0, limit);
}

// ── 재전송 ───────────────────────────────────────────────────────
async function replay(captureId, { targetUrl, method, headers = {}, transformBody } = {}) {
  const cap = getCapture(captureId);
  if (!cap) throw new Error('캡처 없음');

  const url    = targetUrl || cap.endpoint;
  const meth   = method || cap.method;
  const body   = transformBody ? transformBody(cap.body) : (cap.body || '');
  const hdrs   = { 'Content-Type': cap.content_type || 'application/json', ...headers };

  const start = Date.now();
  let statusCode, responseBody, error;

  try {
    const res = await safeFetch(url, {
      method : meth,
      headers: hdrs,
      body   : meth !== 'GET' ? body : undefined,
    });
    statusCode   = res.status;
    responseBody = await res.text().catch(() => '');
  } catch (err) {
    error = err.message;
    statusCode = 0;
  }

  const ms = Date.now() - start;
  const db = getDb();
  db.prepare(`
    INSERT INTO webhook_replays(capture_id,target_url,method,headers,body,status_code,response_body,response_ms,error)
    VALUES(?,?,?,?,?,?,?,?,?)
  `).run(captureId, url, meth, JSON.stringify(hdrs), body, statusCode, responseBody || null, ms, error || null);
  db.prepare('UPDATE webhook_captures SET replayed=replayed+1 WHERE capture_id=?').run(captureId);
  db.close();

  return { captureId, targetUrl: url, statusCode, responseMs: ms, error };
}

// ── 유틸 ─────────────────────────────────────────────────────────
function starCapture(captureId, isStarred = true) {
  const db = getDb();
  db.prepare('UPDATE webhook_captures SET is_starred=? WHERE capture_id=?').run(isStarred ? 1 : 0, captureId);
  db.close();
}

function addNote(captureId, note) {
  const db = getDb();
  db.prepare('UPDATE webhook_captures SET notes=? WHERE capture_id=?').run(note, captureId);
  db.close();
}

function deleteCapture(captureId) {
  const db = getDb();
  db.prepare('DELETE FROM webhook_captures WHERE capture_id=?').run(captureId);
  db.close();
}

function clearCaptures(tenantId = 'default') {
  const db  = getDb();
  const res = db.prepare('DELETE FROM webhook_captures WHERE tenant_id=?').run(tenantId);
  // 라이브 버퍼도 정리
  const idx = liveBuffer.findIndex(c => c.tenant_id === tenantId);
  if (idx >= 0) liveBuffer.splice(idx, liveBuffer.filter(c => c.tenant_id === tenantId).length);
  db.close();
  return res.changes;
}

function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(*) AS total, SUM(is_starred) AS starred,
      SUM(replayed > 0) AS replayed,
      COUNT(DISTINCT endpoint) AS endpoints,
      AVG(response_ms) AS avg_response_ms
    FROM webhook_captures WHERE tenant_id=?
  `).get(tenantId);
  db.close();
  return { ...row, avg_response_ms: row.avg_response_ms ? +row.avg_response_ms.toFixed(0) : null };
}

function _parseCap(c) {
  if (!c) return null;
  return { ...c, headers: tryParse(c.headers, {}), query: tryParse(c.query, {}),
    tags: tryParse(c.tags, []), is_starred: !!c.is_starred };
}
function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initDebuggerTables,
  capture, listCaptures, getCapture, getLiveBuffer,
  replay, starCapture, addNote, deleteCapture, clearCaptures, getStats,
};
