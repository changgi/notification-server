// src/reports/reportService.js
const cron   = require('node-cron');
const db     = require('../db/database');
const { tenantScope, runAsAllTenants } = require('../tenant/tenantContext');
const logger = require('../utils/logger');

// ─────────────────────────────────────────────
// 통계 집계 함수들
// ─────────────────────────────────────────────

/**
 * 특정 날짜 구간 발송 통계
 * @param {string} from  'YYYY-MM-DD'
 * @param {string} to    'YYYY-MM-DD'
 */
function getStatsByRange(from, to) {
  const toEnd = to + ' 23:59:59';
  const fromStart = from + ' 00:00:00';

  // 요청의 테넌트로 한정한다. 정기 리포트(스케줄러)는 runAsAllTenants 로 전체를 집계한다.
  const scope  = tenantScope();
  const tenant = (col) => (scope === null ? '' : `AND ${col} = @tenantId`);
  const range  = { from: fromStart, to: toEnd, ...(scope === null ? {} : { tenantId: scope }) };

  const overview = db.prepare(`
    SELECT
      type, provider, status,
      COUNT(*) as count
    FROM send_logs
    WHERE created_at BETWEEN @from AND @to ${tenant('tenant_id')}
    GROUP BY type, provider, status
  `).all(range);

  const daily = db.prepare(`
    SELECT
      date(created_at) as date,
      type,
      status,
      COUNT(*) as count
    FROM send_logs
    WHERE created_at BETWEEN @from AND @to ${tenant('tenant_id')}
    GROUP BY date(created_at), type, status
    ORDER BY date ASC
  `).all(range);

  const topTemplates = db.prepare(`
    SELECT
      t.name as template_name,
      COUNT(*) as count,
      SUM(CASE WHEN s.status = 'success' THEN 1 ELSE 0 END) as success_count
    FROM send_logs s
    JOIN templates t ON s.template_id = t.id
    WHERE s.created_at BETWEEN @from AND @to ${tenant('s.tenant_id')}
    GROUP BY s.template_id
    ORDER BY count DESC
    LIMIT 5
  `).all(range);

  const scheduledStats = db.prepare(`
    SELECT status, COUNT(*) as count
    FROM scheduled_jobs
    WHERE created_at BETWEEN @from AND @to ${tenant('tenant_id')}
    GROUP BY status
  `).all(range);

  // 집계 가공
  const summary = { total: 0, success: 0, failed: 0, pending: 0, bySMS: 0, byEmail: 0 };
  overview.forEach(r => {
    summary.total   += r.count;
    summary[r.status] = (summary[r.status] || 0) + r.count;
    if (r.type === 'SMS')   summary.bySMS   += r.count;
    if (r.type === 'EMAIL') summary.byEmail += r.count;
  });

  const successRate = summary.total > 0
    ? ((summary.success / summary.total) * 100).toFixed(1)
    : '0.0';

  return { summary: { ...summary, successRate }, overview, daily, topTemplates, scheduledStats };
}

/**
 * 어제 하루 통계
 */
function getYesterdayStats() {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const dateStr = yesterday.toISOString().slice(0, 10);
  return { date: dateStr, ...getStatsByRange(dateStr, dateStr) };
}

/**
 * 지난주 통계 (월~일)
 */
function getLastWeekStats() {
  const now  = new Date();
  const day  = now.getDay(); // 0=일
  const diff = day === 0 ? 7 : day;
  const sun  = new Date(now); sun.setDate(now.getDate() - diff);
  const sat  = new Date(sun); sat.setDate(sun.getDate() + 6);
  const from = sun.toISOString().slice(0, 10);
  const to   = sat.toISOString().slice(0, 10);
  return { from, to, ...getStatsByRange(from, to) };
}

