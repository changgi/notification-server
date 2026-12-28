// src/ruledsl/ruleDslService.js  (v33)
// 알림 규칙 DSL 엔진 — 선언적 규칙 언어로 자동화 트리거 정의
//
// DSL 문법 예시:
//   WHEN order.created AND order.amount > 50000
//   THEN send EMAIL to {{customer.email}} USING template "order_confirm"
//   AND send SMS to {{customer.phone}} WITH content "주문 접수: {{order.id}}"
//   IF subscription.active = true
//   DELAY 5m
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const crypto   = require('crypto');
const logger   = require('../utils/logger');
const { safeFetch } = require('../utils/safeFetch');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initRuleDslTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS dsl_rules (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id   TEXT    NOT NULL DEFAULT 'default',
      rule_id     TEXT    UNIQUE NOT NULL,
      name        TEXT    NOT NULL,
      description TEXT,
      dsl_text    TEXT    NOT NULL,           -- 원본 DSL 텍스트
      parsed      TEXT,                       -- JSON 파싱된 AST
      -- 상태
      is_active   INTEGER DEFAULT 1,
      trigger_count INTEGER DEFAULT 0,
      last_triggered DATETIME,
      -- 오류
      parse_error TEXT,
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS dsl_executions (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      rule_id    TEXT    NOT NULL,
      tenant_id  TEXT    NOT NULL DEFAULT 'default',
      event_type TEXT,
      context    TEXT,              -- JSON 실행 컨텍스트
      actions    TEXT,              -- JSON 실행된 액션 목록
      status     TEXT    DEFAULT 'ok',  -- ok|skip|fail|partial
      error      TEXT,
      executed_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_dr_tenant ON dsl_rules(tenant_id, is_active);
    CREATE INDEX IF NOT EXISTS idx_de_rule   ON dsl_executions(rule_id, executed_at DESC);
  `);
  db.close();
  logger.info('[RuleDSL] 테이블 초기화 완료');
}

// ── DSL 파서 ─────────────────────────────────────────────────────
/**
 * DSL 텍스트를 AST로 파싱
 *
 * 지원 문법:
 *   WHEN <event>                        -- 트리거 이벤트
 *   AND <field> <op> <value>            -- 추가 조건
 *   IF <field> <op> <value>             -- 조건부 실행
 *   THEN <action>                       -- 액션 (여러 개 가능)
 *   DELAY <n><unit>                     -- 지연 (5m, 1h, 2d)
 *   LIMIT <n> per <unit>               -- 반복 제한
 *
 * 액션:
 *   send EMAIL to <recipient> USING template <name>
 *   send SMS to <recipient> WITH content "<text>"
 *   send PUSH to <recipient> WITH title "<t>" body "<b>"
 *   update <field> to <value>
 *   tag <recipient> with <tag>
 *   call <webhook_url>
 */
function parse(dslText) {
  const lines   = dslText.split('\n').map(l => l.trim()).filter(Boolean);
  const ast     = { when: null, conditions: [], actions: [], delay: null, limit: null };
  const errors  = [];

  lines.forEach((line, i) => {
    const lineNum = i + 1;
    const upper   = line.toUpperCase();

    if (upper.startsWith('WHEN ')) {
      ast.when = line.slice(5).trim();

    } else if (upper.startsWith('AND ') || upper.startsWith('IF ')) {
      const condStr = line.replace(/^(AND|IF)\s+/i, '');
      const cond    = _parseCondition(condStr);
      if (cond) { ast.conditions.push(cond); }
      else errors.push(`${lineNum}줄: 조건 파싱 실패: ${condStr}`);

    } else if (upper.startsWith('THEN ') || upper.startsWith('AND SEND') || upper.startsWith('AND UPDATE') || upper.startsWith('AND TAG') || upper.startsWith('AND CALL')) {
      const actionStr = line.replace(/^(THEN|AND)\s+/i, '');
      const action    = _parseAction(actionStr);
      if (action) { ast.actions.push(action); }
      else errors.push(`${lineNum}줄: 액션 파싱 실패: ${actionStr}`);

    } else if (upper.startsWith('DELAY ')) {
      ast.delay = _parseDelay(line.slice(6).trim());

    } else if (upper.startsWith('LIMIT ')) {
      const m = line.match(/LIMIT\s+(\d+)\s+PER\s+(\w+)/i);
      if (m) ast.limit = { count: parseInt(m[1]), per: m[2].toLowerCase() };
    }
  });

  if (!ast.when)           errors.push('WHEN 절 필수');
  if (!ast.actions.length) errors.push('THEN 액션 필수');

  return { ast, errors };
}

function _parseCondition(str) {
  // <field> <op> <value>
  const m = str.match(/^([\w.]+)\s*(=|!=|>|<|>=|<=|contains|starts_with|ends_with|exists|not_exists)\s*(.*)$/i);
  if (!m) return null;
  return { field: m[1], op: m[2].toLowerCase(), value: m[3].replace(/^["']|["']$/g, '') };
}

function _parseAction(str) {
  const upper = str.toUpperCase();

  // send EMAIL/SMS/PUSH to <recipient> USING template <name>
  // send EMAIL/SMS/PUSH to <recipient> WITH content "<text>"
  let m = str.match(/^send\s+(EMAIL|SMS|KAKAO|PUSH|INAPP)\s+to\s+([\S]+)\s+USING\s+template\s+"?([^"]+)"?/i);
  if (m) return { type: 'send', channel: m[1].toUpperCase(), recipient: m[2], template: m[3].trim() };

  m = str.match(/^send\s+(EMAIL|SMS|KAKAO|PUSH|INAPP)\s+to\s+([\S]+)\s+WITH\s+content\s+"([^"]+)"/i);
  if (m) return { type: 'send', channel: m[1].toUpperCase(), recipient: m[2], content: m[3] };

  m = str.match(/^send\s+PUSH\s+to\s+([\S]+)\s+WITH\s+title\s+"([^"]+)"\s+body\s+"([^"]+)"/i);
  if (m) return { type: 'send', channel: 'PUSH', recipient: m[1], title: m[2], body: m[3] };

  // update <field> to <value>
  m = str.match(/^update\s+([\w.]+)\s+to\s+(.+)$/i);
  if (m) return { type: 'update', field: m[1], value: m[2].replace(/^["']|["']$/g, '') };

  // tag <recipient> with <tag>
  m = str.match(/^tag\s+([\S]+)\s+with\s+"?([^"]+)"?/i);
  if (m) return { type: 'tag', recipient: m[1], tag: m[2].trim() };

  // call <url>
  m = str.match(/^call\s+(https?:\/\/\S+)/i);
  if (m) return { type: 'webhook', url: m[1] };

  return null;
}

function _parseDelay(str) {
  const m = str.match(/^(\d+)\s*(s|m|h|d|seconds?|minutes?|hours?|days?)$/i);
  if (!m) return null;
  const mul = { s: 1, m: 60, h: 3600, d: 86400, second: 1, seconds: 1, minute: 60, minutes: 60, hour: 3600, hours: 3600, day: 86400, days: 86400 };
  const unit = m[2].toLowerCase().replace(/s$/, '');
  return { raw: str, seconds: parseInt(m[1]) * (mul[unit] || mul[m[2].toLowerCase()] || 1) };
}

// ── 규칙 CRUD ─────────────────────────────────────────────────────
function listRules(tenantId = 'default') {
  const db   = getDb();
  const rows = db.prepare('SELECT * FROM dsl_rules WHERE tenant_id=? ORDER BY created_at DESC').all(tenantId);
  db.close();
  return rows.map(r => ({ ...r, parsed: tryParse(r.parsed) }));
}

function createRule({ tenantId = 'default', name, description, dslText }) {
  if (!name)    throw new Error('name 필수');
  if (!dslText) throw new Error('dslText 필수');

  const ruleId = 'dsl_' + crypto.randomBytes(5).toString('hex');
  const { ast, errors } = parse(dslText);

  const db = getDb();
  db.prepare(`
    INSERT INTO dsl_rules(tenant_id,rule_id,name,description,dsl_text,parsed,parse_error)
    VALUES(?,?,?,?,?,?,?)
  `).run(tenantId, ruleId, name, description || null, dslText,
         JSON.stringify(ast), errors.length ? errors.join('; ') : null);
  const r = db.prepare('SELECT * FROM dsl_rules WHERE rule_id=?').get(ruleId);
  db.close();
  return { ...r, parsed: ast, parseErrors: errors, valid: errors.length === 0 };
}

function updateRule(ruleId, updates) {
  const db = getDb();
  if (updates.dslText) {
    const { ast, errors } = parse(updates.dslText);
    db.prepare('UPDATE dsl_rules SET dsl_text=?, parsed=?, parse_error=?, name=COALESCE(?,name) WHERE rule_id=?').run(updates.dslText, JSON.stringify(ast), errors.length ? errors.join('; ') : null, updates.name || null, ruleId);
  } else if (updates.isActive !== undefined) {
    db.prepare('UPDATE dsl_rules SET is_active=? WHERE rule_id=?').run(updates.isActive ? 1 : 0, ruleId);
  }
  const r = db.prepare('SELECT * FROM dsl_rules WHERE rule_id=?').get(ruleId);
  db.close();
  return r ? { ...r, parsed: tryParse(r.parsed) } : null;
}

function deleteRule(ruleId) {
  const db = getDb();
  db.prepare('DELETE FROM dsl_rules WHERE rule_id=?').run(ruleId);
  db.close();
}

// ── 규칙 실행 ─────────────────────────────────────────────────────
async function triggerRules(tenantId, eventType, context = {}) {
  const db    = getDb();
  const rules = db.prepare(`
    SELECT * FROM dsl_rules WHERE tenant_id=? AND is_active=1 AND parse_error IS NULL
  `).all(tenantId);
  db.close();

  const results = [];
  for (const rule of rules) {
    const ast = tryParse(rule.parsed);
    if (!ast || !_matchEvent(ast.when, eventType)) continue;
    if (!_evalConditions(ast.conditions, context)) { results.push({ ruleId: rule.rule_id, status: 'skip' }); continue; }
    const result = await _executeActions(ast, context, tenantId, rule);
    results.push({ ruleId: rule.rule_id, name: rule.name, ...result });
  }
  return results;
}

function _matchEvent(whenClause, eventType) {
  if (!whenClause) return false;
  const pattern = whenClause.replace(/\*/g, '.*').replace(/\./g, '\\.');
  return new RegExp(`^${pattern}$`, 'i').test(eventType);
}

function _evalConditions(conditions, context) {
  return conditions.every(cond => {
    const val = _resolveValue(cond.field, context);
    switch (cond.op) {
      case '=':          case '==':     return String(val) === String(cond.value);
      case '!=':                        return String(val) !== String(cond.value);
      case '>':                         return Number(val) > Number(cond.value);
      case '<':                         return Number(val) < Number(cond.value);
      case '>=':                        return Number(val) >= Number(cond.value);
      case '<=':                        return Number(val) <= Number(cond.value);
      case 'contains':                  return String(val || '').includes(cond.value);
      case 'starts_with':               return String(val || '').startsWith(cond.value);
      case 'ends_with':                 return String(val || '').endsWith(cond.value);
      case 'exists':                    return val !== undefined && val !== null;
      case 'not_exists':                return val === undefined || val === null;
      default:                          return false;   // 모르는 연산자는 불일치
    }
  });
}

async function _executeActions(ast, context, tenantId, rule) {
  const actionResults = [];
  let status = 'ok';

  // 지연
  if (ast.delay?.seconds > 0 && ast.delay.seconds <= 10) {
    await new Promise(r => setTimeout(r, ast.delay.seconds * 1000));
  }

  for (const action of (ast.actions || [])) {
    try {
      const recipient = _resolveTemplate(action.recipient || '', context);
      switch (action.type) {
        case 'send': {
          const text  = _resolveTemplate(action.content || action.body || '', context);
          const title = _resolveTemplate(action.title || action.template || 'DSL 알림', context);
          if (action.channel === 'PUSH' || action.channel === 'INAPP') {
            // 인앱 알림 센터
            require('../notifcenterv2/centerV2Service').push({ tenantId, recipient, title, body: text });
            actionResults.push({ type: 'send', channel: action.channel, recipient, ok: true });
          } else {
            // EMAIL · SMS 는 실제로 발송한다 (수신거부·한도 확인, 발송 이력 기록 포함)
            const sent = await require('../services/dispatch').dispatch({ channel: action.channel, to: recipient, subject: title, content: text });
            if (!sent.ok) status = 'partial';
            actionResults.push({ type: 'send', channel: action.channel, recipient, ok: sent.ok, ...(sent.ok ? { logId: sent.logId } : { error: sent.error }) });
          }
          break;
        }
        case 'webhook': {
          try {
            const res = await safeFetch(action.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(context) });
            actionResults.push({ type: 'webhook', url: action.url, ok: res.ok, status: res.status });
            if (!res.ok) status = 'partial';
          } catch (e) {
            status = 'partial';
            actionResults.push({ type: 'webhook', url: action.url, ok: false, error: e.message });
          }
          break;
        }
        default:
          actionResults.push({ type: action.type, ok: true });
      }
    } catch (err) {
      status = 'partial';
      actionResults.push({ type: action.type, ok: false, error: err.message });
    }
  }

  // 실행 로그
  const db = getDb();
  db.prepare('INSERT INTO dsl_executions(rule_id,tenant_id,event_type,context,actions,status) VALUES(?,?,?,?,?,?)').run(rule.rule_id, tenantId, null, JSON.stringify(context), JSON.stringify(actionResults), status);
  db.prepare('UPDATE dsl_rules SET trigger_count=trigger_count+1, last_triggered=CURRENT_TIMESTAMP WHERE rule_id=?').run(rule.rule_id);
  db.close();

  return { status, actions: actionResults };
}

function _resolveValue(path, ctx) {
  return path.split('.').reduce((o, k) => o?.[k], ctx);
}

function _resolveTemplate(tmpl, ctx) {
  return tmpl.replace(/\{\{([\w.]+)\}\}/g, (_, k) => _resolveValue(k, ctx) ?? '');
}

// ── DSL 유효성 검사 ───────────────────────────────────────────────
function validateDsl(dslText) {
  const { ast, errors } = parse(dslText);
  return { valid: errors.length === 0, errors, ast };
}

function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(*) AS total, SUM(is_active) AS active,
      SUM(trigger_count) AS total_triggers,
      SUM(parse_error IS NOT NULL) AS invalid
    FROM dsl_rules WHERE tenant_id=?
  `).get(tenantId);
  db.close();
  return row;
}

function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initRuleDslTables,
  parse, validateDsl,
  listRules, createRule, updateRule, deleteRule,
  triggerRules, getStats,
};
