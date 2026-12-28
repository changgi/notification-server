// src/contacts/contactService.js — 연락처·그룹 관리 (v10)
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
function getDb() { return new Database(DB_PATH); }
function tryParse(str, fb = {}) { try { return JSON.parse(str); } catch { return fb; } }

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initContactTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS contacts (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id  TEXT    NOT NULL DEFAULT 'default',
      address    TEXT    NOT NULL,
      channel    TEXT    NOT NULL DEFAULT 'EMAIL',
      name       TEXT,
      variables  TEXT    DEFAULT '{}',
      is_active  INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(tenant_id, address, channel)
    );
    CREATE TABLE IF NOT EXISTS contact_groups (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id   TEXT    NOT NULL DEFAULT 'default',
      name        TEXT    NOT NULL,
      description TEXT,
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(tenant_id, name)
    );
    CREATE TABLE IF NOT EXISTS contact_group_members (
      group_id   INTEGER NOT NULL REFERENCES contact_groups(id) ON DELETE CASCADE,
      contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
      added_at   DATETIME DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(group_id, contact_id)
    );
    CREATE INDEX IF NOT EXISTS idx_contacts_tenant  ON contacts(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_contacts_channel ON contacts(channel);
    CREATE INDEX IF NOT EXISTS idx_cg_tenant        ON contact_groups(tenant_id);
  `);
  db.close();
  logger.info('[Contact] 테이블 초기화 완료');
}

// ── 연락처 목록 ────────────────────────────────────────────────────
function listContacts({ tenantId='default', channel, search, page=1, limit=50, active } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(200, Math.max(1, parseInt(limit)));
  const off = (pg - 1) * lim;

  const where  = ['c.tenant_id = ?'];
  const params = [tenantId];
  if (channel)          { where.push('c.channel = ?'); params.push(channel.toUpperCase()); }
  if (active !== undefined) { where.push('c.is_active = ?'); params.push(active ? 1 : 0); }
  if (search)           { where.push('(c.address LIKE ? OR c.name LIKE ?)'); params.push(`%${search}%`, `%${search}%`); }

  const ws    = where.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS cnt FROM contacts c WHERE ${ws}`).get(...params).cnt;
  const rows  = db.prepare(`
    SELECT c.*, GROUP_CONCAT(cg.name, ', ') AS groups
    FROM contacts c
    LEFT JOIN contact_group_members cgm ON cgm.contact_id = c.id
    LEFT JOIN contact_groups cg         ON cg.id = cgm.group_id
    WHERE ${ws}
    GROUP BY c.id ORDER BY c.created_at DESC LIMIT ? OFFSET ?
  `).all(...params, lim, off);
  db.close();
  return {
    data: rows.map(r => ({ ...r, variables: tryParse(r.variables, {}) })),
    pagination: { page:pg, limit:lim, total, totalPages:Math.ceil(total/lim) },
  };
}

function getContact(id) {
  const db = getDb();
  const r  = db.prepare('SELECT * FROM contacts WHERE id = ?').get(id);
  db.close();
  return r ? { ...r, variables: tryParse(r.variables, {}) } : null;
}

function upsertContact({ tenantId='default', address, channel='EMAIL', name, variables={} }) {
  if (!address) throw new Error('address 필수');
  const db  = getDb();
  const key = { tenant: tenantId, addr: address.toLowerCase(), ch: channel.toUpperCase() };
  const ex  = db.prepare('SELECT id FROM contacts WHERE tenant_id=? AND address=? AND channel=?')
                .get(key.tenant, key.addr, key.ch);
  let id;
  if (ex) {
    db.prepare('UPDATE contacts SET name=?,variables=?,is_active=1,updated_at=CURRENT_TIMESTAMP WHERE id=?')
      .run(name||null, JSON.stringify(variables), ex.id);
    id = ex.id;
  } else {
    id = db.prepare('INSERT INTO contacts(tenant_id,address,channel,name,variables) VALUES(?,?,?,?,?)')
           .run(key.tenant, key.addr, key.ch, name||null, JSON.stringify(variables)).lastInsertRowid;
  }
  const contact = db.prepare('SELECT * FROM contacts WHERE id=?').get(id);
  db.close();
  return { ...contact, variables: tryParse(contact.variables, {}) };
}

