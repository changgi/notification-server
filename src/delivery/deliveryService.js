// src/delivery/deliveryService.js  (v16)
// 딜리버리 리포트 — 메시지 단위 상태 추적, DLR 수신, 재시도 집계
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const crypto   = require('crypto');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initDeliveryTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS delivery_reports (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id       TEXT    NOT NULL DEFAULT 'default',
      message_id      TEXT    UNIQUE,          -- 발송 서비스에서 부여한 ID
      log_id          INTEGER,                 -- send_logs.id 참조
      channel         TEXT    NOT NULL,        -- EMAIL|SMS|KAKAO
      recipient       TEXT    NOT NULL,
      status          TEXT    NOT NULL DEFAULT 'pending',
                                               -- pending|sent|delivered|failed|bounced|complained|opened|clicked
      provider        TEXT,                    -- sens|smtp|sendgrid|ses|aligo
      provider_msg_id TEXT,                    -- 공급자 메시지 ID
      sent_at         DATETIME,
      delivered_at    DATETIME,
      opened_at       DATETIME,
      clicked_at      DATETIME,
      failed_at       DATETIME,
      fail_reason     TEXT,
      retry_count     INTEGER DEFAULT 0,
      raw_dlr         TEXT,                    -- 공급자 DLR 원문 JSON
      metadata        TEXT,                    -- 추가 JSON
      created_at      DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at      DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS delivery_events (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      report_id   INTEGER NOT NULL REFERENCES delivery_reports(id) ON DELETE CASCADE,
      event       TEXT    NOT NULL,            -- sent|delivered|opened|clicked|failed|bounced
      detail      TEXT,
      provider_ts DATETIME,
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_dr_tenant   ON delivery_reports(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_dr_msgid    ON delivery_reports(message_id);
    CREATE INDEX IF NOT EXISTS idx_dr_status   ON delivery_reports(status);
    CREATE INDEX IF NOT EXISTS idx_dr_channel  ON delivery_reports(channel);
    CREATE INDEX IF NOT EXISTS idx_dr_recip    ON delivery_reports(recipient);
    CREATE INDEX IF NOT EXISTS idx_de_report   ON delivery_events(report_id);
  `);
  db.close();
  logger.info('[Delivery] 테이블 초기화 완료');
}

// ── 리포트 생성 / 업데이트 ────────────────────────────────────────
function createReport({ tenantId = 'default', messageId, logId, channel, recipient, provider, metadata }) {
  if (!channel || !recipient) { const err = new Error('channel, recipient 필수'); err.status = 400; throw err; }
  const db = getDb();
  const now = new Date().toISOString();
  // 메시지 ID 는 배달 상태 변경(공개 DLR)의 열쇠이기도 하다 — 추측할 수 없는 난수로 만든다
  const mid = messageId || `msg_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;

  // 같은 메시지 ID 의 보고서가 이미 있으면 그것을 갱신한다 — 단, 자기 테넌트의 것일 때만.
  // (이전에는 테넌트를 보지 않고 갱신해, 메시지 ID 만 알면 다른 테넌트의 보고서 상태를 되돌리고 내용을 받아 볼 수 있었다.
  //  갱신 뒤 이벤트를 남기는 단계도 잘못된 번호를 써서, 자기 보고서를 다시 보내는 것조차 실패했다)
  const existing = db.prepare('SELECT id, tenant_id FROM delivery_reports WHERE message_id=?').get(mid);
  if (existing && (existing.tenant_id || 'default') !== tenantId) {
    db.close();
    const err = new Error('이미 쓰이고 있는 messageId 입니다');
    err.status = 409;
    throw err;
  }
  let id;
  if (existing) {
    id = existing.id;
    db.prepare("UPDATE delivery_reports SET status='sent', sent_at=?, updated_at=CURRENT_TIMESTAMP WHERE id=?").run(now, id);
  } else {
    id = db.prepare(`
      INSERT INTO delivery_reports
        (tenant_id,message_id,log_id,channel,recipient,status,provider,sent_at,metadata)
      VALUES(?,?,?,?,?,'sent',?,?,?)
    `).run(tenantId, mid, logId || null, String(channel).toUpperCase(), recipient,
           provider || null, now, metadata ? JSON.stringify(metadata) : null).lastInsertRowid;
  }
  _addEvent(db, id, 'sent');
  db.close();
  return getReport(mid);
}

function updateStatus(messageId, status, { detail, providerTs, providerMsgId, rawDlr, failReason } = {}) {
  const db  = getDb();
  const now = new Date().toISOString();
  const rep = db.prepare('SELECT * FROM delivery_reports WHERE message_id=?').get(messageId);
  if (!rep) { db.close(); return null; }

  const tsCol = {
    delivered: 'delivered_at', opened: 'opened_at',
    clicked  : 'clicked_at',   failed : 'failed_at',
    bounced  : 'failed_at',
  }[status];

  db.prepare(`
    UPDATE delivery_reports SET
      status          = ?,
      ${tsCol ? `${tsCol} = ?,` : ''}
      provider_msg_id = COALESCE(?, provider_msg_id),
      fail_reason     = COALESCE(?, fail_reason),
      raw_dlr         = COALESCE(?, raw_dlr),
      updated_at      = ?
    WHERE message_id = ?
  `).run(
    status,
    ...(tsCol ? [now] : []),
    providerMsgId || null, failReason || null,
    rawDlr ? JSON.stringify(rawDlr) : null,
    now, messageId,
  );

  _addEvent(db, rep.id, status, detail, providerTs);

  // 이벤트 버스 발행 (비동기)
  setImmediate(() => {
    try {
      const eb = require('../eventbus/eventBus');
      if (status === 'delivered') eb.publish('send.success', { channel: rep.channel, recipient: rep.recipient, tenantId: rep.tenant_id });
      if (status === 'failed' || status === 'bounced') {
        eb.publish('send.failed', { channel: rep.channel, recipient: rep.recipient, tenantId: rep.tenant_id, error: failReason });
        if (status === 'bounced') eb.publish('subscription.bounce', { address: rep.recipient, channel: rep.channel, tenantId: rep.tenant_id, reason: failReason });
      }
      if (status === 'opened') eb.publish('email.open',  { channel: rep.channel, logId: rep.log_id, tenantId: rep.tenant_id });
      if (status === 'clicked') eb.publish('email.click', { channel: rep.channel, logId: rep.log_id, tenantId: rep.tenant_id });
    } catch {}
  });

  const updated = db.prepare('SELECT * FROM delivery_reports WHERE message_id=?').get(messageId);
  db.close();
  return _parseReport(updated);
}

// ── 조회 ──────────────────────────────────────────────────────────
function getReport(messageId) {
  const db  = getDb();
  const rep = db.prepare('SELECT * FROM delivery_reports WHERE message_id=?').get(messageId);
  if (!rep) { db.close(); return null; }
  const events = db.prepare('SELECT * FROM delivery_events WHERE report_id=? ORDER BY created_at').all(rep.id);
  db.close();
  return { ..._parseReport(rep), events };
}

function listReports({
  tenantId = 'default', channel, status, recipient,
  from, to, page = 1, limit = 50,
} = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(200, parseInt(limit));
  const off = (pg - 1) * lim;

  const conds  = ['tenant_id = ?'];
  const params = [tenantId];
  if (channel)   { conds.push('channel = ?');              params.push(channel.toUpperCase()); }
  if (status)    { conds.push('status = ?');               params.push(status); }
  if (recipient) { conds.push('recipient LIKE ?');         params.push(`%${recipient}%`); }
  if (from)      { conds.push("DATE(created_at) >= ?");    params.push(from); }
  if (to)        { conds.push("DATE(created_at) <= ?");    params.push(to); }

  const where = 'WHERE ' + conds.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS cnt FROM delivery_reports ${where}`).get(...params).cnt;
  const rows  = db.prepare(`SELECT * FROM delivery_reports ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
    .all(...params, lim, off);
  db.close();
  return {
    data: rows.map(_parseReport),
    pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) },
  };
}

