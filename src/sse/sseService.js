// src/sse/sseService.js  (v19)
// Server-Sent Events — 발송 진행 상황 실시간 스트림
// 클라이언트는 EventSource로 연결, 발송·딜리버리 이벤트를 즉시 수신
'use strict';

const logger = require('../utils/logger');

// 활성 SSE 연결 관리: Map<clientId, { res, tenantId, filter }>
const clients = new Map();
let _clientIdSeq = 0;

// ── 연결 관리 ──────────────────────────────────────────────────────
/**
 * SSE 연결 등록
 * @param {object} res         Express response 객체
 * @param {string} tenantId
 * @param {object} filter      { channel?, recipient?, event? }
 * @returns {string}           clientId
 */
function connect(res, tenantId = 'default', filter = {}) {
  const clientId = `sse_${++_clientIdSeq}_${Date.now()}`;

  res.writeHead(200, {
    'Content-Type' : 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection'   : 'keep-alive',
    'X-Accel-Buffering': 'no',  // nginx 버퍼링 비활성
  });

  // 초기 연결 이벤트
  _write(res, 'connected', { clientId, tenantId, filter, timestamp: new Date().toISOString() });

  // keepalive ping (30초 간격)
  const pingTimer = setInterval(() => {
    if (!res.writableEnded) {
      res.write(': ping\n\n');
    } else {
      clearInterval(pingTimer);
      clients.delete(clientId);
    }
  }, 30_000);

  clients.set(clientId, { res, tenantId, filter, pingTimer, connectedAt: new Date().toISOString() });
  logger.debug('[SSE] 클라이언트 연결', { clientId, tenantId, total: clients.size });

  return clientId;
}

function disconnect(clientId) {
  const client = clients.get(clientId);
  if (client) {
    clearInterval(client.pingTimer);
    if (!client.res.writableEnded) client.res.end();
    clients.delete(clientId);
    logger.debug('[SSE] 클라이언트 연결 해제', { clientId, remaining: clients.size });
  }
}

// ── 이벤트 브로드캐스트 ───────────────────────────────────────────
/**
 * 이벤트를 필터 조건에 맞는 클라이언트에게 전송
 * @param {string} eventType   'send.success'|'send.failed'|'delivery'|'quota.alert'|...
 * @param {object} data
 * @param {string} [tenantId]  null이면 전체 브로드캐스트
 */
function broadcast(eventType, data, tenantId = null) {
  let sent = 0;
  for (const [clientId, client] of clients) {
    if (client.res.writableEnded) { clients.delete(clientId); continue; }

    // 테넌트 필터
    if (tenantId && client.tenantId !== tenantId) continue;

    // 이벤트 타입 필터
    const f = client.filter;
    if (f.event && f.event !== eventType) continue;
    if (f.channel && data.channel && f.channel !== data.channel) continue;
    if (f.recipient && data.recipient && !data.recipient.includes(f.recipient)) continue;

    _write(client.res, eventType, { ...data, _ts: new Date().toISOString() });
    sent++;
  }
  return sent;
}

// ── 발송 상태 이벤트 편의 함수 ────────────────────────────────────
function emitSendStart(payload) {
  broadcast('send.start', payload, payload.tenantId);
}

function emitSendSuccess(payload) {
  broadcast('send.success', payload, payload.tenantId);
}

function emitSendFailed(payload) {
  broadcast('send.failed', payload, payload.tenantId);
}

function emitDelivery(payload) {
  broadcast('delivery.update', payload, payload.tenantId);
}

function emitQuotaAlert(payload) {
  broadcast('quota.alert', payload, payload.tenantId);
}

function emitCampaignProgress(campaignId, progress, tenantId) {
  broadcast('campaign.progress', { campaignId, ...progress }, tenantId);
}

// ── 통계 ──────────────────────────────────────────────────────────
function getStats() {
  const byTenant = {};
  for (const [, client] of clients) {
    byTenant[client.tenantId] = (byTenant[client.tenantId] || 0) + 1;
  }
  return { totalConnections: clients.size, byTenant };
}

// ── 이벤트 버스 연동 ──────────────────────────────────────────────
function connectToEventBus() {
  try {
    const eventBus = require('../eventbus/eventBus');
    eventBus.register('send.success', 'sse-broadcast-success', (p) => emitSendSuccess(p));
    eventBus.register('send.failed',  'sse-broadcast-failed',  (p) => emitSendFailed(p));
    eventBus.register('email.open',   'sse-broadcast-open',    (p) => broadcast('email.open',  p, p.tenantId));
    eventBus.register('email.click',  'sse-broadcast-click',   (p) => broadcast('email.click', p, p.tenantId));
    eventBus.register('quota.alert',  'sse-broadcast-quota',   (p) => emitQuotaAlert(p));
    eventBus.register('campaign.done','sse-broadcast-campaign', (p) => broadcast('campaign.done', p, p.tenantId));
    logger.info('[SSE] 이벤트 버스 연결 완료');
  } catch (err) {
    logger.warn('[SSE] 이벤트 버스 연결 실패', { error: err.message });
  }
}

// ── 유틸 ─────────────────────────────────────────────────────────
function _write(res, event, data) {
  try {
    const json = JSON.stringify(data);
    res.write(`event: ${event}\ndata: ${json}\n\n`);
  } catch {}
}

module.exports = {
  connect, disconnect, broadcast,
  emitSendStart, emitSendSuccess, emitSendFailed,
  emitDelivery, emitQuotaAlert, emitCampaignProgress,
  getStats, connectToEventBus,
};
