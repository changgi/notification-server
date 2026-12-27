// tests/abTestService.test.js
// A/B 테스트 서비스 단위 테스트. 실제 스키마(임시 DB 파일)를 쓴다.
// 시작(startAbTest)은 실제로 발송한다. 여기서는 발송 서비스만 대체하고, 전송까지의 흐름은 automation.test.js 가 본다.
jest.mock('../src/services/smsService', () => ({ sendSms: jest.fn().mockResolvedValue({ requestId: 's' }) }));
jest.mock('../src/services/emailService', () => ({ sendEmail: jest.fn().mockResolvedValue({ messageId: 'm' }) }));

const { initBaseSchema } = require('./helpers/schema');
const svc = require('../src/ab/abTestService');

beforeAll(() => { initBaseSchema(); svc.initAbTables(); });

const two = (a = 50, b = 50) => [
  { name: 'A', subject: '안내', content: '본문A', splitPct: a },
  { name: 'B', subject: '[중요] 안내', content: '본문B', splitPct: b },
];

describe('createTest', () => {
  test('2개 변형으로 생성하면 draft 상태다', () => {
    const t = svc.createTest({ name: '제목 테스트', winnerMetric: 'click', variants: two() });
    expect(t.id).toBeGreaterThan(0);
    expect(t.status).toBe('draft');
    expect(t.winner_metric).toBe('click');
    expect(t.variants.map(v => v.split_pct)).toEqual([50, 50]);
  });

  test('3개 변형 (34/33/33)', () => {
    const t = svc.createTest({
      name: '3분할',
      variants: [
        { name: 'A', content: 'a', splitPct: 34 },
        { name: 'B', content: 'b', splitPct: 33 },
        { name: 'C', content: 'c', splitPct: 33 },
      ],
    });
    expect(t.variants.length).toBe(3);
  });

  test('name 없으면 에러', () => {
    expect(() => svc.createTest({ variants: two() })).toThrow('name 필수');
  });

  test('변형이 1개면 에러', () => {
    expect(() => svc.createTest({ name: 'x', variants: [{ name: 'A', content: 'a', splitPct: 100 }] }))
      .toThrow('최소 2개');
  });

  test('비율 합계가 100이 아니면 에러', () => {
    expect(() => svc.createTest({ name: 'x', variants: two(30, 30) })).toThrow('100%');
  });
});

describe('getTest / listTests', () => {
  test('getTest 는 변형과 비율 통계를 함께 돌려준다', () => {
    const created = svc.createTest({ name: '조회', variants: two() });
    const t = svc.getTest(created.id);
    expect(t.name).toBe('조회');
    expect(t.variants[0]).toHaveProperty('openRate', 0);
    expect(t.variants[0]).toHaveProperty('clickRate', 0);
  });

  test('없는 ID 는 null', () => {
    expect(svc.getTest(999999)).toBeNull();
  });

  test('listTests 는 페이지 정보를 포함한다', () => {
    const r = svc.listTests({ limit: 2 });
    expect(r.data.length).toBeLessThanOrEqual(2);
    expect(r.pagination.total).toBeGreaterThanOrEqual(3);
  });

  test('상태 필터', () => {
    const t = svc.createTest({ name: '실행중', variants: two() });
    svc.updateTestStatus(t.id, 'running');
    const running = svc.listTests({ status: 'running' }).data;
    expect(running.length).toBeGreaterThan(0);
    expect(running.every(x => x.status === 'running')).toBe(true);
  });

  test('테넌트가 다르면 보이지 않는다', () => {
    svc.createTest({ tenantId: 'other', name: '다른 테넌트', variants: two() });
    expect(svc.listTests({ tenantId: 'default' }).data.some(x => x.name === '다른 테넌트')).toBe(false);
    expect(svc.listTests({ tenantId: 'other' }).data.length).toBe(1);
  });
});

describe('updateTestStatus', () => {
  test('running 이면 시작 시각, done 이면 종료 시각이 기록된다', () => {
    const t = svc.createTest({ name: '상태', variants: two() });
    svc.updateTestStatus(t.id, 'running');
    expect(svc.getTest(t.id).started_at).not.toBeNull();
    svc.updateTestStatus(t.id, 'done');
    const done = svc.getTest(t.id);
    expect(done.status).toBe('done');
    expect(done.ended_at).not.toBeNull();
  });
});

