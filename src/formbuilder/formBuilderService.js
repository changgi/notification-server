// src/formbuilder/formBuilderService.js  (v29)
// 동적 폼 빌더 — 구독 폼, 설문, 환경설정 센터 생성 및 응답 처리
'use strict';

const Database = require('../db/connection');
const path     = require('path');
const crypto   = require('crypto');
const logger   = require('../utils/logger');
const { escapeHtml } = require('../utils/escapeHtml');

const DB_PATH = require('../db/dbPath');
const getDb   = () => new Database(DB_PATH);

// ── 테이블 초기화 ──────────────────────────────────────────────────
function initFormBuilderTables() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS form_definitions (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      form_id      TEXT    UNIQUE NOT NULL,
      name         TEXT    NOT NULL,
      description  TEXT,
      form_type    TEXT    DEFAULT 'subscription',  -- subscription|survey|preference|feedback
      fields       TEXT    NOT NULL DEFAULT '[]',   -- JSON [{id,type,label,required,options,...}]
      settings     TEXT,                            -- JSON {submitLabel,successMsg,redirect,...}
      styles       TEXT,                            -- JSON {primaryColor,bgColor,...}
      is_active    INTEGER DEFAULT 1,
      is_public    INTEGER DEFAULT 1,               -- 퍼블릭 접근 허용
      submit_count INTEGER DEFAULT 0,
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS form_submissions (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      form_id      TEXT    NOT NULL,
      tenant_id    TEXT    NOT NULL DEFAULT 'default',
      submission_id TEXT   UNIQUE NOT NULL,
      data         TEXT    NOT NULL,               -- JSON 응답 데이터
      ip           TEXT,
      user_agent   TEXT,
      processed    INTEGER DEFAULT 0,             -- 처리됨 여부
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_fd_tenant ON form_definitions(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_fs_form   ON form_submissions(form_id);
    CREATE INDEX IF NOT EXISTS idx_fs_proc   ON form_submissions(processed);
  `);
  db.close();
  logger.info('[FormBuilder] 테이블 초기화 완료');
}

// ── 필드 타입 정의 ───────────────────────────────────────────────
const FIELD_TYPES = ['text','email','phone','select','multiselect','checkbox','radio',
  'textarea','date','number','hidden','divider','heading'];

// ── 폼 CRUD ───────────────────────────────────────────────────────
function listForms(tenantId = 'default') {
  const db   = getDb();
  const rows = db.prepare(`
    SELECT fd.*, COUNT(fs.id) AS submission_count
    FROM form_definitions fd
    LEFT JOIN form_submissions fs ON fs.form_id=fd.form_id
    WHERE fd.tenant_id=?
    GROUP BY fd.id ORDER BY fd.created_at DESC
  `).all(tenantId);
  db.close();
  return rows.map(_parseForm);
}

function getForm(formId) {
  const db = getDb();
  const f  = db.prepare('SELECT * FROM form_definitions WHERE form_id=?').get(formId);
  db.close();
  return f ? _parseForm(f) : null;
}

function createForm({ tenantId = 'default', name, description, formType = 'subscription',
  fields = [], settings = {}, styles = {}, isPublic = true }) {
  if (!name) throw new Error('name 필수');
  _validateFields(fields);

  const formId = 'form_' + crypto.randomBytes(5).toString('hex');
  const db     = getDb();
  db.prepare(`
    INSERT INTO form_definitions(tenant_id,form_id,name,description,form_type,fields,settings,styles,is_public)
    VALUES(?,?,?,?,?,?,?,?,?)
  `).run(tenantId, formId, name, description || null, formType,
         JSON.stringify(fields), JSON.stringify(settings), JSON.stringify(styles), isPublic ? 1 : 0);
  const f = db.prepare('SELECT * FROM form_definitions WHERE form_id=?').get(formId);
  db.close();
  return _parseForm(f);
}

function updateForm(formId, updates) {
  const db = getDb();
  const f  = db.prepare('SELECT * FROM form_definitions WHERE form_id=?').get(formId);
  if (!f) { db.close(); return null; }
  const allowed = ['name','description','fields','settings','styles','is_active','is_public'];
  const sets = []; const vals = [];
  allowed.forEach(field => {
    const jk = field.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
    const v  = updates[jk] !== undefined ? updates[jk] : updates[field];
    if (v !== undefined) { sets.push(`${field}=?`); vals.push(typeof v === 'object' ? JSON.stringify(v) : v); }
  });
  if (sets.length) db.prepare(`UPDATE form_definitions SET ${sets.join(',')} WHERE form_id=?`).run(...vals, formId);
  const result = db.prepare('SELECT * FROM form_definitions WHERE form_id=?').get(formId);
  db.close();
  return _parseForm(result);
}

function deleteForm(formId) {
  const db = getDb();
  db.prepare('DELETE FROM form_definitions WHERE form_id=?').run(formId);
  db.close();
}

// ── 폼 렌더링 HTML ────────────────────────────────────────────────
function renderFormHtml(formId, { baseUrl = '' } = {}) {
  const form = getForm(formId);
  if (!form || !form.is_active) return null;

  const s   = form.settings || {};
  const st  = form.styles || {};
  // 색상 값은 style 안에 들어간다 — CSS 를 빠져나갈 수 있는 문자는 지운다
  const primary = String(st.primaryColor || '').replace(/[^#(),.%\w\s-]/g, '') || '#6c63ff';
  const e = escapeHtml;

  const fieldsHtml = form.fields.map(field => {
    if (field.type === 'divider') return '<hr style="border:none;border-top:1px solid #e5e7eb;margin:12px 0">';
    if (field.type === 'heading') return `<h3 style="margin:12px 0 4px;font-size:16px">${e(field.label)}</h3>`;
    if (field.type === 'hidden') return `<input type="hidden" name="${e(field.id)}" value="${e(field.defaultValue || '')}">`;

    const req    = field.required ? 'required' : '';
    const reqMark = field.required ? '<span style="color:#ef4444">*</span>' : '';
    const label  = `<label style="display:block;font-size:13px;font-weight:500;margin-bottom:4px">${e(field.label)} ${reqMark}</label>`;
    const inputStyle = 'width:100%;padding:8px 12px;border:1px solid #d1d5db;border-radius:6px;font-size:14px;box-sizing:border-box';

    let input = '';
    if (['text','email','phone','date','number'].includes(field.type)) {
      input = `<input type="${e(field.type)}" name="${e(field.id)}" placeholder="${e(field.placeholder || '')}" ${req} style="${inputStyle}">`;
    } else if (field.type === 'textarea') {
      input = `<textarea name="${e(field.id)}" placeholder="${e(field.placeholder || '')}" rows="3" ${req} style="${inputStyle}"></textarea>`;
    } else if (field.type === 'select') {
      const opts = (field.options || []).map(o => `<option value="${e(o.value || o)}">${e(o.label || o)}</option>`).join('');
      input = `<select name="${e(field.id)}" ${req} style="${inputStyle}"><option value="">선택...</option>${opts}</select>`;
    } else if (field.type === 'radio') {
      input = (field.options || []).map(o => `<label style="display:flex;align-items:center;gap:6px;font-size:13px;margin-bottom:4px"><input type="radio" name="${e(field.id)}" value="${e(o.value||o)}" ${req}> ${e(o.label||o)}</label>`).join('');
    } else if (field.type === 'checkbox') {
      input = `<label style="display:flex;align-items:center;gap:8px;font-size:13px"><input type="checkbox" name="${e(field.id)}" value="1"> ${e(field.label)}</label>`;
    }

    return `<div style="margin-bottom:14px">${field.type !== 'checkbox' ? label : ''}${input}${field.helpText ? `<div style="font-size:11px;color:#6b7280;margin-top:3px">${e(field.helpText)}</div>` : ''}</div>`;
  }).join('');

  // 스크립트에 넣는 값은 문자열 리터럴로 직렬화한다 — 호스트 헤더·설정값에 따옴표가 있어도 빠져나가지 않는다
  const submitUrl = JSON.stringify(`${String(baseUrl || '').replace(/\/+$/, '')}/api/forms/${encodeURIComponent(formId)}/submit`);
  // 외부로 보내는 리디렉션만 허용한다 (javascript: 같은 스킴 차단)
  const redirect = typeof s.redirect === 'string' && /^https?:\/\//i.test(s.redirect) ? s.redirect : null;

  return `<!DOCTYPE html>
<html lang="ko"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${e(form.name)}</title>
<style>*{box-sizing:border-box}body{font-family:-apple-system,sans-serif;background:#f9fafb;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px}
.form-card{background:#fff;border-radius:12px;box-shadow:0 4px 24px rgba(0,0,0,.08);padding:32px;max-width:480px;width:100%}
.btn-submit{background:${primary};color:#fff;border:none;padding:11px 24px;border-radius:8px;font-size:15px;font-weight:600;width:100%;cursor:pointer}
.btn-submit:hover{opacity:.9}.success-msg{display:none;text-align:center;padding:20px;color:#10b981}
</style></head><body>
<div class="form-card">
  <div id="form-content">
    <h2 style="margin:0 0 6px;font-size:20px">${e(form.name)}</h2>
    ${form.description ? `<p style="color:#6b7280;font-size:13px;margin:0 0 20px">${e(form.description)}</p>` : '<div style="margin-bottom:20px"></div>'}
    <form id="the-form">
      ${fieldsHtml}
      <button type="submit" class="btn-submit">${e(s.submitLabel || '제출')}</button>
    </form>
  </div>
  <div class="success-msg" id="success-msg">
    <div style="font-size:40px">✅</div>
    <h3>${e(s.successMsg || '제출되었습니다. 감사합니다!')}</h3>
  </div>
</div>
<script>
document.getElementById('the-form').addEventListener('submit', async e => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(e.target));
  const res  = await fetch(${submitUrl}, {
    method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(data)
  });
  const json = await res.json();
  if(json.success) {
    document.getElementById('form-content').style.display='none';
    document.getElementById('success-msg').style.display='block';
    ${redirect ? `setTimeout(()=>window.location=${JSON.stringify(redirect)},2000);` : ''}
  } else {
    alert(json.message || '오류가 발생했습니다');
  }
});
</script></body></html>`;
}

// ── 제출 처리 ─────────────────────────────────────────────────────
async function submitForm(formId, data, { tenantId, ip, userAgent } = {}) {
  const form = getForm(formId);
  if (!form || !form.is_active) throw new Error('폼 없음 또는 비활성');

  // 필수 필드 검증
  const errors = [];
  form.fields.filter(f => f.required && !['divider','heading','hidden'].includes(f.type)).forEach(f => {
    if (!data[f.id]) errors.push(`${f.label} 필수`);
  });
  if (errors.length) throw new Error(errors.join(', '));

  const submissionId = 'sub_' + crypto.randomBytes(6).toString('hex');
  const db           = getDb();
  db.prepare(`
    INSERT INTO form_submissions(form_id,tenant_id,submission_id,data,ip,user_agent)
    VALUES(?,?,?,?,?,?)
  `).run(formId, tenantId || form.tenant_id, submissionId, JSON.stringify(data), ip || null, userAgent || null);
  db.prepare('UPDATE form_definitions SET submit_count=submit_count+1 WHERE form_id=?').run(formId);
  db.close();

  // 구독 폼이면 자동 구독 등록
  if (form.form_type === 'subscription') {
    setImmediate(() => _processSubscriptionSubmission(form, data, tenantId || form.tenant_id));
  }

  return { submissionId, formId };
}

function _processSubscriptionSubmission(form, data, tenantId) {
  try {
    const subSvc  = require('../subscription/subscriptionService');
    const address = data.email || data.phone || data.address;
    if (!address) return;
    const channel = data.channel || (data.email ? 'EMAIL' : 'SMS');
    subSvc.subscribe({ tenantId, address, channel, category: data.category || 'all' });

    // 연락처에도 추가
    const db = getDb();
    db.prepare(`INSERT OR IGNORE INTO contacts(tenant_id,address,channel,name) VALUES(?,?,?,?)`).run(tenantId, address, channel.toUpperCase(), data.name || null);
    db.close();
  } catch {}
}

// ── 제출 조회 ─────────────────────────────────────────────────────
function listSubmissions(formId, { page = 1, limit = 30 } = {}) {
  const db  = getDb();
  const pg  = Math.max(1, parseInt(page));
  const lim = Math.min(100, parseInt(limit));
  const off = (pg - 1) * lim;
  const total = db.prepare('SELECT COUNT(*) AS cnt FROM form_submissions WHERE form_id=?').get(formId).cnt;
  const rows  = db.prepare('SELECT * FROM form_submissions WHERE form_id=? ORDER BY created_at DESC LIMIT ? OFFSET ?').all(formId, lim, off);
  db.close();
  return { data: rows.map(r => ({ ...r, data: tryParse(r.data, {}) })), pagination: { page: pg, limit: lim, total, totalPages: Math.ceil(total / lim) } };
}

function getStats(tenantId = 'default') {
  const db  = getDb();
  const row = db.prepare(`
    SELECT COUNT(DISTINCT fd.form_id) AS total_forms,
      SUM(fd.is_active) AS active_forms,
      SUM(fd.submit_count) AS total_submissions,
      COUNT(DISTINCT fd.form_type) AS form_types
    FROM form_definitions fd WHERE fd.tenant_id=?
  `).get(tenantId);
  db.close();
  return { ...row, fieldTypes: FIELD_TYPES };
}

// ── 기본 폼 시드 ─────────────────────────────────────────────────
function createDefaultForms(tenantId = 'default') {
  const existing = getDb().prepare('SELECT COUNT(*) AS cnt FROM form_definitions WHERE tenant_id=?').get(tenantId).cnt;
  getDb().close();
  if (existing > 0) return 0;

  createForm({
    tenantId, name: '뉴스레터 구독 폼', formType: 'subscription',
    fields: [
      { id: 'name',  type: 'text',  label: '이름',  required: false, placeholder: '홍길동' },
      { id: 'email', type: 'email', label: '이메일', required: true,  placeholder: 'user@example.com' },
      { id: 'agree', type: 'checkbox', label: '마케팅 수신에 동의합니다', required: true },
    ],
    settings: { submitLabel: '구독하기', successMsg: '구독해 주셔서 감사합니다!' },
  });

  createForm({
    tenantId, name: '만족도 설문', formType: 'survey',
    fields: [
      { id: 'rating', type: 'radio', label: '서비스 만족도', required: true, options: [{ value:'5',label:'매우 만족' },{ value:'4',label:'만족' },{ value:'3',label:'보통' },{ value:'2',label:'불만족' },{ value:'1',label:'매우 불만족' }] },
      { id: 'comment', type: 'textarea', label: '의견', required: false, placeholder: '자유롭게 작성해 주세요' },
      { id: 'email',   type: 'email',    label: '이메일 (선택)',  required: false },
    ],
    settings: { submitLabel: '제출', successMsg: '소중한 의견 감사합니다!' },
  });

  return 2;
}

function _validateFields(fields) {
  if (!Array.isArray(fields)) throw new Error('fields는 배열이어야 합니다');
  const ids = new Set();
  fields.forEach(f => {
    if (!f.id || !f.type) throw new Error(`필드에 id와 type이 필요합니다: ${JSON.stringify(f)}`);
    if (!FIELD_TYPES.includes(f.type)) throw new Error(`지원하지 않는 필드 타입: ${f.type}`);
    if (ids.has(f.id)) throw new Error(`중복 필드 ID: ${f.id}`);
    ids.add(f.id);
  });
}

function _parseForm(f) {
  if (!f) return null;
  return { ...f, fields: tryParse(f.fields, []), settings: tryParse(f.settings, {}), styles: tryParse(f.styles, {}), is_active: !!f.is_active, is_public: !!f.is_public };
}

function tryParse(s, fb = null) { try { return JSON.parse(s); } catch { return fb; } }

module.exports = {
  initFormBuilderTables, FIELD_TYPES,
  listForms, getForm, createForm, updateForm, deleteForm,
  renderFormHtml, submitForm, listSubmissions,
  getStats, createDefaultForms,
};
