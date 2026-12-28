// src/aicomposer/aiComposerService.js  (v27)
// AI 메시지 자동 생성 — Claude API를 활용한 알림 메시지 초안 생성
// 채널·목적·수신자·톤에 맞는 메시지 자동 작성, A/B 변형 생성, 다국어 번역
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const { insertTemplate } = require('../templates/templateStore');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initAiComposerTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_compositions (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      request_id   TEXT    UNIQUE,
      channel      TEXT    NOT NULL DEFAULT 'EMAIL',
      purpose      TEXT    NOT NULL,      -- welcome|transact|promo|alert|reminder|survey
      tone         TEXT    DEFAULT 'friendly',  -- formal|friendly|urgent|playful
      language     TEXT    DEFAULT 'ko',
      context      TEXT,                  -- JSON 컨텍스트 정보
      subject      TEXT,
      body         TEXT,
      variants     TEXT,                  -- JSON A/B 변형 배열
      tokens_used  INTEGER DEFAULT 0,
      model        TEXT    DEFAULT 'claude-sonnet-4-20250514',
      was_approved INTEGER DEFAULT 0,
      template_id  INTEGER,              -- 저장된 템플릿 ID
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_ac_tenant ON ai_compositions(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_ac_purpose ON ai_compositions(purpose);
  `);
  db.close();
  logger.info('[AIComposer] 테이블 초기화 완료');
}

// ── 메시지 생성 ───────────────────────────────────────────────────
// Claude API 호출 설정.
// ANTHROPIC_API_KEY 가 없으면 외부로 요청하지 않고 곧바로 내장 기본 문안(폴백)을 쓴다.
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const AI_MODEL = process.env.AI_MODEL || 'claude-sonnet-5-6';
function anthropicHeaders() {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error('ANTHROPIC_API_KEY 미설정');
  return {
    'Content-Type': 'application/json',
    'x-api-key': key,
    'anthropic-version': process.env.ANTHROPIC_VERSION || '2026-10-21',
  };
}

/**
 * Claude API로 메시지 초안 생성
 * @param {object} opts
 * @param {string} opts.channel      EMAIL|SMS|KAKAO|INAPP
 * @param {string} opts.purpose      welcome|transact|promo|alert|reminder|survey
 * @param {string} opts.tone         formal|friendly|urgent|playful
 * @param {string} opts.language     ko|en|ja|zh
 * @param {object} opts.context      { serviceName, userName, variables, ... }
 * @param {number} opts.variants     A/B 변형 수 (1~3)
 */
async function compose({
  tenantId = 'default', channel = 'EMAIL', purpose = 'notification',
  tone = 'friendly', language = 'ko', context = {},
  variants = 1, saveToDb = true,
}) {
  const crypto    = require('crypto');
  const requestId = 'comp_' + crypto.randomBytes(6).toString('hex');

  const prompt = _buildPrompt({ channel, purpose, tone, language, context, variants });

  let subject = '', body = '', variantList = [], tokensUsed = 0;

  try {
    const res = await fetch(ANTHROPIC_URL, {
      signal: AbortSignal.timeout(30000),   // 응답이 없으면 30초 뒤에 끊는다
      method : 'POST',
      headers: anthropicHeaders(),
      body   : JSON.stringify({
        model     : AI_MODEL,
        max_tokens: 1000,
        messages  : [{ role: 'user', content: prompt }],
      }),
    });

    if (!res.ok) throw new Error(`API 오류: ${res.status}`);
    const data    = await res.json();
    const text    = data.content?.[0]?.text || '';
    tokensUsed    = (data.usage?.input_tokens || 0) + (data.usage?.output_tokens || 0);

    // JSON 파싱
    const clean  = text.replace(/```json|```/g, '').trim();
    const parsed = JSON.parse(clean);

    subject     = parsed.subject || '';
    body        = parsed.body    || parsed.content || '';
    variantList = parsed.variants || [];

    if (variants > 1 && variantList.length === 0 && body) {
      variantList = [{ label: 'A', subject, body }];
    }

  } catch (err) {
    logger.warn('[AIComposer] AI 생성 실패 — 기본 템플릿 사용', { error: err.message });
    // 폴백: 기본 메시지 생성
    ({ subject, body, variantList } = _fallbackCompose({ channel, purpose, tone, language, context, variants }));
  }

  const result = { requestId, channel, purpose, tone, language, subject, body, variants: variantList, tokensUsed };

  if (saveToDb) {
    const db = getDb();
    db.prepare(`
      INSERT INTO ai_compositions
        (tenant_id,request_id,channel,purpose,tone,language,context,subject,body,variants,tokens_used)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)
    `).run(tenantId, requestId, channel, purpose, tone, language,
           JSON.stringify(context), subject, body,
           JSON.stringify(variantList), tokensUsed);
    db.close();
  }

  return result;
}

/**
 * 기존 메시지 번역
 */
async function translate(text, { from = 'ko', to = 'en' } = {}) {
  const LANG = { ko: '한국어', en: '영어', ja: '일본어', zh: '중국어', es: '스페인어' };
  try {
    const res = await fetch(ANTHROPIC_URL, {
      method : 'POST',
      headers: anthropicHeaders(),
      body   : JSON.stringify({
        model     : AI_MODEL,
        max_tokens: 1000,
        messages  : [{
          role: 'user',
          content: `다음 텍스트를 ${LANG[to] || to}로 번역하세요. JSON 형식으로만 응답하세요:\n"${text}"\n\n{"translated": "번역된 텍스트"}`,
        }],
      }),
    });
    const data   = await res.json();
    const raw    = data.content?.[0]?.text || '';
    const parsed = JSON.parse(raw.replace(/```json|```/g, '').trim());
    return { original: text, translated: parsed.translated, from, to };
  } catch {
    return { original: text, translated: text, from, to, error: '번역 실패' };
  }
}

/**
 * 메시지 개선 제안
 */
async function improve(text, { channel = 'EMAIL', goal = '오픈율 향상' } = {}) {
  try {
    const res = await fetch(ANTHROPIC_URL, {
      method : 'POST',
      headers: anthropicHeaders(),
      body   : JSON.stringify({
        model     : AI_MODEL,
        max_tokens: 1000,
        messages  : [{
          role: 'user',
          content: `다음 ${channel} 메시지를 "${goal}" 목표로 개선해주세요. JSON으로만 응답하세요:\n원본: "${text}"\n\n{"improved": "개선된 텍스트", "changes": ["변경사항1", "변경사항2"], "expectedImprovement": "예상 효과"}`,
        }],
      }),
    });
    const data   = await res.json();
    const raw    = data.content?.[0]?.text || '';
    const parsed = JSON.parse(raw.replace(/```json|```/g, '').trim());
    return { original: text, ...parsed };
  } catch {
    return { original: text, improved: text, changes: [], error: '개선 실패' };
  }
}

/**
 * 제목 라인 A/B 변형 생성
 */
async function generateSubjectLines(topic, { count = 5, tone = 'friendly', language = 'ko' } = {}) {
  try {
    const res = await fetch(ANTHROPIC_URL, {
      method : 'POST',
      headers: anthropicHeaders(),
      body   : JSON.stringify({
        model     : AI_MODEL,
        max_tokens: 500,
        messages  : [{
          role: 'user',
          content: `주제 "${topic}"에 대한 이메일 제목 라인 ${count}개를 ${tone} 톤으로 생성하세요 (${language === 'ko' ? '한국어' : '영어'}).\nJSON으로만: {"subjects": ["제목1", "제목2", ...]}`,
        }],
      }),
    });
    const data   = await res.json();
    const raw    = data.content?.[0]?.text || '';
    const parsed = JSON.parse(raw.replace(/```json|```/g, '').trim());
    return { topic, subjects: parsed.subjects || [], tone, language };
  } catch {
    return { topic, subjects: [`${topic}에 대한 안내`, `[알림] ${topic}`, `${topic} 관련 중요 정보`], error: '생성 실패' };
  }
}

// ── 이력 조회 ─────────────────────────────────────────────────────
function listCompositions({ tenantId = 'default', purpose, channel, page = 1, limit = 20 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;
  const conds  = ['tenant_id=?'];
  const params = [tenantId];
  if (purpose) { conds.push('purpose=?'); params.push(purpose); }
  if (channel) { conds.push('channel=?'); params.push(channel.toUpperCase()); }
  const where = 'WHERE ' + conds.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS cnt FROM ai_compositions ${where}`).get(...params).cnt;
  const rows  = db.prepare(`SELECT * FROM ai_compositions ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
    .all(...params, lim, off);
  db.close();
  return { data: rows.map(r => ({ ...r, context: tryParse(r.context, {}), variants: tryParse(r.variants, []) })), pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

/**
 * 승인 후 템플릿으로 저장
 */
function approveAndSave(compositionId, tenantId = 'default') {
  const db   = getDb();
  const comp = db.prepare('SELECT * FROM ai_compositions WHERE id=? AND tenant_id=?').get(compositionId, tenantId);
  if (!comp) { db.close(); throw new Error('작성물 없음'); }

  const tplId = insertTemplate(db, {
    tenantId, name: `[AI] ${comp.purpose} (${comp.language})`,
    channel: comp.channel, subject: comp.subject, body: comp.body,
  });

  db.prepare('UPDATE ai_compositions SET was_approved=1, template_id=? WHERE id=?').run(tplId, compositionId);
  db.close();
  return { templateId: tplId, compositionId };
}

function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(*) AS total, SUM(was_approved) AS approved,
      SUM(tokens_used) AS total_tokens,
      COUNT(DISTINCT purpose) AS purposes,
      COUNT(DISTINCT language) AS languages
    FROM ai_compositions WHERE tenant_id=?
  `).get(tenantId);
  db.close();
  return row;
}

