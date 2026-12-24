// tests/queueService.test.js
process.env.NODE_ENV    = 'test';
process.env.MASTER_API_KEY = 'test-master-key';

// Redis를 항상 비사용으로 Mock (테스트 환경)
jest.mock('../src/queue/queueConfig', () => ({
  isRedisAvailable: jest.fn().mockResolvedValue(false),
  getSmsQueue:   jest.fn(),
  getEmailQueue: jest.fn(),
  getKakaoQueue: jest.fn(),
  getReportQueue: jest.fn(),
  closeAllQueues: jest.fn().mockResolvedValue(undefined),
  getRedisClient: jest.fn(),
}));

jest.mock('../src/db/database', () => {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE IF NOT EXISTS send_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT, provider TEXT,
      status TEXT DEFAULT 'pending', recipient TEXT, subject TEXT,
      content TEXT, template_id INTEGER, request_id TEXT, message_id TEXT,
      error_msg TEXT, retry_count INTEGER DEFAULT 0, scheduled_at DATETIME,
      meta TEXT, created_at DATETIME DEFAULT (datetime('now')),
      updated_at DATETIME DEFAULT (datetime('now'))
    );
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

jest.mock('../src/services/smsService', () => ({
  sendSms:     jest.fn().mockResolvedValue({ provider: 'sens', requestId: 'test-req-id' }),
  sendSmsBulk: jest.fn().mockResolvedValue({ provider: 'sens', requestId: 'test-bulk-id', messageCount: 2 }),
}));

jest.mock('../src/services/emailService', () => ({
  sendEmail: jest.fn().mockResolvedValue({ provider: 'smtp', messageId: 'test-msg-id' }),
}));

jest.mock('../src/realtime/socketServer', () => ({
  emitSendLog:    jest.fn(),
  emitSendUpdate: jest.fn(),
  emitStatsNow:   jest.fn(),
}));

jest.mock('../src/alerts/alertService', () => ({
  recordFailure:    jest.fn().mockResolvedValue(undefined),
  sendCriticalAlert: jest.fn().mockResolvedValue(undefined),
}));

const { enqueueSms, enqueueSmsTemplate, enqueueSmsBulk, enqueueEmail, getQueueStats } = require('../src/queue/queueService');
const { sendSms }   = require('../src/services/smsService');
const { sendEmail } = require('../src/services/emailService');
const { logRepo }   = require('../src/db/repository');

describe('queueService (Redis 없음 - 직접 실행 폴백)', () => {

  describe('enqueueSms()', () => {
    test('Redis 없을 때 직접 sendSms 호출', async () => {
      const result = await enqueueSms({ to: '01012345678', content: '테스트 메시지' });
      expect(sendSms).toHaveBeenCalledWith(expect.objectContaining({ to: '01012345678', content: '테스트 메시지' }));
      expect(result.queued).toBe(false);
      expect(result.logId).toBeGreaterThan(0);
    });

    test('발송 성공 시 DB 상태 success로 업데이트', async () => {
      const result = await enqueueSms({ to: '01011111111', content: '상태 체크' });
      const log = logRepo.findById(result.logId);
      expect(log.status).toBe('success');
    });

    test('발송 실패 시 DB 상태 failed로 업데이트', async () => {
      sendSms.mockRejectedValueOnce(new Error('SENS API 오류'));
      await expect(enqueueSms({ to: '01022222222', content: '실패 테스트' })).rejects.toThrow('SENS API 오류');
      // logId를 찾아 상태 확인
      const logs = logRepo.findAll({ recipient: '01022222222' });
      expect(logs.data[0].status).toBe('failed');
    });
  });

  describe('enqueueSmsTemplate()', () => {
    let templateId;
    beforeAll(() => {
      templateId = require('../src/db/repository').templateRepo.create({
        name: 'queue_test_tpl',
        type: 'SMS',
        content: '{{name}}님 안녕하세요!',
        variables: ['name'],
      });
    });

    test('템플릿 변수 치환 후 SMS 발송', async () => {
      const result = await enqueueSmsTemplate({
        to: '01033333333',
        templateId,
        variables: { name: '홍길동' },
      });
      expect(sendSms).toHaveBeenCalledWith(expect.objectContaining({ content: '홍길동님 안녕하세요!' }));
      expect(result.queued).toBe(false);
    });
  });

  describe('enqueueSmsBulk()', () => {
    test('대량 발송 직접 실행', async () => {
      const messages = [
        { to: '01011111111', content: '메시지1' },
        { to: '01022222222', content: '메시지2' },
      ];
      const result = await enqueueSmsBulk({ messages });
      expect(result.queued).toBe(false);
    });
  });

  describe('enqueueEmail()', () => {
    test('Redis 없을 때 직접 sendEmail 호출', async () => {
      const result = await enqueueEmail({
        to: 'user@test.com',
        subject: '테스트 이메일',
        html: '<p>내용</p>',
        provider: 'smtp',
      });
      expect(sendEmail).toHaveBeenCalled();
      expect(result.queued).toBe(false);
      expect(result.logId).toBeGreaterThan(0);
    });
  });

  describe('getQueueStats()', () => {
    test('Redis 없을 때 available: false 반환', async () => {
      const stats = await getQueueStats();
      expect(stats.available).toBe(false);
    });
  });
});
