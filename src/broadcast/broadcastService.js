// src/broadcast/broadcastService.js
/**
 * 브로드캐스트 캠페인 서비스
 *
 * 기능:
 * - 다수의 수신자에게 템플릿 기반 메시지 발송 캠페인
 * - CSV 수신자 목록 업로드 지원
 * - 발송 진행률 실시간 추적 (WebSocket)
 * - 수신거부 자동 필터링
 * - 일간 한도 자동 체크 (테넌트별)
 * - 예약 발송 지원
 */

const db     = require('../db/database');
const logger = require('../utils/logger');

// ── Campaign CRUD ────────────────────────────

function createCampaign({ name, description, type, provider, subject, content, html,
                           templateId, variables = {}, scheduledAt, tenantId = 'default', createdBy }) {
  if (!name || !type || !content) throw new Error('name, type, content 필드 필수');

  const result = db.prepare(`
    INSERT INTO broadcast_campaigns
      (name, description, type, provider, subject, content, html,
       template_id, variables, scheduled_at, tenant_id, created_by)
    VALUES (@name,@description,@type,@provider,@subject,@content,@html,
            @templateId,@variables,@scheduledAt,@tenantId,@createdBy)
  `).run({
    name, description: description || null, type, provider: provider || null,
    subject: subject || null, content, html: html || null,
    templateId: templateId || null, variables: JSON.stringify(variables),
    scheduledAt: scheduledAt || null, tenantId, createdBy: createdBy || null,
  });

  return getCampaign(result.lastInsertRowid);
}

function getCampaign(id) {
  const row = db.prepare('SELECT * FROM broadcast_campaigns WHERE id = ?').get(id);
  if (!row) return null;
  row.variables = JSON.parse(row.variables || '{}');
  return row;
}

function listCampaigns({ tenantId, status, page = 1, limit = 20 } = {}) {
  const conditions = ['1=1'];
  const params     = {};
  if (tenantId) { conditions.push('tenant_id = @tenantId'); params.tenantId = tenantId; }
  if (status)   { conditions.push('status = @status');      params.status   = status;   }

  // limit·page 는 숫자로 고정한 뒤 바인딩한다 (문자열을 SQL 에 끼워 넣지 않는다)
  limit = Math.min(500, Math.max(1, parseInt(limit) || 20));
  page  = Math.max(1, parseInt(page) || 1);
  const rows   = db.prepare(`
    SELECT * FROM broadcast_campaigns
    WHERE ${conditions.join(' AND ')}
    ORDER BY id DESC LIMIT @limit OFFSET @offset
  `).all({ ...params, limit, offset: (page - 1) * limit });

  const total = db.prepare(`
    SELECT COUNT(*) as cnt FROM broadcast_campaigns WHERE ${conditions.join(' AND ')}
  `).get(params).cnt;

  return { data: rows.map(r => ({ ...r, variables: JSON.parse(r.variables || '{}') })), total };
}

function updateCampaignStatus(id, status, extra = {}) {
  const fields = ['status = @status', "updated_at = datetime('now','localtime')"];
  const params = { id, status };
  if (extra.startedAt)  { fields.push('started_at  = @startedAt');  params.startedAt  = extra.startedAt; }
  if (extra.finishedAt) { fields.push('finished_at = @finishedAt'); params.finishedAt = extra.finishedAt; }
  db.prepare(`UPDATE broadcast_campaigns SET ${fields.join(',')} WHERE id = @id`).run(params);
}

function incrementCampaignCounts(id, { sent = 0, success = 0, fail = 0 } = {}) {
  db.prepare(`
    UPDATE broadcast_campaigns
    SET sent_count    = sent_count    + @sent,
        success_count = success_count + @success,
        fail_count    = fail_count    + @fail,
        updated_at    = datetime('now','localtime')
    WHERE id = @id
  `).run({ id, sent, success, fail });
}

// ── 수신자 관리 ──────────────────────────────

/**
 * 수신자 목록 일괄 등록
 * @param {number} campaignId
 * @param {Array<{recipient: string, variables?: Object}>} recipients
 */
