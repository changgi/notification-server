// src/alerts/alertService.js
const axios = require('axios');
const logger = require('../utils/logger');

const SLACK_WEBHOOK_URL = process.env.ALERT_SLACK_WEBHOOK;
const ALERT_EMAIL       = process.env.ALERT_EMAIL;
const ALERT_THRESHOLD   = Number(process.env.ALERT_FAIL_THRESHOLD) || 5; // 분당 실패 N건 이상 시 알림
const ALERT_COOLDOWN_MS = 10 * 60 * 1000; // 10분 쿨다운

let lastAlertTime = {};   // { alertKey: timestamp }
let failureWindow = {};   // { 'SMS:sens': [timestamps...] }

/**
 * 실패 이벤트 기록 및 임계치 초과 시 알림 트리거
 */
async function recordFailure({ type, provider, recipient, errorMsg, logId }) {
  // 직접 발송 API 의 실패도 재발송 규칙이 볼 수 있게 알린다
  require('../services/announce').announceFailed({ channel: type, recipient, errorMsg, logId });

  const key = `${type}:${provider}`;
  const now = Date.now();

  if (!failureWindow[key]) failureWindow[key] = [];

  // 1분 이내 실패만 유지
  failureWindow[key] = failureWindow[key].filter(t => now - t < 60 * 1000);
  failureWindow[key].push(now);

  const recentCount = failureWindow[key].length;

  logger.warn('발송 실패 기록', { type, provider, recentCount, threshold: ALERT_THRESHOLD });

  // 임계치 초과 + 쿨다운 체크
  if (recentCount >= ALERT_THRESHOLD) {
    const lastSent = lastAlertTime[key] || 0;
    if (now - lastSent < ALERT_COOLDOWN_MS) {
      logger.debug('알림 쿨다운 중 스킵', { key, remainingMs: ALERT_COOLDOWN_MS - (now - lastSent) });
      return;
    }

    lastAlertTime[key] = now;
    const message = buildAlertMessage({ type, provider, recentCount, recipient, errorMsg, logId });
    await sendAlerts(message);
  }
}

/**
 * 즉시 알림 (수동 트리거 또는 치명적 오류)
 */
async function sendCriticalAlert({ title, message, color = '#ff5555' }) {
  await sendAlerts({ title, message, color, isCritical: true });
}

// ── 알림 메시지 구성 ──────────────────────────
function buildAlertMessage({ type, provider, recentCount, recipient, errorMsg, logId }) {
  return {
    title: `🚨 [${type}/${provider}] 발송 실패 집중 알림`,
    message: `최근 1분간 **${recentCount}건** 연속 실패가 발생했습니다.\n\n`
      + `- **마지막 수신자:** ${recipient}\n`
      + `- **오류 내용:** ${errorMsg}\n`
      + `- **로그 ID:** #${logId}`,
    color: '#ff5555',
    isCritical: false,
  };
}

// ── 알림 채널 발송 ────────────────────────────
async function sendAlerts({ title, message, color, isCritical }) {
  const tasks = [];

  if (SLACK_WEBHOOK_URL) {
    tasks.push(sendSlack({ title, message, color, isCritical }));
  }

  if (ALERT_EMAIL) {
    tasks.push(sendAlertEmail({ title, message }));
  }

  if (tasks.length === 0) {
    logger.warn('알림 채널 미설정 (ALERT_SLACK_WEBHOOK 또는 ALERT_EMAIL 환경변수 필요)');
    return;
  }

  const results = await Promise.allSettled(tasks);
  results.forEach((r, i) => {
    if (r.status === 'rejected') logger.error('알림 발송 실패', { channel: i, error: r.reason?.message });
  });
}

// ── Slack Webhook ─────────────────────────────
async function sendSlack({ title, message, color, isCritical }) {
  const payload = {
    attachments: [{
      color,
      blocks: [
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: `${isCritical ? '🔴 *[CRITICAL]* ' : ''}*${title}*\n\n${message}`,
          },
        },
        {
          type: 'context',
          elements: [{
            type: 'mrkdwn',
            text: `🕐 ${new Date().toLocaleString('ko-KR')} | Notification Server`,
          }],
        },
      ],
    }],
  };

  await axios.post(SLACK_WEBHOOK_URL, payload, { timeout: 5000 });
  logger.info('Slack 알림 발송 완료', { title });
}

// ── 이메일 알림 ───────────────────────────────
async function sendAlertEmail({ title, message }) {
  // emailService를 동적 require (순환 의존 방지)
  const { sendEmail } = require('../services/emailService');
  await sendEmail({
    system: true,   // 운영자 알림
    to: ALERT_EMAIL,
    subject: `[알림] ${title}`,
    html: `
      <div style="font-family:sans-serif;max-width:600px;margin:0 auto">
        <div style="background:#ff5555;color:#fff;padding:16px 24px;border-radius:8px 8px 0 0">
          <h2 style="margin:0">${title}</h2>
        </div>
        <div style="background:#1a1d27;color:#e0e0e0;padding:24px;border-radius:0 0 8px 8px">
          <pre style="white-space:pre-wrap;font-size:14px">${message}</pre>
          <hr style="border-color:#2a2d3e;margin:16px 0"/>
          <small style="color:#8b8fa8">${new Date().toLocaleString('ko-KR')}</small>
        </div>
      </div>`,
    provider: 'smtp',
  });
  logger.info('이메일 알림 발송 완료', { to: ALERT_EMAIL, title });
}

module.exports = { recordFailure, sendCriticalAlert };
