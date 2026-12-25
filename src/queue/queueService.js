// src/queue/queueService.js
// 발송 요청을 큐에 넣거나 (Redis 있을 때) 직접 실행 (없을 때) 하는 추상 레이어

const { isRedisAvailable, getSmsQueue, getEmailQueue, getKakaoQueue, getReportQueue } = require('./queueConfig');
const { logRepo }    = require('../db/repository');
const { emitSendLog } = require('../realtime/socketServer');
const logger = require('../utils/logger');
const { currentTenantId } = require('../tenant/tenantContext');   // 큐 작업에 테넌트를 실어 보낸다

// ── 큐 추가 옵션 ─────────────────────────────
function makeJobOpts({ priority = 'normal', delay = 0, attempts } = {}) {
  const priorityMap = { high: 1, normal: 5, low: 10 };
  return {
    priority: priorityMap[priority] || 5,
    delay,           // ms 후 실행 (예약 발송)
    ...(attempts ? { attempts } : {}),
  };
}

// ─────────────────────────────────────────────
// SMS
// ─────────────────────────────────────────────

/**
 * SMS 발송을 큐에 추가
 * @param {{ to, content, type?, subject?, priority?, delay? }} params
 * @returns {{ logId, jobId?, queued: boolean }}
 */
async function enqueueSms(params) {
  const { to, content, type = 'SMS', subject, priority, delay } = params;
  const logId = logRepo.create({ type: 'SMS', provider: 'sens', recipient: to, content });
  emitSendLog({ id: logId, type: 'SMS', provider: 'sens', recipient: to, status: 'pending' });

  if (await isRedisAvailable()) {
    const job = await getSmsQueue().add('send', { tenantId: currentTenantId(), to, content, type, subject, logId }, makeJobOpts({ priority, delay }));
    logger.info('[Queue] SMS 작업 추가', { jobId: job.id, to });
    return { logId, jobId: job.id, queued: true };
  }

  // 폴백: 직접 실행
  const { sendSms } = require('../services/smsService');
  try {
    const result = await sendSms({ to, content, type, subject });
    logRepo.updateResult(logId, { status: 'success', requestId: result.requestId });
    return { logId, queued: false, result };
  } catch (err) {
    logRepo.updateResult(logId, { status: 'failed', errorMsg: err.message });
    throw err;
  }
}

/**
 * SMS 템플릿 발송 큐 추가
 */
async function enqueueSmsTemplate({ to, templateId, templateName, variables = {}, priority, delay }) {
  const logId = logRepo.create({ type: 'SMS', provider: 'sens', recipient: to, content: `[템플릿] ${templateId || templateName}` });
  emitSendLog({ id: logId, type: 'SMS', provider: 'sens', recipient: to, status: 'pending' });

  if (await isRedisAvailable()) {
    const job = await getSmsQueue().add('send-template', { tenantId: currentTenantId(), to, templateId, templateName, variables, logId }, makeJobOpts({ priority, delay }));
    return { logId, jobId: job.id, queued: true };
  }

  // 폴백
  const { renderTemplate } = require('../templates/templateEngine');
  const { sendSms }        = require('../services/smsService');
  const rendered = renderTemplate(templateId || templateName, variables);
  const result   = await sendSms({ to, content: rendered.content, type: 'SMS' });
  logRepo.updateResult(logId, { status: 'success', requestId: result.requestId });
  return { logId, queued: false, result };
}

/**
 * 대량 SMS 큐 추가
 */
async function enqueueSmsBulk({ messages, type = 'SMS' }) {
  if (await isRedisAvailable()) {
    const job = await getSmsQueue().add('send-bulk', { tenantId: currentTenantId(), messages, type }, { priority: 10 });
    logger.info('[Queue] SMS 대량 작업 추가', { jobId: job.id, count: messages.length });
    return { jobId: job.id, queued: true, count: messages.length };
  }
  const { sendSmsBulk } = require('../services/smsService');
  const result = await sendSmsBulk({ messages, type });
  return { queued: false, result };
}

// ─────────────────────────────────────────────
// Email
// ─────────────────────────────────────────────

