// src/omnichannel/omnichannelService.js  (v18)
// 옴니채널 통합 발송 — 한 번의 API 호출로 여러 채널에 순서대로 시도
// 구독 상태·할당량·개인화·장애조치를 모두 통합한 고수준 발송 엔진
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const crypto   = require('crypto');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// 지연 require (순환 방지)
const lazy = name => { let m; return () => m || (m = require(name)); };
const subSvc    = lazy('../subscription/subscriptionService');
const quotaSvc  = lazy('../quota/quotaService');
const personSvc = lazy('../personalization/personalizationService');
const smsS      = lazy('../services/smsService');
const emailS    = lazy('../services/emailService');
const deliveryS = lazy('../delivery/deliveryService');
const eventBus  = lazy('../eventbus/eventBus');

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initOmnichannelTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS omnichannel_requests (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      request_id   TEXT    UNIQUE,                     -- 고유 요청 ID
      recipient    TEXT    NOT NULL,
      channels     TEXT    NOT NULL,                   -- JSON ["EMAIL","SMS","KAKAO"]
      subject      TEXT,
      template_id  INTEGER,
      content      TEXT,
      variables    TEXT,                               -- JSON 개인화 변수
      strategy     TEXT    DEFAULT 'first_success',   -- first_success|all|best_effort
      status       TEXT    NOT NULL DEFAULT 'pending', -- pending|partial|success|failed
      results      TEXT,                               -- JSON [{channel,status,provider,error}]
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_ocr_tenant ON omnichannel_requests(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_ocr_recip  ON omnichannel_requests(recipient);
    CREATE INDEX IF NOT EXISTS idx_ocr_status ON omnichannel_requests(status);
  `);
  db.close();
  logger.info('[Omnichannel] 테이블 초기화 완료');
}

// ── 핵심 발송 로직 ────────────────────────────────────────────────
/**
 * 옴니채널 발송
 * @param {object} opts
 * @param {string}   opts.tenantId
 * @param {string}   opts.recipient       수신자 주소
 * @param {string[]} opts.channels        발송 채널 순서 ['EMAIL','SMS','KAKAO']
 * @param {string}   [opts.subject]       이메일 제목
 * @param {string}   [opts.content]       메시지 내용 (템플릿 미사용 시)
 * @param {number}   [opts.templateId]    템플릿 ID
 * @param {object}   [opts.variables]     개인화 변수
 * @param {string}   [opts.strategy]      first_success|all|best_effort
 * @param {string}   [opts.category]      구독 카테고리
 */
async function send({
  tenantId = 'default', recipient, channels = ['EMAIL'],
  subject, content, templateId, variables = {},
  strategy = 'first_success', category = 'all',
}) {
  if (!recipient) throw new Error('recipient 필수');
  if (!channels.length) throw new Error('channels 필수');

  const reqId   = `omni_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
  const results = [];

  // 템플릿 로드
  let templateBody = content || '';
  let templateSubj = subject || '';
  if (templateId) {
    const db  = getDb();
    const tpl = db.prepare('SELECT * FROM templates WHERE id=? AND tenant_id=?').get(templateId, tenantId || 'default');
    db.close();
    if (tpl) { templateBody = tpl.body || tpl.content || ''; templateSubj = tpl.subject || subject || ''; }
  }

  // 개인화 렌더링
  const rendered = personSvc().render(templateBody, { ...variables, recipient });
  const rendSubj = personSvc().render(templateSubj, variables);

  // 채널 순서대로 시도
  for (const channel of channels) {
    const ch = channel.toUpperCase();
    const entry = { channel: ch, status: 'skipped', provider: null, error: null };

    try {
      // 1) 구독 상태 확인
      if (!subSvc().isSubscribed(recipient, ch, tenantId, category)) {
        entry.status = 'skipped';
        entry.error  = '수신거부 상태';
        results.push(entry);
        if (strategy === 'first_success') continue;
        break;
      }

      // 2) 할당량 확인
      const qCheck = quotaSvc().checkQuota(tenantId, ch, 1);
      if (!qCheck.allowed) {
        entry.status = 'skipped';
        entry.error  = qCheck.reason;
        results.push(entry);
        continue;
      }

      // 3) 발송
      let result;
      if (ch === 'SMS') {
        result = await require('../services/dispatch').send({ channel: 'SMS', to: recipient, content: rendered, tenantId });
        entry.provider = 'sens';
      } else if (ch === 'EMAIL') {
        result = await require('../services/dispatch').send({ channel: 'EMAIL', to: recipient, subject: rendSubj || '알림', html: rendered, tenantId });
        entry.provider = 'smtp';
      } else if (ch === 'KAKAO') {
        // 카카오: 텍스트만
        const kakaoSvc = require('../kakao/kakaoService');
        result = await kakaoSvc.sendAlimtalk({ to: recipient, templateCode: templateId?.toString() || 'default', params: variables });
        entry.provider = 'aligo';
      }

      entry.status = 'success';
      // SMS·이메일은 발송 서비스가 send.success 를 알리고, 그 구독자가 사용량을 기록한다.
      // 여기서 또 기록하면 한 건이 세 번 집계된다. 카카오만 직접 알린다.
      if (ch === 'KAKAO') eventBus().publish('send.success', { tenantId, channel: ch, count: 1, recipient });

      // 딜리버리 리포트 생성
      deliveryS().createReport({ tenantId, channel: ch, recipient, provider: entry.provider,
        metadata: { requestId: reqId, strategy } });

    } catch (err) {
      entry.status = 'failed';
      entry.error  = err.message;
      eventBus().publish('send.failed', { tenantId, channel: ch, recipient, error: err.message });
      logger.warn('[Omnichannel] 채널 발송 실패', { ch, error: err.message });
    }

    results.push(entry);

    // 전략 분기
    if (strategy === 'first_success' && entry.status === 'success') break;
    if (strategy === 'all') continue;
    // best_effort: 계속
  }

  const succeeded = results.filter(r => r.status === 'success').length;
  const finalStatus = succeeded === channels.length ? 'success'
    : succeeded > 0 ? 'partial' : 'failed';

  // DB 저장
  const db = getDb();
  db.prepare(`
    INSERT INTO omnichannel_requests
      (tenant_id,request_id,recipient,channels,subject,content,variables,strategy,status,results)
    VALUES(?,?,?,?,?,?,?,?,?,?)
  `).run(tenantId, reqId, recipient,
         JSON.stringify(channels), rendSubj || null, rendered,
         variables ? JSON.stringify(variables) : null,
         strategy, finalStatus, JSON.stringify(results));
  db.close();

  return { requestId: reqId, recipient, strategy, finalStatus, channels: results };
}

// 여러 수신자에게 동시 발송
async function sendBulk({ tenantId = 'default', recipients, channels, subject, content, templateId, variables = {}, strategy = 'first_success', category = 'all' }) {
  const results = [];
  for (const recip of recipients) {
    const r = typeof recip === 'string' ? { recipient: recip } : recip;
    const merged = { tenantId, channels, subject, content, templateId, strategy, category, ...r, variables: { ...variables, ...(r.variables || {}) } };
    try { results.push(await send(merged)); }
    catch (e) { results.push({ recipient: r.recipient, finalStatus: 'error', error: e.message }); }
  }
  return results;
}

// ── 이력 조회 ─────────────────────────────────────────────────────
function listRequests({ tenantId = 'default', status, recipient, page = 1, limit = 30 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;
  const conds  = ['tenant_id=?'];
  const params = [tenantId];
  if (status)    { conds.push('status=?');          params.push(status); }
  if (recipient) { conds.push('recipient LIKE ?');  params.push(`%${recipient}%`); }
  const where = 'WHERE ' + conds.join(' AND ');
  const total  = db.prepare(`SELECT COUNT(*) AS cnt FROM omnichannel_requests ${where}`).get(...params).cnt;
  const rows   = db.prepare(`SELECT * FROM omnichannel_requests ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
    .all(...params, lim, off);
  db.close();
  return {
    data: rows.map(r => ({ ...r, channels: tryParse(r.channels, []), variables: tryParse(r.variables, {}), results: tryParse(r.results, []) })),
    pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) },
  };
}

function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(*) AS total,
      SUM(status='success') AS success,
      SUM(status='partial') AS partial,
      SUM(status='failed')  AS failed,
      COUNT(DISTINCT recipient) AS recipients
    FROM omnichannel_requests WHERE tenant_id=?
  `).get(tenantId);
  db.close();
  return row;
}

function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = { initOmnichannelTables, send, sendBulk, listRequests, getStats };
