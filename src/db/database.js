// src/db/database.js (v3)
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const logger = require('../utils/logger');

const DB_DIR = path.join(__dirname, '../../data');
const DB_PATH = path.join(DB_DIR, 'notifications.db');
if (!fs.existsSync(DB_DIR)) fs.mkdirSync(DB_DIR, { recursive: true });

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS send_logs (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    type         TEXT NOT NULL CHECK(type IN ('SMS','EMAIL')),
    provider     TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'pending'
                   CHECK(status IN ('pending','success','failed','retrying','scheduled')),
    recipient    TEXT NOT NULL,
    subject      TEXT,
    content      TEXT,
    template_id  INTEGER,
    request_id   TEXT,
    message_id   TEXT,
    error_msg    TEXT,
    retry_count  INTEGER DEFAULT 0,
    scheduled_at DATETIME,
    meta         TEXT,
    created_at   DATETIME DEFAULT (datetime('now','localtime')),
    updated_at   DATETIME DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE IF NOT EXISTS templates (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL UNIQUE,
    type        TEXT NOT NULL CHECK(type IN ('SMS','EMAIL','BOTH')),
    subject     TEXT,
    content     TEXT NOT NULL,
    html        TEXT,
    variables   TEXT,
    description TEXT,
    is_active   INTEGER DEFAULT 1,
    created_at  DATETIME DEFAULT (datetime('now','localtime')),
    updated_at  DATETIME DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE IF NOT EXISTS webhook_logs (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    source     TEXT NOT NULL,
    event_type TEXT,
    payload    TEXT NOT NULL,
    processed  INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE IF NOT EXISTS scheduled_jobs (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    type         TEXT NOT NULL CHECK(type IN ('SMS','EMAIL')),
    provider     TEXT NOT NULL DEFAULT 'sens',
    status       TEXT NOT NULL DEFAULT 'pending'
                   CHECK(status IN ('pending','processing','done','failed','cancelled')),
    recipient    TEXT NOT NULL,
    subject      TEXT,
    content      TEXT,
    html         TEXT,
    template_id  INTEGER,
    variables    TEXT,
    scheduled_at DATETIME NOT NULL,
    sent_at      DATETIME,
    retry_max    INTEGER DEFAULT 3,
    retry_count  INTEGER DEFAULT 0,
    error_msg    TEXT,
    meta         TEXT,
    created_at   DATETIME DEFAULT (datetime('now','localtime')),
    updated_at   DATETIME DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE IF NOT EXISTS blocklist (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    channel    TEXT NOT NULL CHECK(channel IN ('SMS','EMAIL','ALL')),
    address    TEXT NOT NULL,
    reason     TEXT,
    blocked_by TEXT DEFAULT 'system',
    is_active  INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT (datetime('now','localtime')),
    UNIQUE(channel, address)
  );

  CREATE INDEX IF NOT EXISTS idx_send_logs_type    ON send_logs(type);
  CREATE INDEX IF NOT EXISTS idx_send_logs_status  ON send_logs(status);
  CREATE INDEX IF NOT EXISTS idx_send_logs_created ON send_logs(created_at);
  CREATE INDEX IF NOT EXISTS idx_sched_status      ON scheduled_jobs(status);
  CREATE INDEX IF NOT EXISTS idx_sched_at          ON scheduled_jobs(scheduled_at);
  CREATE INDEX IF NOT EXISTS idx_block_address     ON blocklist(address);
  CREATE INDEX IF NOT EXISTS idx_block_channel     ON blocklist(channel);
  CREATE INDEX IF NOT EXISTS idx_templates_name    ON templates(name);
  CREATE INDEX IF NOT EXISTS idx_webhook_source    ON webhook_logs(source);
`);

logger.info('DB 연결 완료: ' + DB_PATH);
module.exports = db;

// ── v9 추가 테이블 (email tracking + broadcast) ──
function initV9Tables(db) {
  db.exec(`
    -- 이메일 추적 픽셀 / 링크
    CREATE TABLE IF NOT EXISTS email_tracking (
      id          TEXT PRIMARY KEY,       -- UUID
      log_id      INTEGER NOT NULL,       -- send_logs.id 참조
      tenant_id   TEXT DEFAULT 'default',
      type        TEXT NOT NULL,          -- 'open' | 'click'
      url         TEXT,                   -- click 시 원본 URL
      redirect_url TEXT,                  -- click 후 이동할 URL
      opened_at   DATETIME,
      clicked_at  DATETIME,
      open_count  INTEGER DEFAULT 0,
      click_count INTEGER DEFAULT 0,
      user_agent  TEXT,
      ip_address  TEXT,
      created_at  DATETIME DEFAULT (datetime('now','localtime'))
    );
    CREATE INDEX IF NOT EXISTS idx_email_tracking_log ON email_tracking(log_id);
    CREATE INDEX IF NOT EXISTS idx_email_tracking_tenant ON email_tracking(tenant_id);

    -- 브로드캐스트 캠페인
    CREATE TABLE IF NOT EXISTS broadcast_campaigns (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT NOT NULL,
      description TEXT,
      type        TEXT NOT NULL,          -- 'SMS' | 'EMAIL' | 'KAKAO'
      provider    TEXT,
      subject     TEXT,
      content     TEXT NOT NULL,
      html        TEXT,
      template_id INTEGER,
      variables   TEXT DEFAULT '{}',     -- JSON 기본 변수
      status      TEXT DEFAULT 'draft',  -- draft | scheduled | sending | done | cancelled
      total_count INTEGER DEFAULT 0,
      sent_count  INTEGER DEFAULT 0,
      success_count INTEGER DEFAULT 0,
      fail_count  INTEGER DEFAULT 0,
      tenant_id   TEXT DEFAULT 'default',
      scheduled_at DATETIME,
      started_at  DATETIME,
      finished_at DATETIME,
      created_by  TEXT,
      created_at  DATETIME DEFAULT (datetime('now','localtime')),
      updated_at  DATETIME DEFAULT (datetime('now','localtime'))
    );

    -- 브로드캐스트 수신자 목록
    CREATE TABLE IF NOT EXISTS broadcast_recipients (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      campaign_id  INTEGER NOT NULL,
      recipient    TEXT NOT NULL,         -- 전화번호 또는 이메일
      variables    TEXT DEFAULT '{}',     -- JSON 개별 변수 (기본 변수 오버라이드)
      status       TEXT DEFAULT 'pending',-- pending | sent | failed | skipped
      log_id       INTEGER,
      error_msg    TEXT,
      sent_at      DATETIME,
      FOREIGN KEY (campaign_id) REFERENCES broadcast_campaigns(id)
    );
    CREATE INDEX IF NOT EXISTS idx_broadcast_recipients_campaign ON broadcast_recipients(campaign_id);
    CREATE INDEX IF NOT EXISTS idx_broadcast_recipients_status   ON broadcast_recipients(campaign_id, status);
  `);
}

// database.js 원본 초기화 함수에 v9 호출 추가 (안전하게 시도)
try {
  const _db = require('better-sqlite3');
  // 이미 초기화된 DB 인스턴스가 있으면 v9 테이블 추가
  const existingDb = module.exports;
  if (existingDb && existingDb.exec) {
    initV9Tables(existingDb);
  }
} catch {}

module.exports.initV9Tables = initV9Tables;
