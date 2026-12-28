// src/services/smsService.js
const axios = require('axios');
const CryptoJS = require('crypto-js');
const logger = require('../utils/logger');
const { assertNotBlocked } = require('./optOutGate');
const { announceSent } = require('./announce');

const SENS_BASE_URL = 'https://sens.apigw.ntruss.com';
// 발송사가 응답하지 않을 때 요청이 끝없이 매달리지 않게 한다 (기본 10초)
const SENS_TIMEOUT_MS = Math.max(1000, parseInt(process.env.SENS_TIMEOUT_MS, 10) || 10000);

/**
 * SENS API 인증 헤더 생성
 */
function makeSignature(method, url, timestamp) {
  const accessKey = process.env.NAVER_ACCESS_KEY;
  const secretKey = process.env.NAVER_SECRET_KEY;

  const message = `${method} ${url}\n${timestamp}\n${accessKey}`;
  const signature = CryptoJS.HmacSHA256(message, secretKey);
  return CryptoJS.enc.Base64.stringify(signature);
}

/**
 * 단건 SMS 발송
 * @param {Object} params
 * @param {string} params.to - 수신번호 (01012345678)
 * @param {string} params.content - 내용
 * @param {string} [params.type] - SMS | LMS | MMS (기본: SMS)
 * @param {string} [params.subject] - LMS/MMS 제목
 */
const { requireEnv } = require('./configError');

async function sendSms({ to, content, type = 'SMS', subject }) {
  requireEnv('NAVER SENS', ['NAVER_ACCESS_KEY', 'NAVER_SECRET_KEY', 'NAVER_SERVICE_ID', 'NAVER_SENDER_PHONE']);
  assertNotBlocked('SMS', to);
  const serviceId = process.env.NAVER_SERVICE_ID;
  const senderPhone = process.env.NAVER_SENDER_PHONE;

  const urlPath = `/sms/v2/services/${serviceId}/messages`;
  const timestamp = Date.now().toString();
  const signature = makeSignature('POST', urlPath, timestamp);

  const body = {
    type,
    contentType: 'COMM',
    countryCode: '82',
    from: senderPhone,
    content,
    messages: [{ to }],
  };

  if (subject && ['LMS', 'MMS'].includes(type)) {
    body.subject = subject;
  }

  logger.info('SENS SMS 발송 시도', { to, type });

  const response = await axios.post(`${SENS_BASE_URL}${urlPath}`, body, {
    timeout: SENS_TIMEOUT_MS,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'x-ncp-apigw-timestamp': timestamp,
      'x-ncp-iam-access-key': process.env.NAVER_ACCESS_KEY,
      'x-ncp-apigw-signature-v2': signature,
    },
  });

  announceSent('SMS', to);
  logger.info('SENS SMS 발송 성공', {
    to,
    requestId: response.data.requestId,
    statusCode: response.data.statusCode,
  });

  return {
    provider: 'sens',
    requestId: response.data.requestId,
    statusCode: response.data.statusCode,
    statusName: response.data.statusName,
  };
}

/**
 * 대량 SMS 발송
 * @param {Object} params
 * @param {Array} params.messages - [{to, content, subject?}]
 * @param {string} [params.type] - SMS | LMS | MMS
 */
async function sendSmsBulk({ messages, type = 'SMS' }) {
  requireEnv('NAVER SENS', ['NAVER_ACCESS_KEY', 'NAVER_SECRET_KEY', 'NAVER_SERVICE_ID', 'NAVER_SENDER_PHONE']);
  assertNotBlocked('SMS', messages.map(m => m.to));
  const serviceId = process.env.NAVER_SERVICE_ID;
  const senderPhone = process.env.NAVER_SENDER_PHONE;

  const urlPath = `/sms/v2/services/${serviceId}/messages`;
  const timestamp = Date.now().toString();
  const signature = makeSignature('POST', urlPath, timestamp);

  const body = {
    type,
    contentType: 'COMM',
    countryCode: '82',
    from: senderPhone,
    content: messages[0].content, // 기본 내용 (messages별 개별 지정 가능)
    messages: messages.map(({ to, content, subject }) => ({
      to,
      content,
      ...(subject ? { subject } : {}),
    })),
  };

  logger.info('SENS 대량 SMS 발송 시도', { count: messages.length, type });

  const response = await axios.post(`${SENS_BASE_URL}${urlPath}`, body, {
    timeout: SENS_TIMEOUT_MS,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'x-ncp-apigw-timestamp': timestamp,
      'x-ncp-iam-access-key': process.env.NAVER_ACCESS_KEY,
      'x-ncp-apigw-signature-v2': signature,
    },
  });

  // 대량 발송도 사용량·분석·SLA 에 건수만큼 반영한다 (이전에는 단건 발송만 알렸다)
  announceSent('SMS', messages.map(m => m.to));
  logger.info('SENS 대량 SMS 발송 성공', {
    count: messages.length,
    requestId: response.data.requestId,
  });

  return {
    provider: 'sens',
    requestId: response.data.requestId,
    statusCode: response.data.statusCode,
    statusName: response.data.statusName,
    messageCount: messages.length,
  };
}

/**
 * 발송 결과 조회
 * @param {string} requestId
 */
async function getSmsStatus(requestId) {
  const serviceId = process.env.NAVER_SERVICE_ID;
  const urlPath = `/sms/v2/services/${serviceId}/messages?requestId=${requestId}`;
  const timestamp = Date.now().toString();
  const signature = makeSignature('GET', urlPath, timestamp);

  const response = await axios.get(`${SENS_BASE_URL}${urlPath}`, {
    timeout: SENS_TIMEOUT_MS,
    headers: {
      'x-ncp-apigw-timestamp': timestamp,
      'x-ncp-iam-access-key': process.env.NAVER_ACCESS_KEY,
      'x-ncp-apigw-signature-v2': signature,
    },
  });

  return response.data;
}

// 발송사별 성공·실패·지연을 집계한다
const { measured } = require('../providerrouter/measure');
module.exports = {
  sendSms:     (p) => measured('SMS', 'sens', () => sendSms(p)),
  sendSmsBulk: (p) => measured('SMS', 'sens', () => sendSmsBulk(p)),
  getSmsStatus,
};