function getDeliveryStats(tenantId = 'default', { from, to, channel } = {}) {
  const db  = getDb();
  const conds  = ['tenant_id = ?'];
  const params = [tenantId];
  if (channel) { conds.push('channel = ?'); params.push(channel.toUpperCase()); }
  if (from)    { conds.push("DATE(created_at) >= ?"); params.push(from); }
  if (to)      { conds.push("DATE(created_at) <= ?"); params.push(to); }
  const where = 'WHERE ' + conds.join(' AND ');

  const row = db.prepare(`
    SELECT
      COUNT(*)                            AS total,
      SUM(status='pending')               AS pending,
      SUM(status='sent')                  AS sent,
      SUM(status='delivered')             AS delivered,
      SUM(status='failed')                AS failed,
      SUM(status='bounced')               AS bounced,
      SUM(status='opened')                AS opened,
      SUM(status='clicked')               AS clicked,
      AVG(CASE WHEN delivered_at IS NOT NULL AND sent_at IS NOT NULL
          THEN (julianday(delivered_at)-julianday(sent_at))*86400 END) AS avg_delivery_sec
    FROM delivery_reports ${where}
  `).get(...params);

  const byChannel = db.prepare(`
    SELECT channel,
      COUNT(*) AS total,
      SUM(status='delivered') AS delivered,
      SUM(status='failed')    AS failed
    FROM delivery_reports ${where}
    GROUP BY channel
  `).all(...params);

  const total   = row.total || 0;
  const deliv   = row.delivered || 0;
  const fail    = row.failed || 0;
  const opened  = row.opened || 0;
  db.close();
  return {
    ...row,
    delivery_rate : total > 0 ? +(deliv  / total * 100).toFixed(2) : 0,
    fail_rate     : total > 0 ? +(fail   / total * 100).toFixed(2) : 0,
    open_rate     : deliv > 0 ? +(opened / deliv * 100).toFixed(2) : 0,
    avg_delivery_sec: row.avg_delivery_sec != null ? +row.avg_delivery_sec.toFixed(1) : null,
    byChannel,
  };
}

