// src/queue/worker.js
// 독립 프로세스로 실행: npm run worker
// 또는 메인 서버와 함께: 동일 프로세스에서 import
require('dotenv').config();

const { getSmsQueue, getEmailQueue, getKakaoQueue, getReportQueue } = require('./queueConfig');
const { sendSms, sendSmsBulk }     = require('../services/smsService');
const { sendEmail }                 = require('../services/emailService');
const { sendAlimtalk, sendFriendtalk } = require('../kakao/kakaoService');
const { renderTemplate }            = require('../templates/templateEngine');
const { logRepo }                   = require('../db/repository');
const { recordFailure }             = require('../alerts/alertService');
const { sendReport, getStatsByRange, getYesterdayStats } = require('../reports/reportService');
const { emitSendUpdate, emitStatsNow } = require('../realtime/socketServer');
const logger = require('../utils/logger');

const CONCURRENCY = Number(process.env.QUEUE_CONCURRENCY) || 5;

// 큐 작업은 요청 밖에서 실행되므로, 작업에 실려 온 테넌트로 문맥을 연다
const { runAsTenant } = require('../tenant/tenantContext');
const inTenant = (handler) => (job) => runAsTenant(job.data && job.data.tenantId, () => handler(job));

// ─────────────────────────────────────────────
// SMS 큐 처리
// ─────────────────────────────────────────────
getSmsQueue().process('send',         CONCURRENCY, inTenant(processSms));
getSmsQueue().process('send-template', CONCURRENCY, inTenant(processSmsTemplate));
getSmsQueue().process('send-bulk',    2,            inTenant(processSmsBulk));

async function processSms(job) {
  const { to, content, type, subject, logId } = job.data;
  logger.info('[Worker:SMS] 처리 시작', { jobId: job.id, to });

  try {
    const result = await sendSms({ to, content, type, subject });
    if (logId) {
      logRepo.updateResult(logId, { status: 'success', requestId: result.requestId });
      emitSendUpdate(logId, { status: 'success', requestId: result.requestId });
    }
    emitStatsNow();
    return result;
  } catch (err) {
    if (logId) {
      logRepo.updateResult(logId, { status: 'retrying', errorMsg: err.message });
      emitSendUpdate(logId, { status: 'retrying', errorMsg: err.message });
    }
    await recordFailure({ type: 'SMS', provider: 'sens', recipient: to, errorMsg: err.message, logId });
    throw err; // Bull이 재시도
  }
}

async function processSmsTemplate(job) {
  const { to, templateId, templateName, variables = {}, logId } = job.data;
  const tmpl = templateId || templateName;
  const rendered = renderTemplate(isNaN(tmpl) ? tmpl : Number(tmpl), variables);
  return processSms({ data: { to, content: rendered.content, type: 'SMS', logId } });
}

async function processSmsBulk(job) {
  const { messages, type } = job.data;
  logger.info('[Worker:SMS-Bulk] 처리 시작', { jobId: job.id, count: messages.length });

  await job.progress(0);
  const chunkSize = 100;
  const results = [];

  for (let i = 0; i < messages.length; i += chunkSize) {
    const chunk = messages.slice(i, i + chunkSize);
    const res   = await sendSmsBulk({ messages: chunk, type });
    results.push(res);
    await job.progress(Math.round(((i + chunkSize) / messages.length) * 100));
  }

  emitStatsNow();
  return { chunks: results.length, totalMessages: messages.length };
}

// ─────────────────────────────────────────────
// Email 큐 처리
// ─────────────────────────────────────────────
getEmailQueue().process('send',          CONCURRENCY, inTenant(processEmail));
getEmailQueue().process('send-template', CONCURRENCY, inTenant(processEmailTemplate));

