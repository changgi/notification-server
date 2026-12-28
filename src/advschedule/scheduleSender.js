// src/advschedule/scheduleSender.js
// 고급 예약 한 건을 수신자 한 명에게 보낸다. 수동 실행(API)과 자동 실행(백그라운드)이 같은 코드를 쓴다.
'use strict';
const { send } = require('../services/dispatch');

const fill = (text, vars) => (text == null ? text : String(text).replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, k) => (vars[k] ?? m)));

function parseJson(s, fallback) { try { return typeof s === 'string' ? JSON.parse(s) : (s ?? fallback); } catch { return fallback; } }

/** recipients_type 에 따라 실제 수신자 주소 목록을 만든다 */
function resolveRecipients(schedule) {
  const list = parseJson(schedule.recipients, []);
  const channel = String(schedule.channel || 'EMAIL').toUpperCase();
  const type = schedule.recipients_type || 'list';
  if (type === 'list') return list.map(r => (typeof r === 'string' ? r : r && (r.recipient || r.address))).filter(Boolean);
  if (type === 'segment') {
    return list.flatMap(id => require('../segment/segmentService').getRecipients(Number(id), { tenantId: schedule.tenant_id, channel }));
  }
  if (type === 'group') {
    return list.flatMap(id => require('../contacts/contactService').getGroupRecipients(Number(id), schedule.tenant_id || 'default')
      .filter(m => m.channel === channel).map(m => m.recipient));
  }
  throw new Error(`지원하지 않는 수신자 유형: ${type}`);
}

async function sendScheduled({ schedule, recipient }) {
  const channel = String(schedule.channel || 'EMAIL').toUpperCase();
  const vars = parseJson(schedule.variables, {}) || {};
  let subject = schedule.subject, body = schedule.content;
  if (schedule.template_id) {
    const tpl = require('../templates/templateEngine').renderTemplate(schedule.template_id, vars);
    subject = tpl.subject || subject;
    body = (channel === 'EMAIL' ? (tpl.html || tpl.content) : tpl.content) || body;
  }
  if (!body) throw new Error('보낼 내용이 없습니다 (content 또는 templateId 필요)');
  body = fill(body, vars);
  return send({
    channel, to: recipient, tenantId: schedule.tenant_id,
    subject: fill(subject, vars) || '알림',
    content: channel === 'SMS' ? body : undefined,
    html: channel === 'SMS' ? undefined : body,
  });
}

module.exports = { sendScheduled, resolveRecipients };
