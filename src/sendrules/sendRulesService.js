// src/sendrules/sendRulesService.js  (v18)
// 발송 규칙 엔진 — 이벤트 트리거 기반 자동 발송 규칙
// "회원가입 완료" → "웰컴 이메일+SMS 즉시 발송"
// "30일 미접속" → "리인게이지먼트 이메일 발송"
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initSendRulesTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS send_rules (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      name         TEXT    NOT NULL,
      description  TEXT,
      trigger_event TEXT   NOT NULL,                   -- 이벤트명 (user.signup, order.paid, ...)
      conditions   TEXT,                               -- JSON [{key,op,value}] 적용 조건
      channels     TEXT    NOT NULL DEFAULT '["EMAIL"]', -- JSON 채널 배열
      template_id  INTEGER,
      subject      TEXT,
      content      TEXT,
      variables_map TEXT,                              -- JSON { targetVar: contextKey }
      strategy     TEXT    DEFAULT 'first_success',
      delay_sec    INTEGER DEFAULT 0,                  -- 트리거 후 대기
      is_active    INTEGER DEFAULT 1,
      cooldown_sec INTEGER DEFAULT 0,                  -- 동일 수신자 재발송 제한(초)
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS send_rule_executions (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      rule_id     INTEGER NOT NULL REFERENCES send_rules(id) ON DELETE CASCADE,
      tenant_id   TEXT    NOT NULL DEFAULT 'default',
      trigger_event TEXT,
      recipient   TEXT,
      context     TEXT,                                -- JSON 트리거 컨텍스트
      status      TEXT    NOT NULL DEFAULT 'pending',  -- pending|sent|skipped|failed
      result      TEXT,                                -- JSON 발송 결과
      error       TEXT,
      fired_at    DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_sr_tenant  ON send_rules(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_sr_event   ON send_rules(trigger_event);
    CREATE INDEX IF NOT EXISTS idx_sre_rule   ON send_rule_executions(rule_id);
    CREATE INDEX IF NOT EXISTS idx_sre_recip  ON send_rule_executions(recipient);
  `);
  db.close();
  logger.info('[SendRules] 테이블 초기화 완료');
}

// ── 규칙 CRUD ─────────────────────────────────────────────────────
function listRules(tenantId = 'default') {
  const db   = getDb();
  const rows = db.prepare(`
    SELECT r.*,
      COUNT(e.id)                        AS exec_count,
      SUM(e.status='sent')               AS sent_count,
      SUM(e.status='failed')             AS fail_count,
      MAX(e.fired_at)                    AS last_fired
    FROM send_rules r
    LEFT JOIN send_rule_executions e ON e.rule_id = r.id
    WHERE r.tenant_id=?
    GROUP BY r.id ORDER BY r.created_at DESC
  `).all(tenantId);
  db.close();
  return rows.map(_parseRule);
}

function getRule(id) {
  const db   = getDb();
  const rule = db.prepare('SELECT * FROM send_rules WHERE id=?').get(id);
  db.close();
  return rule ? _parseRule(rule) : null;
}

function createRule({ tenantId = 'default', name, description, triggerEvent, conditions = [], channels = ['EMAIL'],
  templateId, subject, content, variablesMap = {}, strategy = 'first_success', delaySec = 0, cooldownSec = 0 }) {
  if (!name)         throw new Error('name 필수');
  if (!triggerEvent) throw new Error('triggerEvent 필수');
  const db = getDb();
  const id = db.prepare(`
    INSERT INTO send_rules
      (tenant_id,name,description,trigger_event,conditions,channels,template_id,subject,content,variables_map,strategy,delay_sec,cooldown_sec)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    tenantId, name, description || null, triggerEvent,
    JSON.stringify(conditions), JSON.stringify(channels),
    templateId || null, subject || null, content || null,
    JSON.stringify(variablesMap), strategy, delaySec, cooldownSec,
  ).lastInsertRowid;
  const result = getRule(id);
  db.close();
  return result;
}

function updateRule(id, updates) {
  const db   = getDb();
  const rule = db.prepare('SELECT * FROM send_rules WHERE id=?').get(id);
  if (!rule) { db.close(); return null; }
  const fields = ['name','description','trigger_event','conditions','channels',
    'template_id','subject','content','variables_map','strategy','delay_sec','cooldown_sec','is_active'];
  const setClauses = [];
  const vals       = [];
  fields.forEach(f => {
    const jsKey = f.replace(/_([a-z])/g, (_,c) => c.toUpperCase());
    const val   = updates[jsKey] !== undefined ? updates[jsKey] : updates[f];
    if (val !== undefined) {
      setClauses.push(`${f}=?`);
      vals.push(typeof val === 'object' ? JSON.stringify(val) : val);
    }
  });
  if (setClauses.length) {
    db.prepare(`UPDATE send_rules SET ${setClauses.join(',')} WHERE id=?`).run(...vals, id);
  }
  const result = getRule(id);
  db.close();
  return result;
}

function deleteRule(id) {
  const db = getDb();
  db.prepare('DELETE FROM send_rules WHERE id=?').run(id);
  db.close();
}

// ── 이벤트 트리거 ─────────────────────────────────────────────────
/**
 * 이벤트 발생 → 매칭 규칙 조회 → 조건 평가 → 발송 예약
 * @param {string} event      트리거 이벤트명 (e.g. 'user.signup')
 * @param {string} recipient  수신자
 * @param {object} context    이벤트 컨텍스트 { name, orderId, amount, ... }
 * @param {string} tenantId
 */
async function trigger(event, recipient, context = {}, tenantId = 'default') {
  const db    = getDb();
  const rules = db.prepare(`
    SELECT * FROM send_rules
    WHERE tenant_id=? AND trigger_event=? AND is_active=1
  `).all(tenantId, event);
  db.close();

  const fired = [];
  let queued = 0;
  for (const rule of rules) {
    const parsed = _parseRule(rule);

    // 조건 평가
    const condsMet = (parsed.conditions || []).every(c => evalCond(context, c));
    if (!condsMet) {
      _logExec(rule.id, tenantId, event, recipient, context, 'skipped', null, '조건 불충족');
      continue;
    }

    // 쿨다운 체크
    if (rule.cooldown_sec > 0) {
      const db2 = getDb();
      const recent = db2.prepare(`
        SELECT id FROM send_rule_executions
        WHERE rule_id=? AND recipient=? AND status='sent'
          AND fired_at > datetime('now', '-' || ? || ' seconds')
        LIMIT 1
      `).get(rule.id, recipient, parseInt(rule.cooldown_sec) || 0);
      db2.close();
      if (recent) {
        _logExec(rule.id, tenantId, event, recipient, context, 'skipped', null, '쿨다운 중');
        continue;
      }
    }

    // 변수 맵 적용 (contextKey → templateVar)
    const varMap  = parsed.variablesMap || {};
    const vars    = { ...context };
    Object.entries(varMap).forEach(([tvKey, ctxKey]) => {
      if (context[ctxKey] !== undefined) vars[tvKey] = context[ctxKey];
    });

    const execId = _logExec(rule.id, tenantId, event, recipient, context, 'pending');

    // 딜레이 처리
    const dispatchFn = async () => {
      try {
        const omni = require('../omnichannel/omnichannelService');
        const result = await omni.send({
          tenantId, recipient,
          channels   : parsed.channels,
          subject    : parsed.subject,
          content    : parsed.content,
          templateId : parsed.template_id,
          variables  : vars,
          strategy   : parsed.strategy,
        });
        _updateExec(execId, 'sent', result);
        fired.push({ ruleId: rule.id, ruleName: rule.name, result });
        logger.info('[SendRules] 규칙 실행 완료', { ruleId: rule.id, event, recipient });
      } catch (err) {
        _updateExec(execId, 'failed', null, err.message);
        logger.error('[SendRules] 규칙 실행 실패', { ruleId: rule.id, error: err.message });
      }
    };

    queued++;
    if (rule.delay_sec > 0) {
      setTimeout(dispatchFn, rule.delay_sec * 1000);
    } else {
      setImmediate(dispatchFn);
    }
  }

  // 발송은 이 함수가 돌아간 뒤(지연 설정에 따라)에 일어난다. 결과는 실행 이력(/executions)에서 확인한다.
  return { event, recipient, rulesMatched: rules.length, rulesQueued: queued, rulesFired: fired.length };
}

// ── 실행 이력 ─────────────────────────────────────────────────────
function listExecutions(ruleId, { page = 1, limit = 30 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;
  const total = db.prepare('SELECT COUNT(*) AS cnt FROM send_rule_executions WHERE rule_id=?').get(ruleId).cnt;
  const rows  = db.prepare(`
    SELECT * FROM send_rule_executions WHERE rule_id=?
    ORDER BY fired_at DESC LIMIT ? OFFSET ?
  `).all(ruleId, lim, off);
  db.close();
  return {
    data: rows.map(r => ({ ...r, context: tryParse(r.context, {}), result: tryParse(r.result) })),
    pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) },
  };
}

