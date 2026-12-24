// src/providerrouter/providerRouter.js  (v17)
// 멀티 프로바이더 라우팅 — 조건(비용·지연·할당량·우선순위)에 따라 최적 공급자 자동 선택
'use strict';

const Database = require('better-sqlite3');
const path     = require('path');
const logger   = require('../utils/logger');

const DB_PATH = path.join(__dirname, '../../data/notifications.db');
const getDb   = () => new Database(DB_PATH);

// 프로바이더 상태 메모리 캐시 (재시작 시 초기화)
const providerStatus = new Map(); // key: 'channel:provider', value: { healthy, lastCheck, failCount, avgLatencyMs }

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initRouterTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS provider_configs (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id   TEXT    NOT NULL DEFAULT 'default',
      channel     TEXT    NOT NULL,             -- EMAIL|SMS|KAKAO
      provider    TEXT    NOT NULL,             -- smtp|sendgrid|ses|sens|aligo
      priority    INTEGER DEFAULT 1,            -- 낮을수록 우선
      weight      INTEGER DEFAULT 100,          -- 가중치 (100 기준)
      cost_per_k  REAL    DEFAULT 0,            -- 1000건당 비용(원)
      max_per_min INTEGER DEFAULT 0,            -- 분당 최대 (0=무제한)
      is_active   INTEGER DEFAULT 1,
      conditions  TEXT,                         -- JSON [{key,op,value}] 적용 조건
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(tenant_id, channel, provider)
    );

    CREATE TABLE IF NOT EXISTS provider_metrics (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id   TEXT    NOT NULL DEFAULT 'default',
      channel     TEXT    NOT NULL,
      provider    TEXT    NOT NULL,
      period_key  TEXT    NOT NULL,             -- YYYY-MM-DDTHH
      sent        INTEGER DEFAULT 0,
      failed      INTEGER DEFAULT 0,
      total_ms    INTEGER DEFAULT 0,            -- 누적 응답 시간
      cost        REAL    DEFAULT 0,
      UNIQUE(tenant_id, channel, provider, period_key)
    );

    CREATE INDEX IF NOT EXISTS idx_pc_tenant  ON provider_configs(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_pm_lookup  ON provider_metrics(tenant_id, channel, provider);
  `);
  db.close();
  logger.info('[ProviderRouter] 테이블 초기화 완료');
}

// ── 프로바이더 설정 CRUD ──────────────────────────────────────────
function listConfigs(tenantId = 'default') {
  const db   = getDb();
  const rows = db.prepare('SELECT * FROM provider_configs WHERE tenant_id=? ORDER BY channel, priority').all(tenantId);
  db.close();
  return rows.map(r => ({ ...r, conditions: tryParse(r.conditions, []) }));
}

function setConfig({ tenantId = 'default', channel, provider, priority = 1, weight = 100, costPerK = 0, maxPerMin = 0, conditions = [] }) {
  if (!channel)  throw new Error('channel 필수');
  if (!provider) throw new Error('provider 필수');
  const db = getDb();
  db.prepare(`
    INSERT INTO provider_configs(tenant_id,channel,provider,priority,weight,cost_per_k,max_per_min,conditions)
    VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(tenant_id,channel,provider) DO UPDATE SET
      priority   = excluded.priority,
      weight     = excluded.weight,
      cost_per_k = excluded.cost_per_k,
      max_per_min= excluded.max_per_min,
      conditions = excluded.conditions
  `).run(tenantId, channel.toUpperCase(), provider,
         priority, weight, costPerK, maxPerMin,
         conditions.length ? JSON.stringify(conditions) : null);
  const cfg = db.prepare('SELECT * FROM provider_configs WHERE tenant_id=? AND channel=? AND provider=?')
    .get(tenantId, channel.toUpperCase(), provider);
  db.close();
  return { ...cfg, conditions: tryParse(cfg.conditions, []) };
}

function deleteConfig(tenantId, channel, provider) {
  const db = getDb();
  db.prepare('DELETE FROM provider_configs WHERE tenant_id=? AND channel=? AND provider=?')
    .run(tenantId, channel.toUpperCase(), provider);
  db.close();
}

// ── 라우팅 핵심 ───────────────────────────────────────────────────
/**
 * 주어진 채널·컨텍스트에서 최적 프로바이더 선택
 * @param {string} channel    EMAIL|SMS|KAKAO
 * @param {object} context    { recipient?, messageSize?, priority?, variables? }
 * @param {string} tenantId
 * @param {string} strategy   'priority'|'weighted'|'cheapest'|'fastest'
 * @returns {{ provider: string, config: object }|null}
 */
function route(channel, context = {}, tenantId = 'default', strategy = 'priority') {
  const db      = getDb();
  const configs = db.prepare(`
    SELECT * FROM provider_configs
    WHERE tenant_id=? AND channel=? AND is_active=1
    ORDER BY priority ASC, weight DESC
  `).all(tenantId, channel.toUpperCase());
  db.close();

  if (!configs.length) return null;

  // 조건 필터
  const eligible = configs.filter(c => {
    const conds = tryParse(c.conditions, []);
    return conds.every(cond => evalCondition(context, cond));
  });

  if (!eligible.length) return null;

  // 상태 필터 (건강하지 않은 프로바이더 제외)
  const healthy = eligible.filter(c => {
    const st = providerStatus.get(`${channel}:${c.provider}`);
    return !st || st.healthy !== false;
  });
  const candidates = healthy.length ? healthy : eligible; // 모두 unhealthy면 fallback

  let selected;
  switch (strategy) {
    case 'weighted':
      selected = _weightedRandom(candidates);
      break;
    case 'cheapest':
      selected = candidates.reduce((a, b) => (a.cost_per_k <= b.cost_per_k ? a : b));
      break;
    case 'fastest':
      selected = candidates.reduce((a, b) => {
        const la = providerStatus.get(`${channel}:${a.provider}`)?.avgLatencyMs ?? 9999;
        const lb = providerStatus.get(`${channel}:${b.provider}`)?.avgLatencyMs ?? 9999;
        return la <= lb ? a : b;
      });
      break;
    default: // priority
      selected = candidates[0];
  }

  logger.debug('[ProviderRouter] 라우팅 결과', { channel, provider: selected.provider, strategy });
  return { provider: selected.provider, config: { ...selected, conditions: tryParse(selected.conditions, []) } };
}

// ── 메트릭 기록 ───────────────────────────────────────────────────
function recordMetric(tenantId = 'default', channel, provider, { success = true, latencyMs = 0 } = {}) {
  const db   = getDb();
  const hour = new Date().toISOString().slice(0, 13);
  db.prepare(`
    INSERT INTO provider_metrics(tenant_id,channel,provider,period_key,sent,failed,total_ms)
    VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(tenant_id,channel,provider,period_key) DO UPDATE SET
      sent     = sent     + ?,
      failed   = failed   + ?,
      total_ms = total_ms + ?
  `).run(tenantId, channel.toUpperCase(), provider, hour,
         success ? 1 : 0, success ? 0 : 1, latencyMs,
         success ? 1 : 0, success ? 0 : 1, latencyMs);
  db.close();

  // 메모리 상태 업데이트
  const key = `${channel}:${provider}`;
  const cur = providerStatus.get(key) || { healthy: true, failCount: 0, avgLatencyMs: 0, total: 0 };
  cur.total++;
  cur.avgLatencyMs = Math.round((cur.avgLatencyMs * (cur.total - 1) + latencyMs) / cur.total);
  if (!success) {
    cur.failCount++;
    if (cur.failCount >= 3) { cur.healthy = false; cur.lastFail = new Date().toISOString(); }
  } else {
    cur.failCount = 0;
    cur.healthy   = true;
  }
  cur.lastCheck = new Date().toISOString();
  providerStatus.set(key, cur);
}

// 메트릭 조회
function getMetrics(tenantId = 'default', { channel, provider, last = 24 } = {}) {
  const db  = getDb();
  const conds  = ['tenant_id=?'];
  const params = [tenantId];
  if (channel)  { conds.push('channel=?');  params.push(channel.toUpperCase()); }
  if (provider) { conds.push('provider=?'); params.push(provider); }
  const rows = db.prepare(`
    SELECT channel, provider, period_key,
      sent, failed, total_ms,
      CASE WHEN (sent+failed)>0 THEN ROUND(total_ms*1.0/(sent+failed),1) ELSE 0 END AS avg_latency_ms,
      CASE WHEN (sent+failed)>0 THEN ROUND(failed*100.0/(sent+failed),2)  ELSE 0 END AS fail_rate
    FROM provider_metrics
    WHERE ${conds.join(' AND ')}
    ORDER BY period_key DESC LIMIT ?
  `).all(...params, last);
  db.close();
  return rows;
}

function getProviderHealth() {
  const result = [];
  for (const [key, val] of providerStatus) {
    const [channel, ...provParts] = key.split(':');
    result.push({ channel, provider: provParts.join(':'), ...val });
  }
  return result;
}

function resetProviderHealth(channel, provider) {
  const key = `${channel}:${provider}`;
  const cur = providerStatus.get(key);
  if (cur) { cur.healthy = true; cur.failCount = 0; providerStatus.set(key, cur); }
  return { reset: true, key };
}

// ── 유틸 ─────────────────────────────────────────────────────────
function _weightedRandom(configs) {
  const total = configs.reduce((s, c) => s + (c.weight || 1), 0);
  let r = Math.random() * total;
  for (const c of configs) {
    r -= (c.weight || 1);
    if (r <= 0) return c;
  }
  return configs[configs.length - 1];
}

function evalCondition(ctx, { key, op, value }) {
  const v = ctx[key];
  switch (op) {
    case 'eq':       return String(v)  === String(value);
    case 'neq':      return String(v)  !== String(value);
    case 'gt':       return Number(v)  >   Number(value);
    case 'lt':       return Number(v)  <   Number(value);
    case 'contains': return String(v).includes(String(value));
    case 'exists':   return v !== undefined && v !== null;
    default:         return true;
  }
}

function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initRouterTables,
  listConfigs, setConfig, deleteConfig,
  route, recordMetric, getMetrics, getProviderHealth, resetProviderHealth,
};
