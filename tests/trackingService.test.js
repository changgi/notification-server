// tests/trackingService.test.js
process.env.NODE_ENV = 'test';
process.env.TRACKING_ENABLED = 'true';
process.env.TRACKING_BASE_URL = 'http://localhost:3000';

jest.mock('../src/db/database', () => {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE IF NOT EXISTS email_tracking (
      id TEXT PRIMARY KEY, log_id INTEGER NOT NULL,
      tenant_id TEXT DEFAULT 'default', type TEXT NOT NULL,
      url TEXT, redirect_url TEXT, opened_at DATETIME, clicked_at DATETIME,
      open_count INTEGER DEFAULT 0, click_count INTEGER DEFAULT 0,
      user_agent TEXT, ip_address TEXT,
      created_at DATETIME DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS send_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT, provider TEXT,
      status TEXT DEFAULT 'pending', recipient TEXT, subject TEXT, content TEXT,
      error_msg TEXT, retry_count INTEGER DEFAULT 0, tenant_id TEXT DEFAULT 'default',
      created_at DATETIME DEFAULT (datetime('now')),
      updated_at DATETIME DEFAULT (datetime('now'))
    );
  `);
  return db;
});

// WebSocket 목
jest.mock('../src/realtime/socketServer', () => ({
  emitSendUpdate: jest.fn(),
}));

const {
  injectTracking, recordOpen, recordClick,
  getTrackingStats, getCampaignTrackingStats,
} = require('../src/tracking/trackingService');

// ── injectTracking ────────────────────────────
describe('injectTracking', () => {
  const logId    = 1;
  const tenantId = 'default';

  test('TRACKING_ENABLED=false 이면 원본 HTML 그대로', () => {
    process.env.TRACKING_ENABLED = 'false';
    const html = '<p>Hello</p>';
    const result = injectTracking(html, logId, tenantId);
    expect(result.html).toBe(html);
    expect(result.openTrackingId).toBeNull();
    process.env.TRACKING_ENABLED = 'true';
  });

  test('픽셀 이미지 삽입', () => {
    const html = '<html><body><p>본문</p></body></html>';
    const { html: tracked, openTrackingId } = injectTracking(html, 10, tenantId);
    expect(tracked).toContain('/track/open/');
    expect(tracked).toContain('img src=');
    expect(openTrackingId).toBeTruthy();
    expect(openTrackingId.length).toBe(32);
  });

  test('링크 래핑', () => {
    const html = `<p><a href="https://archives.go.kr">기록원</a></p>`;
    const { html: tracked, clickTrackingIds } = injectTracking(html, 11, tenantId);
    expect(tracked).toContain('/track/click/');
    expect(clickTrackingIds.length).toBe(1);
    expect(tracked).not.toContain('href="https://archives.go.kr"');
  });

  test('mailto/tel 링크는 래핑 안 함', () => {
    const html = `<a href="mailto:a@b.com">메일</a><a href="tel:010">전화</a>`;
    const { clickTrackingIds } = injectTracking(html, 12, tenantId);
    expect(clickTrackingIds.length).toBe(0);
  });

  test('여러 링크 모두 래핑', () => {
    const html = `<a href="https://a.com">A</a><a href="https://b.com">B</a><a href="https://c.com">C</a>`;
    const { clickTrackingIds } = injectTracking(html, 13, tenantId);
    expect(clickTrackingIds.length).toBe(3);
  });

  test('/track/ 링크 재래핑 방지', () => {
    const html = `<a href="http://localhost:3000/track/click/abc">이미 추적됨</a>`;
    const { clickTrackingIds } = injectTracking(html, 14, tenantId);
    expect(clickTrackingIds.length).toBe(0);
  });
});

// ── recordOpen ────────────────────────────────
describe('recordOpen', () => {
  let openId;
  beforeAll(() => {
    const { openTrackingId } = injectTracking('<p>테스트</p>', 20, 'default');
    openId = openTrackingId;
  });

  test('첫 번째 오픈 → true 반환', () => {
    const isFirst = recordOpen(openId, { userAgent: 'TestClient/1.0', ip: '1.2.3.4' });
    expect(isFirst).toBe(true);
  });

  test('두 번째 오픈 → false 반환 (이미 오픈됨)', () => {
    const isFirst = recordOpen(openId);
    expect(isFirst).toBe(false);
  });

  test('open_count 증가 확인', () => {
    const stats = getTrackingStats(20);
    expect(stats.opens).toBeGreaterThanOrEqual(2);
  });

  test('존재하지 않는 ID → false', () => {
    expect(recordOpen('nonexistent_id_xyz')).toBe(false);
  });
});

// ── recordClick ───────────────────────────────
describe('recordClick', () => {
  let clickId;
  const targetUrl = 'https://archives.go.kr/page';

  beforeAll(() => {
    const { clickTrackingIds } = injectTracking(
      `<a href="${targetUrl}">기록원</a>`, 30, 'default'
    );
    clickId = clickTrackingIds[0];
  });

  test('클릭 이벤트 → redirect URL 반환', () => {
    const url = recordClick(clickId, { ip: '5.6.7.8' });
    expect(url).toBe(targetUrl);
  });

  test('두 번째 클릭 → click_count 누적', () => {
    recordClick(clickId);
    const stats = getTrackingStats(30);
    expect(stats.clicks).toBeGreaterThanOrEqual(2);
  });

  test('존재하지 않는 ID → null', () => {
    expect(recordClick('invalid_click_id')).toBeNull();
  });
});

// ── getTrackingStats ──────────────────────────
describe('getTrackingStats', () => {
  const logId = 40;

  beforeAll(() => {
    const { openTrackingId, clickTrackingIds } = injectTracking(
      `<p>통계</p><a href="https://test.com">링크</a>`, logId, 'default'
    );
    recordOpen(openTrackingId);
    recordOpen(openTrackingId);
    recordClick(clickTrackingIds[0]);
  });

  test('오픈/클릭/링크 수 정확히 반환', () => {
    const stats = getTrackingStats(logId);
    expect(stats.logId).toBe(logId);
    expect(stats.opens).toBeGreaterThanOrEqual(2);
    expect(stats.clicks).toBeGreaterThanOrEqual(1);
    expect(stats.linkCount).toBeGreaterThanOrEqual(1);
    expect(stats.firstOpen).toBeTruthy();
    expect(stats.firstClick).toBeTruthy();
  });

  test('추적 없는 logId → 모두 0', () => {
    const stats = getTrackingStats(99999);
    expect(stats.opens).toBe(0);
    expect(stats.clicks).toBe(0);
  });
});

// ── getCampaignTrackingStats ──────────────────
describe('getCampaignTrackingStats', () => {
  test('빈 배열 → 모두 0%', () => {
    const stats = getCampaignTrackingStats([]);
    expect(stats.openRate).toBe('0%');
    expect(stats.clickRate).toBe('0%');
  });

  test('logId 목록으로 집계', () => {
    const stats = getCampaignTrackingStats([20, 30, 40]);
    expect(typeof stats.totalOpens).toBe('number');
    expect(typeof stats.totalClicks).toBe('number');
    expect(stats.openRate).toMatch(/%$/);
    expect(stats.clickRate).toMatch(/%$/);
  });
});
