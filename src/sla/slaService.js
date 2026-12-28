// src/sla/slaService.js  (v21)
// SLA 모니터링 — 채널별 가용성·응답시간·인시던트 추적
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// 기본 SLA 목표값
const SLA_TARGETS = {
  EMAIL: { successRate: 99.0, avgDeliveryMs: 5000,  p99DeliveryMs: 15000 },
  SMS  : { successRate: 99.5, avgDeliveryMs: 3000,  p99DeliveryMs: 10000 },
  KAKAO: { successRate: 98.0, avgDeliveryMs: 4000,  p99DeliveryMs: 12000 },
};

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initSlaTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS sla_configs (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id       TEXT    NOT NULL DEFAULT 'default',
      channel         TEXT    NOT NULL,
      success_rate_target REAL DEFAULT 99.0,   -- %
      avg_delivery_ms_target  INTEGER DEFAULT 5000,
      p99_delivery_ms_target  INTEGER DEFAULT 15000,
      alert_channel   TEXT    DEFAULT 'EMAIL', -- SLA 위반 알림 채널
      alert_recipient TEXT,
      is_active       INTEGER DEFAULT 1,
      created_at      DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(tenant_id, channel)
    );

    CREATE TABLE IF NOT EXISTS sla_incidents (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      channel      TEXT    NOT NULL,
      incident_type TEXT   NOT NULL, -- high_fail_rate|slow_delivery|provider_down|quota_exceeded
      severity     TEXT    DEFAULT 'warning', -- info|warning|critical
      title        TEXT    NOT NULL,
      detail       TEXT,
      metric_value REAL,
      threshold    REAL,
      status       TEXT    NOT NULL DEFAULT 'open', -- open|acknowledged|resolved
      opened_at    DATETIME DEFAULT CURRENT_TIMESTAMP,
      resolved_at  DATETIME,
      resolved_by  TEXT
    );

    CREATE TABLE IF NOT EXISTS sla_snapshots (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      channel      TEXT    NOT NULL,
      period_key   TEXT    NOT NULL,            -- YYYY-MM-DDTHH (시간별)
      total_sent   INTEGER DEFAULT 0,
      success_cnt  INTEGER DEFAULT 0,
      fail_cnt     INTEGER DEFAULT 0,
      total_ms     INTEGER DEFAULT 0,
      p99_ms       INTEGER DEFAULT 0,
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(tenant_id, channel, period_key)
    );

    CREATE INDEX IF NOT EXISTS idx_sla_cfg    ON sla_configs(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_sla_inc    ON sla_incidents(tenant_id, status);
    CREATE INDEX IF NOT EXISTS idx_sla_snap   ON sla_snapshots(tenant_id, channel, period_key);
  `);
  db.close();
  logger.info('[SLA] 테이블 초기화 완료');
}

// ── SLA 설정 ─────────────────────────────────────────────────────
function setConfig({ tenantId = 'default', channel, successRateTarget = 99.0,
  avgDeliveryMsTarget = 5000, p99DeliveryMsTarget = 15000,
  alertChannel = 'EMAIL', alertRecipient }) {
  const db = getDb();
  db.prepare(`
    INSERT INTO sla_configs(tenant_id,channel,success_rate_target,avg_delivery_ms_target,p99_delivery_ms_target,alert_channel,alert_recipient)
    VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(tenant_id,channel) DO UPDATE SET
      success_rate_target   =excluded.success_rate_target,
      avg_delivery_ms_target=excluded.avg_delivery_ms_target,
      p99_delivery_ms_target=excluded.p99_delivery_ms_target,
      alert_channel=excluded.alert_channel,
      alert_recipient=COALESCE(excluded.alert_recipient,alert_recipient)
  `).run(tenantId, channel.toUpperCase(), successRateTarget, avgDeliveryMsTarget,
         p99DeliveryMsTarget, alertChannel, alertRecipient || null);
  const cfg = db.prepare('SELECT * FROM sla_configs WHERE tenant_id=? AND channel=?').get(tenantId, channel.toUpperCase());
  db.close();
  return cfg;
}

function listConfigs(tenantId = 'default') {
  const db   = getDb();
  const rows = db.prepare('SELECT * FROM sla_configs WHERE tenant_id=? ORDER BY channel').all(tenantId);
  db.close();
  return rows;
}

// ── SLA 메트릭 스냅샷 기록 ────────────────────────────────────────
function recordSnapshot(tenantId = 'default', channel, { success, latencyMs = 0 } = {}) {
  try {
    const db   = getDb();
    const hour = new Date().toISOString().slice(0, 13);
    db.prepare(`
      INSERT INTO sla_snapshots(tenant_id,channel,period_key,total_sent,success_cnt,fail_cnt,total_ms)
      VALUES(?,?,?,1,?,?,?)
      ON CONFLICT(tenant_id,channel,period_key) DO UPDATE SET
        total_sent  = total_sent  + 1,
        success_cnt = success_cnt + ?,
        fail_cnt    = fail_cnt    + ?,
        total_ms    = total_ms    + ?
    `).run(tenantId, channel.toUpperCase(), hour,
           success ? 1 : 0, success ? 0 : 1, latencyMs,
           success ? 1 : 0, success ? 0 : 1, latencyMs);
    db.close();
    // 비동기 SLA 위반 체크
    setImmediate(() => checkViolations(tenantId, channel).catch(() => {}));
  } catch {}
}

// ── SLA 현황 조회 ─────────────────────────────────────────────────
function getSlaStatus(tenantId = 'default') {
  const db      = getDb();
  const channels = ['EMAIL', 'SMS', 'KAKAO'];
  const now      = new Date();
  const last24h  = new Date(now.getTime() - 24 * 3600 * 1000).toISOString().slice(0, 13);

  const result = channels.map(ch => {
    const snap = db.prepare(`
      SELECT SUM(total_sent) AS total, SUM(success_cnt) AS success,
        SUM(fail_cnt) AS fail, SUM(total_ms) AS total_ms,
        MAX(p99_ms) AS p99
      FROM sla_snapshots
      WHERE tenant_id=? AND channel=? AND period_key >= ?
    `).get(tenantId, ch, last24h);

    const cfg    = db.prepare('SELECT * FROM sla_configs WHERE tenant_id=? AND channel=?').get(tenantId, ch);
    const target = { ...(SLA_TARGETS[ch] || {}), ...(cfg ? {
      successRate: cfg.success_rate_target,
      avgDeliveryMs: cfg.avg_delivery_ms_target,
      p99DeliveryMs: cfg.p99_delivery_ms_target,
    } : {}) };

    const total        = snap?.total || 0;
    const success      = snap?.success || 0;
    const successRate  = total > 0 ? +(success / total * 100).toFixed(2) : 100;
    const avgMs        = total > 0 && snap?.total_ms ? +(snap.total_ms / total).toFixed(0) : 0;
    const p99Ms        = snap?.p99 || 0;
    const incidentCount = db.prepare(
      "SELECT COUNT(*) AS cnt FROM sla_incidents WHERE tenant_id=? AND channel=? AND status='open'"
    ).get(tenantId, ch).cnt;

    return {
      channel        : ch,
      successRate,
      avgDeliveryMs  : avgMs,
      p99DeliveryMs  : p99Ms,
      incidentCount,
      slaTarget      : target.successRate,
      compliant      : successRate >= target.successRate,
      totalSent      : total,
      period         : 'last_24h',
    };
  });
  db.close();
  return result;
}

// ── 인시던트 관리 ─────────────────────────────────────────────────
function createIncident({ tenantId = 'default', channel, incidentType, severity = 'warning',
  title, detail, metricValue, threshold }) {
  const db = getDb();
  // 동일 채널·유형의 open 인시던트가 있으면 중복 생성 방지
  const existing = db.prepare(
    "SELECT id FROM sla_incidents WHERE tenant_id=? AND channel=? AND incident_type=? AND status='open'"
  ).get(tenantId, channel, incidentType);
  if (existing) { db.close(); return null; }

  const id = db.prepare(`
    INSERT INTO sla_incidents(tenant_id,channel,incident_type,severity,title,detail,metric_value,threshold)
    VALUES(?,?,?,?,?,?,?,?)
  `).run(tenantId, channel, incidentType, severity, title, detail || null,
         metricValue ?? null, threshold ?? null).lastInsertRowid;

  const inc = db.prepare('SELECT * FROM sla_incidents WHERE id=?').get(id);
  db.close();
  logger.warn('[SLA] 인시던트 생성', { id, channel, incidentType, severity, title });

  // 이벤트 버스 발행
  setImmediate(() => {
    try { require('../eventbus/eventBus').publish('quota.alert', { tenantId, channel, title, severity }); }
    catch {}
  });

  notifyIncident(inc).catch(err => logger.warn('[SLA] 알림 발송 실패', { id, error: err.message }));

  return inc;
}

/**
 * 인시던트가 열리면 SLA 설정의 알림 수신자(alertRecipient)에게 알린다.
 * 같은 유형의 인시던트가 열려 있는 동안에는 새로 만들지 않으므로 알림도 한 번만 간다.
 * 운영자에게 보내는 시스템 알림이라 수신거부·발송 한도 확인은 하지 않는다.
 */
async function notifyIncident(inc) {
  const db  = getDb();
  const cfg = db.prepare('SELECT alert_channel, alert_recipient FROM sla_configs WHERE tenant_id=? AND channel=?').get(inc.tenant_id, inc.channel);
  db.close();
  if (!cfg || !cfg.alert_recipient) return false;

  const subject = `[SLA ${inc.severity === 'critical' ? '심각' : '경고'}] ${inc.title}`;
  const lines   = [inc.detail, `채널: ${inc.channel}`, `발생: ${inc.opened_at || new Date().toISOString()}`, `인시던트 번호: ${inc.id}`].filter(Boolean);
  const { runAsTenant } = require('../tenant/tenantContext');
  await runAsTenant(inc.tenant_id, () => (
    String(cfg.alert_channel || 'EMAIL').toUpperCase() === 'SMS'
      ? require('../services/smsService').sendSms({ to: cfg.alert_recipient, content: `${subject} ${inc.detail || ''}`.trim().slice(0, 80) })
      : require('../services/emailService').sendEmail({ to: cfg.alert_recipient, subject, text: lines.join('\n'), system: true })
  ));
  logger.info('[SLA] 알림 발송', { id: inc.id, to: cfg.alert_recipient });
  return true;
}

function listIncidents({ tenantId = 'default', status, channel, severity, page = 1, limit = 30 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;
  const conds  = ['tenant_id=?'];
  const params = [tenantId];
  if (status)   { conds.push('status=?');   params.push(status); }
  if (channel)  { conds.push('channel=?');  params.push(channel.toUpperCase()); }
  if (severity) { conds.push('severity=?'); params.push(severity); }
  const where = 'WHERE ' + conds.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS cnt FROM sla_incidents ${where}`).get(...params).cnt;
  const rows  = db.prepare(`SELECT * FROM sla_incidents ${where} ORDER BY opened_at DESC LIMIT ? OFFSET ?`)
    .all(...params, lim, off);
  db.close();
  return { data: rows, pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

function resolveIncident(id, resolvedBy = 'admin') {
  const db  = getDb();
  const now = new Date().toISOString();
  db.prepare(`UPDATE sla_incidents SET status='resolved', resolved_at=?, resolved_by=? WHERE id=?`)
    .run(now, resolvedBy, id);
  const inc = db.prepare('SELECT * FROM sla_incidents WHERE id=?').get(id);
  db.close();
  return inc;
}

// ── SLA 위반 자동 체크 ────────────────────────────────────────────
async function checkViolations(tenantId, channel) {
  const status = getSlaStatus(tenantId);
  const ch     = status.find(s => s.channel === channel.toUpperCase());
  if (!ch || ch.totalSent < 10) return; // 표본 부족 시 스킵

  if (!ch.compliant) {
    createIncident({
      tenantId, channel: ch.channel,
      incidentType: 'high_fail_rate',
      severity    : ch.successRate < (ch.slaTarget - 2) ? 'critical' : 'warning',   // 설정한 목표보다 2%p 넘게 낮으면 심각
      title       : `${ch.channel} 성공률 SLA 미달`,
      detail      : `현재 ${ch.successRate}% < 목표 ${ch.slaTarget}%`,
      metricValue : ch.successRate,
      threshold   : ch.slaTarget,
    });
  }
}

function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT
      COUNT(CASE WHEN status='open' THEN 1 END)     AS open_incidents,
      COUNT(CASE WHEN status='resolved' THEN 1 END) AS resolved_incidents,
      COUNT(CASE WHEN severity='critical' AND status='open' THEN 1 END) AS critical_open
    FROM sla_incidents WHERE tenant_id=?
  `).get(tenantId);
  db.close();
  return row;
}

module.exports = {
  initSlaTables,
  setConfig, listConfigs,
  recordSnapshot, getSlaStatus,
  createIncident, listIncidents, resolveIncident,
  checkViolations, getStats,
};
