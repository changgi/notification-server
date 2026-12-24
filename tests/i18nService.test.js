// tests/i18nService.test.js
process.env.NODE_ENV = 'test';

jest.mock('../src/db/database', () => {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE IF NOT EXISTS templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE,
      type TEXT, subject TEXT, content TEXT NOT NULL, html TEXT,
      variables TEXT, description TEXT, is_active INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT (datetime('now')),
      updated_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS api_keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, key_hash TEXT UNIQUE,
      key_prefix TEXT, scopes TEXT DEFAULT 'all', rate_limit INTEGER DEFAULT 100,
      is_active INTEGER DEFAULT 1, last_used DATETIME, expires_at DATETIME,
      created_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS api_key_usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT, key_id INTEGER, endpoint TEXT,
      method TEXT, status INTEGER, created_at DATETIME DEFAULT (datetime('now'))
    );
  `);
  return db;
});

const { t, parseLocale, renderLocalizedTemplate, registerLocalizedTemplates, SUPPORTED_LOCALES } = require('../src/i18n/i18nService');

describe('t() - 내장 번역', () => {
  test('한국어 번역', () => {
    expect(t('error.template_not_found', { name: 'edu_welcome' }, 'ko')).toContain('edu_welcome');
  });

  test('영어 번역', () => {
    const msg = t('error.template_not_found', { name: 'edu_welcome' }, 'en');
    expect(msg).toMatch(/Template not found/);
    expect(msg).toContain('edu_welcome');
  });

  test('일본어 번역', () => {
    const msg = t('alert.failure_threshold', { count: 5 }, 'ja');
    expect(msg).toContain('5');
    expect(msg).toMatch(/件/);
  });

  test('미지원 언어 → 기본(한국어) 폴백', () => {
    const msg = t('report.no_data', {}, 'fr');
    expect(msg).toContain('없습니다');
  });

  test('존재하지 않는 키 → 키 자체 반환', () => {
    expect(t('non.existent.key', {}, 'ko')).toBe('non.existent.key');
  });

  test('변수 치환 확인', () => {
    const msg = t('schedule.confirm', { datetime: '2025-04-01 09:00' }, 'ko');
    expect(msg).toContain('2025-04-01 09:00');
  });
});

describe('parseLocale()', () => {
  test('단순 언어 코드 파싱', () => {
    expect(parseLocale('en')).toBe('en');
    expect(parseLocale('ko')).toBe('ko');
    expect(parseLocale('ja')).toBe('ja');
  });

  test('지역 코드 제거: ko-KR → ko', () => {
    expect(parseLocale('ko-KR,ko;q=0.9')).toBe('ko');
  });

  test('q 값 우선순위: 높은 쪽 선택', () => {
    expect(parseLocale('en;q=0.8,ko;q=0.9')).toBe('ko');
  });

  test('미지원 언어 → 기본값 ko', () => {
    expect(parseLocale('fr,de;q=0.8')).toBe('ko');
  });

  test('빈 값 → 기본값 ko', () => {
    expect(parseLocale('')).toBe('ko');
    expect(parseLocale(undefined)).toBe('ko');
  });
});

describe('registerLocalizedTemplates() + renderLocalizedTemplate()', () => {
  beforeAll(() => {
    registerLocalizedTemplates({
      baseName: 'test_edu_welcome',
      type: 'BOTH',
      variables: ['name', 'date'],
      locales: {
        ko: {
          subject: '{{name}}님 환영합니다',
          content: '{{name}}님, {{date}} 교육 신청 완료!',
          html:    '<h1>{{name}}님 환영합니다</h1>',
        },
        en: {
          subject: 'Welcome, {{name}}!',
          content: 'Dear {{name}}, your registration for {{date}} is confirmed!',
          html:    '<h1>Welcome, {{name}}!</h1>',
        },
        ja: {
          subject: '{{name}}様、ようこそ',
          content: '{{name}}様、{{date}}の研修申込が完了しました。',
        },
      },
    });
  });

  const vars = { name: '홍길동', date: '2025-04-01' };

  test('한국어 템플릿 렌더링', () => {
    const r = renderLocalizedTemplate('test_edu_welcome', vars, 'ko');
    expect(r.subject).toBe('홍길동님 환영합니다');
    expect(r.content).toContain('홍길동님');
    expect(r.content).toContain('2025-04-01');
  });

  test('영어 템플릿 렌더링', () => {
    const r = renderLocalizedTemplate('test_edu_welcome', { name: 'GilDong', date: '2025-04-01' }, 'en');
    expect(r.subject).toBe('Welcome, GilDong!');
    expect(r.content).toMatch(/confirmed/);
  });

  test('일본어 템플릿 렌더링', () => {
    const r = renderLocalizedTemplate('test_edu_welcome', vars, 'ja');
    expect(r.subject).toContain('様');
  });

  test('미지원 언어(zh) → ko 폴백', () => {
    const r = renderLocalizedTemplate('test_edu_welcome', vars, 'zh');
    // zh 없으면 ko 템플릿이 사용되어야 함
    expect(r.content).toContain('교육 신청 완료');
  });

  test('변수 누락 시 에러', () => {
    expect(() => renderLocalizedTemplate('test_edu_welcome', { name: '홍길동' }, 'ko'))
      .toThrow(/누락|Missing/);
  });

  test('존재하지 않는 템플릿 → 에러', () => {
    expect(() => renderLocalizedTemplate('nonexistent_template', vars, 'ko'))
      .toThrow(/찾을 수 없습니다|not found/i);
  });

  test('지원 언어 목록 확인', () => {
    expect(SUPPORTED_LOCALES).toContain('ko');
    expect(SUPPORTED_LOCALES).toContain('en');
    expect(SUPPORTED_LOCALES).toContain('ja');
    expect(SUPPORTED_LOCALES).toContain('zh');
  });
});
