// src/marketplace/marketplaceService.js  (v26)
// 템플릿 마켓플레이스 — 공개 템플릿 공유, 별점, 포크, 카테고리 탐색
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const { insertTemplate } = require('../templates/templateStore');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initMarketplaceTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS marketplace_listings (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      template_id  INTEGER,               -- 원본 template.id (NULL=마켓플레이스 전용)
      name         TEXT    NOT NULL,
      description  TEXT,
      channel      TEXT    NOT NULL DEFAULT 'EMAIL',
      category     TEXT    DEFAULT 'general',
      -- 카테고리: general|marketing|transactional|notification|auth|onboarding|survey|alert
      subject      TEXT,
      body         TEXT    NOT NULL,
      preview_html TEXT,
      variables    TEXT,                  -- JSON 사용 변수 목록
      tags         TEXT,                  -- JSON 태그
      author       TEXT    DEFAULT 'anonymous',
      author_url   TEXT,
      is_public    INTEGER DEFAULT 1,
      is_verified  INTEGER DEFAULT 0,     -- 운영자 검증 템플릿
      fork_count   INTEGER DEFAULT 0,
      install_count INTEGER DEFAULT 0,
      rating_avg   REAL    DEFAULT 0,
      rating_count INTEGER DEFAULT 0,
      language     TEXT    DEFAULT 'ko',  -- ko|en|ja
      license      TEXT    DEFAULT 'MIT',
      version      TEXT    DEFAULT '1.0.0',
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS marketplace_ratings (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      listing_id   INTEGER NOT NULL REFERENCES marketplace_listings(id) ON DELETE CASCADE,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      rating       INTEGER NOT NULL CHECK(rating >= 1 AND rating <= 5),
      review       TEXT,
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(listing_id, tenant_id)
    );

    CREATE TABLE IF NOT EXISTS marketplace_installs (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      listing_id   INTEGER NOT NULL,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      installed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(listing_id, tenant_id)
    );

    CREATE INDEX IF NOT EXISTS idx_ml_channel  ON marketplace_listings(channel);
    CREATE INDEX IF NOT EXISTS idx_ml_category ON marketplace_listings(category);
    CREATE INDEX IF NOT EXISTS idx_ml_public   ON marketplace_listings(is_public);
    CREATE INDEX IF NOT EXISTS idx_mr_listing  ON marketplace_ratings(listing_id);
  `);

  // 샘플 템플릿 시드
  _seedSampleListings(db);
  db.close();
  logger.info('[Marketplace] 테이블 초기화 완료');
}

// ── 탐색 & 검색 ───────────────────────────────────────────────────
function listListings({
  channel, category, language, search, isVerified,
  sortBy = 'install_count', page = 1, limit = 20,
} = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;

  const conds  = ['is_public=1'];
  const params = [];
  if (channel)    { conds.push('channel=?');    params.push(channel.toUpperCase()); }
  if (category)   { conds.push('category=?');   params.push(category); }
  if (language)   { conds.push('language=?');   params.push(language); }
  if (isVerified) { conds.push('is_verified=1'); }
  if (search)     { conds.push('(name LIKE ? OR description LIKE ? OR tags LIKE ?)');
                    params.push(`%${search}%`, `%${search}%`, `%${search}%`); }

  const allowed = ['install_count','rating_avg','fork_count','created_at'];
  const orderCol = allowed.includes(sortBy) ? sortBy : 'install_count';

  const where = 'WHERE ' + conds.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS cnt FROM marketplace_listings ${where}`).get(...params).cnt;
  const rows  = db.prepare(`SELECT * FROM marketplace_listings ${where} ORDER BY ${orderCol} DESC LIMIT ? OFFSET ?`)
    .all(...params, lim, off);
  db.close();
  return { data: rows.map(_parseListing), pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

// 공개된 목록이거나, 요청한 테넌트가 만든 목록일 때만 보인다.
// (이전에는 비공개로 돌린 목록도 번호만 알면 조회·복제·평가할 수 있었다)
const VISIBLE = '(is_public=1 OR tenant_id=?)';

function getListing(id, tenantId = null) {
  const db = getDb();
  const l  = db.prepare(`SELECT * FROM marketplace_listings WHERE id=? AND ${VISIBLE}`).get(id, tenantId);
  if (!l) { db.close(); return null; }
  const ratings = db.prepare('SELECT * FROM marketplace_ratings WHERE listing_id=? ORDER BY created_at DESC LIMIT 10').all(id);
  db.close();
  return { ..._parseListing(l), ratings };
}

// ── 등록 ─────────────────────────────────────────────────────────
function publish({ tenantId = 'default', templateId, name, description, channel = 'EMAIL',
  category = 'general', subject, body, previewHtml, variables = [], tags = [],
  author, authorUrl, isPublic = true, language = 'ko', license = 'MIT' }) {
  if (!name) throw new Error('name 필수');
  if (!body) throw new Error('body 필수');

  const db = getDb();
  const id = db.prepare(`
    INSERT INTO marketplace_listings
      (tenant_id,template_id,name,description,channel,category,subject,body,preview_html,
       variables,tags,author,author_url,is_public,language,license)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(tenantId, templateId || null, name, description || null,
         channel.toUpperCase(), category, subject || null, body, previewHtml || null,
         JSON.stringify(variables), JSON.stringify(tags),
         author || 'anonymous', authorUrl || null,
         isPublic ? 1 : 0, language, license).lastInsertRowid;
  const l = db.prepare('SELECT * FROM marketplace_listings WHERE id=?').get(id);
  db.close();
  return _parseListing(l);
}

function updateListing(id, tenantId, updates) {
  const db = getDb();
  const l  = db.prepare('SELECT * FROM marketplace_listings WHERE id=? AND tenant_id=?').get(id, tenantId);
  if (!l) { db.close(); return null; }
  const allowed = ['name','description','body','subject','preview_html','category','tags','is_public','language'];
  const sets = []; const vals = [];
  allowed.forEach(f => {
    const jk = f.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
    const v  = updates[jk] !== undefined ? updates[jk] : updates[f];
    if (v !== undefined) { sets.push(`${f}=?`); vals.push(typeof v === 'object' ? JSON.stringify(v) : v); }
  });
  sets.push('updated_at=?'); vals.push(new Date().toISOString());
  if (sets.length > 1) db.prepare(`UPDATE marketplace_listings SET ${sets.join(',')} WHERE id=?`).run(...vals, id);
  const result = db.prepare('SELECT * FROM marketplace_listings WHERE id=?').get(id);
  db.close();
  return _parseListing(result);
}

// ── 설치 (포크) ──────────────────────────────────────────────────
/**
 * 마켓플레이스 템플릿을 테넌트의 templates 테이블에 복사
 */
function install(listingId, tenantId = 'default', options = {}) {
  const db  = getDb();
  const l   = db.prepare('SELECT * FROM marketplace_listings WHERE id=? AND is_public=1').get(listingId);
  if (!l) { db.close(); throw new Error('리스팅 없음'); }

  // templates 테이블에 복사
  const name = options.name || `${l.name} (설치됨)`;
  const tplId = insertTemplate(db, { tenantId, name, channel: l.channel, subject: l.subject, body: l.body });

  // 설치 기록
  db.prepare(`
    INSERT OR IGNORE INTO marketplace_installs(listing_id,tenant_id) VALUES(?,?)
  `).run(listingId, tenantId);
  db.prepare(`
    UPDATE marketplace_listings SET install_count=install_count+1 WHERE id=?
  `).run(listingId);

  const tpl = db.prepare('SELECT * FROM templates WHERE id=? AND tenant_id=?').get(tplId, tenantId);
  db.close();
  return { installed: true, templateId: tplId, template: tpl };
}

/**
 * fork: 원본 유지 + 내 마켓플레이스에 복사 등록
 */
function fork(listingId, tenantId = 'default', { name, author } = {}) {
  const db = getDb();
  const l  = db.prepare(`SELECT * FROM marketplace_listings WHERE id=? AND ${VISIBLE}`).get(listingId, tenantId);
  if (!l) { db.close(); throw new Error('리스팅 없음'); }

  const id = db.prepare(`
    INSERT INTO marketplace_listings
      (tenant_id,name,description,channel,category,subject,body,preview_html,variables,tags,author,language)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(tenantId, name || `${l.name} (fork)`,
         `Forked from: ${l.name}`, l.channel, l.category,
         l.subject, l.body, l.preview_html,
         l.variables, l.tags, author || 'anonymous', l.language).lastInsertRowid;

  db.prepare('UPDATE marketplace_listings SET fork_count=fork_count+1 WHERE id=?').run(listingId);
  const newListing = db.prepare('SELECT * FROM marketplace_listings WHERE id=?').get(id);
  db.close();
  return _parseListing(newListing);
}

// ── 평점 ─────────────────────────────────────────────────────────
function rate(listingId, tenantId = 'default', { rating, review } = {}) {
  if (!rating || rating < 1 || rating > 5) throw new Error('rating 1~5 필수');
  const db = getDb();
  if (!db.prepare(`SELECT id FROM marketplace_listings WHERE id=? AND ${VISIBLE}`).get(listingId, tenantId)) { db.close(); throw new Error('리스팅 없음'); }
  db.prepare(`
    INSERT INTO marketplace_ratings(listing_id,tenant_id,rating,review)
    VALUES(?,?,?,?)
    ON CONFLICT(listing_id,tenant_id) DO UPDATE SET rating=excluded.rating, review=excluded.review
  `).run(listingId, tenantId, rating, review || null);

  // 평균 재계산
  const avg = db.prepare('SELECT AVG(rating) AS avg, COUNT(*) AS cnt FROM marketplace_ratings WHERE listing_id=?').get(listingId);
  db.prepare('UPDATE marketplace_listings SET rating_avg=?, rating_count=? WHERE id=?')
    .run(+(avg.avg||0).toFixed(2), avg.cnt, listingId);
  db.close();
  return { rated: true, listing_id: listingId, rating };
}

// ── 카테고리 목록 ─────────────────────────────────────────────────
function getCategories() {
  const db   = getDb();
  const rows = db.prepare(`
    SELECT category, COUNT(*) AS count FROM marketplace_listings WHERE is_public=1 GROUP BY category ORDER BY count DESC
  `).all();
  db.close();
  return rows;
}

function getStats() {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(*) AS total, SUM(is_public) AS public_count,
      SUM(is_verified) AS verified, SUM(install_count) AS total_installs,
      SUM(fork_count) AS total_forks, AVG(rating_avg) AS avg_rating
    FROM marketplace_listings
  `).get();
  db.close();
  return { ...row, avg_rating: row.avg_rating ? +row.avg_rating.toFixed(2) : 0 };
}

// ── 샘플 데이터 시드 ──────────────────────────────────────────────
function _seedSampleListings(db) {
  const count = db.prepare('SELECT COUNT(*) AS cnt FROM marketplace_listings').get().cnt;
  if (count > 0) return;

  const samples = [
    { name: '웰컴 이메일', category: 'onboarding', channel: 'EMAIL',
      subject: '{{name}}님, 환영합니다!',
      body: '<h2>안녕하세요 {{name}}님!</h2><p>회원가입을 축하드립니다. {{service_name}}를 이용해 주셔서 감사합니다.</p><p><a href="{{dashboard_url}}">시작하기</a></p>',
      tags: ['welcome','onboarding'], author: 'Notification Server', is_verified: 1, install_count: 342 },
    { name: '이메일 인증', category: 'auth', channel: 'EMAIL',
      subject: '[{{service_name}}] 이메일 인증 코드',
      body: '<p>인증 코드: <strong style="font-size:24px;letter-spacing:4px">{{code}}</strong></p><p>{{expire_min}}분 내에 입력해 주세요.</p>',
      tags: ['auth','otp','verification'], author: 'Notification Server', is_verified: 1, install_count: 891 },
    { name: '주문 확인 SMS', category: 'transactional', channel: 'SMS',
      body: '[{{shop_name}}] 주문(#{{order_no}}) 접수 완료. 총 {{amount}}원. 배송 시작 시 알림 예정.',
      tags: ['order','sms','ecommerce'], author: 'Community', install_count: 215 },
    { name: '비밀번호 재설정', category: 'auth', channel: 'EMAIL',
      subject: '비밀번호 재설정 안내',
      body: '<p>비밀번호 재설정 링크: <a href="{{reset_url}}">여기를 클릭</a></p><p>24시간 내 유효합니다.</p>',
      tags: ['password','reset','auth'], author: 'Notification Server', is_verified: 1, install_count: 567 },
    { name: '월간 리포트', category: 'notification', channel: 'EMAIL',
      subject: '{{month}} 월간 이용 리포트',
      body: '<h2>{{name}}님의 {{month}} 요약</h2><ul><li>총 발송: {{total_sent}}건</li><li>성공률: {{success_rate}}%</li><li>오픈율: {{open_rate}}%</li></ul>',
      tags: ['report','monthly','analytics'], author: 'Community', install_count: 128 },
    { name: '서비스 장애 알림', category: 'alert', channel: 'EMAIL',
      subject: '[긴급] {{service_name}} 장애 발생',
      body: '<p style="color:#ef4444"><strong>⚠️ 서비스 장애 발생</strong></p><p>시각: {{occurred_at}}</p><p>영향: {{impact}}</p><p>조치중: {{action}}</p>',
      tags: ['incident','alert','critical'], author: 'Community', install_count: 89 },
  ];

  const ins = db.prepare(`
    INSERT INTO marketplace_listings(name,description,channel,category,subject,body,tags,author,is_public,is_verified,install_count,rating_avg)
    VALUES(?,?,?,?,?,?,?,?,1,?,?,0)
  `);
  samples.forEach(s => {
    ins.run(s.name, null, s.channel, s.category, s.subject || null, s.body,
            JSON.stringify(s.tags), s.author, s.is_verified || 0, s.install_count || 0);
  });
}

function _parseListing(l) {
  if (!l) return null;
  return { ...l, variables: tryParse(l.variables, []), tags: tryParse(l.tags, []),
    is_public: !!l.is_public, is_verified: !!l.is_verified };
}
function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initMarketplaceTables,
  listListings, getListing, publish, updateListing,
  install, fork, rate, getCategories, getStats,
};
