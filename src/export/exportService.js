// src/export/exportService.js
const XLSX   = require('xlsx');
const db     = require('../db/database');
const { currentTenantId } = require('../tenant/tenantContext');
const logger = require('../utils/logger');

// ── 공통 데이터 조회 ─────────────────────────

function fetchLogs({ from, to, type, status, provider, tenantId, limit = 10000 }) {
  const conditions = ["1=1"];
  const params     = {};

  if (from)     { conditions.push("date(created_at) >= @from");   params.from = from; }
  if (to)       { conditions.push("date(created_at) <= @to");     params.to   = to;   }
  if (type)     { conditions.push("type = @type");                params.type = type; }
  if (status)   { conditions.push("status = @status");            params.status = status; }
  if (provider) { conditions.push("provider = @provider");        params.provider = provider; }
  if (tenantId) { conditions.push("tenant_id = @tenantId");       params.tenantId = tenantId; }

  return db.prepare(`
    SELECT
      id, type, provider, status,
      recipient, subject, content,
      error_msg, retry_count,
      created_at, updated_at
    FROM send_logs
    WHERE ${conditions.join(' AND ')}
    ORDER BY id DESC
    LIMIT @limit
  `).all({ ...params, limit: Math.min(100000, Math.max(1, parseInt(limit) || 10000)) });
}

function fetchDailySummary({ from, to, tenantId }) {
  const tenantFilter = tenantId ? "AND tenant_id = @tenantId" : "";
  return db.prepare(`
    SELECT
      date(created_at)   AS 날짜,
      type               AS 유형,
      provider           AS 발송수단,
      status             AS 상태,
      COUNT(*)           AS 건수
    FROM send_logs
    WHERE date(created_at) BETWEEN @from AND @to ${tenantFilter}
    GROUP BY date(created_at), type, provider, status
    ORDER BY 날짜 DESC, 유형
  `).all({ from, to, ...(tenantId ? { tenantId } : {}) });
}

// ── CSV Export ────────────────────────────────

/**
 * 발송 이력 CSV 생성
 * @returns {string} CSV 문자열 (UTF-8 BOM 포함 → Excel 한글 호환)
 */
function exportLogsCsv(filters) {
  const rows = fetchLogs(filters);

  const header = ['ID', '유형', '발송수단', '상태', '수신자', '제목', '내용', '오류메시지', '재시도횟수', '생성일시', '수정일시'];
  const csvRows = [
    header.join(','),
    ...rows.map(r => [
      r.id,
      r.type,
      r.provider,
      r.status,
      `"${(r.recipient || '').replace(/"/g, '""')}"`,
      `"${(r.subject   || '').replace(/"/g, '""')}"`,
      `"${(r.content   || '').slice(0, 100).replace(/"/g, '""')}"`,
      `"${(r.error_msg || '').replace(/"/g, '""')}"`,
      r.retry_count,
      r.created_at,
      r.updated_at,
    ].join(',')),
  ];

  // UTF-8 BOM (Excel 한글 깨짐 방지)
  return '\uFEFF' + csvRows.join('\n');
}

/**
 * 일별 통계 요약 CSV
 */
function exportSummaryCsv(filters) {
  const rows = fetchDailySummary(filters);
  if (!rows.length) return '\uFEFF날짜,유형,발송수단,상태,건수\n데이터 없음';

  const header = Object.keys(rows[0]).join(',');
  const csvRows = [header, ...rows.map(r => Object.values(r).join(','))];
  return '\uFEFF' + csvRows.join('\n');
}

// ── Excel Export ──────────────────────────────

/**
 * 발송 이력 + 통계 복합 Excel 파일 생성
 * @returns {Buffer} .xlsx 파일 버퍼
 */