function deactivateContact(id) {
  const db = getDb();
  db.prepare('UPDATE contacts SET is_active=0,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(id);
  db.close();
}

function importContactsCsv(csvText, { tenantId='default' } = {}) {
  const lines   = csvText.split('\n').map(l => l.trim()).filter(Boolean);
  if (!lines.length) throw new Error('CSV가 비어 있습니다');
  const headers = lines[0].split(',').map(h => h.trim().toLowerCase().replace(/"/g, ''));
  let addrIdx   = headers.indexOf('address');
  if (addrIdx < 0) addrIdx = headers.indexOf('recipient');
  if (addrIdx < 0) throw new Error('CSV에 address 또는 recipient 열이 필요합니다');
  const chIdx   = headers.indexOf('channel');
  const nameIdx = headers.indexOf('name');
  const varKeys = headers.filter((_, i) => i !== addrIdx && i !== chIdx && i !== nameIdx);

  let imported = 0, skipped = 0;
  const errors = [];
  for (let i = 1; i < lines.length; i++) {
    const cols    = lines[i].split(',').map(c => c.trim().replace(/"/g, ''));
    const address = cols[addrIdx];
    if (!address) { skipped++; continue; }
    const channel   = chIdx >= 0 && cols[chIdx] ? cols[chIdx].toUpperCase() : 'EMAIL';
    const name      = nameIdx >= 0 ? cols[nameIdx] : null;
    const variables = {};
    varKeys.forEach(k => { const idx = headers.indexOf(k); if (cols[idx]) variables[k] = cols[idx]; });
    try { upsertContact({ tenantId, address, channel, name, variables }); imported++; }
    catch(e) { errors.push({ row:i+1, address, error:e.message }); skipped++; }
  }
  return { imported, skipped, errors };
}

// ── 그룹 ───────────────────────────────────────────────────────────
function listGroups(tenantId = 'default') {
  const db = getDb();
  const r  = db.prepare(`
    SELECT cg.*, COUNT(cgm.contact_id) AS member_count
    FROM contact_groups cg
    LEFT JOIN contact_group_members cgm ON cgm.group_id = cg.id
    WHERE cg.tenant_id = ?
    GROUP BY cg.id ORDER BY cg.name
  `).all(tenantId);
  db.close();
  return r;
}

function createGroup({ tenantId='default', name, description }) {
  if (!name) throw new Error('name 필수');
  const db = getDb();
  const id = db.prepare('INSERT INTO contact_groups(tenant_id,name,description) VALUES(?,?,?)')
               .run(tenantId, name, description||null).lastInsertRowid;
  const g  = db.prepare('SELECT * FROM contact_groups WHERE id=?').get(id);
  db.close();
  return g;
}

function deleteGroup(id) {
  const db = getDb();
  db.prepare('DELETE FROM contact_groups WHERE id=?').run(id);
  db.close();
}

/**
 * 그룹에 연락처를 넣는다. 그룹과 같은 테넌트의 연락처만 들어간다.
 * (이전에는 번호만 맞으면 다른 테넌트의 연락처도 들어가, 그룹 구성원 조회로 남의 주소를 읽을 수 있었다)
 * @returns {number} 실제로 들어간(이미 있던 것 포함) 연락처 수
 */
function addContactsToGroup(groupId, contactIds, tenantId) {
  const db = getDb();
  const group = db.prepare('SELECT tenant_id FROM contact_groups WHERE id=?').get(groupId);
  if (!group || (tenantId && group.tenant_id !== tenantId)) { db.close(); return 0; }
  const own = db.prepare('SELECT id FROM contacts WHERE id=? AND tenant_id=?');
  const st  = db.prepare('INSERT OR IGNORE INTO contact_group_members(group_id,contact_id) VALUES(?,?)');
  let added = 0;
  db.transaction(ids => ids.forEach(cid => {
    const id = Number(cid);
    if (!Number.isInteger(id) || !own.get(id, group.tenant_id)) return;
    st.run(groupId, id);
    added++;
  }))(contactIds);
  db.close();
  return added;
}

function removeContactFromGroup(groupId, contactId) {
  const db = getDb();
  db.prepare('DELETE FROM contact_group_members WHERE group_id=? AND contact_id=?').run(groupId, contactId);
  db.close();
}

/**
 * 그룹의 수신자 목록.
 * tenantId 를 주면 그 테넌트의 그룹일 때만 돌려준다 — 요청 본문에 적힌 그룹 번호(예약·A/B 테스트의 groupIds)는
 * 경로의 소유권 검사를 거치지 않으므로 여기서 확인한다.
 * 그룹과 테넌트가 다른 연락처(이전 버전에서 섞여 들어간 것)는 항상 제외한다.
 */
function getGroupRecipients(groupId, tenantId) {
  const db = getDb();
  const r  = db.prepare(`
    SELECT c.address AS recipient, c.channel, c.name, c.variables
    FROM contact_group_members cgm
    JOIN contact_groups cg ON cg.id = cgm.group_id
    JOIN contacts c ON c.id = cgm.contact_id AND c.tenant_id = cg.tenant_id
    WHERE cgm.group_id = ? AND c.is_active = 1 AND (? IS NULL OR cg.tenant_id = ?)
  `).all(groupId, tenantId || null, tenantId || null);
  db.close();
  return r.map(x => ({ ...x, variables: tryParse(x.variables, {}) }));
}


/**
 * 여러 그룹 수신자 통합 (중복 제거)
 * @param {number[]} groupIds
 * @param {string} channel  EMAIL|SMS|KAKAO
 */
function groupsToRecipients(groupIds, channel = 'EMAIL', tenantId) {
  const seen = new Set();
  const out  = [];
  groupIds.forEach(gid => {
    getGroupRecipients(Number(gid), tenantId).forEach(r => {
      if (r.channel.toUpperCase() !== channel.toUpperCase()) return;
      if (seen.has(r.recipient)) return;
      seen.add(r.recipient);
      out.push(r);
    });
  });
  return out;
}

module.exports = {
  initContactTables,
  listContacts, getContact, upsertContact, deactivateContact, importContactsCsv,
  listGroups, createGroup, deleteGroup,
  addContactsToGroup, removeContactFromGroup, getGroupRecipients, groupsToRecipients,
};
