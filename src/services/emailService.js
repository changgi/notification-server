// src/services/emailService.js (v5 - 첨부파일 지원)
const nodemailer = require('nodemailer');
const sgMail     = require('@sendgrid/mail');
const fs         = require('fs');
const path       = require('path');
const { SESClient, SendRawEmailCommand } = require('@aws-sdk/client-ses');
const logger     = require('../utils/logger');
const { assertNotBlocked } = require('./optOutGate');
const { announceSent } = require('./announce');
let _eventBus;
const getEventBus = () => _eventBus || (_eventBus = require('../eventbus/eventBus'));

// ── 공통 ──────────────────────────────────────
function normalizeRecipients(to) {
  return Array.isArray(to) ? to : [to];
}

/** multer 파일 배열 → nodemailer attachments 형식 */
function buildAttachments(files = []) {
  return files.map(f => ({
    filename: Buffer.from(f.originalname, 'latin1').toString('utf8'), // 한글 파일명
    path: f.path,
    contentType: f.mimetype,
  }));
}

// ── SMTP ──────────────────────────────────────
let smtpTransporter = null;
const { requireEnv } = require('./configError');

function getSmtpTransporter() {
  if (!smtpTransporter) {
    smtpTransporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT) || 587,
      secure: process.env.SMTP_SECURE === 'true',
      // 인증 없이 받는 사내 릴레이도 있다. 계정을 설정하지 않았으면 auth 를 아예 보내지 않는다.
      // (빈 계정을 넘기면 nodemailer 가 접속도 하기 전에 "Missing credentials" 로 실패한다)
      ...(process.env.SMTP_USER ? { auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } } : {}),
      // 인증서 검증은 기본으로 켠다. 사설 인증서를 쓰는 내부 릴레이에서만 SMTP_TLS_REJECT_UNAUTHORIZED=false 로 끈다.
      tls: { rejectUnauthorized: process.env.SMTP_TLS_REJECT_UNAUTHORIZED !== 'false' },
      // SMTP_POOL=true: 접속을 열어 두고 여러 통을 보낸다 (메일마다 접속·인증을 반복하지 않는다).
      // 기본은 꺼져 있다 — 메일 서버에 따라 접속당 통수·유휴 시간 제한이 달라, 켜기 전에 그 서버의 정책을 확인해야 한다.
      ...(process.env.SMTP_POOL === 'true' ? {
        pool: true,
        maxConnections: Math.max(1, parseInt(process.env.SMTP_POOL_MAX_CONNECTIONS, 10) || 5),
        maxMessages: Math.max(1, parseInt(process.env.SMTP_POOL_MAX_MESSAGES, 10) || 100),
      } : {}),
    });
  }
  return smtpTransporter;
}

/** 열어 둔 SMTP 접속을 닫는다 (종료할 때) */
function closeSmtp() {
  if (smtpTransporter && typeof smtpTransporter.close === 'function') smtpTransporter.close();
  smtpTransporter = null;
}

async function sendViaSMTP({ to, subject, html, text, cc, bcc, files = [] }) {
  requireEnv('SMTP', ['SMTP_HOST', 'SMTP_FROM_EMAIL']);
  const transporter = getSmtpTransporter();
  const recipients  = normalizeRecipients(to);
  const info = await transporter.sendMail({
    from:        process.env.SMTP_FROM_NAME ? `"${process.env.SMTP_FROM_NAME}" <${process.env.SMTP_FROM_EMAIL}>` : process.env.SMTP_FROM_EMAIL,
    to:          recipients.join(', '),
    subject,
    ...(html  ? { html  } : {}),
    ...(text  ? { text  } : {}),
    ...(cc    ? { cc:  normalizeRecipients(cc).join(', ')  } : {}),
    ...(bcc   ? { bcc: normalizeRecipients(bcc).join(', ') } : {}),
    attachments: buildAttachments(files),
  });
  announceSent('EMAIL', recipients);
  logger.info('SMTP 발송 성공', { messageId: info.messageId, attachments: files.length });
  return { provider: 'smtp', messageId: info.messageId, accepted: info.accepted, rejected: info.rejected };
}

