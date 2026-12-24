// sdk/NotificationClient.js
/**
 * Notification Server v5 - Node.js 클라이언트 SDK
 *
 * 설치: npm install axios (peer dependency)
 *
 * 사용법:
 *   const client = new NotificationClient({
 *     baseUrl: 'http://localhost:3000',
 *     apiKey: 'nk_your_api_key_here',
 *   });
 *   await client.sms.send({ to: '01012345678', content: '안녕하세요!' });
 */

const axios = require('axios');

class NotificationClient {
  /**
   * @param {Object} options
   * @param {string} options.baseUrl  - API 서버 URL (기본: http://localhost:3000)
   * @param {string} options.apiKey   - API Key
   * @param {number} [options.timeout] - 타임아웃 ms (기본: 10000)
   * @param {boolean} [options.dryRun] - true면 실제 발송 없이 검증만
   */
  constructor({ baseUrl = 'http://localhost:3000', apiKey, timeout = 10000, dryRun = false } = {}) {
    if (!apiKey) throw new Error('NotificationClient: apiKey는 필수입니다');

    this._http = axios.create({
      baseURL: baseUrl,
      timeout,
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        ...(dryRun ? { 'X-Dry-Run': 'true' } : {}),
      },
    });

    // 응답 인터셉터: API 에러를 일관된 형태로 변환
    this._http.interceptors.response.use(
      res => res.data,
      err => {
        const msg = err.response?.data?.message || err.message;
        const errors = err.response?.data?.errors;
        const e = new Error(`NotificationClient Error: ${msg}`);
        e.statusCode = err.response?.status;
        e.errors     = errors;
        e.response   = err.response?.data;
        return Promise.reject(e);
      }
    );

    this.sms       = new SmsModule(this._http);
    this.email     = new EmailModule(this._http);
    this.templates = new TemplatesModule(this._http);
    this.schedule  = new ScheduleModule(this._http);
    this.blocklist = new BlocklistModule(this._http);
    this.logs      = new LogsModule(this._http);
    this.reports   = new ReportsModule(this._http);
  }

  /** 서버 상태 확인 */
  async health() {
    return this._http.get('/health');
  }
}

// ── SMS ───────────────────────────────────────
class SmsModule {
  constructor(http) { this._http = http; }

  /**
   * SMS 단건 발송
   * @param {{ to: string, content: string, type?: 'SMS'|'LMS'|'MMS', subject?: string }} params
   */
  async send(params) {
    return this._http.post('/api/sms/send', params);
  }

  /**
   * 템플릿 SMS 발송
   * @param {{ to: string, template: string|number, variables?: Object }} params
   */
  async sendTemplate(params) {
    return this._http.post('/api/sms/send-template', params);
  }

  /**
   * 대량 SMS 발송
   * @param {{ messages: Array<{to,content}>, type?: string }} params
   */
  async sendBulk(params) {
    return this._http.post('/api/sms/send-bulk', params);
  }

  /**
   * 발송 결과 조회
   * @param {string} requestId
   */
  async getStatus(requestId) {
    return this._http.get(`/api/sms/status/${requestId}`);
  }
}

// ── Email ─────────────────────────────────────
class EmailModule {
  constructor(http) { this._http = http; }

  /**
   * 이메일 발송
   * @param {{ to, subject, html?, text?, cc?, bcc?, provider?: 'smtp'|'sendgrid'|'ses' }} params
   */
  async send(params) {
    return this._http.post('/api/email/send', params);
  }

  /**
   * 템플릿 이메일 발송
   */
  async sendTemplate(params) {
    return this._http.post('/api/email/send-template', params);
  }

  /**
   * 멀티 Provider 발송
   * @param {{ providers: string[], to, subject, html?, text? }} params
   */
  async sendMulti(params) {
    return this._http.post('/api/email/send-multi', params);
  }
}

// ── Templates ─────────────────────────────────
class TemplatesModule {
  constructor(http) { this._http = http; }

  async list({ type, page, limit } = {}) {
    return this._http.get('/api/templates', { params: { type, page, limit } });
  }

  async get(id) {
    return this._http.get(`/api/templates/${id}`);
  }