async function enqueueEmail(params) {
  const { to, subject, html, text, cc, bcc, provider = 'smtp', priority, delay } = params;
  const recipient = Array.isArray(to) ? to.join(',') : to;
  const logId = logRepo.create({ type: 'EMAIL', provider, recipient, subject, content: text || html });
  emitSendLog({ id: logId, type: 'EMAIL', provider, recipient, status: 'pending' });

  if (await isRedisAvailable()) {
    const job = await getEmailQueue().add('send', { tenantId: currentTenantId(), to, subject, html, text, cc, bcc, provider, logId }, makeJobOpts({ priority, delay }));
    return { logId, jobId: job.id, queued: true };
  }

  const { sendEmail } = require('../services/emailService');
  try {
    const result = await sendEmail({ to, subject, html, text, cc, bcc, provider });
    logRepo.updateResult(logId, { status: 'success', messageId: result.messageId });
    return { logId, queued: false, result };
  } catch (err) {
    logRepo.updateResult(logId, { status: 'failed', errorMsg: err.message });
    throw err;
  }
}

async function enqueueEmailTemplate({ to, templateId, templateName, variables = {}, provider = 'smtp', priority, delay }) {
  const recipient = Array.isArray(to) ? to.join(',') : to;
  const logId = logRepo.create({ type: 'EMAIL', provider, recipient, content: `[템플릿] ${templateId || templateName}` });
  emitSendLog({ id: logId, type: 'EMAIL', provider, recipient, status: 'pending' });

  if (await isRedisAvailable()) {
    const job = await getEmailQueue().add('send-template', { tenantId: currentTenantId(), to, templateId, templateName, variables, provider, logId }, makeJobOpts({ priority, delay }));
    return { logId, jobId: job.id, queued: true };
  }

  const { renderTemplate } = require('../templates/templateEngine');
  const { sendEmail }      = require('../services/emailService');
  const rendered = renderTemplate(templateId || templateName, variables);
  const result   = await sendEmail({ to, subject: rendered.subject, html: rendered.html, text: rendered.content, provider });
  logRepo.updateResult(logId, { status: 'success', messageId: result.messageId });
  return { logId, queued: false, result };
}

// ─────────────────────────────────────────────
// Kakao
// ─────────────────────────────────────────────

async function enqueueAlimtalk({ to, templateCode, variables = {}, fallbackSms = true, priority, delay }) {
  const logId = logRepo.create({ type: 'SMS', provider: 'kakao_alimtalk', recipient: to, content: `[알림톡] ${templateCode}` });

  if (await isRedisAvailable()) {
    const job = await getKakaoQueue().add('alimtalk', { tenantId: currentTenantId(), to, templateCode, variables, fallbackSms, logId }, makeJobOpts({ priority, delay }));
    return { logId, jobId: job.id, queued: true };
  }

  const { sendAlimtalk } = require('../kakao/kakaoService');
  const result = await sendAlimtalk({ to, templateCode, variables, fallbackSms });
  logRepo.updateResult(logId, { status: 'success', requestId: result.mid?.toString() });
  return { logId, queued: false, result };
}

// ─────────────────────────────────────────────
// 큐 상태 조회 (대시보드용)
// ─────────────────────────────────────────────
async function getQueueStats() {
  if (!await isRedisAvailable()) {
    return { available: false, message: 'Redis 미연결 - 직접 실행 모드' };
  }

  const [smsStats, emailStats, kakaoStats, reportStats] = await Promise.all([
    getSmsQueue().getJobCounts(),
    getEmailQueue().getJobCounts(),
    getKakaoQueue().getJobCounts(),
    getReportQueue().getJobCounts(),
  ]);

  return {
    available: true,
    queues: {
      sms:    smsStats,
      email:  emailStats,
      kakao:  kakaoStats,
      report: reportStats,
    },
  };
}

/**
 * 특정 큐의 실패 작업 재시도
 */
async function retryFailedJobs(queueName) {
  if (!await isRedisAvailable()) return { retried: 0 };
  const queueMap = { sms: getSmsQueue, email: getEmailQueue, kakao: getKakaoQueue };
  const getQ     = queueMap[queueName];
  if (!getQ) throw new Error(`알 수 없는 큐: ${queueName}`);

  const failed = await getQ().getFailed();
  await Promise.all(failed.map(j => j.retry()));
  return { retried: failed.length };
}

module.exports = {
  enqueueSms, enqueueSmsTemplate, enqueueSmsBulk,
  enqueueEmail, enqueueEmailTemplate,
  enqueueAlimtalk,
  getQueueStats, retryFailedJobs,
};
