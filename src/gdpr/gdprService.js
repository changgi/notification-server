// src/gdpr/gdprService.js  (v21)
// GDPR 컴플라이언스 — 데이터 주체 권리 요청, 동의 관리, 삭제/이동/열람
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initGdprTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS gdpr_requests (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      request_type TEXT    NOT NULL,  -- delete|access|portability|rectify|restrict|object
      subject      TEXT    NOT NULL,  -- 식별자 (이메일 or 전화번호)
      reason       TEXT,
      status       TEXT    NOT NULL DEFAULT 'pending',
                                      -- pending|processing|completed|rejected|cancelled
      requested_by TEXT,
      processed_by TEXT,
      result       TEXT,              -- JSON 처리 결과
      reject_reason TEXT,
      due_date     TEXT,              -- GDPR 30일 응답 기한
      completed_at DATETIME,
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS gdpr_consents (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      subject      TEXT    NOT NULL,
      purpose      TEXT    NOT NULL,  -- marketing|analytics|functional|necessary
      granted      INTEGER DEFAULT 1,
      granted_at   DATETIME DEFAULT CURRENT_TIMESTAMP,
      revoked_at   DATETIME,
      ip_address   TEXT,
      consent_text TEXT,              -- 동의 문구 스냅샷
      version      TEXT    DEFAULT '1.0',
      UNIQUE(tenant_id, subject, purpose)
    );

    CREATE TABLE IF NOT EXISTS gdpr_audit_trail (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id   TEXT    NOT NULL DEFAULT 'default',
      request_id  INTEGER,
      action      TEXT    NOT NULL,
      subject     TEXT,
      actor       TEXT,
      detail      TEXT,
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_gr_tenant  ON gdpr_requests(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_gr_subject ON gdpr_requests(subject);
    CREATE INDEX IF NOT EXISTS idx_gc_subject ON gdpr_consents(tenant_id, subject);
  `);
  db.close();
  logger.info('[GDPR] 테이블 초기화 완료');
}

// ── 데이터 주체 권리 요청 ─────────────────────────────────────────
function createRequest({ tenantId = 'default', requestType, subject, reason, requestedBy }) {
  if (!requestType) throw new Error('requestType 필수');
  if (!subject)     throw new Error('subject 필수');

  const validTypes = ['delete','access','portability','rectify','restrict','object'];
  if (!validTypes.includes(requestType)) throw new Error(`requestType 은 ${validTypes.join('|')} 중 하나`);

  const db     = getDb();
  const dueDate = new Date(Date.now() + 30 * 86400000).toISOString().slice(0,10); // 30일 기한
  const id     = db.prepare(`
    INSERT INTO gdpr_requests(tenant_id,request_type,subject,reason,requested_by,due_date)
    VALUES(?,?,?,?,?,?)
  `).run(tenantId, requestType, subject, reason || null, requestedBy || null, dueDate).lastInsertRowid;

  _audit(db, tenantId, id, 'request_created', subject, requestedBy, `${requestType} 요청 생성`);
  const req = db.prepare('SELECT * FROM gdpr_requests WHERE id=?').get(id);
  db.close();
  return req;
}

function listRequests({ tenantId = 'default', status, requestType, page = 1, limit = 30 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;
  const conds  = ['tenant_id=?'];
  const params = [tenantId];
  if (status)      { conds.push('status=?');       params.push(status); }
  if (requestType) { conds.push('request_type=?'); params.push(requestType); }
  const where = 'WHERE ' + conds.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS cnt FROM gdpr_requests ${where}`).get(...params).cnt;
  const rows  = db.prepare(`SELECT * FROM gdpr_requests ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
    .all(...params, lim, off);
  db.close();
  return { data: rows, pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

function getRequest(id) {
  const db  = getDb();
  const req = db.prepare('SELECT * FROM gdpr_requests WHERE id=?').get(id);
  if (!req) { db.close(); return null; }
  const trail = db.prepare('SELECT * FROM gdpr_audit_trail WHERE request_id=? ORDER BY created_at').all(id);
  db.close();
  return { ...req, auditTrail: trail };
}

/**
 * 삭제 요청 처리 — 관련 모든 테이블에서 개인정보 제거
 */
function processDeleteRequest(requestId, processedBy = 'system') {
  const db  = getDb();
  const req = db.prepare('SELECT * FROM gdpr_requests WHERE id=?').get(requestId);
  if (!req) { db.close(); throw new Error('요청 없음'); }
  if (req.status !== 'pending') { db.close(); throw new Error(`이미 처리됨: ${req.status}`); }

  db.prepare("UPDATE gdpr_requests SET status='processing' WHERE id=?").run(requestId);
  _audit(db, req.tenant_id, requestId, 'processing_started', req.subject, processedBy, '처리 시작');

  const subject  = req.subject;
  const tenantId = req.tenant_id;
  const results  = {};

  // 이 사람의 주소가 들어 있는 표를 스키마에서 찾아 전부 처리한다. (표를 손으로 나열하면 새 기능의 표가 빠진다)
  //   - 통계에 쓰이는 이력(send_logs 등)은 행을 남기고 주소·내용만 지운다
  //   - 그 밖의 표는 행을 지운다 (예약된 발송 포함 → 이후 발송도 막힌다)
  //   - 수신거부 기록은 남긴다: 지우면 같은 사람에게 다시 발송하게 된다 (재발송 방지를 위한 최소 보관)
  const erase = db.transaction(() => {
    for (const { table, column } of personTables(db)) {
      // 여러 명에게 보낸 이메일은 주소가 쉼표로 이어져 저장된다 (a@x,b@y). 그 안에 들어 있는 경우도 찾는다.
      const match = `tenant_id=? AND (',' || lower(${column}) || ',') LIKE '%,' || lower(?) || ',%'`;
      let changes;
      if (table === 'send_logs') {
        changes = db.prepare(`UPDATE send_logs SET recipient='[DELETED]', subject=NULL, content='[DELETED]' WHERE ${match}`).run(tenantId, subject).changes;
      } else if (ANONYMIZE.has(table)) {
        changes = db.prepare(`UPDATE ${table} SET ${column}='[DELETED]' WHERE ${match}`).run(tenantId, subject).changes;
      } else if (table === 'subscriptions') {
        changes = db.prepare(`DELETE FROM subscriptions WHERE ${match} AND status='active'`).run(tenantId, subject).changes;
      } else {
        changes = db.prepare(`DELETE FROM ${table} WHERE ${match}`).run(tenantId, subject).changes;
      }
      if (changes) results[table] = changes;
    }
    // 테넌트 컬럼이 없는 하위 표: 대량발송 수신자 (소속 캠페인의 테넌트로 한정)
    const br = db.prepare(`DELETE FROM broadcast_recipients WHERE lower(recipient)=lower(?) AND campaign_id IN (SELECT id FROM broadcast_campaigns WHERE tenant_id=?)`).run(subject, tenantId).changes;
    if (br) results.broadcast_recipients = br;
  });
  erase();

  // 이전 버전과 같은 이름의 요약 항목
  results.logs_anonymized = results.send_logs || 0;
  results.contacts_deleted = results.contacts || 0;
  results.subscriptions_deleted = results.subscriptions || 0;

  // 요청 완료
  db.prepare(`
    UPDATE gdpr_requests SET status='completed', completed_at=CURRENT_TIMESTAMP,
      processed_by=?, result=? WHERE id=?
  `).run(processedBy, JSON.stringify(results), requestId);

  _audit(db, tenantId, requestId, 'delete_completed', subject, processedBy,
    `삭제 완료: ${JSON.stringify(results)}`);

  const updated = db.prepare('SELECT * FROM gdpr_requests WHERE id=?').get(requestId);
  db.close();
  logger.info('[GDPR] 삭제 처리 완료', { requestId, subject, results });
  return { ...updated, results };
}

// ── 개인 데이터가 있는 표 찾기 ─────────────────────────────────────
const PERSON_COLUMNS = ['recipient', 'address', 'identifier'];
const KEEP = new Set(['blocklist', 'gdpr_requests', 'gdpr_audit_trail']);          // 수신거부 목록, 처리 기록은 남긴다
const ANONYMIZE = new Set(['send_logs', 'delivery_reports', 'analytics_events']);  // 행은 남기고 주소만 지운다
function personTables(db) {
  const out = [];
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'search_%'").all();
  for (const { name } of tables) {
    if (KEEP.has(name)) continue;
    const cols = db.prepare(`SELECT name FROM pragma_table_xinfo('${name}') WHERE hidden=0`).all().map(c => c.name);
    if (!cols.includes('tenant_id')) continue;
    const column = name === 'gdpr_consents' ? 'subject' : PERSON_COLUMNS.find(c => cols.includes(c));
    if (column) out.push({ table: name, column });
  }
  return out;
}

/**
 * 접근/이동권 처리 — 해당 주체의 모든 데이터 수집
 */
function processAccessRequest(requestId, processedBy = 'system') {
  const db  = getDb();
  const req = db.prepare('SELECT * FROM gdpr_requests WHERE id=?').get(requestId);
  if (!req) { db.close(); throw new Error('요청 없음'); }

  const subject  = req.subject;
  const tenantId = req.tenant_id;

  const data = {
    subject,
    exportedAt: new Date().toISOString(),
    sendLogs: db.prepare(
      'SELECT id,type AS channel,subject,status,created_at FROM send_logs WHERE tenant_id=? AND lower(recipient)=lower(?) LIMIT 1000'
    ).all(tenantId, subject),
    subscriptions: db.prepare(
      'SELECT channel,category,status,opt_in_at,opt_out_at FROM subscriptions WHERE tenant_id=? AND lower(address)=lower(?)'
    ).all(tenantId, subject),
    contacts: db.prepare(
      'SELECT name,channel,address,variables FROM contacts WHERE tenant_id=? AND lower(address)=lower(?)'
    ).all(tenantId, subject),
    consents: db.prepare(
      'SELECT purpose,granted,granted_at,revoked_at FROM gdpr_consents WHERE tenant_id=? AND lower(subject)=lower(?)'
    ).all(tenantId, subject),
    // 그 밖에 이 사람의 주소가 들어 있는 모든 표 (표마다 최대 500행)
    other: {},
  };
  const listed = new Set(['send_logs', 'subscriptions', 'contacts', 'gdpr_consents']);
  for (const { table, column } of personTables(db)) {
    if (listed.has(table)) continue;
    const rows = db.prepare(`SELECT * FROM ${table} WHERE tenant_id=? AND lower(${column})=lower(?) LIMIT 500`).all(tenantId, subject);
    if (rows.length) data.other[table] = rows;
  }

  db.prepare(`
    UPDATE gdpr_requests SET status='completed', completed_at=CURRENT_TIMESTAMP,
      processed_by=?, result=? WHERE id=?
  `).run(processedBy, JSON.stringify(data), requestId);

  _audit(db, tenantId, requestId, 'access_completed', subject, processedBy, '데이터 수집 완료');
  db.close();
  return data;
}

function rejectRequest(requestId, { reason, actor } = {}) {
  const db = getDb();
  db.prepare(`
    UPDATE gdpr_requests SET status='rejected', reject_reason=?, processed_by=?, completed_at=CURRENT_TIMESTAMP
    WHERE id=?
  `).run(reason || null, actor || 'admin', requestId);
  const req = db.prepare('SELECT * FROM gdpr_requests WHERE id=?').get(requestId);
  _audit(db, req?.tenant_id, requestId, 'rejected', req?.subject, actor, reason);
  db.close();
  return req;
}

// ── 동의 관리 ─────────────────────────────────────────────────────
function recordConsent({ tenantId = 'default', subject, purpose, granted = true,
  ipAddress, consentText, version = '1.0' }) {
  if (!subject || !purpose) throw new Error('subject, purpose 필수');
  const db  = getDb();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO gdpr_consents(tenant_id,subject,purpose,granted,granted_at,revoked_at,ip_address,consent_text,version)
    VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(tenant_id,subject,purpose) DO UPDATE SET
      granted=excluded.granted,
      granted_at=CASE WHEN excluded.granted=1 THEN excluded.granted_at ELSE granted_at END,
      revoked_at=CASE WHEN excluded.granted=0 THEN excluded.granted_at ELSE NULL END,
      ip_address=COALESCE(excluded.ip_address, ip_address),
      consent_text=COALESCE(excluded.consent_text, consent_text),
      version=excluded.version
  `).run(tenantId, subject, purpose, granted ? 1 : 0, now,
         !granted ? now : null, ipAddress || null, consentText || null, version);
  const con = db.prepare('SELECT * FROM gdpr_consents WHERE tenant_id=? AND subject=? AND purpose=?')
    .get(tenantId, subject, purpose);
  db.close();
  return con;
}

function getConsents(tenantId, subject) {
  const db   = getDb();
  const rows = db.prepare('SELECT * FROM gdpr_consents WHERE tenant_id=? AND subject=?').all(tenantId, subject);
  db.close();
  return rows;
}

function checkConsent(tenantId, subject, purpose) {
  const db  = getDb();
  const con = db.prepare(
    'SELECT granted FROM gdpr_consents WHERE tenant_id=? AND subject=? AND purpose=?'
  ).get(tenantId, subject, purpose);
  db.close();
  return !con || con.granted === 1; // 기록 없으면 기본 허용 (필요에 따라 변경)
}

// ── 통계 ─────────────────────────────────────────────────────────
function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(*) AS total,
      SUM(status='pending')    AS pending,
      SUM(status='processing') AS processing,
      SUM(status='completed')  AS completed,
      SUM(status='rejected')   AS rejected,
      SUM(request_type='delete') AS deletes,
      SUM(request_type='access') AS accesses
    FROM gdpr_requests WHERE tenant_id=?
  `).get(tenantId);
  const overdueCount = db.prepare(`
    SELECT COUNT(*) AS cnt FROM gdpr_requests
    WHERE tenant_id=? AND status IN ('pending','processing')
      AND due_date < date('now')
  `).get(tenantId).cnt;
  db.close();
  return { ...row, overdue: overdueCount };
}

function _audit(db, tenantId, requestId, action, subject, actor, detail) {
  try {
    db.prepare('INSERT INTO gdpr_audit_trail(tenant_id,request_id,action,subject,actor,detail) VALUES(?,?,?,?,?,?)')
      .run(tenantId, requestId || null, action, subject || null, actor || null, detail || null);
  } catch {}
}

module.exports = {
  initGdprTables,
  createRequest, listRequests, getRequest,
  processDeleteRequest, processAccessRequest, rejectRequest,
  recordConsent, getConsents, checkConsent, getStats,
};
