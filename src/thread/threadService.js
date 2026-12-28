// src/thread/threadService.js  (v23)
// 메시지 스레드 — 대화형 메시지 묶음, 읽음 일괄 처리, 스레드 요약
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initThreadTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS threads (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      recipient    TEXT    NOT NULL,
      channel      TEXT    NOT NULL DEFAULT 'EMAIL',
      subject      TEXT,
      participants TEXT,              -- JSON [주소 배열]
      message_count INTEGER DEFAULT 0,
      unread_count  INTEGER DEFAULT 0,
      is_starred    INTEGER DEFAULT 0,
      is_archived   INTEGER DEFAULT 0,
      labels        TEXT,             -- JSON
      last_message_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      snippet       TEXT,             -- 마지막 메시지 미리보기
      created_at    DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_th_tenant  ON threads(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_th_recip   ON threads(recipient);
    CREATE INDEX IF NOT EXISTS idx_th_last    ON threads(last_message_at DESC);
    CREATE INDEX IF NOT EXISTS idx_th_unread  ON threads(unread_count, recipient);
  `);
  db.close();
  logger.info('[Thread] 테이블 초기화 완료');
}

// ── 스레드 생성 ───────────────────────────────────────────────────
function createThread({ tenantId = 'default', recipient, channel = 'EMAIL', subject, participants = [] }) {
  const db = getDb();
  const id = db.prepare(`
    INSERT INTO threads(tenant_id,recipient,channel,subject,participants,unread_count)
    VALUES(?,?,?,?,?,0)
  `).run(tenantId, recipient, channel.toUpperCase(), subject || null,
         JSON.stringify([recipient, ...participants])).lastInsertRowid;
  const thread = db.prepare('SELECT * FROM threads WHERE id=?').get(id);
  db.close();
  return _parseThread(thread);
}

// 메시지를 스레드에 추가하고 스레드 통계 업데이트
function addToThread(threadId, { body, isInbound = false }) {
  const db = getDb();
  const now = new Date().toISOString();
  const snippet = (body || '').slice(0, 120);
  db.prepare(`
    UPDATE threads SET
      message_count   = message_count + 1,
      unread_count    = unread_count + ?,
      last_message_at = ?,
      snippet         = ?
    WHERE id=?
  `).run(isInbound ? 1 : 0, now, snippet, threadId);
  db.close();
}

// ── 스레드 목록 ───────────────────────────────────────────────────
function listThreads({
  tenantId = 'default', recipient, channel, isArchived = false,
  hasUnread, isStarred, search, page = 1, limit = 30,
} = {}) {
  if (!recipient) throw new Error('recipient 필수');
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;

  const conds  = ['tenant_id=?', 'recipient=?', 'is_archived=?'];
  const params = [tenantId, recipient, isArchived ? 1 : 0];

  if (channel)   { conds.push('channel=?'); params.push(channel.toUpperCase()); }
  if (hasUnread) { conds.push('unread_count > 0'); }
  if (isStarred) { conds.push('is_starred=1'); }
  if (search)    { conds.push('(subject LIKE ? OR snippet LIKE ?)'); params.push(`%${search}%`, `%${search}%`); }

  const where = 'WHERE ' + conds.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS cnt FROM threads ${where}`).get(...params).cnt;
  const rows  = db.prepare(`SELECT * FROM threads ${where} ORDER BY last_message_at DESC LIMIT ? OFFSET ?`)
    .all(...params, lim, off);
  db.close();
  return { data: rows.map(_parseThread), pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

function getThread(id) {
  const db = getDb();
  const t  = db.prepare('SELECT * FROM threads WHERE id=?').get(id);
  if (!t) { db.close(); return null; }
  // 스레드에 속한 메시지들
  const messages = db.prepare('SELECT * FROM inbox_messages WHERE thread_id=? ORDER BY received_at ASC').all(id);
  db.close();
  return { ..._parseThread(t), messages: messages.map(m => ({ id: m.id, direction: m.direction,
    sender: m.sender, body: m.body, isRead: !!m.is_read, receivedAt: m.received_at })) };
}

function markThreadRead(tenantId, threadId) {
  const db  = getDb();
  const now = new Date().toISOString();
  db.prepare(`UPDATE inbox_messages SET is_read=1, read_at=? WHERE thread_id=? AND tenant_id=?`).run(now, threadId, tenantId);
  db.prepare(`UPDATE threads SET unread_count=0 WHERE id=? AND tenant_id=?`).run(threadId, tenantId);
  const t = db.prepare('SELECT * FROM threads WHERE id=?').get(threadId);
  db.close();
  return _parseThread(t);
}

function toggleThreadStar(tenantId, threadId) {
  const db = getDb();
  const t  = db.prepare('SELECT is_starred FROM threads WHERE id=? AND tenant_id=?').get(threadId, tenantId);
  if (!t) { db.close(); return null; }
  const newVal = t.is_starred ? 0 : 1;
  db.prepare('UPDATE threads SET is_starred=? WHERE id=?').run(newVal, threadId);
  db.close();
  return { isStarred: !!newVal };
}

function archiveThread(tenantId, threadId) {
  const db = getDb();
  db.prepare('UPDATE threads SET is_archived=1 WHERE id=? AND tenant_id=?').run(threadId, tenantId);
  db.close();
}

// ── 스레드 요약 (AI) ──────────────────────────────────────────────
async function summarizeThread(threadId) {
  const thread = getThread(threadId);
  if (!thread || !thread.messages?.length) return null;

  const msgs = thread.messages.map((m, i) =>
    `[${i+1}] ${m.direction === 'inbound' ? '수신' : '발송'}: ${m.body.slice(0, 200)}`
  ).join('\n');

  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      signal: AbortSignal.timeout(30000),   // 응답이 없으면 30초 뒤에 끊는다
      method : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body   : JSON.stringify({
        model     : 'claude-sonnet-4-20250514',
        max_tokens: 300,
        messages  : [{
          role: 'user',
          content: `다음 메시지 스레드를 3문장 이내로 요약하고 JSON으로만 응답하세요:
${msgs}

{"summary": "요약", "keyPoints": ["핵심1", "핵심2"], "actionRequired": true|false, "sentiment": "positive|negative|neutral"}`,
        }],
      }),
    });
    if (!res.ok) throw new Error('API 오류');
    const data   = await res.json();
    const txt    = data.content?.[0]?.text || '';
    const parsed = JSON.parse(txt.replace(/```json|```/g, '').trim());
    return { threadId, ...parsed, messageCount: thread.messages.length };
  } catch {
    const allText = thread.messages.map(m => m.body).join(' ');
    return {
      threadId,
      summary     : allText.slice(0, 200) + (allText.length > 200 ? '...' : ''),
      keyPoints   : [],
      actionRequired: false,
      sentiment   : 'neutral',
      messageCount: thread.messages.length,
    };
  }
}

// ── 통계 ─────────────────────────────────────────────────────────
function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(*) AS total_threads,
      SUM(unread_count > 0) AS threads_with_unread,
      SUM(unread_count)     AS total_unread,
      SUM(message_count)    AS total_messages,
      COUNT(DISTINCT recipient) AS recipients
    FROM threads WHERE tenant_id=? AND is_archived=0
  `).get(tenantId);
  db.close();
  return row;
}

function _parseThread(t) {
  if (!t) return null;
  return { ...t, participants: tryParse(t.participants, []), labels: tryParse(t.labels, []), hasUnread: (t.unread_count || 0) > 0 };
}
function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initThreadTables,
  createThread, addToThread,
  listThreads, getThread,
  markThreadRead, toggleThreadStar, archiveThread,
  summarizeThread, getStats,
};