// ── 프롬프트 빌더 ─────────────────────────────────────────────────
function _buildPrompt({ channel, purpose, tone, language, context, variants }) {
  const CHANNEL_MAP = { EMAIL: '이메일', SMS: 'SMS (160자 이내)', KAKAO: '카카오 알림톡', INAPP: '인앱 알림' };
  const TONE_MAP    = { formal: '공식적이고 정중한', friendly: '친근하고 따뜻한', urgent: '긴급하고 강조적인', playful: '재미있고 캐주얼한' };
  const PURPOSE_MAP = { welcome: '신규 가입 환영', transact: '거래/주문 알림', promo: '프로모션/마케팅', alert: '긴급 알림', reminder: '리마인더', survey: '설문 요청', notification: '일반 알림' };
  const LANG_MAP    = { ko: '한국어', en: 'English', ja: '日本語', zh: '中文' };

  const ctxStr = Object.keys(context).length > 0
    ? `\n서비스/상황 컨텍스트: ${JSON.stringify(context)}`
    : '';

  const variantInstr = variants > 1
    ? `\n"variants" 배열에 ${variants}개 버전을 포함하세요 (label: "A", "B", ...)`
    : '';

  return `${LANG_MAP[language] || language}로 ${CHANNEL_MAP[channel] || channel} 메시지를 작성해 주세요.

목적: ${PURPOSE_MAP[purpose] || purpose}
톤앤매너: ${TONE_MAP[tone] || tone}
채널: ${CHANNEL_MAP[channel]}${ctxStr}
개인화 변수는 {{variableName}} 형식 사용

다음 JSON 형식으로만 응답하세요 (설명 없음):
{
  "subject": "이메일 제목 (SMS/INAPP는 생략)",
  "body": "메시지 본문",
  "preview": "30자 미리보기"${variantInstr ? ',\n  "variants": [{"label":"A","subject":"...","body":"..."},{"label":"B","subject":"...","body":"..."}]' : ''}
}${variantInstr}`;
}

