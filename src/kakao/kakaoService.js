// src/kakao/kakaoService.js
const axios   = require('axios');
const crypto  = require('crypto');
const logger  = require('../utils/logger');
const { assertNotBlocked } = require('../services/optOutGate');
const { announceSent } = require('../services/announce');
const { requireEnv } = require('../services/configError');
const { measured } = require('../providerrouter/measure');

const KAKAO_BASE = 'https://kakaoapi.aligo.in'; // 알리고 카카오 API (대안: 솔라피, NHN Cloud)

/**
 * 카카오 비즈메시지는 중계사(알리고/솔라피/NHN)를 통해 발송합니다.
 * 여기서는 알리고(aligo.in) API 기준으로 구현합니다.
 * 환경변수: KAKAO_API_KEY, KAKAO_USER_ID, KAKAO_SENDER_KEY, KAKAO_SENDER_PHONE
 */

// ── 토큰 발급 (알리고는 매 호출마다 토큰 생성) ────────
// 중계사가 응답하지 않을 때 요청이 끝없이 매달리지 않게 한다
const KAKAO_TIMEOUT_MS = Math.max(1000, parseInt(process.env.KAKAO_TIMEOUT_MS, 10) || 10000);
const kakaoHttp = { timeout: KAKAO_TIMEOUT_MS };

async function getToken() {
  // 설정이 없으면 "undefined" 키로 중계사를 부르지 않고 바로 알려 준다
  requireEnv('카카오 알림톡', ['KAKAO_API_KEY', 'KAKAO_USER_ID']);
  const apiKey  = process.env.KAKAO_API_KEY;
  const userId  = process.env.KAKAO_USER_ID;
  const ts      = Math.floor(Date.now() / 1000).toString();
  const token   = crypto.createHash('md5').update(apiKey + ts).digest('hex').slice(-15);

  const res = await axios.post(`${KAKAO_BASE}/akv10/token/create/30/s/`,
    new URLSearchParams({ apikey: apiKey, userid: userId, timestamp: ts, token }),
    { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, ...kakaoHttp }
  );

  if (res.data.code !== 0) throw new Error(`카카오 토큰 발급 실패: ${res.data.message}`);
  return { token: res.data.token, ts };
}

// ── 알림톡 발송 ──────────────────────────────────────

/**
 * 카카오 알림톡 단건 발송
 * @param {Object} params
 * @param {string} params.to           - 수신번호 (01012345678)
 * @param {string} params.templateCode - 카카오 승인된 템플릿 코드
 * @param {Object} params.variables    - 템플릿 변수 { name: '홍길동', date: '2025-04-01' }
 * @param {boolean} [params.fallbackSms] - 실패 시 SMS 대체 발송 (기본: true)
 * @param {string} [params.fallbackContent] - 대체 SMS 내용 (없으면 템플릿 내용 사용)
 */