function exportLogsExcel(filters) {
  const logs    = fetchLogs(filters);
  const summary = fetchDailySummary(filters);

  const wb = XLSX.utils.book_new();

  // ── 시트 1: 발송 이력 ──
  const logSheet = XLSX.utils.json_to_sheet(logs.map(r => ({
    'ID':       r.id,
    '유형':     r.type,
    '발송수단': r.provider,
    '상태':     r.status,
    '수신자':   r.recipient,
    '제목':     r.subject,
    '내용':     (r.content || '').slice(0, 200),
    '오류메시지': r.error_msg,
    '재시도':   r.retry_count,
    '생성일시': r.created_at,
  })));

  // 컬럼 너비 설정
  logSheet['!cols'] = [
    { wch: 8 }, { wch: 8 }, { wch: 12 }, { wch: 10 },
    { wch: 20 }, { wch: 30 }, { wch: 50 }, { wch: 30 },
    { wch: 8 }, { wch: 22 },
  ];
  XLSX.utils.book_append_sheet(wb, logSheet, '발송이력');

  // ── 시트 2: 일별 요약 ──
  const summarySheet = XLSX.utils.json_to_sheet(summary);
  summarySheet['!cols'] = [{ wch: 12 }, { wch: 8 }, { wch: 12 }, { wch: 10 }, { wch: 10 }];
  XLSX.utils.book_append_sheet(wb, summarySheet, '일별요약');

  // ── 시트 3: 통계 집계 ──
  const statRows = db.prepare(`
    SELECT
      type         AS '유형',
      provider     AS '발송수단',
      COUNT(*)     AS '총건수',
      SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS '성공',
      SUM(CASE WHEN status = 'failed'  THEN 1 ELSE 0 END) AS '실패',
      ROUND(SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) * 100.0 / COUNT(*), 1) AS '성공률(%)'
    FROM send_logs
    WHERE date(created_at) BETWEEN @from AND @to AND tenant_id = @tenantId
    GROUP BY type, provider
    ORDER BY 총건수 DESC
  `).all({ from: filters.from || '2000-01-01', to: filters.to || '2099-12-31', tenantId: currentTenantId() });

  const statsSheet = XLSX.utils.json_to_sheet(statRows);
  statsSheet['!cols'] = [{ wch: 8 }, { wch: 12 }, { wch: 10 }, { wch: 8 }, { wch: 8 }, { wch: 10 }];
  XLSX.utils.book_append_sheet(wb, statsSheet, '통계집계');

  // ── 메타 시트 ──
  const meta = [
    { 항목: '생성일시',    값: new Date().toLocaleString('ko-KR') },
    { 항목: '조회기간',    값: `${filters.from || '전체'} ~ ${filters.to || '전체'}` },
    { 항목: '유형필터',    값: filters.type     || '전체' },
    { 항목: '상태필터',    값: filters.status   || '전체' },
    { 항목: '총데이터수',  값: logs.length },
    { 항목: '생성시스템',  값: 'Notification Server v8' },
  ];
  const metaSheet = XLSX.utils.json_to_sheet(meta);
  metaSheet['!cols'] = [{ wch: 16 }, { wch: 40 }];
  XLSX.utils.book_append_sheet(wb, metaSheet, '내보내기정보');

  logger.info('[Export] Excel 생성 완료', { rows: logs.length, sheets: 4 });
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

/**
 * 블록리스트 Excel Export
 */
function exportBlocklistExcel() {
  const rows = db.prepare(`
    SELECT id, channel AS '채널', address AS '주소', reason AS '사유',
           blocked_by AS '등록자', created_at AS '등록일시'
    FROM blocklist WHERE is_active = 1 AND tenant_id = ? ORDER BY id DESC
  `).all(currentTenantId());

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [{ wch: 6 }, { wch: 8 }, { wch: 30 }, { wch: 20 }, { wch: 12 }, { wch: 22 }];
  XLSX.utils.book_append_sheet(wb, ws, '수신거부목록');

  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

module.exports = {
  exportLogsCsv, exportSummaryCsv,
  exportLogsExcel, exportBlocklistExcel,
};
