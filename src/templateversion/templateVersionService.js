// src/templateversion/templateVersionService.js  (v20)
// 템플릿 버전 관리 — 변경 이력, diff, 롤백, 승인 워크플로우
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initVersionTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS template_versions (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      template_id  INTEGER NOT NULL,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      version      INTEGER NOT NULL DEFAULT 1,
      name         TEXT    NOT NULL,
      channel      TEXT,
      subject      TEXT,
      body         TEXT,
      variables    TEXT,
      change_note  TEXT,                  -- 변경 사유
      status       TEXT    DEFAULT 'draft',  -- draft|pending_review|approved|rejected|archived
      is_current   INTEGER DEFAULT 0,    -- 1 = 현재 활성 버전
      created_by   TEXT    DEFAULT 'api',
      reviewed_by  TEXT,
      reviewed_at  DATETIME,
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(template_id, version)
    );

    CREATE TABLE IF NOT EXISTS template_approvals (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      version_id   INTEGER NOT NULL REFERENCES template_versions(id) ON DELETE CASCADE,
      action       TEXT    NOT NULL,      -- approve|reject|request_changes
      actor        TEXT,
      comment      TEXT,
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_tv_template ON template_versions(template_id);
    CREATE INDEX IF NOT EXISTS idx_tv_status   ON template_versions(status);
    CREATE INDEX IF NOT EXISTS idx_ta_version  ON template_approvals(version_id);
  `);
  db.close();
  logger.info('[TemplateVersion] 테이블 초기화 완료');
}

// ── 버전 이력 조회 ─────────────────────────────────────────────────
function listVersions(templateId, { page = 1, limit = 20 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;
  const total = db.prepare('SELECT COUNT(*) AS cnt FROM template_versions WHERE template_id=?').get(templateId).cnt;
  const rows  = db.prepare(`
    SELECT * FROM template_versions WHERE template_id=?
    ORDER BY version DESC LIMIT ? OFFSET ?
  `).all(templateId, lim, off);
  db.close();
  return { data: rows, pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

function getVersion(id) {
  const db = getDb();
  const v  = db.prepare('SELECT * FROM template_versions WHERE id=?').get(id);
  if (!v) { db.close(); return null; }
  const approvals = db.prepare('SELECT * FROM template_approvals WHERE version_id=? ORDER BY created_at').all(id);
  db.close();
  return { ...v, approvals };
}

function getCurrentVersion(templateId) {
  const db = getDb();
  const v  = db.prepare('SELECT * FROM template_versions WHERE template_id=? AND is_current=1').get(templateId);
  db.close();
  return v || null;
}

// ── 새 버전 생성 ──────────────────────────────────────────────────
/**
 * 기존 템플릿을 수정할 때 새 버전 자동 생성
 */
function createVersion(templateId, { tenantId = 'default', name, channel, subject, body, content,
  variables, changeNote, changeLog, createdBy = 'api', autoApprove = false }) {
  const db = getDb();

  // 템플릿 API 와 같은 이름(content)도 받고, 생략한 항목은 현재 템플릿에서 가져온다
  const tpl = db.prepare('SELECT * FROM templates WHERE id=? AND tenant_id=?').get(templateId, tenantId);
  if (!tpl) { db.close(); throw new Error('템플릿 없음'); }
  body       = body ?? content;
  changeNote = changeNote ?? changeLog;
  name       = name || tpl.name;
  channel    = channel || tpl.type;
  subject    = subject ?? tpl.subject;
  if (!body) { db.close(); throw new Error('content 필수'); }

  // 현재 최신 버전 번호
  const latest = db.prepare('SELECT MAX(version) AS v FROM template_versions WHERE template_id=?').get(templateId);
  const nextVer = (latest?.v || 0) + 1;

  const id = db.prepare(`
    INSERT INTO template_versions
      (template_id,tenant_id,version,name,channel,subject,body,variables,change_note,status,created_by)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    templateId, tenantId, nextVer, name, channel || null,
    subject || null, body || null,
    variables ? JSON.stringify(variables) : null,
    changeNote || null,
    autoApprove ? 'approved' : 'draft',
    createdBy,
  ).lastInsertRowid;

  if (autoApprove) {
    _setCurrentVersion(db, templateId, id);
  }

  const ver = db.prepare('SELECT * FROM template_versions WHERE id=?').get(id);
  db.close();
  return ver;
}

// ── 승인 워크플로우 ────────────────────────────────────────────────
function submitForReview(versionId, actor) {
  const db = getDb();
  if (!db.prepare('SELECT 1 FROM template_versions WHERE id=?').get(versionId)) { db.close(); throw new Error('버전 없음'); }
  db.prepare("UPDATE template_versions SET status='pending_review' WHERE id=?").run(versionId);
  db.prepare('INSERT INTO template_approvals(version_id,action,actor) VALUES(?,?,?)')
    .run(versionId, 'request_review', actor || 'api');
  const v = db.prepare('SELECT * FROM template_versions WHERE id=?').get(versionId);
  db.close();
  return v;
}