async function sendAlimtalk({ to, templateCode, variables = {}, fallbackSms = true, fallbackContent }) {
  requireEnv('카카오 알림톡', ['KAKAO_API_KEY', 'KAKAO_USER_ID', 'KAKAO_SENDER_KEY']);
  assertNotBlocked('SMS', to);
  const apiKey     = process.env.KAKAO_API_KEY;
  const userId     = process.env.KAKAO_USER_ID;
  const senderKey  = process.env.KAKAO_SENDER_KEY;
  const senderPhone = process.env.KAKAO_SENDER_PHONE;


  const { token, ts } = await getToken();

  // 변수 치환: #{변수명} 형식 (카카오 표준)
  let message = fallbackContent || '';

  // 변수 파라미터 구성 (알리고 API 형식: var1, var2...)
  const varParams = {};
  Object.entries(variables).forEach(([k, v], i) => {
    varParams[`var${i + 1}`] = v;
  });

  const params = new URLSearchParams({
    apikey:     apiKey,
    userid:     userId,
    token,
    timestamp:  ts,
    senderkey:  senderKey,
    tpl_code:   templateCode,
    sender:     senderPhone,
    receiver_1: to,
    recvname_1: variables.name || '',
    subject_1:  templateCode,
    message_1:  message,
    // 대체문자 설정
    failover:   fallbackSms ? 'Y' : 'N',
    ...(fallbackSms ? {
      fsubject_1: '[알림]',
      fmessage_1: fallbackContent || '카카오 알림톡 발송이 실패하여 문자로 대체 발송합니다.',
    } : {}),
    ...Object.entries(varParams).reduce((acc, [k, v]) => ({ ...acc, [`${k}_1`]: v }), {}),
  });

  logger.info('카카오 알림톡 발송 시도', { to, templateCode });

  const res = await axios.post(`${KAKAO_BASE}/akv10/alimtalk/send/`, params, {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    ...kakaoHttp,
  });

  if (res.data.code !== 0) {
    throw new Error(`알림톡 발송 실패: [${res.data.code}] ${res.data.message}`);
  }

  announceSent('KAKAO', to);
  logger.info('카카오 알림톡 발송 성공', { to, templateCode, mid: res.data.mid });

  return {
    provider:     'kakao_alimtalk',
    mid:          res.data.mid,
    requestId:    res.data.mid?.toString(),
    templateCode,
    statusCode:   res.data.code,
    statusName:   'success',
  };
}

/**
 * 카카오 알림톡 대량 발송 (최대 1000건)
 * @param {Array<{to, variables}>} messages
 * @param {string} templateCode
 * @param {boolean} fallbackSms
 */
async function sendAlimtalkBulk({ messages, templateCode, fallbackSms = true }) {
  requireEnv('카카오 알림톡', ['KAKAO_API_KEY', 'KAKAO_USER_ID', 'KAKAO_SENDER_KEY']);
  assertNotBlocked('SMS', messages.map(m => m.to));
  const apiKey     = process.env.KAKAO_API_KEY;
  const userId     = process.env.KAKAO_USER_ID;
  const senderKey  = process.env.KAKAO_SENDER_KEY;
  const senderPhone = process.env.KAKAO_SENDER_PHONE;


  const { token, ts } = await getToken();

  const params = new URLSearchParams({
    apikey: apiKey, userid: userId, token, timestamp: ts,
    senderkey: senderKey, tpl_code: templateCode, sender: senderPhone,
    failover: fallbackSms ? 'Y' : 'N',
  });

  messages.forEach((msg, i) => {
    const n = i + 1;
    params.set(`receiver_${n}`, msg.to);
    params.set(`recvname_${n}`, msg.variables?.name || '');
    params.set(`subject_${n}`, templateCode);
    params.set(`message_${n}`, '');
    if (fallbackSms) {
      params.set(`fmessage_${n}`, '카카오 알림톡 대체 문자 발송입니다.');
    }
    Object.entries(msg.variables || {}).forEach(([k, v], vi) => {
      params.set(`var${vi + 1}_${n}`, v);
    });
  });

  logger.info('카카오 알림톡 대량 발송 시도', { count: messages.length, templateCode });

  const res = await axios.post(`${KAKAO_BASE}/akv10/alimtalk/send/`, params, {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    ...kakaoHttp,
  });

  if (res.data.code !== 0) {
    throw new Error(`대량 알림톡 발송 실패: ${res.data.message}`);
  }

  announceSent('KAKAO', messages.map(m => m.to));
  logger.info('카카오 알림톡 대량 발송 성공', { count: messages.length, mid: res.data.mid });

  return {
    provider: 'kakao_alimtalk',
    mid: res.data.mid,
    templateCode,
    messageCount: messages.length,
    statusCode: res.data.code,
  };
}

// ── 친구톡 발송 ──────────────────────────────────────

