// src/personalization/personalizationService.js  (v14)
// 메시지 개인화 엔진 — 변수 치환, 조건 블록, 다국어 병합, 미리보기
'use strict';

const Database = require('better-sqlite3');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = path.join(__dirname, '../../data/notifications.db');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initPersonalizationTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS personalization_profiles (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id   TEXT    NOT NULL DEFAULT 'default',
      identifier  TEXT    NOT NULL,        -- 이메일 or 전화번호 (고유키)
      locale      TEXT    DEFAULT 'ko',
      timezone    TEXT    DEFAULT 'Asia/Seoul',
      variables   TEXT,                    -- JSON {name, company, grade, ...}
      tags        TEXT,                    -- JSON 배열
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(tenant_id, identifier)
    );

    CREATE INDEX IF NOT EXISTS idx_pp_tenant ON personalization_profiles(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_pp_ident  ON personalization_profiles(identifier);
  `);
  db.close();
  logger.info('[Personalization] 테이블 초기화 완료');
}

// ── 프로필 CRUD ────────────────────────────────────────────────────
function upsertProfile({ tenantId = 'default', identifier, locale = 'ko', timezone = 'Asia/Seoul', variables = {}, tags = [] }) {
  if (!identifier) throw new Error('identifier 필수');
  const db  = getDb();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO personalization_profiles(tenant_id,identifier,locale,timezone,variables,tags,updated_at)
    VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(tenant_id,identifier) DO UPDATE SET
      locale    = excluded.locale,
      timezone  = excluded.timezone,
      variables = excluded.variables,
      tags      = excluded.tags,
      updated_at= excluded.updated_at
  `).run(tenantId, identifier, locale, timezone,
         JSON.stringify(variables), JSON.stringify(tags), now);
  const p = db.prepare('SELECT * FROM personalization_profiles WHERE tenant_id=? AND identifier=?').get(tenantId, identifier);
  db.close();
  return { ...p, variables: tryParse(p.variables, {}), tags: tryParse(p.tags, []) };
}

function getProfile(tenantId, identifier) {
  const db = getDb();
  const p  = db.prepare('SELECT * FROM personalization_profiles WHERE tenant_id=? AND identifier=?').get(tenantId, identifier);
  db.close();
  return p ? { ...p, variables: tryParse(p.variables, {}), tags: tryParse(p.tags, []) } : null;
}

function listProfiles({ tenantId = 'default', search, page = 1, limit = 30 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(200, parseInt(limit));
  const off = (pg - 1) * lim;
  const where  = search ? 'WHERE tenant_id=? AND identifier LIKE ?' : 'WHERE tenant_id=?';
  const params = search ? [tenantId, `%${search}%`] : [tenantId];
  const total  = db.prepare(`SELECT COUNT(*) AS cnt FROM personalization_profiles ${where}`).get(...params).cnt;
  const rows   = db.prepare(`SELECT * FROM personalization_profiles ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`)
    .all(...params, lim, off);
  db.close();
  return {
    data: rows.map(r => ({ ...r, variables: tryParse(r.variables, {}), tags: tryParse(r.tags, []) })),
    pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) },
  };
}

function deleteProfile(tenantId, identifier) {
  const db = getDb();
  db.prepare('DELETE FROM personalization_profiles WHERE tenant_id=? AND identifier=?').run(tenantId, identifier);
  db.close();
}

// CSV 일괄 임포트
function importProfilesCsv(csvText, { tenantId = 'default' } = {}) {
  const lines   = csvText.replace(/\r/g, '').split('\n').filter(Boolean);
  if (!lines.length) throw new Error('CSV 데이터 없음');
  const headers = lines[0].split(',').map(h => h.trim().toLowerCase());
  const identIdx = headers.indexOf('identifier') >= 0 ? headers.indexOf('identifier')
    : headers.indexOf('email') >= 0 ? headers.indexOf('email')
    : headers.indexOf('phone') >= 0 ? headers.indexOf('phone') : 0;

  let imported = 0, skipped = 0;
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',').map(c => c.trim().replace(/"/g,''));
    const identifier = cols[identIdx]; if (!identifier) { skipped++; continue; }
    const vars = {};
    headers.forEach((h, idx) => { if (idx !== identIdx && cols[idx]) vars[h] = cols[idx]; });
    try { upsertProfile({ tenantId, identifier, variables: vars }); imported++; }
    catch { skipped++; }
  }
  return { imported, skipped };
}

// ── 개인화 엔진 ────────────────────────────────────────────────────