// DLR 웹훅 수신 처리 (공급자 → 서버)
function handleDlr(provider, payload) {
  try {
    let messageId, status, detail, rawDlr = payload;
    if (provider === 'sens') {
      messageId = payload.messageId || payload.requestId;
      status    = payload.statusCode === '2000' ? 'delivered' : 'failed';
      detail    = payload.statusName;
    } else if (provider === 'sendgrid') {
      messageId = payload.sg_message_id?.split('.')[0];
      const evMap = { delivered:'delivered', open:'opened', click:'clicked', bounce:'bounced', spamreport:'complained' };
      status    = evMap[payload.event] || 'sent';
      detail    = payload.reason;
    } else if (provider === 'ses') {
      const n   = payload.notificationType || payload.eventType;
      messageId = payload.mail?.messageId;
      status    = n === 'Delivery' ? 'delivered' : n === 'Bounce' ? 'bounced' : 'failed';
    } else {
      messageId = payload.messageId || payload.id;
      status    = payload.status || 'delivered';
    }
    if (messageId && status) return updateStatus(messageId, status, { detail, rawDlr });
    return null;
  } catch (err) {
    logger.error('[Delivery] DLR 처리 오류', { error: err.message });
    return null;
  }
}

function _addEvent(db, reportId, event, detail = null, providerTs = null) {
  db.prepare('INSERT INTO delivery_events(report_id,event,detail,provider_ts) VALUES(?,?,?,?)')
    .run(reportId, event, detail || null, providerTs || null);
}

function _parseReport(r) {
  if (!r) return null;
  return { ...r, metadata: tryParse(r.metadata), raw_dlr: tryParse(r.raw_dlr) };
}

function tryParse(s) { try { return JSON.parse(s); } catch { return s || null; } }

module.exports = {
  initDeliveryTables,
  createReport, updateStatus, handleDlr,
  getReport, listReports, getDeliveryStats,
};