async function processEmail(job) {
  const { to, subject, html, text, cc, bcc, provider = 'smtp', files, logId } = job.data;
  logger.info('[Worker:Email] 처리 시작', { jobId: job.id, to, provider });

  try {
    const result = await sendEmail({ to, subject, html, text, cc, bcc, provider });
    if (logId) {
      logRepo.updateResult(logId, { status: 'success', messageId: result.messageId });
      emitSendUpdate(logId, { status: 'success' });
    }
    emitStatsNow();
    return result;
  } catch (err) {
    if (logId) {
      logRepo.updateResult(logId, { status: 'retrying', errorMsg: err.message });
      emitSendUpdate(logId, { status: 'retrying', errorMsg: err.message });
    }
    await recordFailure({ type: 'EMAIL', provider, recipient: Array.isArray(to) ? to.join(',') : to, errorMsg: err.message, logId });
    throw err;
  }
}

async function processEmailTemplate(job) {
  const { to, templateId, templateName, variables = {}, provider = 'smtp', logId } = job.data;
  const tmpl     = templateId || templateName;
  const rendered = renderTemplate(isNaN(tmpl) ? tmpl : Number(tmpl), variables);
  return processEmail({ data: { to, subject: rendered.subject, html: rendered.html, text: rendered.content, provider, logId } });
}

// ─────────────────────────────────────────────
// Kakao 큐 처리
// ─────────────────────────────────────────────
getKakaoQueue().process('alimtalk',      CONCURRENCY, inTenant(processAlimtalk));
getKakaoQueue().process('alimtalk-bulk', 2,            inTenant(processAlimtalkBulk));
getKakaoQueue().process('friendtalk',    CONCURRENCY, inTenant(processFriendtalk));

async function processAlimtalk(job) {
  const { to, templateCode, variables, fallbackSms = true, logId } = job.data;
  logger.info('[Worker:Kakao] 알림톡 처리 시작', { jobId: job.id, to, templateCode });
  try {
    const result = await sendAlimtalk({ to, templateCode, variables, fallbackSms });
    if (logId) logRepo.updateResult(logId, { status: 'success', requestId: result.mid?.toString() });
    emitStatsNow();
    return result;
  } catch (err) {
    if (logId) logRepo.updateResult(logId, { status: 'retrying', errorMsg: err.message });
    throw err;
  }
}

async function processAlimtalkBulk(job) {
  const { messages, templateCode, fallbackSms } = job.data;
  const { sendAlimtalkBulk } = require('../kakao/kakaoService');
  return sendAlimtalkBulk({ messages, templateCode, fallbackSms });
}

async function processFriendtalk(job) {
  const { to, content, imageUrl, buttons, logId } = job.data;
  try {
    const result = await sendFriendtalk({ to, content, imageUrl, buttons });
    if (logId) logRepo.updateResult(logId, { status: 'success', requestId: result.mid?.toString() });
    return result;
  } catch (err) {
    if (logId) logRepo.updateResult(logId, { status: 'retrying', errorMsg: err.message });
    throw err;
  }
}

// ─────────────────────────────────────────────
// Report 큐 처리
// ─────────────────────────────────────────────
getReportQueue().process('daily',  1, async (job) => {
  const stats = getYesterdayStats();
  await sendReport({ title: '일간 발송 리포트', period: stats.date, stats, recipients: job.data.recipients });
  return { period: stats.date };
});

getReportQueue().process('custom', 1, async (job) => {
  const { from, to, title, recipients } = job.data;
  const stats = getStatsByRange(from, to);
  await sendReport({ title: title || '기간별 발송 리포트', period: `${from} ~ ${to}`, stats, recipients });
  return { from, to };
});

// ─────────────────────────────────────────────
// 독립 실행 시 시작 메시지
// ─────────────────────────────────────────────
if (require.main === module) {
  logger.info('🔧 Bull Queue Worker 시작');
  logger.info(`   동시 처리: ${CONCURRENCY}개`);
  logger.info('   처리 큐: SMS / Email / Kakao / Report');

  process.on('SIGTERM', async () => {
    const { closeAllQueues } = require('./queueConfig');
    await closeAllQueues();
    process.exit(0);
  });
}

module.exports = { processSms, processEmail, processAlimtalk };
