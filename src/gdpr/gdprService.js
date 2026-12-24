// src/gdpr/gdprService.js  (v21)
// GDPR 컴플라이언스 — 데이터 주체 권리 요청, 동의 관리, 삭제/이동/열람
'use strict';

const Database = require('better-sqlite3');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = path.join(__dirname, '../../data/notifications.db');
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

  // 1) send_logs — 수신자 익명화
  const logsUpdated = db.prepare(
    "UPDATE send_logs SET recipient='[DELETED]' WHERE tenant_id=? AND recipient=?"
  ).run(tenantId, subject).changes;
  results.logs_anonymized = logsUpdated;

  // 2) subscriptions 삭제
  const subDeleted = db.prepare(
    'DELETE FROM subscriptions WHERE tenant_id=? AND address=?'
  ).run(tenantId, subject).changes;
  results.subscriptions_deleted = subDeleted;

  // 3) contacts 삭제
  const contactsDeleted = db.prepare(
    'DELETE FROM contacts WHERE tenant_id=? AND address=?'
  ).run(tenantId, subject).changes;
  results.contacts_deleted = contactsDeleted;

  // 4) nc_notifications 삭제
  const notifDeleted = db.prepare(
    'DELETE FROM nc_notifications WHERE tenant_id=? AND recipient=?'
  ).run(tenantId, subject).changes;
  results.notifications_deleted = notifDeleted;

  // 5) delivery_reports 익명화
  const drUpdated = db.prepare(
    "UPDATE delivery_reports SET recipient='[DELETED]' WHERE tenant_id=? AND recipient=?"
  ).run(tenantId, subject).changes;
  results.delivery_reports_anonymized = drUpdated;

  // 6) personalization_profiles 삭제
  const profDeleted = db.prepare(
    'DELETE FROM personalization_profiles WHERE tenant_id=? AND identifier=?'
  ).run(tenantId, subject).changes;
  results.profiles_deleted = profDeleted;

  // 7) gdpr_consents 삭제
  db.prepare('DELETE FROM gdpr_consents WHERE tenant_id=? AND subject=?').run(tenantId, subject);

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
      'SELECT id,channel,status,created_at FROM send_logs WHERE tenant_id=? AND recipient=? LIMIT 1000'
    ).all(tenantId, subject),
    subscriptions: db.prepare(
      'SELECT channel,category,status,opt_in_at,opt_out_at FROM subscriptions WHERE tenant_id=? AND address=?'
    ).all(tenantId, subject),
    contacts: db.prepare(
      'SELECT name,channel,address FROM contacts WHERE tenant_id=? AND address=?'
    ).all(tenantId, subject),
    consents: db.prepare(
      'SELECT purpose,granted,granted_at,revoked_at FROM gdpr_consents WHERE tenant_id=? AND subject=?'
    ).all(tenantId, subject),
  };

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
