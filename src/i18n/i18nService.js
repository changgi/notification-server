// src/i18n/i18nService.js
/**
 * 다국어 발송 템플릿 지원 (i18n)
 *
 * 동작 방식:
 * 1. 템플릿 이름 뒤에 언어 코드를 붙여 자동 조회
 *    ex) "edu_welcome" + locale "en" → "edu_welcome_en" 시도
 *    없으면 → "edu_welcome_ko" (기본) → "edu_welcome" 순서로 폴백
 *
 * 2. 내장 번역 문자열 (시스템 메시지)
 *    i18n.t('error.missing_variable', { var: 'name' }, 'ko')
 */

const db     = require('../db/database');
const { currentTenantId } = require('../tenant/tenantContext');
const logger = require('../utils/logger');

// ── 지원 언어 ────────────────────────────────
const SUPPORTED_LOCALES = ['ko', 'en', 'ja', 'zh'];
const DEFAULT_LOCALE    = 'ko';

// ── 내장 번역 테이블 ─────────────────────────
const translations = {
  ko: {
    'error.missing_variable':     '템플릿 변수 누락: {{var}}',
    'error.template_not_found':   '템플릿을 찾을 수 없습니다: {{name}}',
    'error.blocked_recipient':    '수신거부 처리된 수신자입니다',
    'sms.fallback_notice':        '[카카오 알림톡 대체 문자] {{content}}',
    'report.subject.daily':       '[발송 리포트] 일간 현황 - {{date}}',
    'report.subject.weekly':      '[발송 리포트] 주간 현황 - {{from}} ~ {{to}}',
    'report.no_data':             '해당 기간 발송 데이터가 없습니다.',
    'schedule.confirm':           '예약 발송이 등록되었습니다. ({{datetime}} 예정)',
    'alert.failure_threshold':    '{{count}}건 연속 발송 실패가 발생했습니다.',
  },
  en: {
    'error.missing_variable':     'Missing template variable: {{var}}',
    'error.template_not_found':   'Template not found: {{name}}',
    'error.blocked_recipient':    'Recipient is unsubscribed',
    'sms.fallback_notice':        '[KakaoTalk Fallback] {{content}}',
    'report.subject.daily':       '[Report] Daily Summary - {{date}}',
    'report.subject.weekly':      '[Report] Weekly Summary - {{from}} ~ {{to}}',
    'report.no_data':             'No sending data for the selected period.',
    'schedule.confirm':           'Scheduled send registered. (Due: {{datetime}})',
    'alert.failure_threshold':    '{{count}} consecutive send failures detected.',
  },
  ja: {
    'error.missing_variable':     'テンプレート変数が不足しています: {{var}}',
    'error.template_not_found':   'テンプレートが見つかりません: {{name}}',
    'error.blocked_recipient':    '受信拒否されている宛先です',
    'sms.fallback_notice':        '[カカオ代替SMS] {{content}}',
    'report.subject.daily':       '[送信レポート] 日次レポート - {{date}}',
    'report.subject.weekly':      '[送信レポート] 週次レポート - {{from}} ~ {{to}}',
    'report.no_data':             '指定期間のデータがありません。',
    'schedule.confirm':           '予約送信を登録しました。({{datetime}} 予定)',
    'alert.failure_threshold':    '{{count}}件の連続送信失敗が発生しました。',
  },
  zh: {
    'error.missing_variable':     '模板变量缺失: {{var}}',
    'error.template_not_found':   '找不到模板: {{name}}',
    'error.blocked_recipient':    '该收件人已取消订阅',
    'sms.fallback_notice':        '[Kakao备用短信] {{content}}',
    'report.subject.daily':       '[发送报告] 日报 - {{date}}',
    'report.subject.weekly':      '[发送报告] 周报 - {{from}} ~ {{to}}',
    'report.no_data':             '所选时间段内没有发送数据。',
    'schedule.confirm':           '定时发送已注册。(计划时间: {{datetime}})',
    'alert.failure_threshold':    '检测到 {{count}} 次连续发送失败。',
  },
};

// ── 번역 함수 ────────────────────────────────
/**
 * 내장 번역 문자열 가져오기
 * @param {string} key   - 번역 키 (ex: 'error.missing_variable')
 * @param {Object} vars  - 변수 치환
 * @param {string} locale - 언어 코드
 */
function t(key, vars = {}, locale = DEFAULT_LOCALE) {
  const lang = SUPPORTED_LOCALES.includes(locale) ? locale : DEFAULT_LOCALE;
  let str = translations[lang]?.[key] || translations[DEFAULT_LOCALE]?.[key] || key;

  // {{var}} 치환
  Object.entries(vars).forEach(([k, v]) => {
    str = str.replace(new RegExp(`{{\\s*${k}\\s*}}`, 'g'), v ?? '');
  });

  return str;
}

// ── 다국어 템플릿 조회 ───────────────────────

/**
 * 언어 폴백 순서로 템플릿 조회
 * "edu_welcome" + "en" → edu_welcome_en → edu_welcome_ko → edu_welcome
 */
