// src/sentiment/sentimentService.js  (v22)
// 메시지 감성 분석 + 자동 언어 감지
// 1단계: 규칙 기반 (즉시, 오프라인)
// 2단계: Claude API 기반 고급 분석 (선택적)
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initSentimentTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS sentiment_results (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      ref_id       INTEGER,   -- send_logs.id 또는 template.id
      ref_type     TEXT       DEFAULT 'message',  -- message|template
      text_hash    TEXT,      -- 동일 텍스트 중복 분석 방지
      language     TEXT,      -- ko|en|ja|zh|...
      lang_confidence REAL DEFAULT 0,
      sentiment    TEXT,      -- positive|negative|neutral|mixed
      score        REAL,      -- -1.0(부정) ~ 1.0(긍정)
      emotions     TEXT,      -- JSON {joy, anger, sadness, fear, surprise, trust}
      topics       TEXT,      -- JSON ['마케팅', '할인', ...]
      spam_score   REAL DEFAULT 0,  -- 0.0~1.0 스팸 가능성
      is_appropriate INTEGER DEFAULT 1,  -- 부적절 콘텐츠 여부
      issues       TEXT,      -- JSON ['긴 URL', '과도한 대문자', ...]
      engine       TEXT    DEFAULT 'rule',  -- rule|claude
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS sentiment_rules (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      rule_type    TEXT    NOT NULL,  -- spam_keyword|positive_word|negative_word|blocked_pattern
      pattern      TEXT    NOT NULL,
      score_impact REAL    DEFAULT 0,
      is_active    INTEGER DEFAULT 1,
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_sr_tenant ON sentiment_results(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_sr_hash   ON sentiment_results(text_hash);
  `);
  db.close();
  logger.info('[Sentiment] 테이블 초기화 완료');
}

// ── 규칙 기반 언어 감지 ───────────────────────────────────────────
function detectLanguage(text) {
  if (!text) return { language: 'unknown', confidence: 0 };

  // 한글 비율
  const ko = (text.match(/[\uAC00-\uD7AF\u3131-\u318E]/g) || []).length;
  // 일본어(히라가나+가타카나) 비율
  const ja = (text.match(/[\u3040-\u30FF]/g) || []).length;
  // 중국어 비율
  const zh = (text.match(/[\u4E00-\u9FFF]/g) || []).length;
  // 라틴 비율
  const en = (text.match(/[a-zA-Z]/g) || []).length;

  const total = text.length || 1;
  const scores = [
    { lang: 'ko', score: ko / total },
    { lang: 'ja', score: ja / total },
    { lang: 'zh', score: zh / total },
    { lang: 'en', score: en / total },
  ].sort((a, b) => b.score - a.score);

  const top = scores[0];
  if (top.score < 0.05) return { language: 'unknown', confidence: 0 };

  return {
    language: top.lang,
    confidence: +Math.min(1, top.score * 2).toFixed(3),
    breakdown: { ko: +(ko/total).toFixed(3), ja: +(ja/total).toFixed(3),
                 zh: +(zh/total).toFixed(3), en: +(en/total).toFixed(3) },
  };
}

// ── 규칙 기반 감성 분석 ───────────────────────────────────────────
// 한국어 + 영어 감성 사전
const POSITIVE_KO = ['감사','축하','환영','좋은','훌륭','혜택','무료','특별','할인','선물','기쁨','성공','행복','최고','완벽','소중','우수','추천'];
const NEGATIVE_KO = ['취소','오류','실패','경고','주의','문제','지연','불편','사과','유감','안타깝','긴급','위험','만료','마감'];
const POSITIVE_EN = ['thank','congrat','welcome','great','excellent','benefit','free','special','discount','gift','happy','success','best','perfect'];
const NEGATIVE_EN = ['cancel','error','fail','warning','caution','problem','delay','inconven','sorry','urgent','danger','expire','deadline','issue'];

// 스팸 지표
const SPAM_SIGNALS = ['무조건','100%','보장','즉시','지금 바로','클릭하세요','한정','마감임박',
  'FREE','CLICK NOW','LIMITED','GUARANTEED','!!!','💰💰','🚨🚨'];   // '100%' 는 위에 한 번만 둔다 (두 번 있으면 두 배로 센다)

function analyzeSentiment(text, tenantId = 'default') {
  if (!text || text.trim().length < 2) {
    return { sentiment: 'neutral', score: 0, emotions: {}, topics: [], spamScore: 0, isAppropriate: true, issues: [], engine: 'rule' };
  }

  const lower = text.toLowerCase();
  let score   = 0;

  // 긍정 점수
  [...POSITIVE_KO, ...POSITIVE_EN].forEach(word => {
    if (lower.includes(word.toLowerCase())) score += 0.15;
  });
  // 부정 점수
  [...NEGATIVE_KO, ...NEGATIVE_EN].forEach(word => {
    if (lower.includes(word.toLowerCase())) score -= 0.15;
  });

  score = Math.max(-1, Math.min(1, score));

  // 스팸 점수
  let spamScore = 0;
  SPAM_SIGNALS.forEach(sig => { if (text.includes(sig)) spamScore += 0.2; });
  // 대문자 비율
  // 영문이 충분히 있을 때만 본다. 한글 문안 속의 약어(SMS, KTX 등) 몇 글자로 "대문자 과다"가 되지 않게 한다.
  const upperCount = (text.match(/[A-Z]/g) || []).length;
  const lowerCount = (text.match(/[a-z]/g) || []).length;
  const upperRatio = upperCount + lowerCount >= 10 ? upperCount / Math.max(1, lowerCount) : 0;
  if (upperRatio > 2) spamScore += 0.2;
  // URL 갯수
  const urlCount = (text.match(/https?:\/\//g) || []).length;
  if (urlCount > 3) spamScore += 0.15;
  // 느낌표 갯수
  const exclamCount = (text.match(/!/g) || []).length;
  if (exclamCount > 3) spamScore += 0.1;
  spamScore = Math.min(1, spamScore);

  // 감성 분류
  const sentiment = score >= 0.15 ? 'positive' : score <= -0.15 ? 'negative' : 'neutral';

  // 감정 추정 (간단)
  const emotions = {
    joy    : score > 0.3 ? Math.min(1, score) : 0,
    anger  : score < -0.3 ? Math.min(1, Math.abs(score)) : 0,
    sadness: (lower.includes('사과') || lower.includes('유감') || lower.includes('sorry')) ? 0.5 : 0,
    fear   : (lower.includes('경고') || lower.includes('위험') || lower.includes('urgent')) ? 0.6 : 0,
    trust  : score > 0.1 ? 0.4 : 0,
    surprise: 0,
  };

  // 주제 추출 (간단한 키워드 매칭)
  const topics = [];
  if (/할인|discount|sale|프로모/i.test(text))  topics.push('프로모션');
  if (/주문|배송|결제|order|delivery/i.test(text)) topics.push('주문/배송');
  if (/가입|회원|계정|account|signup/i.test(text)) topics.push('계정');
  if (/공지|안내|알림|notice|update/i.test(text)) topics.push('공지사항');
  if (/인증|verification|code|otp/i.test(text))  topics.push('인증');

  // 이슈 감지
  const issues = [];
  if (spamScore > 0.4)      issues.push('스팸 가능성');
  if (exclamCount > 5)      issues.push('과도한 느낌표');
  if (upperRatio > 2)       issues.push('과도한 대문자');
  if (urlCount > 3)         issues.push('링크 과다');
  if (text.length > 2000)   issues.push('메시지 너무 길음');
  if (text.length < 10)     issues.push('메시지 너무 짧음');

  return {
    sentiment,
    score     : +score.toFixed(3),
    emotions,
    topics,
    spamScore : +spamScore.toFixed(3),
    isAppropriate: spamScore < 0.7,
    issues,
    engine: 'rule',
  };
}

// ── DB 저장 ───────────────────────────────────────────────────────
function saveResult({ tenantId = 'default', refId, refType = 'message', text, result }) {
  const db      = getDb();
  const hash    = _simpleHash(text || '');
  const langRes = detectLanguage(text || '');
  const id      = db.prepare(`
    INSERT INTO sentiment_results
      (tenant_id,ref_id,ref_type,text_hash,language,lang_confidence,
       sentiment,score,emotions,topics,spam_score,is_appropriate,issues,engine)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    tenantId, refId || null, refType, hash,
    langRes.language, langRes.confidence,
    result.sentiment, result.score,
    JSON.stringify(result.emotions || {}),
    JSON.stringify(result.topics || []),
    result.spamScore, result.isAppropriate ? 1 : 0,
    JSON.stringify(result.issues || []),
    result.engine || 'rule',
  ).lastInsertRowid;
  const row = db.prepare('SELECT * FROM sentiment_results WHERE id=?').get(id);
  db.close();
  return _parseRow(row);
}

// ── Claude API 기반 고급 분석 ─────────────────────────────────────
async function analyzeWithClaude(text, tenantId = 'default') {
  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      signal: AbortSignal.timeout(30000),   // 응답이 없으면 30초 뒤에 끊는다
      method : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body   : JSON.stringify({
        model     : 'claude-sonnet-4-20250514',
        max_tokens: 400,
        messages  : [{
          role: 'user',
          content: `다음 알림 메시지를 분석하고 JSON으로만 응답하세요 (설명 없이):
메시지: "${text.slice(0, 500)}"

응답 형식:
{
  "language": "ko|en|ja|zh",
  "sentiment": "positive|negative|neutral|mixed",
  "score": 0.0~1.0 (긍정=1, 부정=-1),
  "topics": ["주제1", "주제2"],
  "spamScore": 0.0~1.0,
  "isAppropriate": true|false,
  "issues": ["이슈1"],
  "summary": "한 줄 요약"
}`,
        }],
      }),
    });

    if (!response.ok) throw new Error(`API 오류: ${response.status}`);
    const data   = await response.json();
    const text2  = data.content?.[0]?.text || '';
    const clean  = text2.replace(/```json|```/g, '').trim();
    const parsed = JSON.parse(clean);

    return {
      ...parsed,
      emotions: {},
      engine  : 'claude',
    };
  } catch (err) {
    logger.warn('[Sentiment] Claude 분석 실패, rule 기반으로 폴백', { error: err.message });
    return { ...analyzeSentiment(text, tenantId), engine: 'rule_fallback' };
  }
}

