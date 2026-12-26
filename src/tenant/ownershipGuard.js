// src/tenant/ownershipGuard.js
// URL 로 지목한 자원(/api/ab/12, /api/campaigns/cb_xxx …)이 요청한 테넌트의 것인지 확인한다.
//
// 부가 기능 모듈의 단건 조회·수정·삭제 SQL 은 대부분 "WHERE id = ?" 뿐이라, 번호만 알면
// 다른 테넌트의 자원을 건드릴 수 있었다. 모듈마다 고치는 대신 인증 직후 한 곳에서
// "이 경로의 첫 식별자 → 어느 테이블의 어느 컬럼" 표로 소유 테넌트를 대조한다.
// 남의 것이면 존재 여부를 드러내지 않도록 404 로 답한다.
//
// 한계: 경로의 첫 식별자만 본다. 본문(body)으로 넘기는 다른 자원의 번호,
// 수신자 주소로 조회하는 경로(/api/inbox/:recipient 등)는 대상이 아니다. → docs/KNOWN-ISSUES.md
const db = require('../db/database');
const logger = require('../utils/logger');

// 긴 경로가 먼저 맞도록 초기화 때 길이순으로 정렬한다.
const RESOURCES = {
  '/api/broadcast':                  ['broadcast_campaigns', 'id'],
  '/api/contacts/groups':            ['contact_groups', 'id'],
  '/api/contacts':                   ['contacts', 'id'],
  '/api/ab':                         ['ab_tests', 'id'],
  '/api/ab-analytics':               ['ab_tests', 'id'],
  '/api/outbound-webhooks':          ['outbound_webhooks', 'id'],
  '/api/subscriptions':              ['subscriptions', 'id'],
  '/api/failover':                   ['failover_chains', 'id'],
  '/api/flows/runs':                 ['flow_runs', 'id'],
  '/api/flows':                      ['flows', 'id'],
  '/api/billing/invoices':           ['invoices', 'id'],
  '/api/send-rules':                 ['send_rules', 'id'],
  '/api/digest':                     ['digest_configs', 'id'],
  '/api/segments':                   ['segments', 'id'],
  '/api/template-versions/version':  ['template_versions', 'id'],
  '/api/template-versions/diff':     ['template_versions', 'id', 2],   // /diff/:id1/:id2
  '/api/template-versions':          ['templates', 'id'],
  '/api/adv-schedule':               ['adv_schedules', 'id'],
  '/api/retry-rules':                ['retry_rules', 'id'],
  '/api/gdpr/requests':              ['gdpr_requests', 'id'],
  '/api/sla/incidents':              ['sla_incidents', 'id'],
  '/api/inbox/message':              ['inbox_messages', 'id'],
  '/api/threads/thread':             ['threads', 'id'],
  '/api/pipeline':                   ['pipeline_endpoints', 'id'],
  '/api/custom-metrics':             ['custom_metrics', 'id'],
  '/api/collab/alerts':              ['collab_alerts', 'id'],
  '/api/webhook-debug':              ['webhook_captures', 'capture_id'],
  '/api/ai-composer':                ['ai_compositions', 'id'],
  '/api/smart-retry':                ['smart_retry_queue', 'id'],
  '/api/adv-export/jobs':            ['export_jobs', 'job_id'],
  '/api/adv-export/download':        ['export_jobs', 'job_id'],
  '/api/contact-import/jobs':        ['contact_import_jobs', 'job_id'],
  '/api/forms':                      ['form_definitions', 'form_id'],
  '/api/ncv2/notification':          ['ncv2_notifications', 'id'],
  '/api/gateway/routes':             ['gateway_routes', 'route_id'],
  '/api/rl/rules':                   ['rl_rules', 'id'],
  '/api/campaigns':                  ['cb_campaigns', 'campaign_id'],
  '/api/calendar/conflicts':         ['cal_conflicts', 'id'],
  '/api/calendar':                   ['cal_entries', 'entry_id'],
  '/api/simulator/runs':             ['sim_runs', 'sim_id'],
  '/api/widgets/widgets':            ['dashboard_widgets', 'widget_id'],
  '/api/dsl/rules':                  ['dsl_rules', 'rule_id'],
  '/api/tracking':                   ['send_logs', 'id'],
  '/api/delivery':                   ['delivery_reports', 'message_id'],
};

let compiled = null;

// 테이블은 기능 모듈이 처음 로드될 때 만들어지므로, 첫 요청 때 준비한다.
function compile() {
  const out = [];
  for (const [prefix, [table, column, count = 1]] of Object.entries(RESOURCES)) {
    try {
      const cols = db.prepare(`SELECT name FROM pragma_table_xinfo('${table}')`).all().map(c => c.name);
      if (!cols.includes(column) || !cols.includes('tenant_id')) {
        logger.warn('소유권 검사 대상 테이블을 찾지 못해 건너뜁니다', { prefix, table, column });
        continue;
      }
      out.push({ prefix, count, table, column, stmt: db.prepare(`SELECT tenant_id FROM ${table} WHERE ${column} = ?`) });
    } catch (e) {
      logger.warn('소유권 검사 준비 실패', { prefix, error: e.message });
    }
  }
  out.sort((a, b) => b.prefix.length - a.prefix.length);
  return out;
}

// 핸들러마다 식별자를 parseInt / Number / 문자열 그대로 등 제각각으로 읽는다.
// 어떤 방식으로 읽어도 같은 행이 검사되도록 가능한 해석을 모두 대조한다. ("12abc" → 12 등)
function candidates(segment) {
  const set = new Set([segment]);
  for (const n of [parseInt(segment), parseInt(segment, 10), Number(segment)]) {
    if (Number.isSafeInteger(n)) set.add(n);
  }
  return [...set];
}

/** @returns {boolean} 요청 테넌트가 접근해도 되는 경로면 true */
function ownsResource(req) {
  if (!compiled) compiled = compile();
  const path = (req.originalUrl || req.url || '').split('?')[0];
  const rule = compiled.find(r => path.startsWith(r.prefix + '/'));
  if (!rule) return true;

  const tenantId = req.tenantId || 'default';
  const rest = path.slice(rule.prefix.length + 1).split('/').filter(Boolean);
  const segments = rest.slice(0, rule.count);
  // 수정·삭제가 "접두사/번호" 꼴로 정확히 한 자원을 가리키는데 그런 행이 없으면, 핸들러까지 가지 않고 404.
  // (많은 서비스가 없는 번호의 삭제에도 "삭제됨"이라고 답했다)
  const mustExist = ['PUT', 'PATCH', 'DELETE'].includes(req.method) && rule.count === 1 && rest.length === 1;
  let found = false;
  for (const raw of segments) {
    let segment;
    try { segment = decodeURIComponent(raw); } catch { segment = raw; }
    if (!segment) continue;
    for (const value of candidates(segment)) {
      const row = rule.stmt.get(value);
      if (row) found = true;
      if (row && (row.tenant_id || 'default') !== tenantId) {
        logger.warn('다른 테넌트 자원 접근 차단', { path, tenantId, table: rule.table });
        return false;
      }
    }
  }
  if (mustExist && !found) return false;
  return true;
}

function reset() { compiled = null; }

module.exports = { ownsResource, RESOURCES, reset };