function findLocalizedTemplate(baseName, locale = DEFAULT_LOCALE) {
  // [템플릿 이름, 그 템플릿의 언어] 후보. 접미사가 없는 이름은 기본 언어다.
  const candidates = [];
  if (locale && locale !== DEFAULT_LOCALE) candidates.push([`${baseName}_${locale}`, locale]);
  candidates.push([`${baseName}_${DEFAULT_LOCALE}`, DEFAULT_LOCALE]);
  candidates.push([baseName, DEFAULT_LOCALE]);

  for (const [name, resolvedLocale] of candidates) {
    const row = db.prepare(`
      SELECT * FROM templates WHERE tenant_id = ? AND name = ? AND is_active = 1
    `).get(currentTenantId(), name);

    if (row) {
      if (row.variables) row.variables = JSON.parse(row.variables);
      logger.debug(`[i18n] 템플릿 찾음: ${name} (요청: ${locale})`);
      return { ...row, resolvedLocale };
    }
  }

  return null;
}

/**
 * 다국어 템플릿 렌더링
 * @param {string|number} template  - 템플릿 이름 또는 ID
 * @param {Object}        variables - 치환 변수
 * @param {string}        locale    - 언어 코드 ('ko'|'en'|'ja'|'zh')
 */
function renderLocalizedTemplate(template, variables = {}, locale = DEFAULT_LOCALE) {
  // ID로 조회 (언어 폴백 없이 직접)
  if (!isNaN(template)) {
    const { renderTemplate } = require('../templates/templateEngine');
    return renderTemplate(Number(template), variables);
  }

  // 이름으로 다국어 폴백 조회
  const tpl = findLocalizedTemplate(template, locale);
  if (!tpl) {
    throw new Error(t('error.template_not_found', { name: template }, locale));
  }

  // 변수 선언 체크 (비어있으면 스킵)
  if (tpl.variables?.length > 0) {
    const missing = tpl.variables.filter(v => variables[v] === undefined);
    if (missing.length > 0) {
      throw new Error(`${t('error.missing_variable', { var: missing.join(', ') }, locale)}`);
    }
  }

  function applyVars(str) {
    if (!str) return str;
    return str.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => variables[k] ?? `{{${k}}}`);
  }

  return {
    templateId:      tpl.id,
    templateName:    tpl.name,
    resolvedLocale:  tpl.resolvedLocale || locale,
    subject:         applyVars(tpl.subject),
    content:         applyVars(tpl.content),
    html:            applyVars(tpl.html),
    variables,
  };
}

// ── HTTP Accept-Language 파싱 ────────────────
/**
 * Accept-Language 헤더에서 최우선 언어 추출
 * "ko-KR,ko;q=0.9,en;q=0.8" → "ko"
 */
function parseLocale(acceptLanguage = '') {
  if (!acceptLanguage) return DEFAULT_LOCALE;

  const locales = acceptLanguage
    .split(',')
    .map(part => {
      const [lang, q] = part.trim().split(';q=');
      return { lang: lang.split('-')[0].toLowerCase(), q: parseFloat(q || '1') };
    })
    .sort((a, b) => b.q - a.q);

  const found = locales.find(l => SUPPORTED_LOCALES.includes(l.lang));
  return found?.lang || DEFAULT_LOCALE;
}

// ── Express 미들웨어 ─────────────────────────
/**
 * 요청 언어를 req.locale에 설정
 * 우선순위: ?lang= > X-Locale 헤더 > Accept-Language
 */
function localeMiddleware(req, res, next) {
  const lang =
    req.query.lang ||
    req.headers['x-locale'] ||
    parseLocale(req.headers['accept-language']);

  req.locale = SUPPORTED_LOCALES.includes(lang) ? lang : DEFAULT_LOCALE;
  next();
}

// ── 템플릿 일괄 등록 헬퍼 ───────────────────
/**
 * 다국어 템플릿 세트 일괄 등록
 * @param {Object} set - { baseName, type, subject, content, html, variables, locales }
 */
function registerLocalizedTemplates({ baseName, type, variables = [], locales }) {
  const stmt = db.prepare(`
    INSERT INTO templates (tenant_id, name, type, subject, content, html, variables)
    VALUES (@tenantId, @name, @type, @subject, @content, @html, @variables)
    ON CONFLICT(tenant_id, name) DO UPDATE SET
      subject=excluded.subject, content=excluded.content,
      html=excluded.html, variables=excluded.variables, updated_at=datetime('now','localtime')
  `);

  const results = [];
  db.transaction((entries) => {
    for (const [locale, data] of Object.entries(entries)) {
      const name = locale === DEFAULT_LOCALE ? baseName : `${baseName}_${locale}`;
      stmt.run({ tenantId: currentTenantId(),
        name, type,
        subject:   data.subject   || null,
        content:   data.content,
        html:      data.html      || null,
        variables: JSON.stringify(variables),
      });
      results.push(name);
    }
  })(locales);

  logger.info('[i18n] 다국어 템플릿 등록', { baseName, locales: Object.keys(locales) });
  return results;
}

module.exports = {
  t, parseLocale, localeMiddleware,
  findLocalizedTemplate, renderLocalizedTemplate,
  registerLocalizedTemplates,
  SUPPORTED_LOCALES, DEFAULT_LOCALE,
};
