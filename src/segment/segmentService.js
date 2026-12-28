// src/segment/segmentService.js  (v19)
// 사용자 세그멘트 — 규칙 기반 동적 수신자 그룹 관리
// 조건 평가로 실시간 멤버십 계산, 브로드캐스트·플로우와 연동
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initSegmentTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS segments (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      name         TEXT    NOT NULL,
      description  TEXT,
      type         TEXT    NOT NULL DEFAULT 'dynamic', -- dynamic|static
      rules        TEXT,            -- JSON [{field,op,value,logic}] 동적 세그먼트 규칙
      channel      TEXT    DEFAULT 'ALL',              -- 대상 채널 필터
      member_count INTEGER DEFAULT 0,                  -- 캐시된 멤버 수
      last_computed DATETIME,
      is_active    INTEGER DEFAULT 1,
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS segment_members (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      segment_id   INTEGER NOT NULL REFERENCES segments(id) ON DELETE CASCADE,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      address      TEXT    NOT NULL,
      added_at     DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(segment_id, address)
    );

    CREATE TABLE IF NOT EXISTS segment_events (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      segment_id   INTEGER NOT NULL,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      event        TEXT    NOT NULL,  -- compute|broadcast|export
      member_count INTEGER,
      detail       TEXT,
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_seg_tenant  ON segments(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_sm_segment  ON segment_members(segment_id);
    CREATE INDEX IF NOT EXISTS idx_sm_address  ON segment_members(address);
  `);
  db.close();
  logger.info('[Segment] 테이블 초기화 완료');
}

// ── 세그먼트 CRUD ─────────────────────────────────────────────────
function listSegments(tenantId = 'default') {
  const db   = getDb();
  const rows = db.prepare(`
    SELECT s.*, COUNT(sm.id) AS current_members
    FROM segments s
    LEFT JOIN segment_members sm ON sm.segment_id=s.id AND sm.tenant_id=s.tenant_id
    WHERE s.tenant_id=?
    GROUP BY s.id ORDER BY s.created_at DESC
  `).all(tenantId);
  db.close();
  return rows.map(r => ({ ...r, rules: tryParse(r.rules, []) }));
}

function getSegment(id) {
  const db  = getDb();
  const seg = db.prepare('SELECT * FROM segments WHERE id=?').get(id);
  if (!seg) { db.close(); return null; }
  const members = db.prepare('SELECT address FROM segment_members WHERE segment_id=? LIMIT 100').all(id);
  db.close();
  return { ...seg, rules: tryParse(seg.rules, []), members: members.map(m => m.address) };
}

function createSegment({ tenantId = 'default', name, description, type = 'dynamic',
  rules = [], channel = 'ALL' }) {
  if (!name) throw new Error('name 필수');
  const db = getDb();
  const id = db.prepare(`
    INSERT INTO segments(tenant_id,name,description,type,rules,channel)
    VALUES(?,?,?,?,?,?)
  `).run(tenantId, name, description || null, type,
         rules.length ? JSON.stringify(rules) : null, channel.toUpperCase()).lastInsertRowid;
  const seg = db.prepare('SELECT * FROM segments WHERE id=?').get(id);
  db.close();
  return { ...seg, rules: tryParse(seg.rules, []) };
}

function updateSegment(id, updates) {
  const db  = getDb();
  const seg = db.prepare('SELECT * FROM segments WHERE id=?').get(id);
  if (!seg) { db.close(); return null; }
  const fields = ['name','description','type','rules','channel','is_active'];
  const sets = []; const vals = [];
  fields.forEach(f => {
    const jk = f.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
    const v  = updates[jk] !== undefined ? updates[jk] : updates[f];
    if (v !== undefined) { sets.push(`${f}=?`); vals.push(typeof v === 'object' ? JSON.stringify(v) : v); }
  });
  if (sets.length) db.prepare(`UPDATE segments SET ${sets.join(',')} WHERE id=?`).run(...vals, id);
  const result = db.prepare('SELECT * FROM segments WHERE id=?').get(id);
  db.close();
  return { ...result, rules: tryParse(result.rules, []) };
}

function deleteSegment(id) {
  const db = getDb();
  db.prepare('DELETE FROM segments WHERE id=?').run(id);
  db.close();
}

// ── 멤버 관리 ─────────────────────────────────────────────────────
function addMembers(segmentId, tenantId, addresses) {
  const db = getDb();
  const ins = db.prepare('INSERT OR IGNORE INTO segment_members(segment_id,tenant_id,address) VALUES(?,?,?)');
  const tx  = db.transaction(() => addresses.forEach(a => ins.run(segmentId, tenantId, a)));
  tx();
  db.prepare('UPDATE segments SET member_count=(SELECT COUNT(*) FROM segment_members WHERE segment_id=?) WHERE id=?')
    .run(segmentId, segmentId);
  db.close();
  return addresses.length;
}

function removeMembers(segmentId, addresses) {
  const db = getDb();
  const ph = addresses.map(() => '?').join(',');
  db.prepare(`DELETE FROM segment_members WHERE segment_id=? AND address IN (${ph})`).run(segmentId, ...addresses);
  db.close();
}

function getMembers(segmentId, { page = 1, limit = 100 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(1000, parseInt(limit));
  const off = (pg - 1) * lim;
  const total = db.prepare('SELECT COUNT(*) AS cnt FROM segment_members WHERE segment_id=?').get(segmentId).cnt;
  const rows  = db.prepare('SELECT address, added_at FROM segment_members WHERE segment_id=? ORDER BY added_at DESC LIMIT ? OFFSET ?')
    .all(segmentId, lim, off);
  db.close();
  return { data: rows, pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

// ── 동적 세그먼트 계산 ────────────────────────────────────────────
/**
 * 동적 세그먼트 규칙으로 contacts 테이블에서 멤버 계산 후 캐시
 * rules: [{field, op, value, logic?}]  logic = 'AND'|'OR' (기본 AND)
 */
function computeSegment(segmentId) {
  const db  = getDb();
  const seg = db.prepare('SELECT * FROM segments WHERE id=?').get(segmentId);
  if (!seg || seg.type !== 'dynamic') { db.close(); return 0; }
  const rules = tryParse(seg.rules, []);
  if (!rules.length) { db.close(); return 0; }

  // contacts 테이블에서 조건 평가
  const allContacts = db.prepare(
    'SELECT address, channel, name, variables FROM contacts WHERE tenant_id=? AND is_active=1'
  ).all(seg.tenant_id);

  const matched = allContacts.filter(c => {
    const vars = tryParse(c.variables, {});
    const ctx  = { address: c.address, channel: c.channel, name: c.name, ...vars };

    // AND 체이닝 (OR 미지원 기본)
    return rules.every(rule => evalCondition(ctx, rule));
  }).map(c => c.address);

  // 멤버 재구성
  db.prepare('DELETE FROM segment_members WHERE segment_id=?').run(segmentId);
  const ins = db.prepare('INSERT OR IGNORE INTO segment_members(segment_id,tenant_id,address) VALUES(?,?,?)');
  const tx  = db.transaction(() => matched.forEach(a => ins.run(segmentId, seg.tenant_id, a)));
  tx();

  db.prepare(`UPDATE segments SET member_count=?, last_computed=CURRENT_TIMESTAMP WHERE id=?`)
    .run(matched.length, segmentId);

  // 이벤트 기록
  db.prepare('INSERT INTO segment_events(segment_id,tenant_id,event,member_count) VALUES(?,?,?,?)')
    .run(segmentId, seg.tenant_id, 'compute', matched.length);

  db.close();
  logger.info('[Segment] 동적 계산 완료', { segmentId, matched: matched.length });
  return matched.length;
}

/**
 * 세그먼트에서 발송 가능한 주소 목록 반환
 * 구독 상태 필터링 포함
 */
function getRecipients(segmentId, { tenantId = 'default', channel, checkSubscription = true } = {}) {
  const db  = getDb();
  let query = 'SELECT sm.address FROM segment_members sm WHERE sm.segment_id=? AND sm.tenant_id=?';
  const params = [segmentId, tenantId];

  if (checkSubscription) {
    query += ` AND NOT EXISTS (
      SELECT 1 FROM subscriptions s
      WHERE s.tenant_id=sm.tenant_id AND s.address=sm.address
        AND s.status IN ('unsubscribed','bounced','complained')
        ${channel ? "AND s.channel=?" : ""}
    )`;
    if (channel) params.push(channel.toUpperCase());
  }

  const rows = db.prepare(query).all(...params);
  db.close();
  return rows.map(r => r.address);
}

// ── CSV 임포트 ────────────────────────────────────────────────────
function importCsv(segmentId, tenantId, csvText) {
  const lines = csvText.replace(/\r/g, '').split('\n').filter(Boolean);
  if (!lines.length) throw new Error('CSV 데이터 없음');
  // 첫 줄 헤더 스킵
  const start   = lines[0].toLowerCase().includes('address') || lines[0].toLowerCase().includes('email') ? 1 : 0;
  const addrCol = lines[0].split(',').findIndex(h => ['address','email','phone'].includes(h.trim().toLowerCase()));
  const idx     = addrCol >= 0 ? addrCol : 0;
  const addresses = lines.slice(start).map(l => l.split(',')[idx]?.trim().replace(/"/g,'')).filter(Boolean);
  const added = addMembers(segmentId, tenantId, addresses);
  return { added, total: addresses.length };
}

function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(*) AS total, SUM(is_active) AS active,
      SUM(member_count) AS total_members
    FROM segments WHERE tenant_id=?
  `).get(tenantId);
  db.close();
  return row;
}

function evalCondition(ctx, { field, op, value }) {
  const v = ctx[field];
  switch (op) {
    case 'eq':       return String(v ?? '') === String(value);
    case 'neq':      return String(v ?? '') !== String(value);
    case 'gt':       return Number(v) > Number(value);
    case 'lt':       return Number(v) < Number(value);
    case 'contains': return String(v ?? '').toLowerCase().includes(String(value).toLowerCase());
    case 'starts':   return String(v ?? '').startsWith(String(value));
    case 'exists':   return v !== undefined && v !== null && v !== '';
    case 'empty':    return !v;
    default:         return false;   // 모르는 연산자는 '전원 일치'가 아니라 불일치로 본다 (오타 하나로 전체 발송되지 않게)
  }
}

function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initSegmentTables,
  listSegments, getSegment, createSegment, updateSegment, deleteSegment,
  addMembers, removeMembers, getMembers,
  computeSegment, getRecipients, importCsv, getStats,
};
