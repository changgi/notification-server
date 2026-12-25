// src/db/repository.js
const db = require('./database');
const { currentTenantId, tenantScope } = require('../tenant/tenantContext');

// 조회 조건에 테넌트 범위를 더한다. 범위가 '전체'(null)면 조건을 붙이지 않는다.
function scoped(conditions, params) {
  const t = tenantScope();
  if (t !== null) { conditions.push('tenant_id = @tenantId'); params.tenantId = t; }
}

// ─────────────────────────────────────────────
// 발송 이력 (send_logs)
// ─────────────────────────────────────────────
const logRepo = {
  /**
   * 발송 시작 시 pending 레코드 생성
   */
  create({ type, provider, recipient, subject, content, templateId, meta }) {
    const stmt = db.prepare(`
      INSERT INTO send_logs (type, provider, status, recipient, subject, content, template_id, meta, tenant_id)
      VALUES (@type, @provider, 'pending', @recipient, @subject, @content, @templateId, @meta, @tenantId)
    `);
    const result = stmt.run({
      type,
      provider,
      recipient,
      subject: subject || null,
      content: content || null,
      templateId: templateId || null,
      meta: meta ? JSON.stringify(meta) : null,
      tenantId: currentTenantId(),
    });
    return result.lastInsertRowid;
  },

  /**
   * 발송 결과 업데이트
   */
  updateResult(id, { status, requestId, messageId, errorMsg }) {
    const stmt = db.prepare(`
      UPDATE send_logs
      SET status = @status,
          request_id = @requestId,
          message_id = @messageId,
          error_msg  = @errorMsg,
          updated_at = datetime('now','localtime')
      WHERE id = @id
    `);
    stmt.run({ id, status, requestId: requestId || null, messageId: messageId || null, errorMsg: errorMsg || null });
  },

  /**
   * 단건 조회
   */
  findById(id) {
    const conditions = ['id = @id'];
    const params = { id };
    scoped(conditions, params);
    const row = db.prepare(`SELECT * FROM send_logs WHERE ${conditions.join(' AND ')}`).get(params);
    if (row?.meta) row.meta = JSON.parse(row.meta);
    return row;
  },

  /**
   * 목록 조회 (페이징 + 필터)
   */
  findAll({ type, status, provider, from, to, page = 1, limit = 20 } = {}) {
    const conditions = [];
    const params = {};

    if (type)     { conditions.push('type = @type');         params.type = type; }
    if (status)   { conditions.push('status = @status');     params.status = status; }
    if (provider) { conditions.push('provider = @provider'); params.provider = provider; }
    if (from)     { conditions.push('created_at >= @from');  params.from = from; }
    if (to)       { conditions.push('created_at <= @to');    params.to = to; }
    scoped(conditions, params);

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const offset = (page - 1) * limit;

    const rows = db.prepare(`
      SELECT * FROM send_logs ${where}
      ORDER BY created_at DESC
      LIMIT @limit OFFSET @offset
    `).all({ ...params, limit, offset });

    const { total } = db.prepare(`
      SELECT COUNT(*) as total FROM send_logs ${where}
    `).get(params);

    return {
      data: rows.map(r => { if (r.meta) r.meta = JSON.parse(r.meta); return r; }),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  },

  /**
   * 통계 집계
   */
  getStats({ from, to } = {}) {
    const conditions = [];
    const params = {};
    if (from) { conditions.push('created_at >= @from'); params.from = from; }
    if (to)   { conditions.push('created_at <= @to');   params.to = to; }
    scoped(conditions, params);
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    return db.prepare(`
      SELECT
        type,
        provider,
        status,
        COUNT(*) as count
      FROM send_logs ${where}
      GROUP BY type, provider, status
    `).all(params);
  },
};

// ─────────────────────────────────────────────
// 템플릿 (templates)
// ─────────────────────────────────────────────
const templateRepo = {
  create({ name, type, subject, content, html, variables, description }) {
    const stmt = db.prepare(`
      INSERT INTO templates (name, type, subject, content, html, variables, description, tenant_id)
      VALUES (@name, @type, @subject, @content, @html, @variables, @description, @tenantId)
    `);
    const result = stmt.run({
      name, type,
      subject: subject || null,
      content,
      html: html || null,
      variables: variables ? JSON.stringify(variables) : null,
      description: description || null,
      tenantId: currentTenantId(),
    });
    return result.lastInsertRowid;
  },

  update(id, fields) {
    const allowed = ['name', 'type', 'subject', 'content', 'html', 'variables', 'description', 'is_active'];
    const sets = Object.keys(fields)
      .filter(k => allowed.includes(k))
      .map(k => `${k} = @${k}`)
      .concat(["updated_at = datetime('now','localtime')"])
      .join(', ');

    const values = { ...fields };
    if (Array.isArray(values.variables)) values.variables = JSON.stringify(values.variables);

    const conditions = ['id = @id'];
    const params = { ...values, id };
    scoped(conditions, params);
    db.prepare(`UPDATE templates SET ${sets} WHERE ${conditions.join(' AND ')}`).run(params);
  },

  delete(id) {
    const conditions = ['id = @id'];
    const params = { id };
    scoped(conditions, params);
    db.prepare(`UPDATE templates SET is_active = 0 WHERE ${conditions.join(' AND ')}`).run(params);
  },

  findById(id) {
    const conditions = ['id = @id', 'is_active = 1'];
    const params = { id };
    scoped(conditions, params);
    const row = db.prepare(`SELECT * FROM templates WHERE ${conditions.join(' AND ')}`).get(params);
    if (row?.variables) row.variables = JSON.parse(row.variables);
    return row;
  },

  findByName(name) {
    const conditions = ['name = @name', 'is_active = 1'];
    const params = { name };
    scoped(conditions, params);
    const row = db.prepare(`SELECT * FROM templates WHERE ${conditions.join(' AND ')}`).get(params);
    if (row?.variables) row.variables = JSON.parse(row.variables);
    return row;
  },

  findAll({ type, page = 1, limit = 20 } = {}) {
    const conditions = ['is_active = 1'];
    const params = {};
    if (type) { conditions.push("(type = @type OR type = 'BOTH')"); params.type = type; }
    scoped(conditions, params);
    const where = `WHERE ${conditions.join(' AND ')}`;
    const offset = (page - 1) * limit;

    const rows = db.prepare(`
      SELECT * FROM templates ${where}
      ORDER BY created_at DESC LIMIT @limit OFFSET @offset
    `).all({ ...params, limit, offset });

    const { total } = db.prepare(`SELECT COUNT(*) as total FROM templates ${where}`).get(params);

    return {
      data: rows.map(r => { if (r.variables) r.variables = JSON.parse(r.variables); return r; }),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  },
};

// ─────────────────────────────────────────────
// Webhook 로그 (webhook_logs)
// ─────────────────────────────────────────────
const webhookRepo = {
  create({ source, eventType, payload }) {
    const stmt = db.prepare(`
      INSERT INTO webhook_logs (source, event_type, payload)
      VALUES (@source, @eventType, @payload)
    `);
    const result = stmt.run({
      source,
      eventType: eventType || null,
      payload: typeof payload === 'object' ? JSON.stringify(payload) : payload,
    });
    return result.lastInsertRowid;
  },

  markProcessed(id) {
    db.prepare('UPDATE webhook_logs SET processed = 1 WHERE id = ?').run(id);
  },

  findAll({ source, processed, page = 1, limit = 20 } = {}) {
    const conditions = [];
    const params = {};
    if (source !== undefined)    { conditions.push('source = @source');       params.source = source; }
    if (processed !== undefined) { conditions.push('processed = @processed'); params.processed = processed ? 1 : 0; }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const offset = (page - 1) * limit;

    const rows = db.prepare(`
      SELECT * FROM webhook_logs ${where}
      ORDER BY created_at DESC LIMIT @limit OFFSET @offset
    `).all({ ...params, limit, offset });

    const { total } = db.prepare(`SELECT COUNT(*) as total FROM webhook_logs ${where}`).get(params);

    return {
      data: rows.map(r => { try { r.payload = JSON.parse(r.payload); } catch {} return r; }),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  },
};

module.exports = { logRepo, templateRepo, webhookRepo };
