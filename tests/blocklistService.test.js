// tests/blocklistService.test.js
process.env.NODE_ENV = 'test';

jest.mock('../src/db/database', () => {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE IF NOT EXISTS blocklist (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel TEXT NOT NULL,
      address TEXT NOT NULL,
      reason TEXT,
      blocked_by TEXT DEFAULT 'system',
      is_active INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT (datetime('now')),
      UNIQUE(channel, address)
    );
    CREATE INDEX IF NOT EXISTS idx_block_address ON blocklist(address);
    CREATE INDEX IF NOT EXISTS idx_block_channel ON blocklist(channel);
  `);
  return db;
});

const { block, unblock, isBlocked, findAll } = require('../src/blocklist/blocklistService');

describe('blocklistService', () => {
  beforeEach(() => {
    // 테이블 초기화
    const db = require('../src/db/database');
    db.prepare('DELETE FROM blocklist').run();
  });

  describe('block()', () => {
    test('SMS 수신거부 등록', () => {
      const result = block({ address: '01012345678', channel: 'SMS', reason: 'user_request' });
      expect(result).toBe(true);
    });

    test('이메일 수신거부 등록', () => {
      const result = block({ address: 'user@test.com', channel: 'EMAIL', reason: 'bounce' });
      expect(result).toBe(true);
    });

    test('중복 등록 시 업데이트 (에러 없음)', () => {
      block({ address: '01011111111', channel: 'SMS' });
      const result = block({ address: '01011111111', channel: 'SMS', reason: 'admin' });
      expect(result).toBe(true);
    });
  });

  describe('isBlocked()', () => {
    beforeEach(() => {
      block({ address: '01099999999', channel: 'SMS' });
      block({ address: 'blocked@test.com', channel: 'EMAIL' });
      block({ address: '01088888888', channel: 'ALL' });
    });

    test('SMS 차단 확인', () => {
      expect(isBlocked('01099999999', 'SMS')).toBe(true);
    });

    test('이메일 차단 확인', () => {
      expect(isBlocked('blocked@test.com', 'EMAIL')).toBe(true);
    });

    test('ALL 채널은 SMS/EMAIL 모두 차단', () => {
      expect(isBlocked('01088888888', 'SMS')).toBe(true);
      expect(isBlocked('01088888888', 'EMAIL')).toBe(true);
    });

    test('차단 안 된 번호 → false', () => {
      expect(isBlocked('01000000000', 'SMS')).toBe(false);
    });

    test('다른 채널 차단은 영향 없음', () => {
      // SMS만 차단된 번호를 EMAIL로 조회
      expect(isBlocked('01099999999', 'EMAIL')).toBe(false);
    });
  });

  describe('unblock()', () => {
    test('수신거부 해제', () => {
      block({ address: '01077777777', channel: 'SMS' });
      expect(isBlocked('01077777777', 'SMS')).toBe(true);
      unblock({ address: '01077777777', channel: 'SMS' });
      expect(isBlocked('01077777777', 'SMS')).toBe(false);
    });
  });

  describe('findAll()', () => {
    test('목록 조회 페이징', () => {
      block({ address: 'a@test.com', channel: 'EMAIL' });
      block({ address: 'b@test.com', channel: 'EMAIL' });
      const result = findAll({ page: 1, limit: 10 });
      expect(result.data.length).toBeGreaterThanOrEqual(2);
      expect(result.pagination).toHaveProperty('total');
    });

    test('채널 필터', () => {
      block({ address: '01011112222', channel: 'SMS' });
      block({ address: 'c@test.com',  channel: 'EMAIL' });
      const smsResult = findAll({ channel: 'SMS' });
      const hasNonSms = smsResult.data.some(r => r.channel !== 'SMS');
      expect(hasNonSms).toBe(false);
    });
  });
});
