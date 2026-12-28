// src/eventbus/setupHandlers.js  (v13)
// 이벤트 버스 핸들러 부트스트랩
// index.js 에서 한 번만 호출 — 모든 서비스 구독 등록
'use strict';

const eventBus   = require('./eventBus');
const logger     = require('../utils/logger');

// 지연 require (순환 의존 방지)
const lazy = name => { let m; return () => m || (m = require(name)); };
const outboundSvc  = lazy('../outbound/outboundWebhookService');
const retrySvc     = lazy('../retry/retryRuleService');
const quotaSvc     = lazy('../quota/quotaService');
const subSvc       = lazy('../subscription/subscriptionService');
const analyticsSvc = lazy('../analytics/analyticsService');

function setupEventHandlers() {

  // ── 발송 성공 ─────────────────────────────────────────────────
  eventBus.register('send.success', 'quota-record', async ({ tenantId, channel, count = 1 }) => {
    quotaSvc().recordUsage(tenantId, channel, count);
  });

  eventBus.register('send.success', 'outbound-webhook', async (payload) => {
    await outboundSvc().fireEvent('send.success', payload, payload.tenantId);
  });

  eventBus.register('send.success', 'analytics-record', async (payload) => {
    analyticsSvc().recordSendEvent('success', payload);
  });

  // ── 발송 실패 ─────────────────────────────────────────────────
  eventBus.register('send.failed', 'retry-rule', async (payload) => {
    retrySvc().handleSendFailure(payload);
  });

  eventBus.register('send.failed', 'outbound-webhook', async (payload) => {
    await outboundSvc().fireEvent('send.failed', payload, payload.tenantId);
  });

  eventBus.register('send.failed', 'analytics-record', async (payload) => {
    analyticsSvc().recordSendEvent('failed', payload);
  });

  // ── 이메일 오픈 ───────────────────────────────────────────────
  eventBus.register('email.open', 'outbound-webhook', async (payload) => {
    await outboundSvc().fireEvent('open', payload, payload.tenantId);
  });

  eventBus.register('email.open', 'analytics-record', async (payload) => {
    analyticsSvc().recordEngagementEvent('open', payload);
  });

  // 발송 결과를 SLA 집계에 반영한다. 목표 성공률에 못 미치면 SLA 인시던트가 열린다.
  // (이전에는 집계 함수를 부르는 곳이 없어 SLA 현황이 항상 비어 있었다)
  for (const [event, success] of [['send.success', true], ['send.failed', false]]) {
    eventBus.register(event, 'sla-snapshot', async (payload) => {
      if (!payload.channel) return;
      const sla = require('../sla/slaService');
      for (let i = 0; i < (payload.count || 1); i++) sla.recordSnapshot(payload.tenantId || 'default', payload.channel, { success, latencyMs: payload.latencyMs || 0 });
    });
  }

  // 열람·클릭을 A/B 테스트의 변형별 수치로
  eventBus.register('email.open', 'ab-test', async (payload) => {
    require('../ab/abTestService').recordEngagement(payload.logId, 'open');
  });
  eventBus.register('email.click', 'ab-test', async (payload) => {
    require('../ab/abTestService').recordEngagement(payload.logId, 'click');
  });

  // ── 이메일 클릭 ───────────────────────────────────────────────
  eventBus.register('email.click', 'outbound-webhook', async (payload) => {
    await outboundSvc().fireEvent('click', payload, payload.tenantId);
  });

  eventBus.register('email.click', 'analytics-record', async (payload) => {
    analyticsSvc().recordEngagementEvent('click', payload);
  });

  // ── 구독 이벤트 ───────────────────────────────────────────────
  eventBus.register('subscription.bounce', 'mark-bounce', async ({ address, channel, tenantId, reason }) => {
    subSvc().markBounce(address, channel, reason, tenantId);
  });

  eventBus.register('subscription.complaint', 'mark-complaint', async ({ address, channel, tenantId, reason }) => {
    subSvc().markComplaint(address, channel, reason, tenantId);
  });

  // ── 캠페인 완료 ───────────────────────────────────────────────
  eventBus.register('campaign.done', 'outbound-webhook', async (payload) => {
    await outboundSvc().fireEvent('campaign.done', payload, payload.tenantId);
  });

  // ── A/B 테스트 승자 결정 ───────────────────────────────────────
  eventBus.register('ab.winner', 'outbound-webhook', async (payload) => {
    await outboundSvc().fireEvent('ab.winner', payload, payload.tenantId);
  });

  // ── 할당량 경보 ───────────────────────────────────────────────
  eventBus.register('quota.alert', 'outbound-webhook', async (payload) => {
    await outboundSvc().fireEvent('quota.alert', payload, payload.tenantId);
  });

  const count = eventBus.listHandlers().length;
  logger.info(`[EventBus] ${count}개 핸들러 등록 완료`);
}

module.exports = { setupEventHandlers };
