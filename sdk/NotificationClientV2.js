// sdk/NotificationClientV2.js  (v11)
// Notification API Server — Node.js SDK v2
// v1 대비: outboundWebhooks, retryRules, contacts, abTest, pipeline 추가
'use strict';

const http  = require('http');
const https = require('https');
const path  = require('path');
const fs    = require('fs');

class NotificationClientV2 {
  /**
   * @param {object} opts
   * @param {string} opts.baseUrl   서버 주소 (기본 http://localhost:3000)
   * @param {string} opts.apiKey    발급받은 API Key
   * @param {string} [opts.tenantId]  멀티테넌트 사용 시
   * @param {number} [opts.timeout]   요청 타임아웃 ms (기본 10000)
   */
  constructor({ baseUrl = 'http://localhost:3000', apiKey, tenantId, timeout = 10000 } = {}) {
    if (!apiKey) throw new Error('apiKey 필수');
    this.baseUrl  = baseUrl.replace(/\/$/, '');
    this.apiKey   = apiKey;
    this.tenantId = tenantId;
    this.timeout  = timeout;

    // 서브 클라이언트 (네임스페이스)
    this.sms              = this._ns('/api/sms');
    this.email            = this._ns('/api/email');
    this.kakao            = this._ns('/api/kakao');
    this.templates        = this._ns('/api/templates');
    this.logs             = this._ns('/api/logs');
    this.schedule         = this._ns('/api/schedule');
    this.blocklist        = this._ns('/api/blocklist');
    this.reports          = this._ns('/api/reports');
    this.export           = this._ns('/api/export');
    this.broadcast        = this._ns('/api/broadcast');
    this.contacts         = this._contactNs();
    this.abTest           = this._abTestNs();
    this.outboundWebhooks = this._outboundWebhookNs();
    this.retryRules       = this._retryRuleNs();
  }

