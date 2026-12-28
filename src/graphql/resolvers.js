// src/graphql/resolvers.js  (v21)
'use strict';

const Database = require('../db/connection');
const path     = require('path');

const DB_PATH = require('../db/dbPath');
const { insertTemplate } = require('../templates/templateStore');
const getDb   = () => new Database(DB_PATH);

// 지연 require
const lazy = n => { let m; return () => m || (m = require(n)); };
const subSvc  = lazy('../subscription/subscriptionService');
const anaSvc  = lazy('../analytics/analyticsService');
const delSvc  = lazy('../delivery/deliveryService');
const segSvc  = lazy('../segment/segmentService');
const slaSvc  = lazy('../sla/slaService');
const gdprSvc = lazy('../gdpr/gdprService');
const emailS  = lazy('../services/emailService');
const smsS    = lazy('../services/smsService');

const resolvers = {
  // ── Query ──────────────────────────────────────────────────────
  logs({ tenantId = 'default', channel, status, recipient, page = 1, limit = 30 }) {
    const db  = getDb();
    const pg  = Math.max(1, parseInt(page));
    const lim = Math.min(100, parseInt(limit));
    const off = (pg - 1) * lim;
    const conds  = ['tenant_id=?'];
    const params = [tenantId];
    if (channel)   { conds.push('channel=?');        params.push(channel.toUpperCase()); }
    if (status)    { conds.push('status=?');          params.push(status); }
    if (recipient) { conds.push('recipient LIKE ?');  params.push(`%${recipient}%`); }
    const where = 'WHERE ' + conds.join(' AND ');
    const total = db.prepare(`SELECT COUNT(*) AS cnt FROM send_logs ${where}`).get(...params).cnt;
    const rows  = db.prepare(`SELECT * FROM send_logs ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
      .all(...params, lim, off);
    db.close();
    return {
      data: rows.map(r => ({
        id: r.id, tenantId: r.tenant_id, channel: r.channel,
        recipient: r.recipient, subject: r.subject, status: r.status,
        provider: r.provider, createdAt: r.created_at, metadata: r.metadata,
      })),
      total, page: pg, totalPages: Math.ceil(total / lim),
    };
  },

  log({ id, tenantId = 'default' }) {
    const db  = getDb();
    const row = db.prepare('SELECT * FROM send_logs WHERE id=? AND tenant_id=?').get(id, tenantId);
    db.close();
    if (!row) return null;
    return { id: row.id, tenantId: row.tenant_id, channel: row.channel,
      recipient: row.recipient, subject: row.subject, status: row.status,
      provider: row.provider, createdAt: row.created_at };
  },

  templates({ tenantId = 'default', channel }) {
    const db = getDb();
    const conds  = ['tenant_id=?'];
    const params = [tenantId];
    if (channel) { conds.push('channel=?'); params.push(channel.toUpperCase()); }
    const rows = db.prepare(`SELECT * FROM templates WHERE ${conds.join(' AND ')} ORDER BY created_at DESC`)
      .all(...params);
    db.close();
    return rows.map(r => ({ id: r.id, tenantId: r.tenant_id, name: r.name,
      channel: r.channel, subject: r.subject, body: r.body, createdAt: r.created_at }));
  },

  template({ id, tenantId = 'default' }) {
    const db  = getDb();
    const row = db.prepare('SELECT * FROM templates WHERE id=? AND tenant_id=?').get(id, tenantId);
    db.close();
    if (!row) return null;
    return { id: row.id, tenantId: row.tenant_id, name: row.name,
      channel: row.channel, subject: row.subject, body: row.body, createdAt: row.created_at };
  },

  subscriptions({ tenantId = 'default', channel, status, page = 1, limit = 30 }) {
    const result = subSvc().listSubscriptions({ tenantId, channel, status, page, limit });
    return (result.data || []).map(s => ({
      id: s.id, address: s.address, channel: s.channel, category: s.category,
      status: s.status, optInAt: s.opt_in_at, optOutAt: s.opt_out_at,
    }));
  },

  subscriptionStats({ tenantId = 'default' }) {
    const s = subSvc().getSubscriptionStats(tenantId);
    return { total: s.total, active: s.active, unsubscribed: s.unsubscribed,
      bounced: s.bounced, complained: s.complained };
  },

  analyticsSummary({ tenantId = 'default', from, to }) {
    const d = anaSvc().getSummary(tenantId, { from, to });
    return {
      totalSent: d.total_sent || 0, totalFailed: d.total_failed || 0,
      totalOpens: d.total_opens || 0, totalClicks: d.total_clicks || 0,
      openRate: d.open_rate || 0, clickRate: d.click_rate || 0, failRate: d.fail_rate || 0,
    };
  },

  analyticsChannels({ tenantId = 'default', from, to }) {
    const rows = anaSvc().getChannelBreakdown(tenantId, { from, to });
    return rows.map(r => ({
      channel: r.channel, sent: r.sent || 0, failed: r.failed || 0,
      openRate: r.open_rate || 0, clickRate: r.click_rate || 0, failRate: r.fail_rate || 0,
    }));
  },

  dailyTrend({ tenantId = 'default', channel = 'ALL', last = 30 }) {
    const rows = anaSvc().getDailyTrend(tenantId, { channel, last });
    return rows.map(r => ({
      date: r.date, sent: r.sent || 0, failed: r.failed || 0,
      opens: r.opens || 0, clicks: r.clicks || 0,
    }));
  },

  deliveryReports({ tenantId = 'default', channel, status, page = 1, limit = 30 }) {
    const result = delSvc().listReports({ tenantId, channel, status, page, limit });
    return (result.data || []).map(r => ({
      messageId: r.message_id, channel: r.channel, recipient: r.recipient,
      status: r.status, provider: r.provider, sentAt: r.sent_at,
      deliveredAt: r.delivered_at, openedAt: r.opened_at, failReason: r.fail_reason,
    }));
  },

  segments({ tenantId = 'default' }) {
    const rows = segSvc().listSegments(tenantId);
    return rows.map(r => ({
      id: r.id, name: r.name, type: r.type,
      memberCount: r.member_count || r.current_members || 0,
      isActive: r.is_active, lastComputed: r.last_computed,
    }));
  },

  segmentRecipients({ id, tenantId = 'default' }) {
    return segSvc().getRecipients(id, { tenantId });
  },

  slaStatus({ tenantId = 'default' }) {
    return slaSvc().getSlaStatus(tenantId);
  },

  gdprRequests({ tenantId = 'default', page = 1, limit = 30 }) {
    const result = gdprSvc().listRequests({ tenantId, page, limit });
    return (result.data || []).map(r => ({
      id: r.id, type: r.request_type, subject: r.subject,
      status: r.status, createdAt: r.created_at, completedAt: r.completed_at,
    }));
  },

  serverInfo() { return 'Notification Server v21'; },

  // ── Mutation ───────────────────────────────────────────────────
  async sendEmail({ to, subject, html, tenantId = 'default' }) {
    try {
      const r = await require('../services/dispatch').send({ channel: 'EMAIL', to, subject, html });
      return { success: true, messageId: r.messageId || `log_${r.logId}` };
    } catch (e) {
      return { success: false, message: e.message };
    }
  },

  async sendSms({ to, content, tenantId = 'default' }) {
    try {
      const r = await require('../services/dispatch').send({ channel: 'SMS', to, content });
      return { success: true, messageId: r?.requestId };
    } catch (e) {
      return { success: false, message: e.message };
    }
  },

  subscribe({ address, channel, category = 'all', tenantId = 'default' }) {
    const sub = subSvc().subscribe({ tenantId, address, channel, category });
    return { id: sub.id, address: sub.address, channel: sub.channel,
      category: sub.category, status: sub.status, optInAt: sub.opt_in_at };
  },

  unsubscribe({ address, channel, category = 'all', tenantId = 'default' }) {
    const sub = subSvc().unsubscribe({ tenantId, address, channel, category });
    if (!sub) return null;
    return { id: sub.id, address: sub.address, channel: sub.channel,
      category: sub.category, status: sub.status, optOutAt: sub.opt_out_at };
  },

  createTemplate({ name, channel, subject, body, tenantId = 'default' }) {
    const db = getDb();
    const id = insertTemplate(db, { tenantId, name, channel, subject, body });
    const row = db.prepare('SELECT * FROM templates WHERE id=?').get(id);
    db.close();
    return { id: row.id, tenantId: row.tenant_id, name: row.name,
      channel: row.channel, subject: row.subject, body: row.body, createdAt: row.created_at };
  },

  computeSegment({ id }) {
    return segSvc().computeSegment(id);
  },

  gdprDeleteRequest({ address, reason, tenantId = 'default' }) {
    const r = gdprSvc().createRequest({ tenantId, requestType: 'delete', subject: address, reason });
    return { id: r.id, type: r.request_type, subject: r.subject,
      status: r.status, createdAt: r.created_at };
  },
};

module.exports = { resolvers };
