// src/background/backgroundJobs.js
// 시간이 되면 스스로 실행되어야 하는 기능들을 주기적으로 돌린다.
//
// 이 기능들은 "처리 함수"만 있고 그것을 부르는 타이머가 없어서, 관리자가 API 로 직접 실행하지 않는 한
// 한 번도 동작하지 않았다 (고급 예약의 cron·반복 발송, 다이제스트, 스마트 재시도, 알림 에스컬레이션, 예약 내보내기).
//
//   BACKGROUND_JOBS=false  로 전부 끌 수 있다 (서버를 여러 대 띄울 때는 한 대에서만 켠다 → docs/KNOWN-ISSUES.md).
'use strict';
const logger = require('../utils/logger');
const { runAsTenant } = require('../tenant/tenantContext');

const activeTenants = () => {
  try { return require('../tenant/tenantService').listTenants().map(t => t.id); }
  catch { return ['default']; }
};

// 테넌트마다 한 번씩 실행. 한 테넌트의 실패가 다른 테넌트를 막지 않게 한다.
async function eachTenant(name, fn) {
  let total = 0;
  for (const tenantId of activeTenants()) {
    try {
      const r = await runAsTenant(tenantId, () => fn(tenantId));
      total += Array.isArray(r) ? r.length : (Number(r) || 0);
    } catch (err) {
      logger.error(`[Background] ${name} 실패`, { tenantId, error: err.message });
    }
  }
  return total;
}

const JOBS = {
  // 고급 예약(once·cron·recurring)의 실행 시각이 된 것
  advSchedules: () => eachTenant('advSchedules', (t) =>
    require('../advschedule/advScheduleService').processDueSchedules(t, require('../advschedule/scheduleSender').sendScheduled)),
  // 재발송 규칙이 등록한 재발송
  retryRules: () => require('../retry/retryRunner').runPendingRetries(),
  // 스마트 재시도 큐
  smartRetries: () => eachTenant('smartRetries', (t) => require('../smartretry/smartRetryService').processRetries(t)),
  // 처리 기한을 넘긴 협업 알림의 단계 상승
  escalations: () => eachTenant('escalations', (t) => require('../collab/collabService').checkEscalations(t).escalated),
  // 모아 보내기(다이제스트): 매 정시에 그 시각으로 설정된 것
  digests: () => eachTenant('digests', (t) => require('../digest/digestService').runScheduledDigests(t)),
  // 예약 내보내기: 매 정시
  exports: () => eachTenant('exports', (t) => require('../advexport/advExportService').runScheduledExports(t)),
  // 만료된 데이터 정리: 하루 한 번
  cleanup: async () => {
    let n = 0;
    try { n += require('../streaming/streamingService').purgeExpired(); } catch (e) { logger.warn('[Background] 스트림 정리 실패', { error: e.message }); }
    try { n += require('../billing/billingService').markOverdueInvoices(); } catch (e) { logger.warn('[Background] 인보이스 연체 처리 실패', { error: e.message }); }
    try { n += require('../apigateway/gatewayService').purgeOldLogs(); } catch (e) { logger.warn('[Background] 게이트웨이 기록 정리 실패', { error: e.message }); }
    n += await eachTenant('cleanup', (t) => {
      let c = 0;
      try { c += require('../notificationcenter/centerService').purgeExpired(t); } catch { /* 표가 없으면 건너뜀 */ }
      try { c += require('../audit/auditService').purgeOldLogs(t); } catch { /* 표가 없으면 건너뜀 */ }
      return c;
    });
    return n;
  },
};

const running = new Set();

/** 작업 하나를 한 번 실행한다. 앞선 실행이 아직 끝나지 않았으면 건너뛴다. */
async function runJob(name) {
  if (!JOBS[name]) throw new Error(`알 수 없는 작업: ${name}`);
  if (running.has(name)) return { name, skipped: true };
  running.add(name);
  try {
    const count = await JOBS[name]();
    if (count) logger.info(`[Background] ${name}`, { processed: count });
    return { name, processed: count || 0 };
  } catch (err) {
    logger.error(`[Background] ${name} 오류`, { error: err.message });
    return { name, error: err.message };
  } finally {
    running.delete(name);
  }
}

let timers = [];
function start() {
  if (process.env.BACKGROUND_JOBS === 'false') { logger.info('[Background] 꺼져 있음 (BACKGROUND_JOBS=false)'); return; }
  stop();
  const every = (ms, names) => { const t = setInterval(() => names.forEach(n => runJob(n)), ms); t.unref(); timers.push(t); };
  // 점검 주기(기본 30초). 더 촘촘한 예약이 필요하면 BACKGROUND_INTERVAL_MS 로 줄인다 (최소 200ms).
  const tick = Math.max(200, parseInt(process.env.BACKGROUND_INTERVAL_MS, 10) || 30 * 1000);
  every(tick, ['advSchedules', 'retryRules', 'smartRetries']);
  every(Math.max(tick, 60 * 1000), ['escalations']);
  // 정시 작업: 1분마다 보고 "이번 시(時)에 아직 안 돌렸으면" 실행한다 (서버가 정각을 조금 지나 시작해도 놓치지 않게)
  let lastHour = null, lastDay = null;
  const hourly = setInterval(() => {
    // 기준 시간대(SCHEDULE_TIMEZONE, 기본 Asia/Seoul)의 시각으로 판단한다
    const now = require('../utils/scheduleClock').clockParts();
    const dayKey = `${now.month}-${now.day}`;
    if (now.key !== lastHour) { lastHour = now.key; runJob('digests'); runJob('exports'); }
    if (dayKey !== lastDay && now.hour === 3) { lastDay = dayKey; runJob('cleanup'); }
  }, 60 * 1000);
  hourly.unref(); timers.push(hourly);
  logger.info('[Background] 주기 작업 시작', { jobs: Object.keys(JOBS) });
}
function stop() { timers.forEach(clearInterval); timers = []; }

module.exports = { start, stop, runJob, JOBS };
