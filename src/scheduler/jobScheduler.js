// src/scheduler/jobScheduler.js
const db = require('../db/database');
const { logRepo } = require('../db/repository');
const { sendSms } = require('../services/smsService');
const { sendEmail } = require('../services/emailService');
const { renderTemplate } = require('../templates/templateEngine');
const { isBlocked } = require('../blocklist/blocklistService');
const logger = require('../utils/logger');
const { currentTenantId, runAsTenant } = require('../tenant/tenantContext');

// 예약 시각은 항상 UTC ISO 문자열(예: 2026-12-25T01:00:00.000Z)로 저장한다.
// 형식이 하나여야 문자열 비교(scheduled_at <= 지금)가 시간 순서와 일치한다.
const toIso = (value) => new Date(value).toISOString();

const POLL_INTERVAL_MS = 30 * 1000; // 30초마다 폴링
let schedulerTimer = null;

// ─────────────────────────────────────────────
// 예약 잡 등록
// ─────────────────────────────────────────────
function scheduleJob({
  type, provider = 'smtp', recipient, subject, content, html,
  templateId, variables, scheduledAt, retryMax = 3, meta = {},
}) {
  const stmt = db.prepare(`
    INSERT INTO scheduled_jobs
      (type, provider, recipient, subject, content, html, template_id, variables,
       scheduled_at, retry_max, meta, tenant_id)
    VALUES
      (@type, @provider, @recipient, @subject, @content, @html, @templateId, @variables,
       @scheduledAt, @retryMax, @meta, @tenantId)
  `);
  const result = stmt.run({
    type,
    provider,
    recipient: Array.isArray(recipient) ? recipient.join(',') : recipient,
    subject: subject || null,
    content: content || null,
    html: html || null,
    templateId: templateId || null,
    variables: variables ? JSON.stringify(variables) : null,
    scheduledAt: toIso(scheduledAt),
    retryMax,
    tenantId: currentTenantId(),
    meta: Object.keys(meta).length ? JSON.stringify(meta) : null,
  });
  logger.info('예약 잡 등록', { jobId: result.lastInsertRowid, type, scheduledAt });
  return result.lastInsertRowid;
}

// ─────────────────────────────────────────────
// 예약 잡 취소
// ─────────────────────────────────────────────
function cancelJob(id) {
  const row = db.prepare("SELECT * FROM scheduled_jobs WHERE id = ? AND status = 'pending' AND tenant_id = ?").get(id, currentTenantId());
  if (!row) return false;
  db.prepare("UPDATE scheduled_jobs SET status = 'cancelled', updated_at = datetime('now','localtime') WHERE id = ?").run(id);
  logger.info('예약 잡 취소', { jobId: id });
  return true;
}

