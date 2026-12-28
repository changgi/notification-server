// src/workspace/workspaceService.js  (v25)
// 멀티 워크스페이스 — 팀·프로젝트별 격리된 환경 관리
// 각 워크스페이스는 독립적인 tenantId, 설정, 사용량 제한을 가짐
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const crypto   = require('crypto');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initWorkspaceTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS workspaces (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id  TEXT    UNIQUE NOT NULL,  -- ws_xxxx
      name          TEXT    NOT NULL,
      slug          TEXT    UNIQUE NOT NULL,  -- URL-friendly 식별자
      description   TEXT,
      owner_key     TEXT,                     -- 소유자 API Key (prefix)
      plan          TEXT    DEFAULT 'free',   -- free|starter|pro|enterprise
      -- 리소스 제한
      max_templates INTEGER DEFAULT 50,
      max_contacts  INTEGER DEFAULT 1000,
      max_daily_sends INTEGER DEFAULT 500,
      max_api_keys  INTEGER DEFAULT 5,
      -- 설정
      timezone      TEXT    DEFAULT 'Asia/Seoul',
      locale        TEXT    DEFAULT 'ko',
      logo_url      TEXT,
      color         TEXT    DEFAULT '#6c63ff',
      features      TEXT,              -- JSON 활성화된 기능 목록
      settings      TEXT,              -- JSON 커스텀 설정
      -- 상태
      status        TEXT    DEFAULT 'active',  -- active|suspended|deleted
      created_at    DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at    DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS workspace_members (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id TEXT    NOT NULL,
      email        TEXT    NOT NULL,
      role         TEXT    NOT NULL DEFAULT 'member', -- owner|admin|member|viewer
      invited_by   TEXT,
      joined_at    DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(workspace_id, email)
    );

    CREATE TABLE IF NOT EXISTS workspace_usage (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id TEXT    NOT NULL,
      period_key   TEXT    NOT NULL,    -- YYYY-MM
      templates_count INTEGER DEFAULT 0,
      contacts_count  INTEGER DEFAULT 0,
      sends_count     INTEGER DEFAULT 0,
      api_calls       INTEGER DEFAULT 0,
      updated_at      DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(workspace_id, period_key)
    );

    CREATE TABLE IF NOT EXISTS workspace_invitations (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id TEXT    NOT NULL,
      email        TEXT    NOT NULL,
      role         TEXT    DEFAULT 'member',
      token        TEXT    UNIQUE NOT NULL,
      invited_by   TEXT,
      expires_at   DATETIME,
      accepted_at  DATETIME,
      status       TEXT    DEFAULT 'pending',  -- pending|accepted|expired|cancelled
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_ws_slug   ON workspaces(slug);
    CREATE INDEX IF NOT EXISTS idx_wm_ws     ON workspace_members(workspace_id);
    CREATE INDEX IF NOT EXISTS idx_wi_token  ON workspace_invitations(token);
  `);
  db.close();
  logger.info('[Workspace] 테이블 초기화 완료');
}

// ── 워크스페이스 CRUD ─────────────────────────────────────────────
function listWorkspaces({ page = 1, limit = 30 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;
  const total = db.prepare("SELECT COUNT(*) AS cnt FROM workspaces WHERE status!='deleted'").get().cnt;
  const rows  = db.prepare("SELECT * FROM workspaces WHERE status!='deleted' ORDER BY created_at DESC LIMIT ? OFFSET ?").all(lim, off);
  db.close();
  return { data: rows.map(_parseWs), pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

function getWorkspace(workspaceId) {
  const db = getDb();
  const ws = db.prepare("SELECT * FROM workspaces WHERE workspace_id=? AND status!='deleted'").get(workspaceId);
  if (!ws) { db.close(); return null; }
  const members = db.prepare('SELECT * FROM workspace_members WHERE workspace_id=?').all(workspaceId);
  db.close();
  return { ..._parseWs(ws), members };
}

function getWorkspaceBySlug(slug) {
  const db = getDb();
  const ws = db.prepare('SELECT * FROM workspaces WHERE slug=?').get(slug);
  db.close();
  return ws ? _parseWs(ws) : null;
}

function createWorkspace({ name, slug, description, ownerKey, plan = 'free', timezone = 'Asia/Seoul', locale = 'ko', color = '#6c63ff', features = [], settings = {} }) {
  if (!name) throw new Error('name 필수');
  const cleanSlug = (slug || name).toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-');
  const wsId = 'ws_' + crypto.randomBytes(6).toString('hex');

  const db = getDb();
  const id = db.prepare(`
    INSERT INTO workspaces(workspace_id,name,slug,description,owner_key,plan,timezone,locale,color,features,settings)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)
  `).run(wsId, name, cleanSlug, description || null, ownerKey || null, plan, timezone, locale, color,
         JSON.stringify(features), JSON.stringify(settings)).lastInsertRowid;

  const ws = db.prepare('SELECT * FROM workspaces WHERE id=?').get(id);
  db.close();
  logger.info('[Workspace] 생성', { workspaceId: wsId, name });
  return _parseWs(ws);
}

function updateWorkspace(workspaceId, updates) {
  const db = getDb();
  const ws = db.prepare('SELECT * FROM workspaces WHERE workspace_id=?').get(workspaceId);
  if (!ws) { db.close(); return null; }
  const allowed = ['name','description','plan','timezone','locale','logo_url','color',
    'features','settings','status','max_templates','max_contacts','max_daily_sends','max_api_keys'];
  const sets = []; const vals = [];
  allowed.forEach(f => {
    const jk = f.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
    const v  = updates[jk] !== undefined ? updates[jk] : updates[f];
    if (v !== undefined) { sets.push(`${f}=?`); vals.push(typeof v === 'object' ? JSON.stringify(v) : v); }
  });
  sets.push('updated_at=?'); vals.push(new Date().toISOString());
  if (sets.length > 1) db.prepare(`UPDATE workspaces SET ${sets.join(',')} WHERE workspace_id=?`).run(...vals, workspaceId);
  const result = db.prepare('SELECT * FROM workspaces WHERE workspace_id=?').get(workspaceId);
  db.close();
  return _parseWs(result);
}

function deleteWorkspace(workspaceId) {
  const db = getDb();
  const r = db.prepare("UPDATE workspaces SET status='deleted', updated_at=? WHERE workspace_id=? AND status!='deleted'").run(new Date().toISOString(), workspaceId);
  db.close();
  if (!r.changes) throw new Error('워크스페이스 없음');
}

// ── 멤버 관리 ─────────────────────────────────────────────────────
function addMember(workspaceId, email, role = 'member', invitedBy = null) {
  const db = getDb();
  db.prepare(`
    INSERT INTO workspace_members(workspace_id,email,role,invited_by)
    VALUES(?,?,?,?)
    ON CONFLICT(workspace_id,email) DO UPDATE SET role=excluded.role
  `).run(workspaceId, email, role, invitedBy);
  db.close();
  return { workspaceId, email, role };
}

function removeMember(workspaceId, email) {
  const db = getDb();
  db.prepare('DELETE FROM workspace_members WHERE workspace_id=? AND email=?').run(workspaceId, email);
  db.close();
}

function updateMemberRole(workspaceId, email, role) {
  const db = getDb();
  db.prepare('UPDATE workspace_members SET role=? WHERE workspace_id=? AND email=?').run(role, workspaceId, email);
  db.close();
}

// ── 초대 ─────────────────────────────────────────────────────────
function inviteMember(workspaceId, email, role = 'member', invitedBy = null) {
  const db    = getDb();
  const token = crypto.randomBytes(24).toString('hex');
  const exp   = new Date(Date.now() + 7 * 86400000).toISOString();
  db.prepare(`
    INSERT INTO workspace_invitations(workspace_id,email,role,token,invited_by,expires_at)
    VALUES(?,?,?,?,?,?)
  `).run(workspaceId, email, role, token, invitedBy, exp);
  db.close();
  return { workspaceId, email, role, token, expiresAt: exp };
}

function acceptInvitation(token) {
  const db  = getDb();
  const inv = db.prepare("SELECT * FROM workspace_invitations WHERE token=? AND status='pending'").get(token);
  if (!inv) { db.close(); return null; }
  if (new Date(inv.expires_at) < new Date()) {
    db.prepare("UPDATE workspace_invitations SET status='expired' WHERE token=?").run(token);
    db.close();
    return { error: '만료된 초대' };
  }
  db.prepare("UPDATE workspace_invitations SET status='accepted', accepted_at=? WHERE token=?").run(new Date().toISOString(), token);
  addMember(inv.workspace_id, inv.email, inv.role, inv.invited_by);
  db.close();
  return { workspaceId: inv.workspace_id, email: inv.email, role: inv.role };
}

// ── 사용량 추적 ────────────────────────────────────────────────────
function recordUsage(workspaceId, type, count = 1) {
  const period = new Date().toISOString().slice(0, 7);
  const db     = getDb();
  const col    = { sends: 'sends_count', api: 'api_calls', templates: 'templates_count', contacts: 'contacts_count' }[type] || 'api_calls';
  db.prepare(`
    INSERT INTO workspace_usage(workspace_id,period_key,${col}) VALUES(?,?,?)
    ON CONFLICT(workspace_id,period_key) DO UPDATE SET ${col}=${col}+?, updated_at=CURRENT_TIMESTAMP
  `).run(workspaceId, period, count, count);
  db.close();
}

function getUsage(workspaceId) {
  const db     = getDb();
  const period = new Date().toISOString().slice(0, 7);
  const row    = db.prepare('SELECT * FROM workspace_usage WHERE workspace_id=? AND period_key=?').get(workspaceId, period);
  const ws     = db.prepare('SELECT * FROM workspaces WHERE workspace_id=?').get(workspaceId);
  db.close();
  if (!ws) return null;
  const usage = row || { sends_count: 0, templates_count: 0, contacts_count: 0, api_calls: 0 };
  return {
    workspaceId, period,
    usage: {
      sends    : usage.sends_count || 0,
      templates: usage.templates_count || 0,
      contacts : usage.contacts_count || 0,
      apiCalls : usage.api_calls || 0,
    },
    limits: {
      sends    : ws.max_daily_sends * 30,  // 월간 환산
      templates: ws.max_templates,
      contacts : ws.max_contacts,
      apiKeys  : ws.max_api_keys,
    },
    plan: ws.plan,
  };
}

// ── 통계 ─────────────────────────────────────────────────────────
function getStats() {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(*) AS total,
      SUM(status='active') AS active,
      SUM(status='suspended') AS suspended,
      COUNT(DISTINCT plan) AS plans
    FROM workspaces WHERE status!='deleted'
  `).get();
  const byPlan = db.prepare(`SELECT plan, COUNT(*) AS cnt FROM workspaces WHERE status='active' GROUP BY plan`).all();
  db.close();
  return { ...row, byPlan };
}

function _parseWs(w) {
  if (!w) return null;
  return { ...w, features: tryParse(w.features, []), settings: tryParse(w.settings, {}) };
}
function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initWorkspaceTables,
  listWorkspaces, getWorkspace, getWorkspaceBySlug, createWorkspace, updateWorkspace, deleteWorkspace,
  addMember, removeMember, updateMemberRole,
  inviteMember, acceptInvitation,
  recordUsage, getUsage, getStats,
};
