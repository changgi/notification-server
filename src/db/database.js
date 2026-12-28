// src/db/database.js (v3)
const Database = require('./connection');
const path = require('path');
const fs = require('fs');
const logger = require('../utils/logger');

const DB_PATH = require('./dbPath');   // DB_PATH 환경 변수 또는 ./data/notifications.db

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
    updated_at   DATETIME DEFAULT (datetime('now','localtime')),
    tenant_id    TEXT DEFAULT 'default'
  );

  CREATE TABLE IF NOT EXISTS templates (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    type        TEXT NOT NULL CHECK(type IN ('SMS','EMAIL','BOTH')),
    subject     TEXT,
    content     TEXT NOT NULL,
    html        TEXT,
    variables   TEXT,
    description TEXT,
    is_active   INTEGER DEFAULT 1,
    created_at  DATETIME DEFAULT (datetime('now','localtime')),
    updated_at  DATETIME DEFAULT (datetime('now','localtime')),
    tenant_id   TEXT DEFAULT 'default',
    UNIQUE(tenant_id, name)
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
    updated_at   DATETIME DEFAULT (datetime('now','localtime')),
    tenant_id    TEXT DEFAULT 'default'
  );

  CREATE TABLE IF NOT EXISTS blocklist (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    channel    TEXT NOT NULL CHECK(channel IN ('SMS','EMAIL','ALL')),
    address    TEXT NOT NULL,
    reason     TEXT,
    blocked_by TEXT DEFAULT 'system',
    is_active  INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT (datetime('now','localtime')),
    tenant_id  TEXT DEFAULT 'default',
    UNIQUE(tenant_id, channel, address)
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

// ── 이전 버전 DB 올리기 (멱등) ───────────────────────────────────
// 1) 핵심 테이블에 tenant_id 가 없으면 추가한다.
// 2) templates 의 이름, blocklist 의 (채널, 주소) 유일 제약이 테넌트 구분 없이 전역이면
//    테이블을 다시 만들어 테넌트 범위로 바꾼다. (SQLite 는 테이블 제약을 고칠 수 없다.)
//    전역 제약이면 한 테넌트의 템플릿 이름·수신거부가 다른 테넌트와 충돌한다.
function hasColumn(table, column) {
  return !!db.prepare(`SELECT 1 FROM pragma_table_xinfo('${table}') WHERE name = ?`).get(column);
}
for (const table of ['send_logs', 'templates', 'scheduled_jobs', 'blocklist']) {
  if (!hasColumn(table, 'tenant_id')) db.exec(`ALTER TABLE ${table} ADD COLUMN tenant_id TEXT DEFAULT 'default'`);
}

function uniqueColumnSets(table) {
  return db.prepare(`SELECT name FROM pragma_index_list('${table}') WHERE "unique" = 1`).all()
    .map(ix => db.prepare(`SELECT name FROM pragma_index_info('${ix.name}') ORDER BY seqno`).all().map(c => c.name).join(','));
}

function rebuildTable(table, createSql, columns) {
  logger.info(`[DB] ${table}: 유일 제약을 테넌트 범위로 바꾸기 위해 테이블을 다시 만듭니다`);
  db.pragma('foreign_keys = OFF');           // DROP 이 다른 테이블의 CASCADE 를 건드리지 않게
  try {
    db.transaction(() => {
      db.exec(createSql.replace(`TABLE ${table}`, `TABLE ${table}__new`));
      db.exec(`INSERT INTO ${table}__new (${columns}) SELECT ${columns} FROM ${table}`);
      db.exec(`DROP TABLE ${table}`);
      db.exec(`ALTER TABLE ${table}__new RENAME TO ${table}`);
    })();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

if (uniqueColumnSets('templates').includes('name')) {
  rebuildTable('templates', `
    CREATE TABLE templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('SMS','EMAIL','BOTH')),
      subject TEXT, content TEXT NOT NULL, html TEXT, variables TEXT, description TEXT,
      is_active INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT (datetime('now','localtime')),
      updated_at DATETIME DEFAULT (datetime('now','localtime')),
      tenant_id TEXT DEFAULT 'default',
      UNIQUE(tenant_id, name)
    )`, 'id, name, type, subject, content, html, variables, description, is_active, created_at, updated_at, tenant_id');
}
if (uniqueColumnSets('blocklist').includes('channel,address')) {
  rebuildTable('blocklist', `
    CREATE TABLE blocklist (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel TEXT NOT NULL CHECK(channel IN ('SMS','EMAIL','ALL')),
      address TEXT NOT NULL, reason TEXT, blocked_by TEXT DEFAULT 'system',
      is_active INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT (datetime('now','localtime')),
      tenant_id TEXT DEFAULT 'default',
      UNIQUE(tenant_id, channel, address)
    )`, 'id, channel, address, reason, blocked_by, is_active, created_at, tenant_id');
}
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_block_address     ON blocklist(address);
  CREATE INDEX IF NOT EXISTS idx_block_channel     ON blocklist(channel);
  CREATE INDEX IF NOT EXISTS idx_templates_name    ON templates(name);
  CREATE INDEX IF NOT EXISTS idx_send_logs_tenant  ON send_logs(tenant_id, created_at);
  -- 상태·유형으로 거른 목록과 건수용. 이것이 없으면 "실패한 발송만 보기"가 그 테넌트의 이력 전체를 읽는다
  -- (이력 30만 건에서 건수 한 번에 92ms — 그동안 서버의 다른 요청이 모두 기다린다).
  CREATE INDEX IF NOT EXISTS idx_send_logs_tenant_status ON send_logs(tenant_id, status, created_at);
  CREATE INDEX IF NOT EXISTS idx_send_logs_tenant_type   ON send_logs(tenant_id, type, created_at);
  -- 기간별 집계(오늘·이번 달의 유형·상태·발송사별 건수: 일간 한도, 대시보드, 과금)를 이력 행을 열지 않고 색인만 읽어 계산한다
  CREATE INDEX IF NOT EXISTS idx_send_logs_tenant_time ON send_logs(tenant_id, created_at, type, status, provider);
  -- 전체 기간 요약(유형·발송사·상태별 건수)을 색인만 읽고 계산한다
  CREATE INDEX IF NOT EXISTS idx_send_logs_tenant_summary ON send_logs(tenant_id, type, provider, status);
  CREATE INDEX IF NOT EXISTS idx_templates_tenant  ON templates(tenant_id);
  CREATE INDEX IF NOT EXISTS idx_sched_tenant      ON scheduled_jobs(tenant_id);
`);

// ── 이름 별칭 (읽기 전용 생성 컬럼) ─────────────────────────────
// 기본 테이블은 type / content 라는 이름을 쓰지만, 이후에 추가된 모듈들은 같은 값을
// channel / body 라고 부른다. 두 이름이 모두 통하도록 가상 생성 컬럼을 둔다.
// 값은 원본 컬럼에서 계산되므로 따로 동기화할 필요가 없고, 쓰기는 type / content 로만 한다.
for (const [table, alias, source] of [
  ['send_logs', 'channel', 'type'],
  ['templates', 'channel', 'type'],
  ['templates', 'body',    'content'],
]) {
  if (!hasColumn(table, alias)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${alias} TEXT GENERATED ALWAYS AS (${source}) VIRTUAL`);
}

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
  const _db = require('./connection');
  // 이미 초기화된 DB 인스턴스가 있으면 v9 테이블 추가
  const existingDb = module.exports;
  if (existingDb && existingDb.exec) {
    initV9Tables(existingDb);
  }
} catch {}

module.exports.initV9Tables = initV9Tables;
