// src/contactimport/contactImportService.js  (v29)
// 연락처 임포트 파이프라인 — CSV/JSON 대량 임포트, 검증, 중복 처리, 매핑
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const crypto   = require('crypto');
const logger   = require('../utils/logger');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initContactImportTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS contact_import_jobs (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      job_id       TEXT    UNIQUE NOT NULL,
      name         TEXT    NOT NULL,
      source_type  TEXT    DEFAULT 'csv',      -- csv|json|api
      source_info  TEXT,                        -- 원본 파일명/URL
      mapping      TEXT,                        -- JSON 컬럼 매핑 {srcCol: targetField}
      total_rows   INTEGER DEFAULT 0,
      imported     INTEGER DEFAULT 0,
      skipped      INTEGER DEFAULT 0,
      updated      INTEGER DEFAULT 0,
      failed       INTEGER DEFAULT 0,
      duplicate_strategy TEXT DEFAULT 'skip',  -- skip|update|error
      status       TEXT    NOT NULL DEFAULT 'pending',  -- pending|running|done|failed
      error        TEXT,
      segment_id   INTEGER,                    -- 임포트 완료 후 세그먼트에 추가
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP,
      completed_at DATETIME
    );

    CREATE TABLE IF NOT EXISTS contact_import_errors (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id     TEXT    NOT NULL,
      row_num    INTEGER,
      raw_data   TEXT,
      error      TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_cij_tenant ON contact_import_jobs(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_cie_job    ON contact_import_errors(job_id);
  `);
  db.close();
  logger.info('[ContactImport] 테이블 초기화 완료');
}

// ── 필드 검증 함수 ────────────────────────────────────────────────
const VALIDATORS = {
  email  : v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v),
  phone  : v => /^[\d\+\-\s\(\)]{7,20}$/.test(v),
  channel: v => ['EMAIL','SMS','KAKAO','INAPP'].includes((v||'').toUpperCase()),
  name   : v => typeof v === 'string' && v.trim().length > 0,
};

// ── 임포트 실행 ───────────────────────────────────────────────────
/**
 * @param {object} opts
 * @param {string}   opts.tenantId
 * @param {string}   opts.name            작업 이름
 * @param {string}   opts.rawData         CSV 또는 JSON 문자열
 * @param {string}   opts.sourceType      'csv'|'json'
 * @param {object}   opts.mapping         { csvColumn: 'address'|'name'|'channel'|... }
 * @param {string}   opts.duplicateStrategy  'skip'|'update'|'error'
 * @param {string}   opts.defaultChannel  기본 채널
 * @param {number}   opts.segmentId       완료 후 세그먼트 추가
 */
async function runImport({
  tenantId = 'default', name, rawData, sourceType = 'csv',
  mapping = {}, duplicateStrategy = 'skip',
  defaultChannel = 'EMAIL', segmentId,
}) {
  // 가져온 연락처를 넣을 세그먼트는 자기 테넌트의 것이어야 한다 (본문의 번호는 경로의 소유권 검사를 거치지 않는다)
  if (segmentId !== undefined && segmentId !== null) {
    const dbc = getDb();
    const seg = dbc.prepare('SELECT id FROM segments WHERE id=? AND tenant_id=?').get(Number(segmentId), tenantId);
    dbc.close();
    if (!seg) { const err = new Error('segmentId 에 해당하는 세그먼트가 없습니다'); err.status = 400; throw err; }
  }
  if (!name)    throw new Error('name 필수');
  if (!rawData) throw new Error('rawData 필수');

  const jobId = 'imp_' + crypto.randomBytes(6).toString('hex');
  const db    = getDb();
  db.prepare(`
    INSERT INTO contact_import_jobs(tenant_id,job_id,name,source_type,mapping,duplicate_strategy,segment_id,status)
    VALUES(?,?,?,?,?,?,?,'running')
  `).run(tenantId, jobId, name, sourceType, JSON.stringify(mapping), duplicateStrategy, segmentId || null);
  db.close();

  setImmediate(async () => {
    try {
      const result = await _processImport(jobId, tenantId, rawData, sourceType, mapping, duplicateStrategy, defaultChannel, segmentId);
      const db2 = getDb();
      db2.prepare(`UPDATE contact_import_jobs SET status='done', total_rows=?, imported=?, skipped=?, updated=?, failed=?, completed_at=CURRENT_TIMESTAMP WHERE job_id=?`)
        .run(result.total, result.imported, result.skipped, result.updated, result.failed, jobId);
      db2.close();
      logger.info('[ContactImport] 완료', { jobId, ...result });
    } catch (err) {
      const db2 = getDb();
      db2.prepare("UPDATE contact_import_jobs SET status='failed', error=? WHERE job_id=?").run(err.message, jobId);
      db2.close();
      logger.error('[ContactImport] 실패', { jobId, error: err.message });
    }
  });

  return { jobId, status: 'running' };
}

async function _processImport(jobId, tenantId, rawData, sourceType, mapping, duplicateStrategy, defaultChannel, segmentId) {
  // 파싱
  let records = [];
  if (sourceType === 'json') {
    records = typeof rawData === 'string' ? JSON.parse(rawData) : rawData;
    if (!Array.isArray(records)) records = [records];
  } else {
    // CSV 파싱
    // 엑셀이 저장한 CSV 는 맨 앞에 BOM 이 붙는다. 그대로 두면 첫 열 이름이 '\uFEFFname' 이 되어 인식되지 않는다.
    const lines  = String(rawData).replace(/^\uFEFF/, '').replace(/\r/g, '').split('\n').filter(l => l.trim());
    const header = lines[0].split(',').map(h => h.trim().replace(/^"|"$/g, ''));
    records = lines.slice(1).map(line => {
      const values = _csvSplit(line);
      const obj    = {};
      header.forEach((h, i) => { obj[h] = (values[i] || '').trim().replace(/^"|"$/g, ''); });
      return obj;
    });
  }

  // 매핑 적용
  const mapped = records.map(r => _applyMapping(r, mapping, defaultChannel));

  const db       = getDb();
  const insStmt  = db.prepare(`INSERT INTO contacts(tenant_id,address,channel,name,variables) VALUES(?,?,?,?,?)`);
  const updStmt  = db.prepare(`UPDATE contacts SET name=COALESCE(?,name), variables=COALESCE(?,variables) WHERE tenant_id=? AND address=? AND channel=?`);
  const existQ   = db.prepare(`SELECT id FROM contacts WHERE tenant_id=? AND address=? AND channel=?`);
  const errStmt  = db.prepare(`INSERT INTO contact_import_errors(job_id,row_num,raw_data,error) VALUES(?,?,?,?)`);

  const errInsStmt = db.prepare(`INSERT INTO subscriptions(tenant_id,address,channel,status,category) VALUES(?,?,?,'active','all') ON CONFLICT(tenant_id,address,channel,category) DO NOTHING`);

  let imported = 0, skipped = 0, updated = 0, failed = 0;

  const tx = db.transaction(() => {
    mapped.forEach((rec, i) => {
      try {
        // 검증
        if (!rec.address) throw new Error('address 없음');
        if (!VALIDATORS.channel(rec.channel)) throw new Error(`알 수 없는 채널: ${rec.channel}`);
        // 형식이 틀린 주소는 넣지 않는다 (넣어 두면 발송할 때마다 실패한다). 실패 행은 /jobs/:jobId/errors 에서 확인.
        if (rec.channel !== 'INAPP' && !VALIDATORS[rec.channel === 'EMAIL' ? 'email' : 'phone'](rec.address)) {
          throw new Error(rec.channel === 'EMAIL' ? '이메일 형식이 아님' : '전화번호 형식이 아님');
        }

        const existing = existQ.get(tenantId, rec.address, rec.channel);
        if (existing) {
          if (duplicateStrategy === 'skip') { skipped++; return; }
          if (duplicateStrategy === 'error') throw new Error('중복 주소');
          // update
          updStmt.run(rec.name || null, rec.variables ? JSON.stringify(rec.variables) : null,
                      tenantId, rec.address, rec.channel);
          updated++;
        } else {
          insStmt.run(tenantId, rec.address, rec.channel, rec.name || null,
                      rec.variables ? JSON.stringify(rec.variables) : null);
          // 구독도 자동 생성
          errInsStmt.run(tenantId, rec.address, rec.channel);
          imported++;
        }
      } catch (err) {
        errStmt.run(jobId, i + 2, JSON.stringify(records[i]), err.message);
        failed++;
      }
    });
  });

  tx();

  // 세그먼트 추가
  if (segmentId && (imported + updated) > 0) {
    try {
      const allAddrs = mapped.filter(r => r.address).map(r => r.address);
      require('../segment/segmentService').addMembers(segmentId, tenantId, allAddrs);
    } catch {}
  }

  db.close();
  return { total: records.length, imported, skipped, updated, failed };
}

// ── 미리보기 ─────────────────────────────────────────────────────
function preview(rawData, sourceType = 'csv', { rows = 5 } = {}) {
  try {
    let records = [];
    if (sourceType === 'json') {
      records = JSON.parse(rawData);
      if (!Array.isArray(records)) records = [records];
    } else {
      // 엑셀이 저장한 CSV 는 맨 앞에 BOM 이 붙는다. 그대로 두면 첫 열 이름이 '\uFEFFname' 이 되어 인식되지 않는다.
    const lines  = String(rawData).replace(/^\uFEFF/, '').replace(/\r/g, '').split('\n').filter(l => l.trim());
      const header = lines[0].split(',').map(h => h.trim().replace(/^"|"$/g, ''));
      records = lines.slice(1, rows + 1).map(line => {
        const values = _csvSplit(line);
        const obj    = {};
        header.forEach((h, i) => { obj[h] = (values[i] || '').trim().replace(/^"|"$/g, ''); });
        return obj;
      });
    }
    const headers = Object.keys(records[0] || {});
    return { headers, preview: records.slice(0, rows), totalEstimate: records.length };
  } catch (err) {
    return { error: err.message };
  }
}

// ── 조회 ─────────────────────────────────────────────────────────
function listJobs(tenantId = 'default', { page = 1, limit = 20 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;
  const total = db.prepare('SELECT COUNT(*) AS cnt FROM contact_import_jobs WHERE tenant_id=?').get(tenantId).cnt;
  const rows  = db.prepare('SELECT * FROM contact_import_jobs WHERE tenant_id=? ORDER BY created_at DESC LIMIT ? OFFSET ?').all(tenantId, lim, off);
  db.close();
  return { data: rows.map(r => ({ ...r, mapping: tryParse(r.mapping, {}) })), pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

function getJobErrors(jobId, { limit = 50 } = {}) {
  const db   = getDb();
  const rows = db.prepare('SELECT * FROM contact_import_errors WHERE job_id=? ORDER BY row_num LIMIT ?').all(jobId, limit);
  db.close();
  return rows;
}

function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(*) AS total_jobs, SUM(imported) AS total_imported,
      SUM(updated) AS total_updated, SUM(failed) AS total_failed,
      SUM(status='done') AS done_jobs
    FROM contact_import_jobs WHERE tenant_id=?
  `).get(tenantId);
  db.close();
  return row;
}

