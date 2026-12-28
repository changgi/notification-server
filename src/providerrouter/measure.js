// src/providerrouter/measure.js
// 발송사 호출 한 번의 성공·실패와 걸린 시간을 잰다.
// 잰 값은 발송사별 수치(/api/providers/metrics, /health)와 SLA 평균 전송 시간에 쓰인다.
// (이전에는 집계 함수를 부르는 곳이 없어 두 화면 모두 항상 비어 있었다)
'use strict';
const { AsyncLocalStorage } = require('async_hooks');
const logger = require('../utils/logger');
const { currentTenantId } = require('../tenant/tenantContext');

const timing = new AsyncLocalStorage();

// 발송사에 닿기 전에 서버가 스스로 거절한 것 — 발송사의 실패가 아니다
const NOT_PROVIDER_FAULT = new Set(['NOT_CONFIGURED', 'BLOCKED_RECIPIENT']);

function record(channel, provider, success, latencyMs) {
  try {
    require('./providerRouter').recordMetric(currentTenantId(), channel, provider, { success, latencyMs });
  } catch (err) {
    // 집계 실패가 발송 결과를 바꾸어서는 안 된다
    logger.warn('[ProviderMetric] 기록 실패', { channel, provider, error: err.message });
  }
}

/**
 * fn(발송사 호출)을 실행하고 결과를 집계한다. fn 의 반환값·예외는 그대로 전달한다.
 * @param {'EMAIL'|'SMS'|'KAKAO'} channel
 * @param {string} provider  smtp | sendgrid | ses | sens | kakao_alimtalk …
 */
async function measured(channel, provider, fn) {
  const startedAt = Date.now();
  try {
    const result = await timing.run({ startedAt }, fn);
    record(channel, provider, true, Date.now() - startedAt);
    return result;
  } catch (err) {
    if (!NOT_PROVIDER_FAULT.has(err && err.code)) record(channel, provider, false, Date.now() - startedAt);
    throw err;
  }
}

/** 지금 진행 중인 발송사 호출이 시작된 뒤 흐른 시간(ms). 호출 밖이면 0. */
function elapsedMs() {
  const t = timing.getStore();
  return t ? Date.now() - t.startedAt : 0;
}

module.exports = { measured, elapsedMs };
