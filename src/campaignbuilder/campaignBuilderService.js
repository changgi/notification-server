// src/campaignbuilder/campaignBuilderService.js  (v31)
// 멀티채널 자동화 캠페인 빌더
// 트리거 → 조건 분기 → 채널 발송 → 대기 → 반복 을 그래프 형태로 정의
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const crypto   = require('crypto');
const logger   = require('../utils/logger');
const { safeFetch } = require('../utils/safeFetch');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initCampaignBuilderTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS cb_campaigns (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      campaign_id  TEXT    UNIQUE NOT NULL,
      name         TEXT    NOT NULL,
      description  TEXT,
      goal         TEXT    DEFAULT 'engagement',   -- engagement|conversion|retention|reactivation
      -- 트리거 정의
      trigger_type TEXT    NOT NULL DEFAULT 'event',  -- event|schedule|segment|manual
      trigger_config TEXT  NOT NULL DEFAULT '{}',  -- JSON 트리거 설정
      -- 노드 그래프 (JSON 배열)
      nodes        TEXT    NOT NULL DEFAULT '[]',  -- [{id,type,config,next,nextOnFail}]
      -- 통계
      enrolled     INTEGER DEFAULT 0,
      completed    INTEGER DEFAULT 0,
      converted    INTEGER DEFAULT 0,
      -- 상태
      status       TEXT    NOT NULL DEFAULT 'draft', -- draft|active|paused|completed|archived
      start_at     DATETIME,
      end_at       DATETIME,
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS cb_enrollments (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      campaign_id  TEXT    NOT NULL,
      recipient    TEXT    NOT NULL,
      current_node TEXT,               -- 현재 실행 중인 노드 ID
      variables    TEXT,               -- JSON 개인화 변수
      status       TEXT    DEFAULT 'active',  -- active|completed|failed|exited
      enrolled_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
      completed_at DATETIME,
      UNIQUE(campaign_id, recipient)
    );

    CREATE TABLE IF NOT EXISTS cb_execution_log (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      enrollment_id INTEGER NOT NULL,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      node_id      TEXT    NOT NULL,
      node_type    TEXT,
      result       TEXT,              -- JSON 실행 결과
      status       TEXT    DEFAULT 'ok',  -- ok|skip|fail
      executed_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_cbc_tenant  ON cb_campaigns(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_cbe_camp    ON cb_enrollments(campaign_id);
    CREATE INDEX IF NOT EXISTS idx_cbe_recip   ON cb_enrollments(recipient);
    CREATE INDEX IF NOT EXISTS idx_cbel_enroll ON cb_execution_log(enrollment_id);
  `);
  db.close();
  logger.info('[CampaignBuilder] 테이블 초기화 완료');
}

// ── 노드 타입 정의 ────────────────────────────────────────────────
const NODE_TYPES = {
  send_email  : { label: '이메일 발송',    icon: '📧', config: ['templateId','subject','channel'] },
  send_sms    : { label: 'SMS 발송',       icon: '💬', config: ['content'] },
  send_push   : { label: '인앱 알림',      icon: '🔔', config: ['title','body','type'] },
  wait        : { label: '대기',           icon: '⏳', config: ['delaySec','delayUnit'] },
  condition   : { label: '조건 분기',      icon: '🔀', config: ['field','op','value'] },
  update_var  : { label: '변수 업데이트',  icon: '✏️',  config: ['variable','value'] },
  add_tag     : { label: '태그 추가',      icon: '🏷',  config: ['tag'] },
  exit        : { label: '종료',           icon: '🚪', config: [] },
  ab_split    : { label: 'A/B 분기',       icon: '⚡', config: ['splitPct'] },
  webhook     : { label: '웹훅 발송',      icon: '🔗', config: ['url','method'] },
};

// ── 캠페인 CRUD ───────────────────────────────────────────────────
function listCampaigns({ tenantId = 'default', status, page = 1, limit = 20 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;
  const where  = status ? 'WHERE tenant_id=? AND status=?' : 'WHERE tenant_id=?';
  const params = status ? [tenantId, status] : [tenantId];
  const total  = db.prepare(`SELECT COUNT(*) AS cnt FROM cb_campaigns ${where}`).get(...params).cnt;
  const rows   = db.prepare(`SELECT * FROM cb_campaigns ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`).all(...params, lim, off);
  db.close();
  return { data: rows.map(_parseCampaign), pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

function getCampaign(campaignId) {
  const db = getDb();
  const c  = db.prepare('SELECT * FROM cb_campaigns WHERE campaign_id=?').get(campaignId);
  db.close();
  return c ? _parseCampaign(c) : null;
}

function createCampaign({ tenantId = 'default', name, description, goal = 'engagement',
  triggerType = 'manual', triggerConfig = {}, nodes = [] }) {
  if (!name) throw new Error('name 필수');
  const campaignId = 'camp_' + crypto.randomBytes(6).toString('hex');
  const db         = getDb();
  db.prepare(`
    INSERT INTO cb_campaigns(tenant_id,campaign_id,name,description,goal,trigger_type,trigger_config,nodes)
    VALUES(?,?,?,?,?,?,?,?)
  `).run(tenantId, campaignId, name, description || null, goal, triggerType,
         JSON.stringify(triggerConfig), JSON.stringify(nodes));
  const c = db.prepare('SELECT * FROM cb_campaigns WHERE campaign_id=?').get(campaignId);
  db.close();
  return _parseCampaign(c);
}

function updateCampaign(campaignId, updates) {
  const db = getDb();
  const c  = db.prepare('SELECT * FROM cb_campaigns WHERE campaign_id=?').get(campaignId);
  if (!c) { db.close(); return null; }
  const allowed = ['name','description','goal','trigger_type','trigger_config','nodes','status','start_at','end_at'];
  const sets = []; const vals = [];
  allowed.forEach(f => {
    const jk = f.replace(/_([a-z])/g, (_, k) => k.toUpperCase());
    const v  = updates[jk] !== undefined ? updates[jk] : updates[f];
    if (v !== undefined) { sets.push(`${f}=?`); vals.push(typeof v === 'object' ? JSON.stringify(v) : v); }
  });
  sets.push('updated_at=?'); vals.push(new Date().toISOString());
  if (sets.length > 1) db.prepare(`UPDATE cb_campaigns SET ${sets.join(',')} WHERE campaign_id=?`).run(...vals, campaignId);
  const result = db.prepare('SELECT * FROM cb_campaigns WHERE campaign_id=?').get(campaignId);
  db.close();
  return _parseCampaign(result);
}

// ── 수신자 등록 & 실행 ────────────────────────────────────────────
function enroll(campaignId, recipient, variables = {}, tenantId = 'default') {
  const camp = getCampaign(campaignId);
  if (!camp || camp.status !== 'active') return { enrolled: false, reason: camp ? `캠페인 상태: ${camp.status}` : '캠페인 없음' };

  const db = getDb();
  const existing = db.prepare('SELECT id FROM cb_enrollments WHERE campaign_id=? AND recipient=?').get(campaignId, recipient);
  if (existing) { db.close(); return { enrolled: false, reason: '이미 등록됨' }; }

  const firstNode = camp.nodes?.[0]?.id;
  const id = db.prepare(`
    INSERT INTO cb_enrollments(tenant_id,campaign_id,recipient,current_node,variables,status)
    VALUES(?,?,?,?,?,'active')
  `).run(tenantId, campaignId, recipient, firstNode || null, JSON.stringify(variables)).lastInsertRowid;

  // 통계 업데이트
  db.prepare('UPDATE cb_campaigns SET enrolled=enrolled+1 WHERE campaign_id=?').run(campaignId);
  db.close();

  // 즉시 첫 노드 실행
  setImmediate(() => executeNextNode(id, tenantId).catch(() => {}));

  return { enrolled: true, enrollmentId: id, startNode: firstNode };
}

async function executeNextNode(enrollmentId, tenantId = 'default') {
  const db  = getDb();
  const enr = db.prepare('SELECT * FROM cb_enrollments WHERE id=?').get(enrollmentId);
  if (!enr || enr.status !== 'active') { db.close(); return; }

  const camp = db.prepare('SELECT * FROM cb_campaigns WHERE campaign_id=?').get(enr.campaign_id);
  db.close();
  if (!camp) return;

  const nodes    = tryParse(camp.nodes, []);
  const node     = nodes.find(n => n.id === enr.current_node);
  if (!node) {
    // 캠페인 완료
    const db2 = getDb();
    db2.prepare("UPDATE cb_enrollments SET status='completed', completed_at=CURRENT_TIMESTAMP WHERE id=?").run(enrollmentId);
    db2.prepare('UPDATE cb_campaigns SET completed=completed+1 WHERE campaign_id=?').run(enr.campaign_id);
    db2.close();
    return;
  }

  let status = 'ok', result = {}, nextNodeId = node.next;
  const variables = tryParse(enr.variables, {});

  try {
    switch (node.type) {
      case 'send_email': {
        const tplSvc  = require('../templates/templateEngine');
        const subject = tplSvc.render(node.config?.subject || '캠페인 알림', variables);
        const body    = tplSvc.render(node.config?.content || node.config?.html || node.config?.subject || '', variables);
        const sent = await require('../services/dispatch').dispatch({ channel: 'EMAIL', to: enr.recipient, subject, html: body, content: body });
        if (!sent.ok) throw new Error(sent.error);       // 수신거부·한도 초과·전송 실패 → 이 노드는 실패로 기록된다
        result = { sent: true, channel: 'EMAIL', logId: sent.logId };
        break;
      }
      case 'send_sms': {
        const tplSvc  = require('../templates/templateEngine');
        const content = tplSvc.render(node.config?.content || '', variables);
        const sent = await require('../services/dispatch').dispatch({ channel: 'SMS', to: enr.recipient, content });
        if (!sent.ok) throw new Error(sent.error);
        result = { sent: true, channel: 'SMS', logId: sent.logId };
        break;
      }
      case 'send_push': {
        const cv2 = require('../notifcenterv2/centerV2Service');
        cv2.push({ tenantId, recipient: enr.recipient, title: node.config?.title || '알림', body: node.config?.body || '', type: node.config?.type || 'info' });
        result = { sent: true, channel: 'INAPP' };
        break;
      }
      case 'wait': {
        const sec = _waitSec(node.config);
        if (sec > 0) {
          setTimeout(() => executeNextNode(enrollmentId, tenantId).catch(() => {}), sec * 1000);
          _logExecution(enrollmentId, tenantId, node.id, node.type, { waitSec: sec }, 'ok');
          return; // 대기 후 재개
        }
        break;
      }
      case 'condition': {
        const { field, op, value } = node.config || {};
        const fieldVal = variables[field];
        const pass     = _evalOp(fieldVal, op, value);
        nextNodeId     = pass ? node.next : node.nextOnFail;
        result         = { condition: pass, field, op, value };
        break;
      }
      case 'ab_split': {
        const pct = node.config?.splitPct || 50;
        nextNodeId  = Math.random() * 100 < pct ? node.next : node.nextOnFail;
        result      = { variant: nextNodeId === node.next ? 'A' : 'B' };
        break;
      }
      case 'update_var': {
        variables[node.config?.variable] = node.config?.value;
        const db2 = getDb();
        db2.prepare('UPDATE cb_enrollments SET variables=? WHERE id=?').run(JSON.stringify(variables), enrollmentId);
        db2.close();
        result = { updated: node.config?.variable };
        break;
      }
      case 'webhook': {
        const res = await safeFetch(node.config?.url, { method: node.config?.method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ recipient: enr.recipient, variables, campaignId: enr.campaign_id }) });
        result = { status: res.status };
        break;
      }
      case 'exit':
        status = 'ok';
        nextNodeId = null;
        break;
    }
  } catch (err) {
    status     = 'fail';
    result     = { error: err.message };
    nextNodeId = node.nextOnFail || null;
    logger.warn('[CampaignBuilder] 노드 실행 실패', { enrollmentId, nodeId: node.id, error: err.message });
  }

  _logExecution(enrollmentId, tenantId, node.id, node.type, result, status);

  // 다음 노드로 이동
  const db2 = getDb();
  db2.prepare('UPDATE cb_enrollments SET current_node=? WHERE id=?').run(nextNodeId || null, enrollmentId);
  db2.close();

  if (nextNodeId) {
    setImmediate(() => executeNextNode(enrollmentId, tenantId).catch(() => {}));
  } else {
    const db3 = getDb();
    db3.prepare("UPDATE cb_enrollments SET status='completed', completed_at=CURRENT_TIMESTAMP WHERE id=?").run(enrollmentId);
    db3.prepare('UPDATE cb_campaigns SET completed=completed+1 WHERE campaign_id=?').run(enr.campaign_id);
    db3.close();
  }
}

// ── 통계 ─────────────────────────────────────────────────────────
function getCampaignStats(campaignId) {
  const db = getDb();
  const c  = db.prepare('SELECT * FROM cb_campaigns WHERE campaign_id=?').get(campaignId);
  if (!c) { db.close(); return null; }
  const byStatus = db.prepare('SELECT status, COUNT(*) AS cnt FROM cb_enrollments WHERE campaign_id=? GROUP BY status').all(campaignId);
  const nodeStats = db.prepare('SELECT node_type, status, COUNT(*) AS cnt FROM cb_execution_log WHERE enrollment_id IN (SELECT id FROM cb_enrollments WHERE campaign_id=?) GROUP BY node_type, status').all(campaignId);
  db.close();
  const statusMap = {};
  byStatus.forEach(s => { statusMap[s.status] = s.cnt; });
  return { campaignId, enrolled: c.enrolled, completed: c.completed, converted: c.converted, conversionRate: c.enrolled > 0 ? +((c.converted / c.enrolled) * 100).toFixed(2) : 0, byStatus: statusMap, nodeStats };
}

function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(*) AS total, SUM(status='active') AS active,
      SUM(status='draft') AS drafts, SUM(enrolled) AS total_enrolled,
      SUM(completed) AS total_completed, SUM(converted) AS total_converted
    FROM cb_campaigns WHERE tenant_id=?
  `).get(tenantId);
  db.close();
  return { ...row, nodeTypes: Object.keys(NODE_TYPES) };
}

// ── 유틸 ─────────────────────────────────────────────────────────
function _waitSec({ delaySec, delayUnit, delayValue } = {}) {
  if (delaySec) return parseInt(delaySec);
  const v   = parseInt(delayValue || 1);
  const mul = { seconds: 1, minutes: 60, hours: 3600, days: 86400 }[delayUnit] || 1;
  return v * mul;
}

function _evalOp(val, op, expected) {
  switch (op) {
    case 'eq':       return String(val) === String(expected);
    case 'neq':      return String(val) !== String(expected);
    case 'gt':       return Number(val) > Number(expected);
    case 'lt':       return Number(val) < Number(expected);
    case 'contains': return String(val || '').includes(String(expected));
    case 'exists':   return val !== undefined && val !== null && val !== '';
    default:         return false;   // 모르는 연산자는 불일치
  }
}

function _logExecution(enrollmentId, tenantId, nodeId, nodeType, result, status) {
  try {
    const db = getDb();
    db.prepare('INSERT INTO cb_execution_log(enrollment_id,tenant_id,node_id,node_type,result,status) VALUES(?,?,?,?,?,?)')
      .run(enrollmentId, tenantId, nodeId, nodeType || null, JSON.stringify(result), status);
    db.close();
  } catch {}
}

function _parseCampaign(c) {
  if (!c) return null;
  return { ...c, nodes: tryParse(c.nodes, []), trigger_config: tryParse(c.trigger_config, {}) };
}
function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initCampaignBuilderTables, NODE_TYPES,
  listCampaigns, getCampaign, createCampaign, updateCampaign,
  enroll, executeNextNode,
  getCampaignStats, getStats,
};