// ── 일괄 분석 ─────────────────────────────────────────────────────
async function analyzeBatch(messages, { tenantId = 'default', useClaude = false } = {}) {
  const results = [];
  for (const msg of messages) {
    const text   = typeof msg === 'string' ? msg : (msg.content || msg.body || msg.text || '');
    const langRes = detectLanguage(text);
    const result  = useClaude
      ? await analyzeWithClaude(text, tenantId)
      : analyzeSentiment(text, tenantId);
    results.push({ ...result, language: langRes.language, langConfidence: langRes.confidence,
      text: text.slice(0, 100) });
  }
  return results;
}

// ── 조회 ─────────────────────────────────────────────────────────
function listResults({ tenantId = 'default', sentiment, refType, page = 1, limit = 30 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;
  const conds  = ['tenant_id=?'];
  const params = [tenantId];
  if (sentiment) { conds.push('sentiment=?'); params.push(sentiment); }
  if (refType)   { conds.push('ref_type=?');  params.push(refType); }
  const where = 'WHERE ' + conds.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS cnt FROM sentiment_results ${where}`).get(...params).cnt;
  const rows  = db.prepare(`SELECT * FROM sentiment_results ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
    .all(...params, lim, off);
  db.close();
  return { data: rows.map(_parseRow), pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(*) AS total,
      SUM(sentiment='positive') AS positive,
      SUM(sentiment='negative') AS negative,
      SUM(sentiment='neutral')  AS neutral,
      AVG(spam_score)           AS avg_spam,
      SUM(is_appropriate=0)     AS inappropriate,
      COUNT(DISTINCT language)  AS languages
    FROM sentiment_results WHERE tenant_id=?
  `).get(tenantId);
  db.close();
  return row;
}

// ── 언어 감지 단독 ────────────────────────────────────────────────
function detectLanguageBatch(texts) {
  return texts.map(t => ({ text: String(t).slice(0, 100), ...detectLanguage(t) }));
}

function _simpleHash(s) {
  let h = 0;
  for (let i = 0; i < Math.min(s.length, 200); i++) {
    h = ((h << 5) - h) + s.charCodeAt(i);
    h |= 0;
  }
  return h.toString(16);
}

function _parseRow(r) {
  if (!r) return null;
  return { ...r,
    emotions: tryParse(r.emotions, {}),
    topics  : tryParse(r.topics, []),
    issues  : tryParse(r.issues, []),
    isAppropriate: !!r.is_appropriate,
  };
}

function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initSentimentTables,
  detectLanguage, detectLanguageBatch,
  analyzeSentiment, analyzeWithClaude, analyzeBatch,
  saveResult, listResults, getStats,
};