// ── SendGrid ──────────────────────────────────
async function sendViaSendGrid({ to, subject, html, text, cc, bcc, files = [] }) {
  sgMail.setApiKey(process.env.SENDGRID_API_KEY);
  const recipients = normalizeRecipients(to);

  const msg = {
    from: { email: process.env.SENDGRID_FROM_EMAIL, name: process.env.SENDGRID_FROM_NAME },
    to: recipients, subject,
    ...(html ? { html } : {}),
    ...(text ? { text } : {}),
    ...(cc   ? { cc:  normalizeRecipients(cc)  } : {}),
    ...(bcc  ? { bcc: normalizeRecipients(bcc) } : {}),
  };

  // SendGrid 첨부파일: base64
  if (files.length > 0) {
    msg.attachments = files.map(f => ({
      content:     fs.readFileSync(f.path).toString('base64'),
      filename:    f.originalname,
      type:        f.mimetype,
      disposition: 'attachment',
    }));
  }

  const [response] = await sgMail.send(msg);
  announceSent('EMAIL', recipients);
  logger.info('SendGrid 발송 성공', { statusCode: response.statusCode });
  return {
    provider: 'sendgrid',
    statusCode: response.statusCode,
    messageId: response.headers['x-message-id'],
  };
}

// ── AWS SES (Raw MIME - 첨부파일 지원) ────────
let sesClient = null;
function getSesClient() {
  if (!sesClient) {
    sesClient = new SESClient({
      region: process.env.AWS_REGION || 'ap-northeast-2',
      credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
      },
    });
  }
  return sesClient;
}

async function sendViaSES({ to, subject, html, text, cc, bcc, files = [] }) {
  // 첨부파일 없으면 nodemailer로 Raw MIME 생성 후 SES로 전송
  const recipients = normalizeRecipients(to);
  const transporter = nodemailer.createTransport({ SES: { ses: getSesClient(), aws: require('@aws-sdk/client-ses') } });

  const info = await transporter.sendMail({
    from: `"${process.env.AWS_SES_FROM_NAME}" <${process.env.AWS_SES_FROM_EMAIL}>`,
    to: recipients.join(', '),
    subject,
    ...(html ? { html } : {}),
    ...(text ? { text } : {}),
    ...(cc   ? { cc:  normalizeRecipients(cc).join(', ')  } : {}),
    ...(bcc  ? { bcc: normalizeRecipients(bcc).join(', ') } : {}),
    attachments: buildAttachments(files),
  });
  announceSent('EMAIL', recipients);
  logger.info('AWS SES 발송 성공', { messageId: info.messageId });
  return { provider: 'ses', messageId: info.messageId };
}

// ── 통합 발송 ─────────────────────────────────
/**
 * @param {boolean} [system]  운영자에게 보내는 시스템 메일(장애 알림·정기 리포트)이면 true — 수신거부 확인을 건너뛴다
 */
async function sendEmail({ provider = 'smtp', system = false, ...params }) {
  if (!system) assertNotBlocked('EMAIL', params.to, params.cc, params.bcc);
  const via = { smtp: sendViaSMTP, sendgrid: sendViaSendGrid, ses: sendViaSES }[provider];
  if (!via) throw new Error(`지원하지 않는 provider: ${provider}`);
  // 발송사별 성공·실패·지연을 집계한다
  return require('../providerrouter/measure').measured('EMAIL', provider, () => via(params));
}

async function sendEmailMultiProvider({ providers = ['smtp'], ...params }) {
  const results = await Promise.allSettled(
    providers.map(provider => sendEmail({ provider, ...params }))
  );
  return results.map((r, i) => ({
    provider: providers[i],
    status: r.status,
    ...(r.status === 'fulfilled' ? { data: r.value } : { error: r.reason?.message }),
  }));
}

module.exports = {
  closeSmtp, sendEmail, sendEmailMultiProvider, sendViaSMTP, sendViaSendGrid, sendViaSES };