function addRecipients(campaignId, recipients) {
  const stmt = db.prepare(`
    INSERT INTO broadcast_recipients (campaign_id, recipient, variables)
    VALUES (?, ?, ?)
  `);
  const insert = db.transaction((list) => {
    for (const r of list) {
      stmt.run(campaignId, r.recipient, JSON.stringify(r.variables || {}));
    }
  });
  insert(recipients);

  // 총 수신자 수 업데이트
  db.prepare(`
    UPDATE broadcast_campaigns
    SET total_count = (SELECT COUNT(*) FROM broadcast_recipients WHERE campaign_id = ?),
        updated_at  = datetime('now','localtime')
    WHERE id = ?
  `).run(campaignId, campaignId);

  logger.info('[Broadcast] 수신자 등록', { campaignId, count: recipients.length });
}

function getRecipientStats(campaignId) {
  return db.prepare(`
    SELECT status, COUNT(*) as cnt
    FROM broadcast_recipients WHERE campaign_id = ?
    GROUP BY status
  `).all(campaignId);
}

// ── CSV 파싱 → 수신자 배열 ───────────────────

/**
 * CSV 텍스트 → [{recipient, variables}] 변환
 * 첫 행: 헤더 (recipient 컬럼 필수)
 * 예: recipient,name,date
 *     01012345678,홍길동,2025-04-01
 */
