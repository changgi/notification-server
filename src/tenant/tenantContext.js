// src/tenant/tenantContext.js
// "지금 처리 중인 요청이 어느 테넌트의 것인가"를 호출 경로 전체에 전달한다.
//
// 발송·이력·템플릿·수신거부 같은 핵심 저장소는 수십 군데에서 불린다. 그 모든 호출에
// tenantId 인자를 일일이 넘기면 한 곳만 빠져도 다른 테넌트의 데이터가 섞인다.
// 그래서 Node 의 AsyncLocalStorage 로 요청 단위 문맥을 두고, 저장소가 여기서 테넌트를 읽는다.
//
//   - HTTP 요청          : middleware 가 문맥을 연다 (X-Tenant-ID, 전용 키라면 키의 테넌트)
//   - 요청 밖(예약·큐 작업): runAsTenant(job.tenant_id, fn) 으로 명시한다
//   - 운영자용 전체 집계   : runAsAllTenants(fn) — 조회에만 쓴다
//   - 문맥이 없으면        : 'default' 테넌트
'use strict';
const { AsyncLocalStorage } = require('async_hooks');

const storage = new AsyncLocalStorage();
const ALL = Symbol('all-tenants');

/** Express 미들웨어. tenantMiddleware 뒤에 둔다. */
function middleware(req, res, next) {
  storage.run({ tenantId: req.tenantId || 'default' }, next);
}

/** 쓰기에 쓸 테넌트 id. 항상 문자열. */
function currentTenantId() {
  const t = storage.getStore()?.tenantId;
  return (!t || t === ALL) ? 'default' : t;
}

/** 조회 범위. 테넌트 id, 또는 전체 테넌트면 null. */
function tenantScope() {
  const t = storage.getStore()?.tenantId;
  if (t === ALL) return null;
  return t || 'default';
}

/** 인증 단계에서 테넌트가 확정되면(전용 키) 문맥을 갱신한다. */
function setCurrentTenantId(tenantId) {
  const store = storage.getStore();
  if (store) store.tenantId = tenantId || 'default';
}

function runAsTenant(tenantId, fn) { return storage.run({ tenantId: tenantId || 'default' }, fn); }
function runAsAllTenants(fn) { return storage.run({ tenantId: ALL }, fn); }

module.exports = { middleware, currentTenantId, tenantScope, setCurrentTenantId, runAsTenant, runAsAllTenants };