/**
 * 메시지 개인화 처리
 * @param {string} template  원본 템플릿 문자열
 * @param {object} vars      치환 변수 { name, company, ... }
 * @param {object} [opts]
 * @param {string} [opts.locale]    ko|en|ja
 * @param {string} [opts.timezone]  Asia/Seoul
 * @returns {string} 완성된 메시지
 */
function render(template, vars = {}, opts = {}) {
  if (!template) return '';

  let out = template;

  // 1) 조건 블록: {{#if varName}}...{{else}}...{{/if}}
  out = out.replace(/\{\{#if\s+(\w+)\}\}([\s\S]*?)(?:\{\{else\}\}([\s\S]*?))?\{\{\/if\}\}/g,
    (_, key, truePart, falsePart = '') => {
      const val = vars[key];
      return (val !== undefined && val !== null && val !== '' && val !== false)
        ? truePart : falsePart;
    });

  // 2) 반복 블록: {{#each listVar}}...{{/each}} ({{.}} = 현재 항목)
  out = out.replace(/\{\{#each\s+(\w+)\}\}([\s\S]*?)\{\{\/each\}\}/g, (_, key, body) => {
    const arr = vars[key];
    if (!Array.isArray(arr)) return '';
    return arr.map((item, idx) => body
      .replace(/\{\{\.\}\}/g, item)
      .replace(/\{\{@index\}\}/g, String(idx))
    ).join('');
  });

  // 3) 날짜 포맷: {{date format="YYYY년 MM월 DD일"}}
  out = out.replace(/\{\{date(?:\s+format="([^"]+)")?\}\}/g, (_, fmt) => {
    const d = new Date();
    if (!fmt) return d.toLocaleDateString(opts.locale === 'ko' ? 'ko-KR' : 'en-US');
    return fmt
      .replace('YYYY', d.getFullYear())
      .replace('MM',   String(d.getMonth() + 1).padStart(2, '0'))
      .replace('DD',   String(d.getDate()).padStart(2, '0'));
  });

  // 4) 단순 변수: {{varName}} 또는 {{varName|default값}}
  out = out.replace(/\{\{(\w+)(?:\|([^}]*))?\}\}/g, (match, key, def) => {
    const val = vars[key];
    if (val !== undefined && val !== null) return String(val);
    if (def !== undefined) return def;
    return match; // 미치환 유지
  });

  return out;
}

/**
 * 수신자 목록에 프로필 변수를 병합하여 개인화된 메시지 배열 반환
 * @param {string}   template  메시지 템플릿
 * @param {Array}    recipients [{ recipient, variables? }, ...]
 * @param {string}   tenantId
 * @returns {Array}  [{ recipient, message, locale, timezone }, ...]
 */
function renderBatch(template, recipients, tenantId = 'default') {
  const db = getDb();
  return recipients.map(r => {
    const addr    = r.recipient || r.address || r;
    const dbProf  = db.prepare(
      'SELECT * FROM personalization_profiles WHERE tenant_id=? AND identifier=?'
    ).get(tenantId, addr);
    const profVars = dbProf ? tryParse(dbProf.variables, {}) : {};
    const msgVars  = { ...profVars, ...(r.variables || {}) };
    const locale   = r.locale   || dbProf?.locale   || 'ko';
    const timezone = r.timezone || dbProf?.timezone  || 'Asia/Seoul';
    return {
      recipient: addr,
      message  : render(template, msgVars, { locale, timezone }),
      locale, timezone,
      vars     : msgVars,
    };
  });
}

/**
 * 단일 수신자 미리보기 (실제 발송 없음)
 */
function preview(template, identifier, tenantId = 'default', extraVars = {}) {
  const profile = getProfile(tenantId, identifier);
  const vars    = { ...(profile?.variables || {}), ...extraVars };
  return {
    original  : template,
    rendered  : render(template, vars, { locale: profile?.locale }),
    variables : vars,
    profile   : profile || null,
  };
}

// ── 변수 추출 ─────────────────────────────────────────────────────
/** 템플릿에서 사용된 변수 이름 목록 추출 */
function extractVariables(template) {
  const matches = new Set();
  const re = /\{\{(?:#if\s+|#each\s+)?(\w+)/g;
  let m;
  while ((m = re.exec(template))) {
    if (!['if', 'each', 'else', 'date'].includes(m[1])) matches.add(m[1]);
  }
  return [...matches];
}

function tryParse(s, fb) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initPersonalizationTables,
  upsertProfile, getProfile, listProfiles, deleteProfile, importProfilesCsv,
  render, renderBatch, preview, extractVariables,
};