function parseRecipientsCsv(csvText) {
  const lines = csvText.trim().split('\n').map(l => l.trim()).filter(Boolean);
  if (lines.length < 2) throw new Error('CSV에 헤더와 최소 1개 수신자가 필요합니다');

  const headers = lines[0].split(',').map(h => h.trim().replace(/^["']|["']$/g, ''));
  const recipientIdx = headers.findIndex(h => h.toLowerCase() === 'recipient');
  if (recipientIdx === -1) throw new Error("CSV 헤더에 'recipient' 컬럼이 필요합니다");

  return lines.slice(1).map((line, i) => {
    const values = line.split(',').map(v => v.trim().replace(/^["']|["']$/g, ''));
    const recipient = values[recipientIdx];
    if (!recipient) throw new Error(`CSV ${i + 2}행: recipient 값 없음`);

    const variables = {};
    headers.forEach((h, idx) => {
      if (idx !== recipientIdx && values[idx]) variables[h] = values[idx];
    });

    return { recipient, variables };
  });
}

// ── 캠페인 실행 엔진 ─────────────────────────

/**
 * 캠페인 즉시 실행
 * @param {number} campaignId
 * @param {{ batchSize?, delayMs? }} opts
 */
async function executeCampaign(campaignId, { batchSize = 50, delayMs = 200 } = {}) {
  const campaign = getCampaign(campaignId);
  if (!campaign) throw new Error(`캠페인 없음: ${campaignId}`);
  if (!['draft', 'scheduled'].includes(campaign.status)) {
    throw new Error(`실행 불가 상태: ${campaign.status}`);
  }

  updateCampaignStatus(campaignId, 'sending', { startedAt: new Date().toISOString() });
  logger.info('[Broadcast] 캠페인 시작', { campaignId, name: campaign.name });

  const { emitSendLog, emitStatsNow } = require('../realtime/socketServer');
  const { isBlocked }  = require('../blocklist/blocklistService');
  const { renderTemplate } = require('../templates/templateEngine');
  const { checkDailyLimit } = require('../tenant/tenantService');
  const { injectTracking }  = require('../tracking/trackingService');
  const { logRepo } = require('../db/repository');

  // 발송 함수 선택
  const senderMap = {
    SMS:   require('../services/smsService').sendSms,
    EMAIL: require('../services/emailService').sendEmail,
    KAKAO: require('../kakao/kakaoService').sendAlimtalk,
  };
  const sender = senderMap[campaign.type];
  if (!sender) throw new Error(`미지원 발송 유형: ${campaign.type}`);

  let totalSent = 0, totalSuccess = 0, totalFail = 0;

  try {
    // 미발송 수신자 배치 처리
    let offset = 0;
    while (true) {
      const batch = db.prepare(`
        SELECT * FROM broadcast_recipients
        WHERE campaign_id = ? AND status = 'pending'
        ORDER BY id LIMIT ? OFFSET ?
      `).all(campaignId, batchSize, offset);

      if (!batch.length) break;

      for (const recipient of batch) {
        const vars = { ...campaign.variables, ...JSON.parse(recipient.variables || '{}') };

        // 수신거부 체크
        if (isBlocked(recipient.recipient, campaign.type)) {
          db.prepare(`UPDATE broadcast_recipients SET status='skipped', sent_at=datetime('now','localtime') WHERE id=?`).run(recipient.id);
          continue;
        }

        // 일간 한도 체크
        try { checkDailyLimit(campaign.tenant_id, campaign.type, 1); }
        catch (limitErr) {
          logger.warn('[Broadcast] 한도 초과 - 캠페인 중단', { campaignId, error: limitErr.message });
          updateCampaignStatus(campaignId, 'done', { finishedAt: new Date().toISOString() });
          return { totalSent, totalSuccess, totalFail, stoppedReason: limitErr.message };
        }

        // 콘텐츠 렌더링
        let content = campaign.content;
        let subject = campaign.subject;
        let html    = campaign.html;
        if (campaign.template_id) {
          try {
            const rendered = renderTemplate(campaign.template_id, vars);
            content = rendered.content;
            subject = rendered.subject || subject;
            html    = rendered.html    || html;
          } catch {}
        } else {
          content = content.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? `{{${k}}}`);
          subject = subject?.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? `{{${k}}}`);
          html    = html?.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? `{{${k}}}`);
        }

        // 발송
        const logId = logRepo.create({
          type: campaign.type, provider: campaign.provider || 'sens',
          recipient: recipient.recipient, subject, content,
        });

        let sendPayload;
        if (campaign.type === 'SMS') {
          sendPayload = { to: recipient.recipient, content, type: 'SMS' };
        } else if (campaign.type === 'EMAIL') {
          // 이메일 추적 주입
          if (html) {
            const { html: trackedHtml } = injectTracking(html, logId, campaign.tenant_id);
            html = trackedHtml;
          }
          sendPayload = { to: recipient.recipient, subject, html, text: content, provider: campaign.provider || 'smtp' };
        } else if (campaign.type === 'KAKAO') {
          sendPayload = { to: recipient.recipient, templateCode: campaign.content, variables: vars };
        }

        try {
          await sender(sendPayload);
          logRepo.updateResult(logId, { status: 'success' });
          db.prepare(`UPDATE broadcast_recipients SET status='sent', log_id=?, sent_at=datetime('now','localtime') WHERE id=?`)
            .run(logId, recipient.id);
          totalSuccess++;
          emitSendLog({ id: logId, type: campaign.type, provider: campaign.provider, recipient: recipient.recipient, status: 'success' });
        } catch (err) {
          logRepo.updateResult(logId, { status: 'failed', errorMsg: err.message });
          db.prepare(`UPDATE broadcast_recipients SET status='failed', log_id=?, error_msg=?, sent_at=datetime('now','localtime') WHERE id=?`)
            .run(logId, err.message, recipient.id);
          totalFail++;
        }

        totalSent++;
        incrementCampaignCounts(campaignId, { sent: 1, success: totalSuccess > totalSent - 1 ? 1 : 0, fail: totalFail > totalSent - 1 ? 1 : 0 });

        // 배치 간 딜레이 (Rate limit 방지)
        if (delayMs > 0) await new Promise(r => setTimeout(r, delayMs));
      }

      offset += batch.length;
    }

    updateCampaignStatus(campaignId, 'done', { finishedAt: new Date().toISOString() });
    emitStatsNow();
    logger.info('[Broadcast] 캠페인 완료', { campaignId, totalSent, totalSuccess, totalFail });

  } catch (err) {
    updateCampaignStatus(campaignId, 'done', { finishedAt: new Date().toISOString() });
    logger.error('[Broadcast] 캠페인 오류', { campaignId, error: err.message });
    throw err;
  }

  return { totalSent, totalSuccess, totalFail };
}

module.exports = {
  createCampaign, getCampaign, listCampaigns,
  updateCampaignStatus, addRecipients, getRecipientStats,
  parseRecipientsCsv, executeCampaign,
};