// ─────────────────────────────────────────────
// 예약 잡 목록 조회
// ─────────────────────────────────────────────
function listJobs({ status, type, page = 1, limit = 20 } = {}) {
  const conditions = ['tenant_id = @tenantId'];
  const params = { tenantId: currentTenantId() };
  if (status) { conditions.push('status = @status'); params.status = status; }
  if (type)   { conditions.push('type = @type');     params.type = type; }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const offset = (page - 1) * limit;

  const data = db.prepare(
    `SELECT * FROM scheduled_jobs ${where} ORDER BY scheduled_at ASC LIMIT @limit OFFSET @offset`
  ).all({ ...params, limit, offset });

  const { total } = db.prepare(
    `SELECT COUNT(*) as total FROM scheduled_jobs ${where}`
  ).get(params);

  return {
    data: data.map(row => {
      if (row.variables) try { row.variables = JSON.parse(row.variables); } catch {}
      if (row.meta)      try { row.meta      = JSON.parse(row.meta);      } catch {}
      return row;
    }),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
}

// ─────────────────────────────────────────────
// 단일 잡 실행
// ─────────────────────────────────────────────
async function runJob(job) {
  // 수신거부 체크
  const recipients = job.recipient.split(',').map(r => r.trim());
  const channel = job.type;
  const blockedList = recipients.filter(r => isBlocked(r, channel));
  if (blockedList.length === recipients.length) {
    db.prepare(`
      UPDATE scheduled_jobs SET status='failed', error_msg=@msg, updated_at=datetime('now','localtime')
      WHERE id=@id
    `).run({ id: job.id, msg: '모든 수신자가 수신거부 상태입니다' });
    logger.warn('예약 잡 수신거부로 스킵', { jobId: job.id, blockedList });
    return;
  }

  // 템플릿 렌더링
  let subject = job.subject;
  let content = job.content;
  let html = job.html;
  let templateId = job.template_id;

  if (templateId) {
    try {
      const vars = job.variables ? JSON.parse(job.variables) : {};
      const rendered = renderTemplate(templateId, vars);
      subject = rendered.subject || subject;
      content = rendered.content || content;
      html    = rendered.html    || html;
    } catch (err) {
      logger.error('템플릿 렌더링 실패', { jobId: job.id, error: err.message });
    }
  }

  // 발송
  try {
    let result;
    if (job.type === 'SMS') {
      result = await sendSms({ to: recipients[0], content });
    } else {
      const meta = job.meta ? JSON.parse(job.meta) : {};
      result = await sendEmail({
        to: recipients.length === 1 ? recipients[0] : recipients,
        subject, html, text: content, provider: job.provider,
        cc: meta.cc, bcc: meta.bcc,
      });
    }

    // 성공 업데이트
    db.prepare(`
      UPDATE scheduled_jobs
      SET status='done', sent_at=datetime('now','localtime'), updated_at=datetime('now','localtime')
      WHERE id=@id
    `).run({ id: job.id });

    // send_logs에도 기록
    const logId = logRepo.create({
      type: job.type, provider: job.provider, recipient: job.recipient,
      subject, content, templateId,
    });
    logRepo.updateResult(logId, {
      status: 'success',
      requestId: result.requestId,
      messageId: result.messageId,
    });

    logger.info('예약 잡 발송 성공', { jobId: job.id, type: job.type });
  } catch (err) {
    const nextRetry = job.retry_count + 1;
    if (nextRetry <= job.retry_max) {
      db.prepare(`
        UPDATE scheduled_jobs
        SET status='pending', retry_count=@retry, error_msg=@msg,
            scheduled_at=@nextAt,
            updated_at=datetime('now','localtime')
        WHERE id=@id
      `).run({ id: job.id, retry: nextRetry, msg: err.message, nextAt: toIso(Date.now() + nextRetry * 5 * 60000) });
      logger.warn('예약 잡 재시도 예약', { jobId: job.id, retryCount: nextRetry, nextMinutes: nextRetry * 5 });
    } else {
      db.prepare(`
        UPDATE scheduled_jobs
        SET status='failed', retry_count=@retry, error_msg=@msg, updated_at=datetime('now','localtime')
        WHERE id=@id
      `).run({ id: job.id, retry: nextRetry, msg: err.message });
      logger.error('예약 잡 최종 실패', { jobId: job.id, error: err.message });
    }
  }
}

// ─────────────────────────────────────────────
// 폴링 루프: 30초마다 실행 대기 중인 잡 처리
// ─────────────────────────────────────────────
async function pollJobs() {
  const now = toIso(Date.now());

  // processing 상태로 lock
  const jobs = db.prepare(`
    SELECT * FROM scheduled_jobs
    WHERE status = 'pending' AND scheduled_at <= ?
    ORDER BY scheduled_at ASC LIMIT 20
  `).all(now);

  if (jobs.length === 0) return;

  logger.info(`예약 잡 ${jobs.length}건 처리 시작`);

  db.transaction((ids) => {
    ids.forEach(id =>
      db.prepare("UPDATE scheduled_jobs SET status='processing', updated_at=datetime('now','localtime') WHERE id=?").run(id)
    );
  })(jobs.map(j => j.id));

  // 각 잡은 등록한 테넌트의 문맥에서 실행한다 (수신거부·템플릿·발송 이력이 그 테넌트 것으로 처리된다)
  await Promise.allSettled(jobs.map(job => runAsTenant(job.tenant_id, () => runJob(job))));
}

// ─────────────────────────────────────────────
// 스케줄러 시작 / 중지
// ─────────────────────────────────────────────
function start() {
  if (schedulerTimer) return;
  logger.info(`예약 발송 스케줄러 시작 (${POLL_INTERVAL_MS / 1000}초 간격)`);
  pollJobs(); // 즉시 1회 실행
  schedulerTimer = setInterval(pollJobs, POLL_INTERVAL_MS);
}

function stop() {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
    logger.info('예약 발송 스케줄러 중지');
  }
}

module.exports = { scheduleJob, cancelJob, listJobs, start, stop, pollJobs };
