// src/contentcalendar/contentCalendarService.js  (v32)
// 콘텐츠 캘린더 — 멀티채널 콘텐츠 기획·예약·충돌 감지·팀 협업
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const crypto   = require('crypto');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initCalendarTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS cal_entries (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      entry_id     TEXT    UNIQUE NOT NULL,
      title        TEXT    NOT NULL,
      description  TEXT,
      channel      TEXT    NOT NULL,           -- EMAIL|SMS|KAKAO|INAPP|ALL
      content_type TEXT    DEFAULT 'campaign', -- campaign|newsletter|promo|transact|alert
      template_id  INTEGER,
      segment_id   INTEGER,
      audience_size INTEGER DEFAULT 0,         -- 예상 수신자 수
      scheduled_at DATETIME NOT NULL,
      end_at       DATETIME,                   -- 다중일 캠페인용
      color        TEXT    DEFAULT '#6c63ff',  -- 캘린더 표시 색상
      tags         TEXT,                       -- JSON
      status       TEXT    DEFAULT 'planned',  -- planned|approved|sent|cancelled
      assigned_to  TEXT,
      notes        TEXT,
      linked_campaign TEXT,                    -- campaign_id 연결
      created_by   TEXT    DEFAULT 'api',
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS cal_conflicts (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id  TEXT    NOT NULL DEFAULT 'default',
      entry_id_a TEXT    NOT NULL,
      entry_id_b TEXT    NOT NULL,
      conflict_type TEXT NOT NULL, -- time_overlap|same_segment|frequency_cap|channel_saturation
      severity   TEXT    DEFAULT 'warning', -- info|warning|critical
      resolved   INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS cal_recurrence (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      entry_id     TEXT    NOT NULL,         -- 원본 항목
      rule         TEXT    NOT NULL,         -- daily|weekly|monthly|custom
      interval_val INTEGER DEFAULT 1,
      days_of_week TEXT,                     -- JSON [0,1,...] 요일
      end_date     TEXT,                     -- YYYY-MM-DD 반복 종료
      max_occurrences INTEGER DEFAULT 0,
      generated    INTEGER DEFAULT 0,        -- 이미 생성된 인스턴스 수
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_ce_tenant   ON cal_entries(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_ce_sched    ON cal_entries(scheduled_at);
    CREATE INDEX IF NOT EXISTS idx_ce_status   ON cal_entries(status);
    CREATE INDEX IF NOT EXISTS idx_cc_tenant   ON cal_conflicts(tenant_id, resolved);
  `);
  db.close();
  logger.info('[ContentCalendar] 테이블 초기화 완료');
}

function badRequest(message) { const err = new Error(message); err.status = 400; return err; }

/** 날짜 값을 ISO 문자열로 맞춘다 (저장 형식이 같아야 문자열 비교·충돌 계산이 맞는다). 날짜가 아니면 400. */
function toIso(value, field) {
  const d = new Date(value);
  if (value === null || value === '' || typeof value === 'boolean' || Number.isNaN(d.getTime())) throw badRequest(`${field} 는 날짜여야 합니다 (예: 2026-03-01T09:00:00+09:00)`);
  return d.toISOString();
}

// ── 항목 CRUD ─────────────────────────────────────────────────────
function listEntries({
  tenantId = 'default', year, month, channel, status,
  from, to, page = 1, limit = 100,
} = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(500, parseInt(limit));
  const off = (pg - 1) * lim;

  const conds  = ['tenant_id=?'];
  const params = [tenantId];

  // 일정 시각은 '2031-01-31T09:00:00.000Z' 형태의 문자열이다.
  // 'YYYY-MM-31' 이나 날짜만 있는 to 와 그대로 비교하면 마지막 날의 일정이 빠진다 → 다음 날 0시 "미만"으로 비교한다.
  if (year && month) {
    const y = parseInt(year, 10), m = parseInt(month, 10);
    if (!(y >= 1970 && y <= 9999 && m >= 1 && m <= 12)) throw badRequest('year, month 값이 올바르지 않습니다');
    conds.push('scheduled_at >= ?', 'scheduled_at < ?');
    params.push(new Date(Date.UTC(y, m - 1, 1)).toISOString(), new Date(Date.UTC(y, m, 1)).toISOString());
  } else if (from) {
    conds.push('scheduled_at >= ?'); params.push(String(from));
  }
  if (to) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(to))) {
      const next = new Date(`${to}T00:00:00.000Z`);
      if (Number.isNaN(next.getTime())) throw badRequest('to 날짜가 올바르지 않습니다');
      next.setUTCDate(next.getUTCDate() + 1);
      conds.push('scheduled_at < ?'); params.push(next.toISOString());
    } else {
      conds.push('scheduled_at <= ?'); params.push(String(to));
    }
  }
  if (channel) { conds.push('channel=?');          params.push(channel.toUpperCase()); }
  if (status)  { conds.push('status=?');           params.push(status); }

  const where = 'WHERE ' + conds.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS cnt FROM cal_entries ${where}`).get(...params).cnt;
  const rows  = db.prepare(`SELECT * FROM cal_entries ${where} ORDER BY scheduled_at ASC LIMIT ? OFFSET ?`)
    .all(...params, lim, off);
  db.close();
  return { data: rows.map(_parse), pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

function getEntry(entryId) {
  const db = getDb();
  const e  = db.prepare('SELECT * FROM cal_entries WHERE entry_id=?').get(entryId);
  db.close();
  return e ? _parse(e) : null;
}

function createEntry({
  tenantId = 'default', title, description, channel = 'EMAIL',
  contentType = 'campaign', templateId, segmentId, audienceSize = 0,
  scheduledAt, endAt, color = '#6c63ff', tags = [],
  assignedTo, notes, linkedCampaign, createdBy = 'api',
}) {
  if (!title)       throw badRequest('title 필수');
  if (!scheduledAt) throw badRequest('scheduledAt 필수');
  scheduledAt = toIso(scheduledAt, 'scheduledAt');
  if (endAt) endAt = toIso(endAt, 'endAt');

  const entryId = 'cal_' + crypto.randomBytes(5).toString('hex');
  const db      = getDb();
  db.prepare(`
    INSERT INTO cal_entries
      (tenant_id,entry_id,title,description,channel,content_type,template_id,segment_id,
       audience_size,scheduled_at,end_at,color,tags,assigned_to,notes,linked_campaign,created_by)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(tenantId, entryId, title, description || null,
         channel.toUpperCase(), contentType, templateId || null, segmentId || null,
         audienceSize, scheduledAt, endAt || null, color, JSON.stringify(tags),
         assignedTo || null, notes || null, linkedCampaign || null, createdBy);

  const entry = db.prepare('SELECT * FROM cal_entries WHERE entry_id=?').get(entryId);
  db.close();

  detectConflicts(tenantId, entryId);

  return _parse(entry);
}

function updateEntry(entryId, updates) {
  const db = getDb();
  const e  = db.prepare('SELECT * FROM cal_entries WHERE entry_id=?').get(entryId);
  if (!e) { db.close(); return null; }
  const allowed = ['title','description','channel','content_type','template_id','segment_id',
    'audience_size','scheduled_at','end_at','color','tags','status','assigned_to','notes'];
  const sets = []; const vals = [];
  allowed.forEach(f => {
    const jk = f.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
    let v    = updates[jk] !== undefined ? updates[jk] : updates[f];
    if (v === undefined) return;
    if ((f === 'scheduled_at' || (f === 'end_at' && v)) ) {
      try { v = toIso(v, jk); } catch (err) { db.close(); throw err; }
    }
    if (f === 'channel') v = String(v).toUpperCase();
    sets.push(`${f}=?`); vals.push(v !== null && typeof v === 'object' ? JSON.stringify(v) : v);
  });
  sets.push('updated_at=?'); vals.push(new Date().toISOString());
  if (sets.length > 1) db.prepare(`UPDATE cal_entries SET ${sets.join(',')} WHERE entry_id=?`).run(...vals, entryId);
  const result = db.prepare('SELECT * FROM cal_entries WHERE entry_id=?').get(entryId);
  // 시각·채널·대상·상태가 바뀌면 충돌이 달라진다. 이 일정이 걸린 미해결 충돌을 지우고 다시 계산한다.
  db.prepare('DELETE FROM cal_conflicts WHERE resolved=0 AND (entry_id_a=? OR entry_id_b=?)').run(entryId, entryId);
  db.close();
  if (!['cancelled', 'sent'].includes(result.status)) detectConflicts(result.tenant_id, entryId);
  return _parse(result);
}

function deleteEntry(entryId) {
  const db = getDb();
  db.prepare('DELETE FROM cal_entries WHERE entry_id=?').run(entryId);
  db.prepare('DELETE FROM cal_conflicts WHERE entry_id_a=? OR entry_id_b=?').run(entryId, entryId);
  db.close();
}

// ── 충돌 감지 ─────────────────────────────────────────────────────
function detectConflicts(tenantId, entryId) {
  try {
    const db    = getDb();
    const entry = db.prepare('SELECT * FROM cal_entries WHERE entry_id=?').get(entryId);
    if (!entry) { db.close(); return; }

    const window2h = 2 * 3600; // 2시간 윈도우
    const nearby = db.prepare(`
      SELECT * FROM cal_entries WHERE tenant_id=? AND entry_id != ?
        AND ABS(strftime('%s', scheduled_at) - strftime('%s', ?)) < ?
        AND status NOT IN ('cancelled','sent')
    `).all(tenantId, entryId, entry.scheduled_at, window2h);

    const ins = db.prepare('INSERT OR IGNORE INTO cal_conflicts(tenant_id,entry_id_a,entry_id_b,conflict_type,severity) VALUES(?,?,?,?,?)');
    nearby.forEach(other => {
      // 동일 채널 시간 겹침
      if (other.channel === entry.channel) {
        ins.run(tenantId, entryId, other.entry_id, 'time_overlap', 'warning');
      }
      // 동일 세그먼트 (빈도 과다)
      if (entry.segment_id && other.segment_id === entry.segment_id) {
        ins.run(tenantId, entryId, other.entry_id, 'same_segment', 'warning');
      }
    });
    db.close();
  } catch {}
}

function getConflicts(tenantId = 'default', { resolved = false } = {}) {
  const db  = getDb();
  const rows = db.prepare(`
    SELECT cc.*, a.title AS title_a, b.title AS title_b,
      a.scheduled_at AS sched_a, b.scheduled_at AS sched_b, a.channel AS ch_a
    FROM cal_conflicts cc
    JOIN cal_entries a ON a.entry_id=cc.entry_id_a
    JOIN cal_entries b ON b.entry_id=cc.entry_id_b
    WHERE cc.tenant_id=? AND cc.resolved=?
    ORDER BY cc.created_at DESC LIMIT 50
  `).all(tenantId, (resolved === true || resolved === 'true' || resolved === '1') ? 1 : 0);   // 쿼리 문자열 'false' 는 거짓이다
  db.close();
  return rows;
}

function resolveConflict(conflictId) {
  const db = getDb();
  db.prepare('UPDATE cal_conflicts SET resolved=1 WHERE id=?').run(conflictId);
  db.close();
}

// ── 반복 일정 생성 ────────────────────────────────────────────────
const RECURRENCE_RULES = ['daily', 'weekly', 'monthly'];

/** base 에서 n 번째 반복 시각 (UTC 기준). 매월 반복은 없는 날짜(2월 31일 등)를 그 달의 말일로 맞춘다. */
function nthOccurrence(base, rule, step) {
  const next = new Date(base);
  if (rule === 'daily')  next.setUTCDate(next.getUTCDate() + step);
  if (rule === 'weekly') next.setUTCDate(next.getUTCDate() + 7 * step);
  if (rule === 'monthly') {
    const day = base.getUTCDate();
    next.setUTCDate(1);
    next.setUTCMonth(base.getUTCMonth() + step);
    const lastDay = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
    next.setUTCDate(Math.min(day, lastDay));
  }
  return next;
}

function createRecurrence({ tenantId = 'default', entryId, rule, intervalVal = 1, daysOfWeek, endDate, maxOccurrences = 12 }) {
  if (!RECURRENCE_RULES.includes(rule)) throw badRequest(`rule 은 ${RECURRENCE_RULES.join(', ')} 중 하나여야 합니다`);
  if (!Number.isInteger(intervalVal) || intervalVal < 1) throw badRequest('intervalVal 은 1 이상의 정수여야 합니다');
  if (!Number.isInteger(maxOccurrences) || maxOccurrences < 1) throw badRequest('maxOccurrences 는 1 이상의 정수여야 합니다');
  if (endDate !== undefined && endDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(String(endDate))) throw badRequest('endDate 는 YYYY-MM-DD 형식이어야 합니다');

  const db    = getDb();
  const base  = db.prepare('SELECT * FROM cal_entries WHERE entry_id=? AND tenant_id=?').get(entryId, tenantId);
  db.close();
  if (!base) { const err = new Error('항목 없음'); err.status = 404; throw err; }

  const baseDate = new Date(base.scheduled_at);
  const instances = [];

  for (let i = 1; i <= Math.min(maxOccurrences, 52); i++) {
    const next = nthOccurrence(baseDate, rule, intervalVal * i);
    if (endDate && next.toISOString().slice(0,10) > endDate) break;

    const created = createEntry({
      tenantId, title: base.title, description: base.description,
      channel: base.channel, contentType: base.content_type,
      templateId: base.template_id, segmentId: base.segment_id,
      audienceSize: base.audience_size, scheduledAt: next.toISOString(),
      color: base.color, tags: tryParse(base.tags, []),
      createdBy: 'recurrence',
    });
    instances.push(created.entry_id);
  }

  const db2 = getDb();
  db2.prepare('INSERT INTO cal_recurrence(tenant_id,entry_id,rule,interval_val,days_of_week,end_date,max_occurrences,generated) VALUES(?,?,?,?,?,?,?,?)')
    .run(tenantId, entryId, rule, intervalVal, daysOfWeek ? JSON.stringify(daysOfWeek) : null, endDate || null, maxOccurrences, instances.length);
  db2.close();

  return { rule, generated: instances.length, instances };
}

// ── 통계 ─────────────────────────────────────────────────────────
function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(*) AS total,
      SUM(status='planned')  AS planned,
      SUM(status='approved') AS approved,
      SUM(status='sent')     AS sent,
      SUM(status='cancelled') AS cancelled,
      COUNT(DISTINCT channel) AS channels,
      COUNT(DISTINCT content_type) AS content_types
    FROM cal_entries WHERE tenant_id=?
  `).get(tenantId);
  const upcoming = db.prepare(`
    SELECT * FROM cal_entries WHERE tenant_id=? AND status='planned'
      AND scheduled_at > ? ORDER BY scheduled_at ASC LIMIT 5
  `).all(tenantId, new Date().toISOString());
  const conflicts = db.prepare("SELECT COUNT(*) AS cnt FROM cal_conflicts WHERE tenant_id=? AND resolved=0").get(tenantId).cnt;
  db.close();
  return { ...row, upcoming: upcoming.map(_parse), unresolved_conflicts: conflicts };
}

function _parse(e) {
  if (!e) return null;
  return { ...e, tags: tryParse(e.tags, []) };
}
function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initCalendarTables,
  listEntries, getEntry, createEntry, updateEntry, deleteEntry,
  detectConflicts, getConflicts, resolveConflict,
  createRecurrence, getStats,
};
