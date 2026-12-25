// sdk/NotificationClientV3.js  (v15)
// Notification API Server SDK v3
// v14까지 모든 기능 + v15 신규 (감사로그·헬스체크·rate-limit) 포함
'use strict';

class NotificationClientV3 {
  /**
   * @param {object} opts
   * @param {string} opts.baseUrl   서버 URL (e.g. http://localhost:3000)
   * @param {string} opts.apiKey    Bearer API Key
   * @param {string} [opts.tenantId]
   * @param {number} [opts.timeout] ms (기본 30000)
   * @param {boolean}[opts.debug]
   */
  constructor({ baseUrl, apiKey, tenantId = 'default', timeout = 30_000, debug = false } = {}) {
    if (!baseUrl) throw new Error('baseUrl 필수');
    if (!apiKey)  throw new Error('apiKey 필수');
    this.baseUrl  = baseUrl.replace(/\/$/, '');
    this.apiKey   = apiKey;
    this.tenantId = tenantId;
    this.timeout  = timeout;
    this.debug    = debug;

    // 네임스페이스 바인딩
    this.sms              = this._ns('/api/sms');
    this.email            = this._ns('/api/email');
    this.kakao            = this._ns('/api/kakao');
    this.templates        = this._ns('/api/templates');
    this.logs             = this._ns('/api/logs');
    this.schedule         = this._ns('/api/schedule');
    this.blocklist        = this._ns('/api/blocklist');
    this.apiKeys          = this._ns('/api/keys');
    this.reports          = this._ns('/api/reports');
    this.broadcast        = this._ns('/api/broadcast');
    this.contacts         = this._ns('/api/contacts');
    this.abTest           = this._ns('/api/ab');
    this.outboundWebhooks = this._ns('/api/outbound-webhooks');
    this.retryRules       = this._ns('/api/retry-rules');
    this.subscriptions    = this._ns('/api/subscriptions');
    this.quota            = this._ns('/api/quota');
    this.analytics        = this._ns('/api/analytics');
    this.failover         = this._ns('/api/failover');
    this.personalization  = this._ns('/api/personalization');
    this.flows            = this._ns('/api/flows');
    this.audit            = this._ns('/api/audit');
    this.metrics          = this._ns('/api/metrics');
    this.queue            = this._ns('/api/queue');
    this.export           = this._ns('/api/export');
  }

