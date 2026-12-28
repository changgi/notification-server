// src/digest/digestService.js  (v19)
// 다이제스트 발송 — 개별 알림을 모아 정해진 시간에 묶음 발송
// 사용자별 알림을 수집 → 스케줄 시점에 하나의 이메일로 합산 전송
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initDigestTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS digest_configs (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      name         TEXT    NOT NULL,
      description  TEXT,
      frequency    TEXT    NOT NULL DEFAULT 'daily',   -- realtime|hourly|daily|weekly
      send_hour    INTEGER DEFAULT 8,                  -- 발송 시각 (0~23)
      send_dow     INTEGER DEFAULT 1,                  -- 주간 발송 요일 (0=일, 1=월)
      channel      TEXT    NOT NULL DEFAULT 'EMAIL',
      subject_tpl  TEXT    NOT NULL DEFAULT '{{period}} 알림 요약 ({{count}}건)',
      header_tpl   TEXT,
      footer_tpl   TEXT,
      item_tpl     TEXT    NOT NULL DEFAULT '<li><strong>{{title}}</strong>: {{body}}</li>',
      max_items    INTEGER DEFAULT 50,
      is_active    INTEGER DEFAULT 1,
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS digest_items (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      config_id    INTEGER NOT NULL REFERENCES digest_configs(id) ON DELETE CASCADE,
      recipient    TEXT    NOT NULL,
      title        TEXT    NOT NULL,
      body         TEXT    NOT NULL,
      category     TEXT    DEFAULT 'general',
      priority     INTEGER DEFAULT 0,
      metadata     TEXT,
      status       TEXT    NOT NULL DEFAULT 'pending',  -- pending|included|skipped
      queued_at    DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS digest_runs (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      config_id    INTEGER NOT NULL,
      period_label TEXT,                               -- "2026-03-14" or "2026-03 W11"
      recipient    TEXT    NOT NULL,
      item_count   INTEGER DEFAULT 0,
      status       TEXT    NOT NULL DEFAULT 'pending', -- pending|sent|failed|skipped
      sent_at      DATETIME,
      error        TEXT,
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_dcfg_tenant ON digest_configs(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_di_config   ON digest_items(config_id, recipient, status);
    CREATE INDEX IF NOT EXISTS idx_dr_config   ON digest_runs(config_id);
  `);
  db.close();
  logger.info('[Digest] 테이블 초기화 완료');
}

// ── 다이제스트 설정 CRUD ──────────────────────────────────────────
function listConfigs(tenantId = 'default') {
  const db   = getDb();
  const rows = db.prepare(`
    SELECT dc.*,
      COUNT(DISTINCT di.recipient) AS subscriber_count,
      COUNT(di.id)                 AS pending_items,
      COUNT(dr.id)                 AS run_count
    FROM digest_configs dc
    LEFT JOIN digest_items di ON di.config_id=dc.id AND di.status='pending'
    LEFT JOIN digest_runs   dr ON dr.config_id=dc.id
    WHERE dc.tenant_id=?
    GROUP BY dc.id ORDER BY dc.created_at DESC
  `).all(tenantId);
  db.close();
  return rows;
}

function getConfig(id) {
  const db  = getDb();
  const cfg = db.prepare('SELECT * FROM digest_configs WHERE id=?').get(id);
  db.close();
  return cfg || null;
}

function createConfig({ tenantId = 'default', name, description, frequency = 'daily',
  sendHour = 8, sendDow = 1, channel = 'EMAIL', subjectTpl, headerTpl, footerTpl,
  itemTpl, maxItems = 50 }) {
  if (!name) throw new Error('name 필수');
  const db = getDb();
  const id = db.prepare(`
    INSERT INTO digest_configs
      (tenant_id,name,description,frequency,send_hour,send_dow,channel,subject_tpl,header_tpl,footer_tpl,item_tpl,max_items)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(tenantId, name, description || null, frequency, sendHour, sendDow,
         channel.toUpperCase(),
         subjectTpl || '{{period}} 알림 요약 ({{count}}건)',
         headerTpl || null, footerTpl || null,
         itemTpl   || '<li><strong>{{title}}</strong>: {{body}}</li>',
         maxItems).lastInsertRowid;
  const cfg = db.prepare('SELECT * FROM digest_configs WHERE id=?').get(id);
  db.close();
  return cfg;
}

function updateConfig(id, updates) {
  const db  = getDb();
  const cfg = db.prepare('SELECT * FROM digest_configs WHERE id=?').get(id);
  if (!cfg) { db.close(); return null; }
  const allowed = ['name','description','frequency','send_hour','send_dow','channel',
    'subject_tpl','header_tpl','footer_tpl','item_tpl','max_items','is_active'];
  const sets = []; const vals = [];
  allowed.forEach(f => {
    const jk = f.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
    const v  = updates[jk] !== undefined ? updates[jk] : updates[f];
    if (v !== undefined) { sets.push(`${f}=?`); vals.push(v); }
  });
  if (sets.length) db.prepare(`UPDATE digest_configs SET ${sets.join(',')} WHERE id=?`).run(...vals, id);
  const result = db.prepare('SELECT * FROM digest_configs WHERE id=?').get(id);
  db.close();
  return result;
}

function deleteConfig(id) {
  const db = getDb();
  db.prepare('DELETE FROM digest_configs WHERE id=?').run(id);
  db.close();
}

// ── 아이템 큐 ─────────────────────────────────────────────────────
/**
 * 다이제스트 큐에 아이템 추가
 * realtime 모드면 즉시 발송, 그 외는 다음 스케줄까지 적재
 */
async function queueItem({ tenantId = 'default', configId, recipient, title, body,
  category = 'general', priority = 0, metadata }) {
  const db  = getDb();
  // 자기 테넌트의 설정에만 넣을 수 있다
  const cfg = db.prepare('SELECT * FROM digest_configs WHERE id=? AND tenant_id=? AND is_active=1').get(configId, tenantId);
  if (!cfg) { db.close(); throw new Error(`다이제스트 설정 #${configId} 없음`); }

  const id = db.prepare(`
    INSERT INTO digest_items(tenant_id,config_id,recipient,title,body,category,priority,metadata)
    VALUES(?,?,?,?,?,?,?,?)
  `).run(tenantId, configId, recipient, title, body, category, priority,
         metadata ? JSON.stringify(metadata) : null).lastInsertRowid;
  db.close();

  // realtime 모드면 즉시 처리
  if (cfg.frequency === 'realtime') {
    setImmediate(() => processDigest(configId, recipient, tenantId).catch(() => {}));
  }

  return { id, queued: true, willSend: cfg.frequency === 'realtime' ? 'immediately' : `next ${cfg.frequency}` };
}

// ── 다이제스트 발송 처리 ──────────────────────────────────────────
/**
 * 특정 수신자에게 다이제스트 발송
 */
async function processDigest(configId, recipient, tenantId = 'default') {
  const db  = getDb();
  const cfg = db.prepare('SELECT * FROM digest_configs WHERE id=?').get(configId);
  if (!cfg) { db.close(); return; }

  const items = db.prepare(`
    SELECT * FROM digest_items
    WHERE config_id=? AND recipient=? AND status='pending'
    ORDER BY priority DESC, queued_at ASC
    LIMIT ?
  `).all(configId, recipient, cfg.max_items || 50);

  if (!items.length) { db.close(); return { skipped: true, reason: '아이템 없음' }; }

  const periodLabel = _getPeriodLabel(cfg.frequency);
  const render      = (tpl, vars) => tpl ? tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? '') : '';

  // HTML 빌드
  const itemsHtml = items.map(it => render(cfg.item_tpl, { title: it.title, body: it.body, category: it.category })).join('\n');
  const header    = cfg.header_tpl ? render(cfg.header_tpl, { recipient, period: periodLabel, count: String(items.length) }) : '';
  const footer    = cfg.footer_tpl ? render(cfg.footer_tpl, { recipient, period: periodLabel }) : '';
  const subject   = render(cfg.subject_tpl, { period: periodLabel, count: String(items.length), recipient });

  const html = `<html><body style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:20px">
${header}
<h2 style="color:#6c63ff">${subject}</h2>
<ul style="padding-left:20px;line-height:2">${itemsHtml}</ul>
${footer}
<hr style="border:none;border-top:1px solid #e5e7eb;margin-top:24px">
<p style="color:#9ca3af;font-size:12px">이 메일은 자동 생성된 다이제스트입니다.</p>
</body></html>`;

  // run 레코드 생성
  const runId = db.prepare(`
    INSERT INTO digest_runs(tenant_id,config_id,period_label,recipient,item_count,status)
    VALUES(?,?,?,?,?,?)
  `).run(tenantId, configId, periodLabel, recipient, items.length, 'pending').lastInsertRowid;

  // 아이템 상태 업데이트
  const ids = items.map(i => i.id);
  db.prepare(`UPDATE digest_items SET status='included' WHERE id IN (${ids.map(() => '?').join(',')})`)
    .run(...ids);
  db.close();

  // 발송
  try {
    await require('../services/dispatch').send({ channel: 'EMAIL', to: recipient, subject, html, tenantId });
    _updateRun(runId, 'sent');
    logger.info('[Digest] 발송 완료', { configId, recipient, items: items.length });
    return { sent: true, itemCount: items.length, runId };
  } catch (err) {
    _updateRun(runId, 'failed', err.message);
    // 보내지 못했으면 항목을 다시 대기 상태로 돌려 다음 주기에 포함되게 한다 (그대로 두면 영영 발송되지 않는다)
    const db3 = getDb();
    db3.prepare(`UPDATE digest_items SET status='pending' WHERE id IN (${ids.map(() => '?').join(',')})`).run(...ids);
    db3.close();
    logger.error('[Digest] 발송 실패', { configId, error: err.message });
    return { sent: false, error: err.message };
  }
}

/**
 * 다이제스트 스케줄 실행 (cron에서 호출)
 * 현재 시각에 맞는 frequency의 모든 config 처리
 */
async function runScheduledDigests(tenantId = 'default', now = new Date()) {
  const db   = getDb();
  // 발송 시각·요일은 기준 시간대(SCHEDULE_TIMEZONE, 기본 Asia/Seoul)로 해석한다. 서버 시계의 시간대와 무관하다.
  const { hour, dow } = require('../utils/scheduleClock').clockParts(now);

  const configs = db.prepare(`
    SELECT DISTINCT dc.*, di.recipient
    FROM digest_configs dc
    JOIN digest_items di ON di.config_id=dc.id AND di.status='pending'
    WHERE dc.tenant_id=? AND dc.is_active=1
      AND (
        (dc.frequency='hourly')
        OR (dc.frequency='daily'  AND dc.send_hour=?)
        OR (dc.frequency='weekly' AND dc.send_hour=? AND dc.send_dow=?)
      )
  `).all(tenantId, hour, hour, dow);
  db.close();

  const results = [];
  for (const cfg of configs) {
    const result = await processDigest(cfg.id, cfg.recipient, tenantId);
    results.push({ configId: cfg.id, recipient: cfg.recipient, ...result });
  }
  return results;
}

// ── 이력 조회 ─────────────────────────────────────────────────────
function listRuns(configId, { page = 1, limit = 30 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;
  const total = db.prepare('SELECT COUNT(*) AS cnt FROM digest_runs WHERE config_id=?').get(configId).cnt;
  const rows  = db.prepare('SELECT * FROM digest_runs WHERE config_id=? ORDER BY created_at DESC LIMIT ? OFFSET ?')
    .all(configId, lim, off);
  db.close();
  return { data: rows, pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

function listPendingItems(configId, recipient) {
  const db   = getDb();
  const rows = db.prepare(
    'SELECT * FROM digest_items WHERE config_id=? AND recipient=? AND status=\'pending\' ORDER BY priority DESC, queued_at ASC LIMIT 100'
  ).all(configId, recipient);
  db.close();
  return rows;
}

function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(DISTINCT dc.id) AS total_configs, SUM(dc.is_active) AS active_configs,
      COUNT(di.id) AS pending_items, COUNT(dr.id) AS total_runs,
      SUM(dr.status='sent') AS sent_runs
    FROM digest_configs dc
    LEFT JOIN digest_items di ON di.config_id=dc.id AND di.status='pending'
    LEFT JOIN digest_runs   dr ON dr.config_id=dc.id
    WHERE dc.tenant_id=?
  `).get(tenantId);
  db.close();
  return row;
}

function _updateRun(runId, status, error = null) {
  const db = getDb();
  db.prepare('UPDATE digest_runs SET status=?, sent_at=CURRENT_TIMESTAMP, error=? WHERE id=?')
    .run(status, error, runId);
  db.close();
}

function _getPeriodLabel(frequency) {
  const now = new Date();
  if (frequency === 'weekly') {
    const start = new Date(now); start.setDate(now.getDate() - now.getDay());
    return `${start.toISOString().slice(0,10)} 주`;
  }
  if (frequency === 'hourly') return now.toISOString().slice(0,13) + '시';
  return now.toISOString().slice(0,10);
}

module.exports = {
  initDigestTables,
  listConfigs, getConfig, createConfig, updateConfig, deleteConfig,
  queueItem, processDigest, runScheduledDigests,
  listRuns, listPendingItems, getStats,
};