function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT
      COUNT(DISTINCT r.id)          AS total_rules,
      SUM(r.is_active)              AS active_rules,
      COUNT(e.id)                   AS total_execs,
      SUM(e.status='sent')          AS sent,
      SUM(e.status='skipped')       AS skipped,
      SUM(e.status='failed')        AS failed
    FROM send_rules r
    LEFT JOIN send_rule_executions e ON e.rule_id = r.id
    WHERE r.tenant_id=?
  `).get(tenantId);
  db.close();
  return row;
}

// ── 이벤트 버스 연동 ──────────────────────────────────────────────
function registerWithEventBus() {
  try {
    const eventBus = require('../eventbus/eventBus');
    // 알려진 이벤트들 자동 연결
    const autoEvents = ['send.success', 'send.failed', 'email.open', 'email.click',
      'subscription.bounce', 'campaign.done', 'ab.winner'];
    autoEvents.forEach(ev => {
      eventBus.register(ev, `send-rules:${ev}`, async (payload) => {
        if (payload?.tenantId && payload?.recipient) {
          await trigger(ev, payload.recipient, payload, payload.tenantId).catch(() => {});
        }
      });
    });
    logger.info('[SendRules] 이벤트 버스 자동 연결 완료');
  } catch {}
}

// ── 유틸 ─────────────────────────────────────────────────────────
function evalCond(ctx, { key, op, value }) {
  const v = ctx[key];
  switch (op) {
    case 'eq':       return String(v) === String(value);
    case 'neq':      return String(v) !== String(value);
    case 'gt':       return Number(v) > Number(value);
    case 'lt':       return Number(v) < Number(value);
    case 'gte':      return Number(v) >= Number(value);
    case 'lte':      return Number(v) <= Number(value);
    case 'contains': return String(v || '').includes(String(value));
    case 'exists':   return v !== undefined && v !== null && v !== '';
    case 'empty':    return !v;
    default:         return false;   // 모르는 연산자는 불일치 (오타로 조건이 사라지지 않게)
  }
}

function _parseRule(r) {
  if (!r) return null;
  return {
    ...r,
    conditions  : tryParse(r.conditions,   []),
    channels    : tryParse(r.channels,     []),
    variablesMap: tryParse(r.variables_map,{}),
  };
}

function _logExec(ruleId, tenantId, event, recipient, context, status, result = null, error = null) {
  const db = getDb();
  const id = db.prepare(`
    INSERT INTO send_rule_executions(rule_id,tenant_id,trigger_event,recipient,context,status,result,error)
    VALUES(?,?,?,?,?,?,?,?)
  `).run(ruleId, tenantId, event, recipient,
         JSON.stringify(context), status,
         result ? JSON.stringify(result) : null, error).lastInsertRowid;
  db.close();
  return id;
}

function _updateExec(execId, status, result, error = null) {
  const db = getDb();
  db.prepare('UPDATE send_rule_executions SET status=?, result=?, error=? WHERE id=?')
    .run(status, result ? JSON.stringify(result) : null, error, execId);
  db.close();
}

function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initSendRulesTables, registerWithEventBus,
  listRules, getRule, createRule, updateRule, deleteRule,
  trigger, listExecutions, getStats,
};
