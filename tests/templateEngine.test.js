// tests/templateEngine.test.js
process.env.NODE_ENV = 'test';
process.env.MASTER_API_KEY = 'test-master-key';

// DB를 메모리 DB로 교체
jest.mock('../src/db/database', () => {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL,
      subject TEXT,
      content TEXT NOT NULL,
      html TEXT,
      variables TEXT,
      description TEXT,
      is_active INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT (datetime('now')),
      updated_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS api_keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT, key_hash TEXT UNIQUE, key_prefix TEXT,
      scopes TEXT DEFAULT 'all', rate_limit INTEGER DEFAULT 100,
      is_active INTEGER DEFAULT 1, last_used DATETIME, expires_at DATETIME,
      created_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS api_key_usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key_id INTEGER, endpoint TEXT, method TEXT, status INTEGER,
      created_at DATETIME DEFAULT (datetime('now'))
    );
  `);
  return db;
});

const { render, renderTemplate } = require('../src/templates/templateEngine');
const { templateRepo }           = require('../src/db/repository');

describe('render()', () => {
  test('단순 변수 치환', () => {
    expect(render('안녕하세요 {{name}}님!', { name: '홍길동' })).toBe('안녕하세요 홍길동님!');
  });

  test('여러 변수 치환', () => {
    const result = render('{{name}}님, {{date}} 교육에 오신 것을 환영합니다.', {
      name: '이순신', date: '2025-04-01',
    });
    expect(result).toBe('이순신님, 2025-04-01 교육에 오신 것을 환영합니다.');
  });

  test('공백 포함 변수명 처리', () => {
    expect(render('hello {{ name }}', { name: 'world' })).toBe('hello world');
  });

  test('정의되지 않은 변수는 원본 유지', () => {
    expect(render('{{name}} - {{undefined_var}}', { name: '테스트' })).toBe('테스트 - {{undefined_var}}');
  });

  test('null/undefined 입력 처리', () => {
    expect(render(null, { name: 'test' })).toBeNull();
    expect(render(undefined, {})).toBeUndefined();
  });

  test('변수 없는 문자열은 그대로 반환', () => {
    expect(render('변수 없는 일반 문자열', {})).toBe('변수 없는 일반 문자열');
  });
});

describe('renderTemplate()', () => {
  let templateId;

  beforeAll(() => {
    templateId = templateRepo.create({
      name: 'test_welcome',
      type: 'SMS',
      content: '{{name}}님, {{date}} 교육 신청이 완료되었습니다.',
      variables: ['name', 'date'],
    });
  });

  test('ID로 템플릿 렌더링', () => {
    const result = renderTemplate(templateId, { name: '홍길동', date: '2025-04-01' });
    expect(result.content).toBe('홍길동님, 2025-04-01 교육 신청이 완료되었습니다.');
    expect(result.templateId).toBe(templateId);
  });

  test('이름으로 템플릿 렌더링', () => {
    const result = renderTemplate('test_welcome', { name: '이순신', date: '2025-04-02' });
    expect(result.content).toContain('이순신님');
  });

  test('존재하지 않는 템플릿 → 에러', () => {
    expect(() => renderTemplate(99999, {})).toThrow('템플릿을 찾을 수 없습니다');
  });

  test('변수 누락 → 에러', () => {
    expect(() => renderTemplate(templateId, { name: '홍길동' })).toThrow('템플릿 변수 누락: date');
  });

  test('빈 variables 선언 → 자유롭게 사용 가능', () => {
    const id2 = templateRepo.create({
      name: 'test_free',
      type: 'SMS',
      content: '자유 {{var}} 템플릿',
    });
    const result = renderTemplate(id2, { var: '변수' });
    expect(result.content).toBe('자유 변수 템플릿');
  });
});
