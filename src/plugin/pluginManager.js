// src/plugin/pluginManager.js  (v24)
// 플러그인 시스템 — 런타임에 로드 가능한 서버 확장 모듈
// 각 플러그인은 hooks(이벤트), routes(API 경로), tables(DB 테이블)를 등록 가능
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const fs       = require('fs');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// 로드된 플러그인 레지스트리
const registry = new Map();  // pluginId → { manifest, instance, status }

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initPluginTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS plugins (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      plugin_id   TEXT    UNIQUE NOT NULL,
      name        TEXT    NOT NULL,
      version     TEXT    DEFAULT '1.0.0',
      description TEXT,
      author      TEXT,
      entry_point TEXT    NOT NULL,   -- 플러그인 JS 파일 경로
      config      TEXT,               -- JSON 설정
      is_active   INTEGER DEFAULT 1,
      installed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      last_loaded  DATETIME
    );

    CREATE TABLE IF NOT EXISTS plugin_logs (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      plugin_id  TEXT    NOT NULL,
      level      TEXT    DEFAULT 'info',   -- info|warn|error
      message    TEXT    NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_pl_plugin ON plugin_logs(plugin_id);
  `);
  db.close();
  logger.info('[Plugin] 테이블 초기화 완료');
}

// ── 플러그인 SDK (플러그인에서 사용할 API) ──────────────────────
class PluginContext {
  constructor(pluginId, app) {
    this.pluginId = pluginId;
    this.app      = app;
  }

  /** 라우터 등록 */
  registerRoute(path, router) {
    if (this.app) {
      this.app.use(`/api/plugins/${this.pluginId}${path}`, router);
      logger.info(`[Plugin:${this.pluginId}] 라우트 등록: /api/plugins/${this.pluginId}${path}`);
    }
  }

  /** 이벤트 버스 구독 */
  onEvent(event, handler) {
    try {
      const eb = require('../eventbus/eventBus');
      eb.register(event, `plugin:${this.pluginId}:${event}`, handler);
    } catch {}
  }

  /** 이벤트 발행 */
  emitEvent(event, payload) {
    try {
      const eb = require('../eventbus/eventBus');
      eb.publish(`plugin:${this.pluginId}:${event}`, payload);
    } catch {}
  }

  /** DB 접근 */
  getDb() { return getDb(); }

  /** 로거 */
  log(level, message) {
    logger[level]?.(`[Plugin:${this.pluginId}] ${message}`);
    const db = getDb();
    db.prepare('INSERT INTO plugin_logs(plugin_id,level,message) VALUES(?,?,?)').run(this.pluginId, level, message);
    db.close();
  }

  /** 다른 서비스 접근 */
  getService(name) {
    const serviceMap = {
      email       : '../services/emailService',
      sms         : '../services/smsService',
      templates   : '../templates/templateEngine',
      analytics   : '../analytics/analyticsService',
      subscriptions: '../subscription/subscriptionService',
      sentiment   : '../sentiment/sentimentService',
      sendtime    : '../sendtime/sendTimeService',
    };
    const mod = serviceMap[name];
    if (!mod) throw new Error(`Unknown service: ${name}`);
    return require(mod);
  }
}

// 플러그인 파일은 프로젝트의 plugins/ 디렉터리 안에 있는 .js 만 허용한다.
// (등록 API 로 서버의 임의 파일을 require 하게 만들 수 없도록)
const PLUGIN_DIR = path.resolve(__dirname, '../../plugins');
function resolvePluginEntry(entryPoint) {
  const full = path.resolve(path.join(__dirname, '../../'), String(entryPoint));
  if (!full.startsWith(PLUGIN_DIR + path.sep) || path.extname(full) !== '.js') {
    throw new Error('플러그인 파일은 plugins/ 디렉터리 안의 .js 파일이어야 합니다');
  }
  return full;
}

// ── 플러그인 등록 (DB에 메타데이터 저장) ─────────────────────────
function registerPlugin({ pluginId, name, version = '1.0.0', description, author, entryPoint, config = {} }) {
  if (!pluginId || !name || !entryPoint) throw new Error('pluginId, name, entryPoint 필수');
  resolvePluginEntry(entryPoint);   // plugins/ 밖의 파일은 등록 단계에서 거절
  const db = getDb();
  db.prepare(`
    INSERT INTO plugins(plugin_id,name,version,description,author,entry_point,config)
    VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(plugin_id) DO UPDATE SET
      name=excluded.name, version=excluded.version, description=excluded.description,
      author=excluded.author, entry_point=excluded.entry_point, config=excluded.config
  `).run(pluginId, name, version, description || null, author || null, entryPoint, JSON.stringify(config));
  const p = db.prepare('SELECT * FROM plugins WHERE plugin_id=?').get(pluginId);
  db.close();
  return { ...p, config: tryParse(p.config, {}) };
}

// ── 플러그인 로드 ─────────────────────────────────────────────────
function loadPlugin(pluginId, app) {
  const db     = getDb();
  const plugin = db.prepare('SELECT * FROM plugins WHERE plugin_id=? AND is_active=1').get(pluginId);
  db.close();

  if (!plugin) throw new Error(`플러그인 '${pluginId}' 없음 또는 비활성`);

  const entryPath = resolvePluginEntry(plugin.entry_point);

  if (!fs.existsSync(entryPath)) throw new Error(`플러그인 파일 없음: ${entryPath}`);

  try {
    // 기존 캐시 삭제 (핫 리로드 지원)
    delete require.cache[require.resolve(entryPath)];
    const pluginModule = require(entryPath);

    const ctx = new PluginContext(pluginId, app);
    const config = tryParse(plugin.config, {});

    // 플러그인 초기화
    if (typeof pluginModule.init === 'function') {
      pluginModule.init(ctx, config);
    }

    registry.set(pluginId, {
      manifest: { ...plugin, config },
      instance: pluginModule,
      context : ctx,
      status  : 'loaded',
      loadedAt: new Date().toISOString(),
    });

    // last_loaded 업데이트
    const db2 = getDb();
    db2.prepare('UPDATE plugins SET last_loaded=CURRENT_TIMESTAMP WHERE plugin_id=?').run(pluginId);
    db2.close();

    logger.info(`[Plugin] 로드 완료: ${pluginId} v${plugin.version}`);
    return { pluginId, status: 'loaded', version: plugin.version };
  } catch (err) {
    registry.set(pluginId, { status: 'error', error: err.message, loadedAt: new Date().toISOString() });
    logger.error(`[Plugin] 로드 실패: ${pluginId}`, { error: err.message });
    throw err;
  }
}

function unloadPlugin(pluginId) {
  const entry = registry.get(pluginId);
  if (entry?.instance?.destroy) {
    try { entry.instance.destroy(); } catch {}
  }
  registry.delete(pluginId);
  logger.info(`[Plugin] 언로드: ${pluginId}`);
}

// ── 플러그인 목록 ─────────────────────────────────────────────────
function listPlugins() {
  const db   = getDb();
  const rows = db.prepare('SELECT * FROM plugins ORDER BY installed_at DESC').all();
  db.close();
  return rows.map(p => ({
    ...p,
    config : tryParse(p.config, {}),
    runtime: registry.has(p.plugin_id)
      ? { status: registry.get(p.plugin_id).status, loadedAt: registry.get(p.plugin_id).loadedAt }
      : { status: 'not_loaded' },
  }));
}

function getPlugin(pluginId) {
  const db = getDb();
  const p  = db.prepare('SELECT * FROM plugins WHERE plugin_id=?').get(pluginId);
  db.close();
  return p ? { ...p, config: tryParse(p.config, {}), runtime: registry.get(pluginId) || { status: 'not_loaded' } } : null;
}

function setPluginActive(pluginId, isActive) {
  const db = getDb();
  db.prepare('UPDATE plugins SET is_active=? WHERE plugin_id=?').run(isActive ? 1 : 0, pluginId);
  db.close();
  if (!isActive) unloadPlugin(pluginId);
}

function getPluginLogs(pluginId, { limit = 50 } = {}) {
  const db   = getDb();
  const rows = db.prepare('SELECT * FROM plugin_logs WHERE plugin_id=? ORDER BY created_at DESC LIMIT ?').all(pluginId, limit);
  db.close();
  return rows;
}

// ── 내장 샘플 플러그인 생성 ────────────────────────────────────────
function createSamplePlugin() {
  const pluginDir  = path.join(__dirname, '../../plugins');
  const pluginFile = path.join(pluginDir, 'sample-plugin.js');

  if (!fs.existsSync(pluginDir)) fs.mkdirSync(pluginDir, { recursive: true });

  if (!fs.existsSync(pluginFile)) {
    fs.writeFileSync(pluginFile, `// plugins/sample-plugin.js
// Notification Server 샘플 플러그인
'use strict';

const express = require('express');

module.exports = {
  // 초기화 — context: PluginContext, config: 플러그인 설정
  init(ctx, config) {
    ctx.log('info', '샘플 플러그인 초기화');

    // 커스텀 라우트 등록
    const router = express.Router();
    router.get('/hello', (req, res) => {
      res.json({ message: 'Hello from Sample Plugin!', config });
    });
    ctx.registerRoute('', router);

    // 이벤트 구독
    ctx.onEvent('send.success', async (payload) => {
      ctx.log('info', \`발송 성공: \${payload.channel} → \${payload.recipient}\`);
    });
  },

  destroy() {
    console.log('샘플 플러그인 종료');
  },
};
`);
  }

  // DB에 등록
  try {
    registerPlugin({
      pluginId   : 'sample-plugin',
      name       : '샘플 플러그인',
      version    : '1.0.0',
      description: 'Notification Server 플러그인 시스템 예시',
      author     : 'System',
      entryPoint : 'plugins/sample-plugin.js',
      config     : { greeting: '안녕하세요' },
    });
  } catch {}

  return pluginFile;
}

// ── 자동 로드 ────────────────────────────────────────────────────
function autoLoadPlugins(app) {
  const db  = getDb();
  const rows = db.prepare('SELECT plugin_id FROM plugins WHERE is_active=1').all();
  db.close();
  let loaded = 0;
  rows.forEach(({ plugin_id }) => {
    try { loadPlugin(plugin_id, app); loaded++; }
    catch {}
  });
  logger.info(`[Plugin] 자동 로드 완료: ${loaded}/${rows.length}개`);
  return loaded;
}

function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initPluginTables,
  registerPlugin, loadPlugin, unloadPlugin,
  listPlugins, getPlugin, setPluginActive, getPluginLogs,
  autoLoadPlugins, createSamplePlugin,
  registry,
};
