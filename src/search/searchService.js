// src/search/searchService.js  (v17)
// 발송 이력 전문 검색 — SQLite FTS5 기반, 템플릿·수신자·내용 통합 검색
'use strict';

const Database = require('better-sqlite3');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = path.join(__dirname, '../../data/notifications.db');
const getDb   = () => new Database(DB_PATH);

// ── FTS 테이블 초기화 ──────────────────────────────────────────────
function initSearchTables() {
  const db = getDb();

  // FTS5 가상 테이블 — send_logs 내용 인덱스
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS search_messages
    USING fts5(
      rowid UNINDEXED,
      tenant_id UNINDEXED,
      channel,
      recipient,
      subject,
      content,
      template_name,
      status UNINDEXED,
      created_at UNINDEXED,
      tokenize = "unicode61 remove_diacritics 2"
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS search_templates
    USING fts5(
      rowid UNINDEXED,
      tenant_id UNINDEXED,
      channel,
      name,
      subject,
      body,
      tokenize = "unicode61 remove_diacritics 2"
    );
  `);

  db.close();
  logger.info('[Search] FTS5 테이블 초기화 완료');
}

// ── 인덱스 빌드 ───────────────────────────────────────────────────
/**
 * send_logs → search_messages FTS 인덱스 전체 재구축
 */
function rebuildMessageIndex(tenantId = 'default') {
  const db = getDb();
  db.prepare("DELETE FROM search_messages WHERE tenant_id=?").run(tenantId);

  const rows = db.prepare(`
    SELECT id, tenant_id, channel, recipient, subject,
      COALESCE(content, body, '') AS content,
      '' AS template_name, status, created_at
    FROM send_logs WHERE tenant_id=?
    ORDER BY created_at DESC LIMIT 50000
  `).all(tenantId);

  const ins = db.prepare(`
    INSERT INTO search_messages(rowid,tenant_id,channel,recipient,subject,content,template_name,status,created_at)
    VALUES(?,?,?,?,?,?,?,?,?)
  `);
  const tx = db.transaction(() => {
    rows.forEach(r => ins.run(r.id, r.tenant_id, r.channel, r.recipient || '', r.subject || '', r.content || '', r.template_name || '', r.status || '', r.created_at || ''));
  });
  tx();

  const count = rows.length;
  db.close();
  logger.info('[Search] 메시지 인덱스 재구축', { tenantId, count });
  return count;
}

function rebuildTemplateIndex(tenantId = 'default') {
  const db = getDb();
  db.prepare("DELETE FROM search_templates WHERE tenant_id=?").run(tenantId);

  const rows = db.prepare(
    "SELECT id, tenant_id, channel, name, COALESCE(subject,'') AS subject, COALESCE(body,'') AS body FROM templates WHERE tenant_id=?"
  ).all(tenantId);

  const ins = db.prepare(`
    INSERT INTO search_templates(rowid,tenant_id,channel,name,subject,body) VALUES(?,?,?,?,?,?)
  `);
  const tx = db.transaction(() => {
    rows.forEach(r => ins.run(r.id, r.tenant_id, r.channel, r.name, r.subject, r.body));
  });
  tx();

  db.close();
  return rows.length;
}

// ── 단일 문서 색인 (발송 시 호출) ─────────────────────────────────
function indexMessage({ id, tenantId = 'default', channel, recipient, subject, content, templateName, status, createdAt }) {
  try {
    const db = getDb();
    // 기존 항목 교체
    db.prepare("DELETE FROM search_messages WHERE rowid=?").run(id);
    db.prepare(`
      INSERT INTO search_messages(rowid,tenant_id,channel,recipient,subject,content,template_name,status,created_at)
      VALUES(?,?,?,?,?,?,?,?,?)
    `).run(id, tenantId, channel || '', recipient || '', subject || '', content || '', templateName || '', status || '', createdAt || new Date().toISOString());
    db.close();
  } catch (err) {
    logger.error('[Search] indexMessage 오류', { error: err.message });
  }
}

// ── 전문 검색 ─────────────────────────────────────────────────────
/**
 * @param {string} query      검색어 (FTS5 구문 지원: "정확한 문구", OR, AND, NOT, *)
 * @param {object} opts
 * @param {string} [opts.tenantId]
 * @param {string} [opts.channel]   EMAIL|SMS|KAKAO
 * @param {string} [opts.status]    success|failed|...
 * @param {string} [opts.from]      YYYY-MM-DD
 * @param {string} [opts.to]        YYYY-MM-DD
 * @param {string} [opts.scope]     messages|templates|all
 * @param {number} [opts.limit]
 * @param {number} [opts.page]
 */
function search(query, {
  tenantId = 'default', channel, status,
  from, to, scope = 'messages', page = 1, limit = 30,
} = {}) {
  if (!query || !query.trim()) throw new Error('query 필수');
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(200, parseInt(limit));
  const off = (pg - 1) * lim;

  const results = { messages: [], templates: [], total: 0 };

  // 메시지 검색
  if (scope === 'messages' || scope === 'all') {
    const conds  = ['tenant_id=?'];
    const params = [tenantId];
    if (channel) { conds.push('channel=?'); params.push(channel.toUpperCase()); }
    if (status)  { conds.push('status=?');  params.push(status); }
    if (from)    { conds.push("created_at >= ?"); params.push(from); }
    if (to)      { conds.push("created_at <= ?"); params.push(to + 'T23:59:59'); }

    const extra  = conds.length > 1 ? 'AND ' + conds.slice(1).join(' AND ') : '';
    try {
      const total = db.prepare(`
        SELECT COUNT(*) AS cnt FROM search_messages
        WHERE search_messages MATCH ? AND tenant_id=? ${extra.replace('AND ', '').replace('tenant_id=?','')}
      `).get(query, ...params)?.cnt || 0;

      const rows = db.prepare(`
        SELECT rowid AS log_id, channel, recipient, subject,
          snippet(search_messages, 4, '<mark>', '</mark>', '...', 32) AS content_snippet,
          status, created_at,
          rank
        FROM search_messages
        WHERE search_messages MATCH ? AND tenant_id=? ${extra.replace('AND ','')}
        ORDER BY rank LIMIT ? OFFSET ?
      `).all(query, ...params, lim, off);

      results.messages = rows;
      results.total   += total;
    } catch (err) {
      // FTS 구문 오류
      results.error = err.message;
    }
  }

  // 템플릿 검색
  if (scope === 'templates' || scope === 'all') {
    try {
      const trows = db.prepare(`
        SELECT rowid AS template_id, channel, name,
          snippet(search_templates, 3, '<mark>', '</mark>', '...', 24) AS subject_snippet,
          snippet(search_templates, 4, '<mark>', '</mark>', '...', 48) AS body_snippet,
          rank
        FROM search_templates
        WHERE search_templates MATCH ? AND tenant_id=?
        ORDER BY rank LIMIT ? OFFSET ?
      `).all(query, tenantId, lim, off);
      results.templates = trows;
      results.total    += trows.length;
    } catch {}
  }

  db.close();
  return { ...results, query, pagination: { page: pg, limit: lim } };
}

/**
 * 자동완성 힌트 — 수신자·제목 앞글자 매칭
 */
function autocomplete(prefix, tenantId = 'default', field = 'recipient', limit = 10) {
  if (!prefix || prefix.length < 2) return [];
  const db   = getDb();
  const col  = ['recipient', 'subject', 'channel'].includes(field) ? field : 'recipient';
  const rows = db.prepare(`
    SELECT DISTINCT ${col} AS value FROM search_messages
    WHERE tenant_id=? AND ${col} LIKE ?
    ORDER BY ${col} LIMIT ?
  `).all(tenantId, prefix + '%', limit);
  db.close();
  return rows.map(r => r.value).filter(Boolean);
}

/**
 * 검색 통계 — 자주 검색된 키워드 (audit_logs 기반)
 */
function getSearchStats(tenantId = 'default') {
  const db  = getDb();
  // FTS 테이블 row 수
  const msgCount = db.prepare("SELECT COUNT(*) AS cnt FROM search_messages WHERE tenant_id=?").get(tenantId)?.cnt || 0;
  const tplCount = db.prepare("SELECT COUNT(*) AS cnt FROM search_templates WHERE tenant_id=?").get(tenantId)?.cnt || 0;
  db.close();
  return { indexedMessages: msgCount, indexedTemplates: tplCount };
}

module.exports = {
  initSearchTables,
  rebuildMessageIndex, rebuildTemplateIndex, indexMessage,
  search, autocomplete, getSearchStats,
};