  // ── 저수준 HTTP ────────────────────────────────────────────────
  async _req(method, path, body, params) {
    const url = new URL(this.baseUrl + path);
    if (params) Object.entries(params).forEach(([k, v]) => v != null && url.searchParams.set(k, v));

    const headers = {
      Authorization : `Bearer ${this.apiKey}`,
      'Content-Type': 'application/json',
    };
    // 테넌트는 보통 API Key 가 결정한다. 운영자 키로 특정 테넌트를 고를 때만 헤더를 보낸다.
    if (this.tenantId && this.tenantId !== 'default') headers['X-Tenant-Id'] = this.tenantId;

    const ctrl    = new AbortController();
    const timer   = setTimeout(() => ctrl.abort(), this.timeout);
    if (this.debug) console.log(`[SDK v3] ${method} ${url}`);

    try {
      const res  = await fetch(url.toString(), {
        method,
        headers,
        body  : body ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
      const data = await res.json().catch(() => ({ success: false, message: 'JSON 파싱 실패' }));
      if (this.debug) console.log(`[SDK v3] ← ${res.status}`, data);
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  _get(path, params)       { return this._req('GET',    path, null, params); }
  _post(path, body)        { return this._req('POST',   path, body); }
  _patch(path, body)       { return this._req('PATCH',  path, body); }
  _put(path, body)         { return this._req('PUT',    path, body); }
  _delete(path)            { return this._req('DELETE', path); }

  /** 네임스페이스 헬퍼 — 경로 prefix를 bind */
  _ns(prefix) {
    return {
      list  : (params)    => this._get(prefix, params),
      get   : (id)        => this._get(`${prefix}/${id}`),
      create: (body)      => this._post(prefix, body),
      update: (id, body)  => this._patch(`${prefix}/${id}`, body),
      upsert: (id, body)  => this._put(`${prefix}/${id}`, body),
      delete: (id)        => this._delete(`${prefix}/${id}`),
      action: (id, act, body) => this._post(`${prefix}/${id}/${act}`, body),
      custom: (path, method = 'GET', body) => this._req(method, path, body),
    };
  }

  // ── 헬스체크 ───────────────────────────────────────────────────
  health()        { return this._get('/healthz'); }
  healthReady()   { return this._get('/healthz/ready'); }
  healthFull()    { return this._get('/healthz/full'); }

  // ── SMS ────────────────────────────────────────────────────────
  sendSms(params)      { return this._post('/api/sms/send',      params); }
  sendSmsBulk(params)  { return this._post('/api/sms/send-bulk', params); }

  // ── Email ──────────────────────────────────────────────────────
  sendEmail(params)    { return this._post('/api/email/send',    params); }

  // ── Kakao ──────────────────────────────────────────────────────
  sendKakao(params)    { return this._post('/api/kakao/alimtalk', params); }   // { to, templateCode, variables }

  // ── 구독 관리 ─────────────────────────────────────────────────
  subscribe(params)     { return this._post('/api/subscriptions/subscribe',   params); }
  unsubscribe(params)   { return this._post('/api/subscriptions/unsubscribe', params); }
  subStats()            { return this._get('/api/subscriptions/stats'); }
  subImportCsv(csv, opts = {}) {
    return this._post('/api/subscriptions/import/csv', { csv, ...opts });
  }

  // ── 할당량 ────────────────────────────────────────────────────
  quotaCheck(channel, count = 1) {
    return this._get('/api/quota/check', { channel, count });
  }
  quotaUsage(channel)   { return this._get(`/api/quota/usage/${channel || 'ALL'}`); }
  quotaSetPlan(body)    { return this._put('/api/quota/plans', body); }

  // ── 분석 ──────────────────────────────────────────────────────
  analyticsSummary(params) { return this._get('/api/analytics/summary', params); }
  analyticsChannels(params){ return this._get('/api/analytics/channels', params); }
  analyticsDaily(params)   { return this._get('/api/analytics/daily',   params); }
  analyticsHeatmap(params) { return this._get('/api/analytics/heatmap', params); }
  analyticsBackfill()      { return this._post('/api/analytics/backfill'); }

  // ── 장애조치 ──────────────────────────────────────────────────
  createFailoverChain(body)         { return this._post('/api/failover', body); }
  executeFailoverChain(id, message) { return this._post(`/api/failover/${id}/execute`, message); }
  failoverStats()                   { return this._get('/api/failover/stats'); }

  // ── 개인화 ────────────────────────────────────────────────────
  renderTemplate(template, variables = {}) {
    return this._post('/api/personalization/render', { template, variables });
  }
  renderBatch(template, recipients) {
    return this._post('/api/personalization/render-batch', { template, recipients });
  }
  previewPersonalization(template, identifier, extraVars = {}) {
    return this._post('/api/personalization/preview', { template, identifier, extraVars });
  }
  upsertProfile(identifier, body) {
    return this._put(`/api/personalization/${encodeURIComponent(identifier)}`, body);
  }
  extractVariables(template) {
    return this._post('/api/personalization/extract-variables', { template });
  }

  // ── 플로우 ────────────────────────────────────────────────────
  createFlow(body)               { return this._post('/api/flows', body); }
  startFlow(id, recipient, ctx)  { return this._post(`/api/flows/${id}/start`, { recipient, context: ctx }); }
  stopFlowRun(runId)             { return this._post(`/api/flows/runs/${runId}/stop`); }
  flowRuns(id, params)           { return this._get(`/api/flows/${id}/runs`, params); }
  flowStats()                    { return this._get('/api/flows/stats'); }

  // ── 감사 로그 (v15) ───────────────────────────────────────────
  auditLogs(params)      { return this._get('/api/audit', params); }
  auditStats(params)     { return this._get('/api/audit/stats', params); }
  auditRateLimit()       { return this._get('/api/audit/ratelimit'); }
  auditPurge()           { return this._delete('/api/audit/purge'); }
  auditSettings()        { return this._get('/api/audit/settings'); }
  updateAuditSettings(b) { return this._patch('/api/audit/settings', b); }

  // ── 브로드캐스트 ──────────────────────────────────────────────
  createCampaign(body)       { return this._post('/api/broadcast', body); }
  addCampaignRecipients(id, recipients) { return this._post(`/api/broadcast/${id}/recipients`, { recipients }); }
  startCampaign(id)          { return this._post(`/api/broadcast/${id}/send`); }
  campaignStatus(id)         { return this._get(`/api/broadcast/${id}`); }

  // ── A/B 테스트 ────────────────────────────────────────────────
  createAbTest(body)         { return this._post('/api/ab', body); }
  abTestResults(id)          { return this._get(`/api/ab/${id}/winner`); }

  // ── 고수준 파이프라인 ─────────────────────────────────────────

  /**
   * 개인화 발송 파이프라인
   * 1) 프로필에서 변수 조회
   * 2) 템플릿 렌더링
   * 3) 구독 상태 확인
   * 4) 할당량 확인
   * 5) 발송
   */
  async sendPersonalized({ recipient, template, channel = 'EMAIL', subject, ...rest }) {
    // 구독 체크
    const subCheck = await this._get(`/api/subscriptions/${encodeURIComponent(recipient)}`);
    if (subCheck?.data?.status && subCheck.data.status !== 'active') {
      return { success: false, skipped: true, reason: '수신거부 상태', recipient };
    }
    // 할당량 체크
    const qCheck = await this.quotaCheck(channel.toUpperCase(), 1);
    if (qCheck && !qCheck.allowed) {
      return { success: false, skipped: true, reason: qCheck.reason, recipient };
    }
    // 렌더링
    const rendered = await this.previewPersonalization(template, recipient);
    const body     = rendered?.data?.rendered || template;
    // 발송
    if (channel.toUpperCase() === 'EMAIL') {
      return this.sendEmail({ to: recipient, subject: subject || '알림', html: body, ...rest });
    }
    return this.sendSms({ to: recipient, content: body, ...rest });
  }

  /**
   * 장애조치 + 개인화 통합 발송
   * @param {number} chainId  장애조치 체인 ID
   * @param {object} message  { recipient, template, subject?, variables? }
   */
  async sendWithFailover(chainId, message) {
    const { recipient, template, subject, variables = {} } = message;
    const rendered = await this.renderTemplate(template, variables);
    const body     = rendered?.data?.rendered || template;
    return this.executeFailoverChain(chainId, { recipient, content: body, subject });
  }

  /**
   * 플로우 + 개인화 일괄 시작
   * @param {number}   flowId
   * @param {Array}    recipients  [{ recipient, context? }, ...]
   */
  async bulkStartFlow(flowId, recipients) {
    const results = [];
    for (const r of recipients) {
      const result = await this.startFlow(flowId, r.recipient, r.context || {});
      results.push({ recipient: r.recipient, ...result });
    }
    return results;
  }

  /** 서버 전체 상태 요약 */
  async serverSummary() {
    const [health, analytic, quota, rateLimit] = await Promise.allSettled([
      this.healthFull(),
      this.analyticsSummary(),
      this._get('/api/quota/usage'),
      this.auditRateLimit(),
    ]);
    return {
      health    : health.value    || null,
      analytics : analytic.value  || null,
      quota     : quota.value     || null,
      rateLimit : rateLimit.value || null,
      fetchedAt : new Date().toISOString(),
    };
  }
}

// ── CommonJS / ESM 양방향 ─────────────────────────────────────────
if (typeof module !== 'undefined') module.exports = { NotificationClientV3 };