// ─────────────────────────────────────────────
// HTML 리포트 생성
// ─────────────────────────────────────────────
function buildReportHtml({ title, period, summary, daily, topTemplates }) {
  const dailyRows = daily.map(d =>
    `<tr>
      <td>${d.date}</td>
      <td>${d.type}</td>
      <td style="color:${d.status === 'success' ? '#50fa7b' : d.status === 'failed' ? '#ff5555' : '#ffb86c'}">${d.status}</td>
      <td style="text-align:right"><strong>${d.count.toLocaleString()}</strong></td>
    </tr>`
  ).join('');

  const tplRows = topTemplates.map(t =>
    `<tr>
      <td>${t.template_name}</td>
      <td style="text-align:right">${t.count.toLocaleString()}</td>
      <td style="text-align:right;color:#50fa7b">${t.success_count.toLocaleString()}</td>
    </tr>`
  ).join('') || `<tr><td colspan="3" style="text-align:center;color:#8b8fa8">데이터 없음</td></tr>`;

  return `<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="UTF-8" />
  <style>
    body { font-family: 'Malgun Gothic', sans-serif; background:#0f1117; color:#e0e0e0; padding:32px; }
    .card { background:#1a1d27; border:1px solid #2a2d3e; border-radius:12px; padding:24px; margin-bottom:20px; }
    h1 { color:#6c63ff; margin-bottom:4px; }
    h2 { font-size:16px; color:#8b8fa8; margin-bottom:20px; }
    h3 { font-size:14px; color:#8b8fa8; margin-bottom:12px; text-transform:uppercase; letter-spacing:.5px; }
    .stats { display:flex; gap:16px; flex-wrap:wrap; }
    .stat { flex:1; min-width:120px; background:#0f1117; border-radius:8px; padding:16px; text-align:center; }
    .stat-val { font-size:28px; font-weight:700; }
    .stat-label { font-size:12px; color:#8b8fa8; margin-top:4px; }
    table { width:100%; border-collapse:collapse; font-size:13px; }
    th { text-align:left; padding:10px 12px; color:#8b8fa8; border-bottom:1px solid #2a2d3e; font-size:11px; text-transform:uppercase; }
    td { padding:10px 12px; border-bottom:1px solid #2a2d3e; }
    .pill { display:inline-block; padding:2px 8px; border-radius:4px; font-size:11px; font-weight:600; }
  </style>
</head>
<body>
  <h1>📨 ${title}</h1>
  <h2>📅 ${period}</h2>

  <div class="card">
    <h3>발송 요약</h3>
    <div class="stats">
      <div class="stat"><div class="stat-val">${summary.total.toLocaleString()}</div><div class="stat-label">총 발송</div></div>
      <div class="stat"><div class="stat-val" style="color:#50fa7b">${summary.success.toLocaleString()}</div><div class="stat-label">성공</div></div>
      <div class="stat"><div class="stat-val" style="color:#ff5555">${summary.failed.toLocaleString()}</div><div class="stat-label">실패</div></div>
      <div class="stat"><div class="stat-val" style="color:#6c63ff">${summary.successRate}%</div><div class="stat-label">성공률</div></div>
      <div class="stat"><div class="stat-val" style="color:#6c63ff">${summary.bySMS.toLocaleString()}</div><div class="stat-label">SMS</div></div>
      <div class="stat"><div class="stat-val" style="color:#00d4aa">${summary.byEmail.toLocaleString()}</div><div class="stat-label">이메일</div></div>
    </div>
  </div>

  <div class="card">
    <h3>일별 발송 현황</h3>
    <table>
      <thead><tr><th>날짜</th><th>유형</th><th>상태</th><th style="text-align:right">건수</th></tr></thead>
      <tbody>${dailyRows || '<tr><td colspan="4" style="text-align:center;color:#8b8fa8">데이터 없음</td></tr>'}</tbody>
    </table>
  </div>

  <div class="card">
    <h3>인기 템플릿 TOP 5</h3>
    <table>
      <thead><tr><th>템플릿명</th><th style="text-align:right">총 발송</th><th style="text-align:right">성공</th></tr></thead>
      <tbody>${tplRows}</tbody>
    </table>
  </div>

  <p style="color:#8b8fa8;font-size:12px;margin-top:24px">
    생성: ${new Date().toLocaleString('ko-KR')} | Notification Server v5
  </p>
</body>
</html>`;
}

// ─────────────────────────────────────────────
// 리포트 이메일 발송
// ─────────────────────────────────────────────
async function sendReport({ title, period, stats, recipients }) {
  if (!process.env.REPORT_EMAIL && !recipients?.length) {
    logger.warn('리포트 수신자 미설정 (REPORT_EMAIL 환경변수 필요)');
    return;
  }

  const to = recipients || process.env.REPORT_EMAIL.split(',').map(e => e.trim());
  const html = buildReportHtml({ title, period, ...stats });

  const { sendEmail } = require('../services/emailService');
  await sendEmail({
    system: true,   // 운영자용 리포트
    to, subject: `[발송 리포트] ${title} - ${period}`,
    html, provider: 'smtp',
  });
  logger.info('리포트 이메일 발송 완료', { title, to });
}

// ─────────────────────────────────────────────
// cron 스케줄 등록
// ─────────────────────────────────────────────
function startReportScheduler() {
  // 매일 오전 8시 - 전일 리포트
  if (process.env.REPORT_EMAIL) {
    cron.schedule('0 8 * * *', async () => {
      logger.info('일간 리포트 생성 시작');
      try {
        const stats = runAsAllTenants(getYesterdayStats);   // 운영자용 정기 리포트는 전체 테넌트
        await sendReport({
          title: '일간 발송 리포트',
          period: stats.date,
          stats,
        });
      } catch (err) {
        logger.error('일간 리포트 발송 실패', { error: err.message });
      }
    }, { timezone: 'Asia/Seoul' });

    // 매주 월요일 오전 9시 - 주간 리포트
    cron.schedule('0 9 * * 1', async () => {
      logger.info('주간 리포트 생성 시작');
      try {
        const stats = runAsAllTenants(getLastWeekStats);
        await sendReport({
          title: '주간 발송 리포트',
          period: `${stats.from} ~ ${stats.to}`,
          stats,
        });
      } catch (err) {
        logger.error('주간 리포트 발송 실패', { error: err.message });
      }
    }, { timezone: 'Asia/Seoul' });

    logger.info('📊 리포트 스케줄러 시작 (일간 08:00, 주간 월 09:00)');
  }
}

module.exports = { getStatsByRange, getYesterdayStats, getLastWeekStats, buildReportHtml, sendReport, startReportScheduler };