function _fallbackCompose({ channel, purpose, tone, language, context, variants }) {
  const svc  = context.serviceName || '서비스';
  const name = context.userName    || '{{name}}';
  const fallbacks = {
    welcome    : { subject: `${svc}에 오신 것을 환영합니다!`, body: `안녕하세요 ${name}님! ${svc}에 가입하신 것을 환영합니다. 지금 바로 시작해 보세요.` },
    transact   : { subject: `[${svc}] 거래 완료 안내`, body: `${name}님의 거래가 완료되었습니다. 자세한 내용은 마이페이지에서 확인하세요.` },
    promo      : { subject: `${svc} 특별 혜택 안내`, body: `${name}님을 위한 특별 혜택이 준비되었습니다! 지금 확인해보세요.` },
    alert      : { subject: `[긴급] ${svc} 알림`, body: `중요한 알림이 있습니다. 즉시 확인이 필요합니다.` },
    reminder   : { subject: `[리마인더] ${svc}`, body: `${name}님, 잊지 마세요! 확인이 필요한 항목이 있습니다.` },
    notification: { subject: `${svc} 알림`, body: `${name}님께 새로운 알림이 있습니다.` },
  };
  const base = fallbacks[purpose] || fallbacks.notification;
  return { ...base, variantList: variants > 1 ? [{ label: 'A', ...base }] : [] };
}

function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initAiComposerTables,
  compose, translate, improve, generateSubjectLines,
  listCompositions, approveAndSave, getStats,
};