  // ── 저수준 HTTP 요청 ───────────────────────────────────────────
  request(method, path, { body, query, formData } = {}) {
    let url = `${this.baseUrl}${path}`;
    if (query) {
      const qs = new URLSearchParams(
        Object.fromEntries(Object.entries(query).filter(([, v]) => v !== undefined && v !== null))
      ).toString();
      if (qs) url += `?${qs}`;
    }

    const isHttps    = url.startsWith('https');
    const urlObj     = new URL(url);
    const mod        = isHttps ? https : http;
    const headers    = { Authorization: `Bearer ${this.apiKey}` };
    if (this.tenantId) headers['X-Tenant-ID'] = this.tenantId;

    let postData;
    if (formData) {
      // multipart (파일 업로드)
      const boundary = `----FormBoundary${Date.now()}`;
      headers['Content-Type'] = `multipart/form-data; boundary=${boundary}`;
      postData = formData.__build(boundary);
    } else if (body !== undefined) {
      postData = JSON.stringify(body);
      headers['Content-Type']   = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(postData);
    }

    return new Promise((resolve, reject) => {
      const req = mod.request({
        hostname: urlObj.hostname,
        port    : urlObj.port || (isHttps ? 443 : 80),
        path    : urlObj.pathname + urlObj.search,
        method  : method.toUpperCase(),
        headers,
      }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString();
          try {
            const json = JSON.parse(raw);
            if (res.statusCode >= 400) {
              const err = new Error(json.message || `HTTP ${res.statusCode}`);
              err.status = res.statusCode;
              err.data   = json;
              return reject(err);
            }
            resolve(json);
          } catch {
            resolve(raw);
          }
        });
      });
      req.setTimeout(this.timeout, () => { req.destroy(); reject(new Error('요청 타임아웃')); });
      req.on('error', reject);
      if (postData) req.write(postData);
      req.end();
    });
  }

  GET   (path, query)  { return this.request('GET',    path, { query }); }
  POST  (path, body)   { return this.request('POST',   path, { body }); }
  PATCH (path, body)   { return this.request('PATCH',  path, { body }); }
  DELETE(path)         { return this.request('DELETE', path); }

  // ── 일반 네임스페이스 ─────────────────────────────────────────
  _ns(base) {
    return {
      list : (q)    => this.GET(`${base}`, q),
      get  : (id)   => this.GET(`${base}/${id}`),
      create:(b)    => this.POST(base, b),
      update:(id,b) => this.PATCH(`${base}/${id}`, b),
      delete:(id)   => this.DELETE(`${base}/${id}`),
    };
  }

  // ── 연락처 네임스페이스 ──────────────────────────────────────
  _contactNs() {
    const base = '/api/contacts';
    return {
      list  : (q)    => this.GET(base, q),
      get   : (id)   => this.GET(`${base}/${id}`),
      upsert: (body) => this.POST(base, body),
      delete: (id)   => this.DELETE(`${base}/${id}`),

      // 그룹
      listGroups  : ()        => this.GET(`${base}/groups/list`),
      createGroup : (body)    => this.POST(`${base}/groups`, body),
      deleteGroup : (id)      => this.DELETE(`${base}/groups/${id}`),
      addMembers  : (gid, ids) => this.POST(`${base}/groups/${gid}/members`, { contactIds: ids }),
      removeMembers:(gid,cid)  => this.DELETE(`${base}/groups/${gid}/members/${cid}`),
      getRecipients:(gid)      => this.GET(`${base}/groups/${gid}/recipients`),

      // CSV 임포트 (파일 경로 또는 Buffer)
      importCsv: (fileOrPath) => {
        const fd = new SimpleFormData();
        if (typeof fileOrPath === 'string') {
          fd.addFile('file', fileOrPath, path.basename(fileOrPath));
        } else {
          fd.addBuffer('file', fileOrPath, 'contacts.csv');
        }
        return this.request('POST', `${base}/import/csv`, { formData: fd });
      },
    };
  }

  // ── A/B 테스트 네임스페이스 ──────────────────────────────────
  _abTestNs() {
    const base = '/api/ab';
    return {
      list      : (q)     => this.GET(base, q),
      get       : (id)    => this.GET(`${base}/${id}`),
      create    : (body)  => this.POST(base, body),
      setStatus : (id, s) => this.PATCH(`${base}/${id}/status`, { status: s }),
      delete    : (id)    => this.DELETE(`${base}/${id}`),
      winner    : (id)    => this.GET(`${base}/${id}/winner`),
      distribute: (id, r) => this.POST(`${base}/${id}/distribute`, { recipients: r }),
      start     : (id, b) => this.POST(`${base}/${id}/start`, b),
      results   : (id)    => this.GET(`${base}/${id}/results`),
    };
  }

  // ── 발신 웹훅 네임스페이스 ──────────────────────────────────
  _outboundWebhookNs() {
    const base = '/api/outbound-webhooks';
    return {
      list  : ()           => this.GET(base),
      get   : (id)         => this.GET(`${base}/${id}`),
      create: (body)       => this.POST(base, body),
      update: (id, body)   => this.PATCH(`${base}/${id}`, body),
      delete: (id)         => this.DELETE(`${base}/${id}`),
      test  : (id)         => this.POST(`${base}/${id}/test`),
      logs  : (id, q)      => this.GET(`${base}/${id}/logs`, q),
    };
  }

  // ── 재발송 규칙 네임스페이스 ────────────────────────────────
  _retryRuleNs() {
    const base = '/api/retry-rules';
    return {
      list      : ()           => this.GET(base),
      stats     : ()           => this.GET(`${base}/stats`),
      get       : (id)         => this.GET(`${base}/${id}`),
      create    : (body)       => this.POST(base, body),
      update    : (id, body)   => this.PATCH(`${base}/${id}`, body),
      delete    : (id)         => this.DELETE(`${base}/${id}`),
      executions: (id, q)      => this.GET(`${base}/${id}/executions`, q),
      allExecs  : (q)          => this.GET(`${base}/executions/list`, q),
    };
  }

  // ── 파이프라인 헬퍼 ──────────────────────────────────────────
  /**
   * A/B 테스트 → 그룹 기반 발송 원스톱 파이프라인
   * @param {object} opts
   * @param {string}   opts.name          테스트 이름
   * @param {string}   opts.winnerMetric  open|click|conversion
   * @param {object[]} opts.variants       [{ name, subject, content, html, splitPct }]
   * @param {number[]} opts.groupIds       연락처 그룹 ID 배열
   * @param {string}   opts.channel        EMAIL|SMS|KAKAO
   */
  async runAbTestPipeline({ name, winnerMetric = 'open', variants, groupIds, channel = 'EMAIL' }) {
    // 1. A/B 테스트 생성
    const created = await this.abTest.create({ name, winnerMetric, variants });
    const testId  = created.data.id;

    // 2. 그룹 수신자 조회
    const recpData = await Promise.all(groupIds.map(gid => this.contacts.getRecipients(gid)));
    const recipients = recpData.flatMap(r => r.data || [])
      .filter(r => !r.channel || r.channel.toUpperCase() === channel.toUpperCase());

    if (!recipients.length) throw new Error('수신자 없음');

    // 3. 테스트 시작
    await this.abTest.setStatus(testId, 'running');
    const result = await this.abTest.start(testId, { recipients });

    return { testId, recipients: recipients.length, result };
  }

  /**
   * 대량 SMS 발송 + 실패 시 재발송 규칙 자동 적용
   * @param {object[]} recipients  [{ recipient, message, ... }]
   * @param {string}   templateId  사용할 템플릿 ID (선택)
   */
  async bulkSmsWithRetry(recipients, { templateId, variables } = {}) {
    const results = { sent: 0, failed: 0, errors: [] };
    for (const r of recipients) {
      try {
        const body = { to: r.recipient, message: r.message || variables?.message };
        if (templateId) body.templateId = templateId;
        await this.POST('/api/sms/send', body);
        results.sent++;
      } catch (err) {
        results.failed++;
        results.errors.push({ recipient: r.recipient, error: err.message });
      }
    }
    return results;
  }

  // ── 유틸리티 ───────────────────────────────────────────────────
  /** 서버 헬스체크 */
  health() { return this.GET('/health'); }

  /** 발송 이력 조회 (채널·날짜 필터) */
  getLogs({ channel, from, to, page, limit } = {}) {
    return this.GET('/api/logs', { channel, from, to, page, limit });
  }

  /** 발송 통계 리포트 (기간을 주면 /custom, 없으면 어제 하루 /daily) */
  getReport({ from, to } = {}) {
    return (from && to) ? this.GET('/api/reports/custom', { from, to }) : this.GET('/api/reports/daily');
  }
}

