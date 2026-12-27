// tests/helpers/schema.js
// 서비스 단위 테스트에서 기본 스키마를 준비한다 (서버 전체를 띄우지 않고).
// 서버 기동 순서와 같게: 기본 테이블 → 테넌트 컬럼.
'use strict';

function initBaseSchema() {
  const db = require('../../src/db/database');          // send_logs, templates, broadcast_* 등
  if (typeof db.initV9Tables === 'function') db.initV9Tables(db);
  require('../../src/tenant/tenantService').initTenantTables();   // tenants + tenant_id 컬럼
  // 발송 관문(수신거부·한도)이 보는 표
  require('../../src/subscription/subscriptionService').initSubscriptionTables();
  require('../../src/quota/quotaService').initQuotaTables();
  return db;
}

module.exports = { initBaseSchema };