describe('distributeRecipients', () => {
  const recipients = Array.from({ length: 100 }, (_, i) => `r${i}@test.com`);
  const variants = (pcts) => pcts.map((p, i) => ({ id: i + 1, name: String.fromCharCode(65 + i), split_pct: p }));

  test('50:50', () => {
    const r = svc.distributeRecipients(recipients, variants([50, 50]), 'sequential');
    expect(r.map(v => v.recipients.length)).toEqual([50, 50]);
  });

  test('70:30', () => {
    const r = svc.distributeRecipients(recipients, variants([70, 30]), 'sequential');
    expect(r.map(v => v.recipients.length)).toEqual([70, 30]);
  });

  test('나누어떨어지지 않아도 빠지거나 겹치는 수신자가 없다', () => {
    const odd = recipients.slice(0, 7);
    const r = svc.distributeRecipients(odd, variants([34, 33, 33]), 'random');
    const all = r.flatMap(v => v.recipients);
    expect(all.length).toBe(7);
    expect(new Set(all).size).toBe(7);
  });

  test('sequential 은 순서를 유지하고 원본 배열을 바꾸지 않는다', () => {
    const copy = [...recipients];
    const r = svc.distributeRecipients(recipients, variants([50, 50]), 'sequential');
    expect(r[0].recipients[0]).toBe('r0@test.com');
    svc.distributeRecipients(recipients, variants([50, 50]), 'random');
    expect(recipients).toEqual(copy);
  });
});

describe('통계 기록과 승자 판정', () => {
  test('발송 기록이 없으면 승자가 없다', () => {
    const t = svc.createTest({ name: '데이터 없음', variants: two() });
    expect(svc.determineWinner(t.id)).toBeNull();
  });

  test('오픈율이 높은 변형이 승자 (winnerMetric=open)', () => {
    const t = svc.createTest({ name: '오픈', winnerMetric: 'open', variants: two() });
    const [a, b] = t.variants;
    svc.recordVariantSend(a.id, 10);
    svc.recordVariantSend(b.id, 10);
    for (let i = 0; i < 2; i++) svc.recordVariantEvent(a.id, 'open');
    for (let i = 0; i < 6; i++) svc.recordVariantEvent(b.id, 'open');
    const after = svc.getTest(t.id);
    expect(after.variants.map(v => v.openRate)).toEqual([20, 60]);
    expect(svc.determineWinner(t.id).name).toBe('B');
  });

  test('클릭률 기준 (winnerMetric=click)', () => {
    const t = svc.createTest({ name: '클릭', winnerMetric: 'click', variants: two() });
    const [a, b] = t.variants;
    svc.recordVariantSend(a.id, 10);
    svc.recordVariantSend(b.id, 10);
    for (let i = 0; i < 5; i++) svc.recordVariantEvent(a.id, 'click');
    svc.recordVariantEvent(b.id, 'click');
    expect(svc.determineWinner(t.id).name).toBe('A');
  });

  test('알 수 없는 이벤트 종류는 무시한다', () => {
    const t = svc.createTest({ name: '무시', variants: two() });
    expect(() => svc.recordVariantEvent(t.variants[0].id, 'unknown')).not.toThrow();
  });
});

describe('startAbTest / deleteTest', () => {
  test('startAbTest 는 수신자를 분배해 발송하고, 성공한 수를 기록한 뒤 done 으로 끝낸다', async () => {
    const t = svc.createTest({ name: '시작', variants: two() });
    const done = await svc.startAbTest(t.id, Array.from({ length: 10 }, (_, i) => `s${i}@test.com`));
    expect(done.status).toBe('done');
    expect(done.variants.reduce((n, v) => n + v.sent_count, 0)).toBe(10);
  });

  test('없는 테스트를 시작하면 에러', async () => {
    await expect(svc.startAbTest(999999, ['a@test.com'])).rejects.toThrow('테스트 없음');
  });

  test('삭제하면 변형도 함께 지워진다', () => {
    const t = svc.createTest({ name: '삭제', variants: two() });
    svc.deleteTest(t.id);
    expect(svc.getTest(t.id)).toBeNull();
    const Database = require('better-sqlite3');
    const db = new Database(process.env.DB_PATH);
    const left = db.prepare('SELECT COUNT(*) AS n FROM ab_variants WHERE test_id=?').get(t.id).n;
    db.close();
    expect(left).toBe(0);
  });
});