function approveVersion(versionId, { actor, comment } = {}) {
  const db  = getDb();
  const ver = db.prepare('SELECT * FROM template_versions WHERE id=?').get(versionId);
  if (!ver) { db.close(); return null; }

  const now = new Date().toISOString();
  db.prepare(`
    UPDATE template_versions SET status='approved', reviewed_by=?, reviewed_at=? WHERE id=?
  `).run(actor || 'admin', now, versionId);

  db.prepare('INSERT INTO template_approvals(version_id,action,actor,comment) VALUES(?,?,?,?)')
    .run(versionId, 'approve', actor || 'admin', comment || null);

  _setCurrentVersion(db, ver.template_id, versionId);

  // templates 테이블도 최신 내용으로 업데이트
  if (ver.name || ver.body || ver.subject) {
    db.prepare(`
      UPDATE templates SET
        name    = COALESCE(?, name),
        subject = COALESCE(?, subject),
        content = COALESCE(?, content)
      WHERE id=?
    `).run(ver.name, ver.subject, ver.body, ver.template_id);
  }

  const result = db.prepare('SELECT * FROM template_versions WHERE id=?').get(versionId);
  db.close();
  logger.info('[TemplateVersion] 버전 승인', { versionId, templateId: ver.template_id });
  return result;
}

function rejectVersion(versionId, { actor, comment } = {}) {
  const db = getDb();
  if (!db.prepare('SELECT 1 FROM template_versions WHERE id=?').get(versionId)) { db.close(); throw new Error('버전 없음'); }
  db.prepare("UPDATE template_versions SET status='rejected', reviewed_by=?, reviewed_at=? WHERE id=?")
    .run(actor || 'admin', new Date().toISOString(), versionId);
  db.prepare('INSERT INTO template_approvals(version_id,action,actor,comment) VALUES(?,?,?,?)')
    .run(versionId, 'reject', actor || 'admin', comment || null);
  const v = db.prepare('SELECT * FROM template_versions WHERE id=?').get(versionId);
  db.close();
  return v;
}

// ── 롤백 ─────────────────────────────────────────────────────────
function rollback(templateId, targetVersionId, { actor, changeNote } = {}) {
  const db  = getDb();
  const target = db.prepare('SELECT * FROM template_versions WHERE id=? AND template_id=?').get(targetVersionId, templateId);
  if (!target) { db.close(); throw new Error('버전 없음'); }

  // 롤백 = 해당 버전 내용으로 새 버전 생성 후 승인
  const latest = db.prepare('SELECT MAX(version) AS v FROM template_versions WHERE template_id=?').get(templateId);
  const nextVer = (latest?.v || 0) + 1;

  const id = db.prepare(`
    INSERT INTO template_versions
      (template_id,tenant_id,version,name,channel,subject,body,variables,change_note,status,created_by)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    templateId, target.tenant_id, nextVer,
    target.name, target.channel, target.subject, target.body, target.variables,
    changeNote || `v${target.version}으로 롤백`,
    'approved', actor || 'system',
  ).lastInsertRowid;

  _setCurrentVersion(db, templateId, id);

  db.prepare('UPDATE templates SET name=COALESCE(?,name), subject=COALESCE(?,subject), content=COALESCE(?,content) WHERE id=?')
    .run(target.name, target.subject, target.body, templateId);

  const result = db.prepare('SELECT * FROM template_versions WHERE id=?').get(id);
  db.close();
  logger.info('[TemplateVersion] 롤백 완료', { templateId, fromVersion: target.version, newVersion: nextVer });
  return result;
}

// ── diff ─────────────────────────────────────────────────────────
/**
 * 두 버전 간 변경 내용 비교
 */
function diff(versionId1, versionId2) {
  const db = getDb();
  const v1 = db.prepare('SELECT * FROM template_versions WHERE id=?').get(versionId1);
  const v2 = db.prepare('SELECT * FROM template_versions WHERE id=?').get(versionId2);
  db.close();
  if (!v1 || !v2) throw new Error('버전 없음');

  const fields   = ['name', 'channel', 'subject', 'body', 'variables'];
  const changes  = [];
  fields.forEach(f => {
    const old = v1[f] || '';
    const nw  = v2[f] || '';
    if (old !== nw) {
      changes.push({
        field   : f,
        old     : old.length > 200 ? old.slice(0, 200) + '...' : old,
        new     : nw.length  > 200 ? nw.slice(0, 200)  + '...' : nw,
        changed : true,
      });
    }
  });
  return {
    version1: { id: v1.id, version: v1.version, status: v1.status, createdAt: v1.created_at },
    version2: { id: v2.id, version: v2.version, status: v2.status, createdAt: v2.created_at },
    changes,
    summary: `${changes.length}개 필드 변경`,
  };
}

// ── 통계 ─────────────────────────────────────────────────────────
function getVersionStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(*) AS total,
      SUM(status='draft')          AS drafts,
      SUM(status='pending_review') AS pending,
      SUM(status='approved')       AS approved,
      SUM(status='rejected')       AS rejected,
      COUNT(DISTINCT template_id)  AS templates_with_versions
    FROM template_versions WHERE tenant_id=?
  `).get(tenantId);
  db.close();
  return row;
}

function _setCurrentVersion(db, templateId, newVersionId) {
  db.prepare('UPDATE template_versions SET is_current=0 WHERE template_id=?').run(templateId);
  db.prepare('UPDATE template_versions SET is_current=1 WHERE id=?').run(newVersionId);
  // 현재 버전의 내용이 실제 발송에 쓰이는 템플릿에 반영되어야 한다 (승인만 하고 발송은 옛 내용으로 나가지 않게)
  const v = db.prepare('SELECT subject, body FROM template_versions WHERE id=?').get(newVersionId);
  if (v) db.prepare('UPDATE templates SET subject=COALESCE(?,subject), content=COALESCE(?,content) WHERE id=?').run(v.subject, v.body, templateId);
}

module.exports = {
  initVersionTables,
  listVersions, getVersion, getCurrentVersion,
  createVersion, submitForReview, approveVersion, rejectVersion,
  rollback, diff, getVersionStats,
};