// ── 내보내기 ─────────────────────────────────────────────────────
function exportContacts(tenantId = 'default', { channel, format = 'csv' } = {}) {
  const db  = getDb();
  const sql = channel
    ? 'SELECT address,channel,name FROM contacts WHERE tenant_id=? AND channel=? ORDER BY created_at DESC LIMIT 100000'
    : 'SELECT address,channel,name FROM contacts WHERE tenant_id=? ORDER BY created_at DESC LIMIT 100000';
  const rows = channel ? db.prepare(sql).all(tenantId, channel.toUpperCase()) : db.prepare(sql).all(tenantId);
  db.close();

  if (format === 'json') return JSON.stringify(rows, null, 2);
  const header = 'address,channel,name\n';
  const body   = rows.map(r => `"${r.address}","${r.channel}","${r.name || ''}"`).join('\n');
  return '\uFEFF' + header + body;
}

// ── 유틸 ─────────────────────────────────────────────────────────
function _applyMapping(record, mapping, defaultChannel) {
  const rev = {}; // target -> value
  Object.entries(mapping).forEach(([src, target]) => { rev[target] = record[src]; });

  // 매핑 없는 경우 자동 감지
  const addr = String(rev.address || record.address || record.email || record.phone || record['이메일'] || record['전화번호'] || '').trim();
  const name = rev.name    || record.name    || record['이름'] || '';
  // 채널을 따로 적지 않았으면 주소의 모양으로 정한다 (전화번호를 EMAIL 로 넣지 않게)
  const given = rev.channel || record.channel || record['채널'];
  const looksLikePhone = /^[\d+\-\s()]{7,20}$/.test(addr), looksLikeEmail = addr.includes('@');
  const ch   = String(given || (looksLikeEmail ? 'EMAIL' : looksLikePhone ? 'SMS' : (defaultChannel || 'EMAIL'))).toUpperCase();
  const vars = {};
  Object.keys(record).forEach(k => {
    if (!['address','email','phone','name','channel','이메일','전화번호','이름','채널'].includes(k)) {
      vars[k] = record[k];
    }
  });

  return { address: addr, name: name || null, channel: ch, variables: Object.keys(vars).length ? vars : null };
}

function _csvSplit(line) {
  const result = [];
  let cur = '', inQuote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') { inQuote = !inQuote; }
    else if (ch === ',' && !inQuote) { result.push(cur); cur = ''; }
    else cur += ch;
  }
  result.push(cur);
  return result;
}

function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initContactImportTables,
  runImport, preview, listJobs, getJobErrors, getStats, exportContacts,
};
