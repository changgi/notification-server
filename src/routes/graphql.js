// src/routes/graphql.js  (v21)
'use strict';

const express    = require('express');
const router     = express.Router();
const { buildSchema } = require('graphql');
const { createHandler } = require('graphql-http/lib/use/express');
const { typeDefs }  = require('../graphql/schema');
const { resolvers } = require('../graphql/resolvers');

// 스키마 빌드
const schema = buildSchema(typeDefs);

// 리졸버는 tenantId 를 인자로 받도록 쓰여 있지만, 테넌트는 인증으로만 정해야 한다.
// 그래서 쿼리에 실린 tenantId 인자는 무시하고 요청의 테넌트로 바꿔 넣는다.
const root = Object.fromEntries(Object.entries(resolvers).map(([name, fn]) => [
  name,
  typeof fn === 'function'
    ? (args, ctx, info) => fn.call(resolvers, { ...args, tenantId: ctx.tenantId }, ctx, info)
    : fn,
]));

// GraphQL 엔드포인트
router.all('/', createHandler({
  schema,
  rootValue: root,
  context: (req) => ({ tenantId: req.raw.tenantId || 'default' }),
}));

// GraphiQL — 브라우저에서 직접 쿼리 테스트
router.get('/playground', (req, res) => {
  res.send(`<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="UTF-8">
<title>GraphQL Playground — Notification Server v21</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{background:#1a1d27;color:#e2e8f0;font-family:-apple-system,sans-serif;height:100vh;display:flex;flex-direction:column}
.header{background:#0f1117;padding:12px 20px;border-bottom:1px solid #2a2d3d;display:flex;align-items:center;gap:12px}
.header h1{font-size:16px;font-weight:700}
.badge{background:#6c63ff;color:#fff;font-size:11px;padding:2px 8px;border-radius:10px}
.workspace{flex:1;display:grid;grid-template-columns:1fr 1fr;gap:0;overflow:hidden}
.pane{display:flex;flex-direction:column;border-right:1px solid #2a2d3d}
.pane-header{background:#0f1117;padding:8px 16px;font-size:12px;color:#64748b;border-bottom:1px solid #2a2d3d;display:flex;justify-content:space-between;align-items:center}
textarea{flex:1;background:#0d1117;color:#e6edf3;border:none;padding:16px;font-family:monospace;font-size:13px;resize:none;outline:none;line-height:1.6}
#response{flex:1;background:#0d1117;color:#e6edf3;padding:16px;font-family:monospace;font-size:13px;overflow:auto;white-space:pre-wrap;line-height:1.6}
.run-btn{background:#6c63ff;color:#fff;border:none;padding:7px 18px;border-radius:6px;cursor:pointer;font-size:13px;font-weight:600}
.run-btn:hover{background:#5a52e0}
.example-btn{background:transparent;color:#64748b;border:1px solid #2a2d3d;padding:4px 10px;border-radius:4px;cursor:pointer;font-size:11px;margin-left:6px}
.example-btn:hover{color:#e2e8f0;border-color:#6c63ff}
</style>
</head>
<body>
<div class="header">
  <h1>🚀 GraphQL API</h1>
  <span class="badge">v21</span>
  <span style="font-size:12px;color:#64748b;margin-left:8px">Notification Server</span>
</div>
<div class="workspace">
  <div class="pane">
    <div class="pane-header">
      <span>쿼리 / 뮤테이션</span>
      <div>
        <button class="example-btn" onclick="loadExample('logs')">로그</button>
        <button class="example-btn" onclick="loadExample('analytics')">분석</button>
        <button class="example-btn" onclick="loadExample('sla')">SLA</button>
        <button class="example-btn" onclick="loadExample('gdpr')">GDPR</button>
        <button class="run-btn" onclick="runQuery()">▶ 실행</button>
      </div>
    </div>
    <textarea id="query">{
  analyticsSummary(tenantId: "default") {
    totalSent
    totalFailed
    totalOpens
    openRate
    clickRate
    failRate
  }
  analyticsChannels {
    channel
    sent
    openRate
    failRate
  }
  slaStatus {
    channel
    successRate
    slaTarget
    compliant
    incidentCount
  }
}</textarea>
  </div>
  <div class="pane">
    <div class="pane-header">
      <span>응답</span>
      <span id="resp-time" style="font-size:11px"></span>
    </div>
    <div id="response" style="color:#64748b">쿼리를 실행하면 결과가 표시됩니다</div>
  </div>
</div>
<script>
const EXAMPLES = {
  logs: \`{
  logs(tenantId: "default", limit: 5) {
    total page totalPages
    data { id channel recipient status createdAt }
  }
}\`,
  analytics: \`{
  analyticsSummary { totalSent openRate clickRate failRate }
  dailyTrend(last: 7) { date sent failed opens }
  analyticsChannels { channel sent openRate failRate }
}\`,
  sla: \`{
  slaStatus {
    channel successRate avgDeliveryMs incidentCount
    slaTarget compliant totalSent
  }
}\`,
  gdpr: \`{
  gdprRequests(limit: 10) {
    id type subject status createdAt
  }
  subscriptionStats { total active unsubscribed bounced }
}\`,
};

function loadExample(key) {
  document.getElementById('query').value = EXAMPLES[key] || '';
}

async function runQuery() {
  const q = document.getElementById('query').value.trim();
  if (!q) return;
  const respEl = document.getElementById('response');
  const timeEl = document.getElementById('resp-time');
  respEl.style.color = '#64748b';
  respEl.textContent = '실행 중...';
  const t = Date.now();
  try {
    const apiKey = localStorage.getItem('gql_api_key') ||
      prompt('API Key (없으면 취소):');
    if (apiKey) localStorage.setItem('gql_api_key', apiKey);
    const res = await fetch('/api/graphql', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: 'Bearer ' + apiKey } : {}),
      },
      body: JSON.stringify({ query: q }),
    });
    const data = await res.json();
    timeEl.textContent = (Date.now()-t) + 'ms';
    respEl.style.color = data.errors ? '#ef4444' : '#10b981';
    respEl.textContent = JSON.stringify(data, null, 2);
  } catch(e) {
    respEl.style.color = '#ef4444';
    respEl.textContent = 'Error: ' + e.message;
  }
}
</script>
</body>
</html>`);
});

module.exports = router;