  async create(data) {
    return this._http.post('/api/templates', data);
  }

  async update(id, data) {
    return this._http.put(`/api/templates/${id}`, data);
  }

  async delete(id) {
    return this._http.delete(`/api/templates/${id}`);
  }

  /** 변수 치환 미리보기 */
  async preview(id, variables = {}) {
    return this._http.post(`/api/templates/${id}/preview`, { variables });
  }
}

// ── Schedule ──────────────────────────────────
class ScheduleModule {
  constructor(http) { this._http = http; }

  async list({ status, type, page, limit } = {}) {
    return this._http.get('/api/schedule', { params: { status, type, page, limit } });
  }

  /**
   * 예약 등록
   * @param {{ type, recipient, content?, scheduledAt, template?, variables?, retryMax? }} params
   */
  async create(params) {
    return this._http.post('/api/schedule', params);
  }

  async cancel(id) {
    return this._http.delete(`/api/schedule/${id}`);
  }
}

// ── Blocklist ─────────────────────────────────
class BlocklistModule {
  constructor(http) { this._http = http; }

  async list({ channel, page, limit } = {}) {
    return this._http.get('/api/blocklist', { params: { channel, page, limit } });
  }

  async add({ address, channel, reason } = {}) {
    return this._http.post('/api/blocklist', { address, channel, reason });
  }

  async addBulk({ addresses, channel, reason } = {}) {
    return this._http.post('/api/blocklist/bulk', { addresses, channel, reason });
  }

  async remove({ address, channel } = {}) {
    return this._http.delete('/api/blocklist', { data: { address, channel } });
  }

  async check(address, channel) {
    return this._http.get('/api/blocklist/check', { params: { address, channel } });
  }
}

// ── Logs ──────────────────────────────────────
class LogsModule {
  constructor(http) { this._http = http; }

  async list({ type, status, provider, from, to, page, limit } = {}) {
    return this._http.get('/api/logs', { params: { type, status, provider, from, to, page, limit } });
  }

  async get(id) {
    return this._http.get(`/api/logs/${id}`);
  }

  async stats({ from, to } = {}) {
    return this._http.get('/api/logs/stats/summary', { params: { from, to } });
  }
}

// ── Reports ───────────────────────────────────
class ReportsModule {
  constructor(http) { this._http = http; }

  async daily()  { return this._http.get('/api/reports/daily'); }
  async weekly() { return this._http.get('/api/reports/weekly'); }

  async custom(from, to) {
    return this._http.get('/api/reports/custom', { params: { from, to } });
  }

  async send({ type = 'daily', from, to, recipients } = {}) {
    return this._http.post('/api/reports/send', { type, from, to, recipients });
  }
}

module.exports = NotificationClient;

// ── KakaoTalk 모듈 추가 ──────────────────────
class KakaoModule {
  constructor(http) { this._http = http; }

  /**
   * 알림톡 단건 발송
   * @param {{ to, templateCode, variables, fallbackSms?, fallbackContent? }} params
   */
  async sendAlimtalk(params) {
    return this._http.post('/api/kakao/alimtalk', params);
  }

  /**
   * 알림톡 대량 발송
   * @param {{ templateCode, messages: [{to, variables}], fallbackSms? }} params
   */
  async sendAlimtalkBulk(params) {
    return this._http.post('/api/kakao/alimtalk/bulk', params);
  }

  /**
   * 친구톡 발송
   * @param {{ to, content, imageUrl?, buttons? }} params
   */
  async sendFriendtalk(params) {
    return this._http.post('/api/kakao/friendtalk', params);
  }

  /** 카카오 알림톡 템플릿 목록 */
  async getTemplates() {
    return this._http.get('/api/kakao/templates');
  }

  /** 발송 결과 조회 */
  async getStatus(mid) {
    return this._http.get(`/api/kakao/status/${mid}`);
  }
}

// NotificationClient prototype에 kakao 모듈 추가
const _origConstructor = NotificationClient;
// kakao 모듈은 생성자에 직접 주입 (파일 맨 아래에서 패치)
NotificationClient.prototype._addKakao = function() {
  this.kakao = new KakaoModule(this._http);
};

module.exports = NotificationClient;