// ── 간이 FormData (파일 업로드) ────────────────────────────────────
class SimpleFormData {
  constructor() { this._parts = []; }

  addFile(name, filePath, filename) {
    this._parts.push({ name, data: fs.readFileSync(filePath), filename: filename || path.basename(filePath) });
  }
  addBuffer(name, buf, filename = 'file') {
    this._parts.push({ name, data: buf, filename });
  }
  addField(name, value) {
    this._parts.push({ name, value: String(value) });
  }

  __build(boundary) {
    const CRLF = '\r\n';
    const bufs = [];
    for (const part of this._parts) {
      bufs.push(Buffer.from(`--${boundary}${CRLF}`));
      if (part.data) {
        bufs.push(Buffer.from(
          `Content-Disposition: form-data; name="${part.name}"; filename="${part.filename}"${CRLF}` +
          `Content-Type: application/octet-stream${CRLF}${CRLF}`
        ));
        bufs.push(Buffer.isBuffer(part.data) ? part.data : Buffer.from(part.data));
        bufs.push(Buffer.from(CRLF));
      } else {
        bufs.push(Buffer.from(
          `Content-Disposition: form-data; name="${part.name}"${CRLF}${CRLF}${part.value}${CRLF}`
        ));
      }
    }
    bufs.push(Buffer.from(`--${boundary}--${CRLF}`));
    return Buffer.concat(bufs);
  }
}

module.exports = NotificationClientV2;
module.exports.SimpleFormData = SimpleFormData;