/**
 * 카카오 친구톡 발송 (채널 친구 대상)
 * @param {Object} params
 * @param {string} params.to
 * @param {string} params.content    - 메시지 내용
 * @param {string} [params.imageUrl] - 이미지 URL
 * @param {Array}  [params.buttons]  - 버튼 배열 [{name, type, linkMobile, linkPc}]
 */
async function sendFriendtalk({ to, content, imageUrl, buttons = [] }) {
  requireEnv('카카오 알림톡', ['KAKAO_API_KEY', 'KAKAO_USER_ID', 'KAKAO_SENDER_KEY']);
  assertNotBlocked('SMS', to);
  const apiKey      = process.env.KAKAO_API_KEY;
  const userId      = process.env.KAKAO_USER_ID;
  const senderKey   = process.env.KAKAO_SENDER_KEY;
  const senderPhone = process.env.KAKAO_SENDER_PHONE;

  const { token, ts } = await getToken();

  const params = new URLSearchParams({
    apikey: apiKey, userid: userId, token, timestamp: ts,
    senderkey: senderKey, sender: senderPhone,
    receiver_1: to,
    subject_1:  '친구톡',
    message_1:  content,
    atype:      imageUrl ? 'I' : 'T', // I:이미지형 T:텍스트형
    ...(imageUrl ? { image: imageUrl } : {}),
  });

  // 버튼 직렬화
  if (buttons.length > 0) {
    params.set('button_1', JSON.stringify({
      button: buttons.map(b => ({
        name:        b.name,
        type:        b.type || 'WL',
        url_mobile:  b.linkMobile || '',
        url_pc:      b.linkPc || '',
      })),
    }));
  }

  logger.info('카카오 친구톡 발송 시도', { to });

  const res = await axios.post(`${KAKAO_BASE}/akv10/friendtalk/send/`, params, {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    ...kakaoHttp,
  });

  if (res.data.code !== 0) {
    throw new Error(`친구톡 발송 실패: ${res.data.message}`);
  }

  announceSent('KAKAO', to);
  logger.info('카카오 친구톡 발송 성공', { to, mid: res.data.mid });
  return { provider: 'kakao_friendtalk', mid: res.data.mid };
}

// ── 알림톡 템플릿 목록 조회 ──────────────────────────
async function getTemplateList() {
  requireEnv('카카오 알림톡', ['KAKAO_API_KEY', 'KAKAO_USER_ID', 'KAKAO_SENDER_KEY']);
  const apiKey  = process.env.KAKAO_API_KEY;
  const userId  = process.env.KAKAO_USER_ID;
  const senderKey = process.env.KAKAO_SENDER_KEY;
  const { token, ts } = await getToken();

  const res = await axios.post(`${KAKAO_BASE}/akv10/template/list/`, new URLSearchParams({
    apikey: apiKey, userid: userId, token, timestamp: ts, senderkey: senderKey,
  }), { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, ...kakaoHttp });

  return res.data;
}

// ── 발송 결과 조회 ────────────────────────────────────
async function getAlimtalkStatus(mid) {
  const apiKey = process.env.KAKAO_API_KEY;
  const userId = process.env.KAKAO_USER_ID;
  const { token, ts } = await getToken();

  const res = await axios.post(`${KAKAO_BASE}/akv10/alimtalk/sent/`, new URLSearchParams({
    apikey: apiKey, userid: userId, token, timestamp: ts,
    mid, page: 1, limit: 30,
  }), { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, ...kakaoHttp });

  return res.data;
}

// 발송사별 성공·실패·지연을 집계한다
module.exports = {
  sendAlimtalk:     (p) => measured('KAKAO', 'kakao_alimtalk', () => sendAlimtalk(p)),
  sendAlimtalkBulk: (p) => measured('KAKAO', 'kakao_alimtalk', () => sendAlimtalkBulk(p)),
  sendFriendtalk:   (p) => measured('KAKAO', 'kakao_friendtalk', () => sendFriendtalk(p)),
  getTemplateList, getAlimtalkStatus,
};
