// src/eventbus/eventBus.js  (v13)
// 내부 이벤트 버스 — Node.js EventEmitter 기반
// 모든 발송 서비스 → eventBus.emit() → outboundWebhook / retryRule / quota 자동 연동
'use strict';

const EventEmitter = require('events');
const logger       = require('../utils/logger');

class NotificationEventBus extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(30);
    this._handlers = [];
  }

  /**
   * 핸들러 등록 (이름 붙여서 관리)
   * @param {string}   event
   * @param {string}   name    핸들러 식별자
   * @param {Function} fn
   */
  on(event, fn) { super.on(event, fn); return this; }

  register(event, name, fn) {
    this._handlers.push({ event, name });
    super.on(event, async (...args) => {
      try { await fn(...args); }
      catch (err) { logger.error(`[EventBus] 핸들러 오류 [${name}]`, { event, error: err.message }); }
    });
    logger.debug(`[EventBus] 핸들러 등록: ${event} → ${name}`);
    return this;
  }

  /**
   * 이벤트 발행 + 로깅
   */
  publish(event, payload) {
    logger.debug(`[EventBus] 이벤트 발행: ${event}`, { keys: Object.keys(payload || {}) });
    this.emit(event, payload);
  }

  listHandlers() { return this._handlers; }
}

const eventBus = new NotificationEventBus();
module.exports = eventBus;
