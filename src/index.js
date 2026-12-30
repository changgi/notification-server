// src/index.js (v33 - BillingV2 + RuleDSL + OpenAPIGen + Full Test Suite)
require('dotenv').config();
const http    = require('http');
const express = require('express');
require('./utils/asyncRoutes');   // async 핸들러의 오류를 오류 처리기로 (라우터를 불러오기 전에)
const morgan  = require('morgan');
const { rateLimit } = require('express-rate-limit');
const path    = require('path');
const fs      = require('fs');

const swaggerUi   = require('swagger-ui-express');
const swaggerSpec = require('./swagger/swaggerConfig');
const logger      = require('./utils/logger');

// ── 라우터
const smsRoutes      = require('./routes/sms');
const emailRoutes    = require('./routes/email');
const kakaoRoutes    = require('./routes/kakao');
const templateRoutes = require('./routes/templates');
const logRoutes      = require('./routes/logs');
const webhookRoutes  = require('./routes/webhooks');
const scheduleRoutes = require('./routes/schedule');
const blockRoutes    = require('./routes/blocklist');
const apiKeyRoutes   = require('./routes/apiKeys');
const reportRoutes   = require('./routes/reports');
const queueRoutes    = require('./routes/queue');
const i18nRoutes     = require('./routes/i18n');
const metricsRoutes  = require('./routes/metrics');
const exportRoutes   = require('./routes/export');
const tenantRoutes   = require('./routes/tenants');
const trackingRoutes = require('./routes/tracking');
const broadcastRoutes= require('./routes/broadcast');
const contactRoutes  = require('./routes/contacts');
const abRoutes       = require('./routes/abtest');
const abExtraRoutes  = require('./routes/ab');       // status · winner · distribute · delete

// ── 서비스
const { requireApiKey }         = require('./auth/apiKeyAuth');
const tenantContext             = require('./tenant/tenantContext');
const { localeMiddleware }       = require('./i18n/i18nService');
const { httpMetricsMiddleware }  = require('./metrics/metricsService');
const { initTenantTables, tenantMiddleware } = require('./tenant/tenantService');
const { initSocketServer }      = require('./realtime/socketServer');
const { isRedisAvailable }      = require('./queue/queueConfig');
const scheduler                 = require('./scheduler/jobScheduler');
const { startReportScheduler }  = require('./reports/reportService');

// v9 + v10 DB 초기화
const { initV9Tables }          = require('./db/database');
const { initContactTables }     = require('./contacts/contactService');
const { initAbTestTables }      = require('./ab/abTestService');
const { initOutboundWebhookTables } = require('./outbound/outboundWebhookService');
const { initSubscriptionTables } = require('./subscription/subscriptionService');
const { initAnalyticsTables }    = require('./analytics/analyticsService');
const { initFailoverTables }     = require('./failover/failoverService');
const { initAuditTables, auditMiddleware } = require('./audit/auditService');
const { initDeliveryTables } = require('./delivery/deliveryService');
const { initCenterTables }   = require('./notificationcenter/centerService');
const { initOmnichannelTables } = require('./omnichannel/omnichannelService');
const { initDigestTables }   = require('./digest/digestService');
const { initVersionTables }  = require('./templateversion/templateVersionService');
const { initGdprTables }     = require('./gdpr/gdprService');
const { initSendTimeTables } = require('./sendtime/sendTimeService');
const { initInboxTables }    = require('./inbox/inboxService');
const { initPluginTables, autoLoadPlugins, createSamplePlugin } = require('./plugin/pluginManager');
const { initCustomMetricsTables, seedBuiltinMetrics } = require('./custommetrics/customMetricsService');
const { initCollabTables }         = require('./collab/collabService');
const { initAiComposerTables }     = require('./aicomposer/aiComposerService');
const { initStreamingTables, bridgeEventBus: bridgeStreaming } = require('./streaming/streamingService');
const { initContactImportTables } = require('./contactimport/contactImportService');
const { initGatewayTables }     = require('./apigateway/gatewayService');
const { initCampaignBuilderTables } = require('./campaignbuilder/campaignBuilderService');
const { initCalendarTables }    = require('./contentcalendar/contentCalendarService');
const { initBillingV2Tables }   = require('./billingv2/billingV2Service');
const { initRuleDslTables }     = require('./ruledsl/ruleDslService');
const billingV2Routes           = require('./routes/billingV2');
const { ruleDslRouter, openApiRouter } = require('./routes/ruleDsl');
const { initSimulatorTables }   = require('./simulator/sendSimulatorService');
const { initWidgetTables }      = require('./widgetengine/widgetEngineService');
const contentCalendarRoutes     = require('./routes/contentCalendar');
const { simulatorRouter, widgetEngineRouter } = require('./routes/simulator');
const { initJourneyTables, connectEventBus: connectJourney } = require('./journey/journeyService');
const { initAbAnalyticsTables } = require('./abanalytics/abAnalyticsService');
const campaignBuilderRoutes     = require('./routes/campaignBuilder');
const { journeyRouter, abAnalyticsRouter } = require('./routes/journey');
const { initRateLimitV2Tables, middleware: rlV2Middleware } = require('./ratelimitv2/rateLimitV2Service');
const apiGatewayRoutes          = require('./routes/apiGateway');
const rateLimitV2Routes         = require('./routes/rateLimitV2');
const { initFormBuilderTables, createDefaultForms } = require('./formbuilder/formBuilderService');
const { initCenterV2Tables }    = require('./notifcenterv2/centerV2Service');
const contactImportRoutes       = require('./routes/contactImport');
const { formsRouter, notifV2Router } = require('./routes/forms');
const { initAdvExportTables }   = require('./advexport/advExportService');
const { initMonitorTables, startCollection: startMonitor } = require('./sysmonitor/sysMonitorService');
const streamingRoutes           = require('./routes/streaming');
const { advExportRouter, sysMonitorRouter } = require('./routes/advExport');
const { initPredictionTables }     = require('./prediction/predictionService');
const { initSmartRetryTables }     = require('./smartretry/smartRetryService');
const aiComposerRoutes             = require('./routes/aiComposer');
const predictionRoutes             = require('./routes/prediction');
const smartRetryRoutes             = require('./routes/smartRetry');
const { initMarketplaceTables }  = require('./marketplace/marketplaceService');
const { initDebuggerTables }     = require('./webhookdebugger/debuggerService');
const collabRoutes               = require('./routes/collab');
const marketplaceRoutes          = require('./routes/marketplace');
const webhookDebuggerRoutes      = require('./routes/webhookDebugger');
const { initWorkspaceTables }   = require('./workspace/workspaceService');
const customMetricsRoutes       = require('./routes/customMetrics');
const workspaceRoutes           = require('./routes/workspaces');
const { initPipelineTables } = require('./inboundpipeline/pipelineService');
const pluginRoutes           = require('./routes/plugins');
const pipelineRoutes         = require('./routes/pipeline');
const { initThreadTables }   = require('./thread/threadService');
const inboxRoutes            = require('./routes/inbox');
const threadRoutes           = require('./routes/threads');
const { initSentimentTables} = require('./sentiment/sentimentService');
const sendTimeRoutes         = require('./routes/sendTime');
const sentimentRoutes        = require('./routes/sentiment');
const { initSlaTables }      = require('./sla/slaService');
const graphqlRoutes          = require('./routes/graphql');
const gdprRoutes             = require('./routes/gdpr');
const slaRoutes              = require('./routes/sla');
const { initAdvScheduleTables } = require('./advschedule/advScheduleService');
const templateVersionRoutes  = require('./routes/templateVersions');
const advScheduleRoutes      = require('./routes/advSchedule');
const { initSegmentTables }  = require('./segment/segmentService');
const sseSvc                 = require('./sse/sseService');
const digestRoutes           = require('./routes/digest');
const segmentRoutes          = require('./routes/segments');
const sseRoutes              = require('./routes/sse');
const { initSendRulesTables, registerWithEventBus: registerSendRules } = require('./sendrules/sendRulesService');
const omnichannelRoutes   = require('./routes/omnichannel');
const sendRulesRoutes     = require('./routes/sendRules');
const { initRouterTables }   = require('./providerrouter/providerRouter');
const { initSearchTables }   = require('./search/searchService');
const centerRoutes           = require('./routes/center');
const providerRouterRoutes   = require('./routes/providerRouter');
const searchRoutes           = require('./routes/search');
const { initBillingTables }  = require('./billing/billingService');
const deliveryRoutes         = require('./routes/delivery');
const billingRoutes          = require('./routes/billing');
const { perKeyRateLimit }        = require('./middlewares/perKeyRateLimit');
const auditRoutes                = require('./routes/audit');
const healthzRoutes              = require('./routes/healthz');
const { initPersonalizationTables } = require('./personalization/personalizationService');
const { initFlowTables }         = require('./flow/flowService');
const failoverRoutes             = require('./routes/failover');
const personalizationRoutes      = require('./routes/personalization');
const flowRoutes                 = require('./routes/flows');
const { setupEventHandlers }     = require('./eventbus/setupHandlers');
const analyticsRoutes            = require('./routes/analytics');
const { initQuotaTables }        = require('./quota/quotaService');
const subscriptionRoutes         = require('./routes/subscriptions');
const quotaRoutes                = require('./routes/quota');
const { initRetryRuleTables }       = require('./retry/retryRuleService');
const outboundWebhookRoutes         = require('./routes/outboundWebhooks');
const retryRuleRoutes               = require('./routes/retryRules');

const app        = express();
const httpServer = http.createServer(app);
const PORT       = process.env.PORT || 3000;

// ── 디렉토리 생성
['logs','data','data/uploads'].forEach(d => {
  const p = path.join(__dirname, '..', d);
  if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
});

// ── DB 초기화
try { initTenantTables(); } catch (err) { logger.warn('[Init] initTenantTables 실패', { error: err.message }); }
try { const db = require('./db/database'); if (typeof initV9Tables === 'function') initV9Tables(db); } catch {}
try { initContactTables(); } catch (err) { logger.warn('[Init] initContactTables 실패', { error: err.message }); }
try { initAbTestTables(); } catch (err) { logger.warn('[Init] initAbTestTables 실패', { error: err.message }); }
try { initOutboundWebhookTables(); } catch (err) { logger.warn('[Init] initOutboundWebhookTables 실패', { error: err.message }); }
try { initSubscriptionTables(); } catch (err) { logger.warn('[Init] initSubscriptionTables 실패', { error: err.message }); }
try { initAnalyticsTables(); } catch (err) { logger.warn('[Init] initAnalyticsTables 실패', { error: err.message }); }
try { initFailoverTables(); } catch (err) { logger.warn('[Init] initFailoverTables 실패', { error: err.message }); }
try { initAuditTables(); } catch (err) { logger.warn('[Init] initAuditTables 실패', { error: err.message }); }
try { initDeliveryTables(); } catch (err) { logger.warn('[Init] initDeliveryTables 실패', { error: err.message }); }
try { initCenterTables(); }  catch (err) { logger.warn('[Init] initCenterTables 실패', { error: err.message }); }
try { initOmnichannelTables(); } catch (err) { logger.warn('[Init] initOmnichannelTables 실패', { error: err.message }); }
try { initDigestTables(); }  catch (err) { logger.warn('[Init] initDigestTables 실패', { error: err.message }); }
try { initVersionTables(); }    catch (err) { logger.warn('[Init] initVersionTables 실패', { error: err.message }); }
try { initGdprTables(); }      catch (err) { logger.warn('[Init] initGdprTables 실패', { error: err.message }); }
try { initSendTimeTables(); }  catch (err) { logger.warn('[Init] initSendTimeTables 실패', { error: err.message }); }
try { initInboxTables(); }     catch (err) { logger.warn('[Init] initInboxTables 실패', { error: err.message }); }
try { initPluginTables(); }         catch (err) { logger.warn('[Init] initPluginTables 실패', { error: err.message }); }
try { initCustomMetricsTables(); }  catch (err) { logger.warn('[Init] initCustomMetricsTables 실패', { error: err.message }); }
try { initCollabTables(); }          catch (err) { logger.warn('[Init] initCollabTables 실패', { error: err.message }); }
try { initAiComposerTables(); }      catch (err) { logger.warn('[Init] initAiComposerTables 실패', { error: err.message }); }
try { initStreamingTables(); }       catch (err) { logger.warn('[Init] initStreamingTables 실패', { error: err.message }); }
try { initContactImportTables(); }   catch (err) { logger.warn('[Init] initContactImportTables 실패', { error: err.message }); }
try { initGatewayTables(); }          catch (err) { logger.warn('[Init] initGatewayTables 실패', { error: err.message }); }
try { initCampaignBuilderTables(); }  catch (err) { logger.warn('[Init] initCampaignBuilderTables 실패', { error: err.message }); }
try { initCalendarTables(); }         catch (err) { logger.warn('[Init] initCalendarTables 실패', { error: err.message }); }
try { initBillingV2Tables(); }        catch (err) { logger.warn('[Init] initBillingV2Tables 실패', { error: err.message }); }
try { initRuleDslTables(); }          catch (err) { logger.warn('[Init] initRuleDslTables 실패', { error: err.message }); }
try { initSimulatorTables(); }        catch (err) { logger.warn('[Init] initSimulatorTables 실패', { error: err.message }); }
try { initWidgetTables(); }           catch (err) { logger.warn('[Init] initWidgetTables 실패', { error: err.message }); }
try { initJourneyTables(); }          catch (err) { logger.warn('[Init] initJourneyTables 실패', { error: err.message }); }
try { initAbAnalyticsTables(); }      catch (err) { logger.warn('[Init] initAbAnalyticsTables 실패', { error: err.message }); }
try { initRateLimitV2Tables(); }     catch (err) { logger.warn('[Init] initRateLimitV2Tables 실패', { error: err.message }); }
try { initFormBuilderTables(); }     catch (err) { logger.warn('[Init] initFormBuilderTables 실패', { error: err.message }); }
try { initCenterV2Tables(); }        catch (err) { logger.warn('[Init] initCenterV2Tables 실패', { error: err.message }); }
try { createDefaultForms(); }        catch (err) { logger.warn('[Init] createDefaultForms 실패', { error: err.message }); }
try { initAdvExportTables(); }      catch (err) { logger.warn('[Init] initAdvExportTables 실패', { error: err.message }); }
try { initMonitorTables(); }        catch (err) { logger.warn('[Init] initMonitorTables 실패', { error: err.message }); }
try { initPredictionTables(); }      catch (err) { logger.warn('[Init] initPredictionTables 실패', { error: err.message }); }
try { initSmartRetryTables(); }      catch (err) { logger.warn('[Init] initSmartRetryTables 실패', { error: err.message }); }
try { initMarketplaceTables(); }    catch (err) { logger.warn('[Init] initMarketplaceTables 실패', { error: err.message }); }
try { initDebuggerTables(); }       catch (err) { logger.warn('[Init] initDebuggerTables 실패', { error: err.message }); }
try { initWorkspaceTables(); }      catch (err) { logger.warn('[Init] initWorkspaceTables 실패', { error: err.message }); }
try { seedBuiltinMetrics(); }       catch (err) { logger.warn('[Init] seedBuiltinMetrics 실패', { error: err.message }); }
try { initPipelineTables(); }  catch (err) { logger.warn('[Init] initPipelineTables 실패', { error: err.message }); }
try { createSamplePlugin(); }  catch (err) { logger.warn('[Init] createSamplePlugin 실패', { error: err.message }); }
try { initThreadTables(); }    catch (err) { logger.warn('[Init] initThreadTables 실패', { error: err.message }); }
try { initSentimentTables(); } catch (err) { logger.warn('[Init] initSentimentTables 실패', { error: err.message }); }
try { initSlaTables(); }       catch (err) { logger.warn('[Init] initSlaTables 실패', { error: err.message }); }
try { initAdvScheduleTables(); } catch (err) { logger.warn('[Init] initAdvScheduleTables 실패', { error: err.message }); }
try { initSegmentTables(); } catch (err) { logger.warn('[Init] initSegmentTables 실패', { error: err.message }); }
try { initSendRulesTables(); }   catch (err) { logger.warn('[Init] initSendRulesTables 실패', { error: err.message }); }
try { initRouterTables(); }  catch (err) { logger.warn('[Init] initRouterTables 실패', { error: err.message }); }
try { initSearchTables(); }  catch (err) { logger.warn('[Search] 테이블 초기화 실패', { error: err.message }); }
try { initBillingTables(); } catch (err) { logger.warn('[Init] initBillingTables 실패', { error: err.message }); }
try { initPersonalizationTables(); } catch (err) { logger.warn('[Init] initPersonalizationTables 실패', { error: err.message }); }
try { initFlowTables(); } catch (err) { logger.warn('[Init] initFlowTables 실패', { error: err.message }); }
try { initQuotaTables(); } catch (err) { logger.warn('[Init] initQuotaTables 실패', { error: err.message }); }
try { initRetryRuleTables(); } catch (err) { logger.warn('[Init] initRetryRuleTables 실패', { error: err.message }); }

// ── 미들웨어
app.use(express.json({
  limit: '10mb',
  // 외부에서 들어오는 웹훅은 서명 검증에 받은 그대로의 바이트가 필요하다
  verify: (req, res, buf) => { if (/^\/api\/(pipeline\/in|webhooks)\//.test(req.originalUrl || '')) req.rawBody = buf; },
}));
app.use(express.urlencoded({ extended: true }));
// 접근 로그. ?api_key=... (SSE 처럼 헤더를 못 쓰는 경우)가 로그에 남지 않게 가린다.
morgan.token('safe-url', (req) => (req.originalUrl || req.url).replace(/([?&]api_key=)[^&]*/gi, '$1***'));
app.use(morgan(':remote-addr - :remote-user [:date[clf]] ":method :safe-url HTTP/:http-version" :status :res[content-length] ":referrer" ":user-agent"',
  { stream: { write: m => logger.info(m.trim()) } }));
app.use(httpMetricsMiddleware);
app.use(localeMiddleware);
app.use(tenantMiddleware);
app.use(tenantContext.middleware);   // 이후의 저장소 호출이 요청의 테넌트로 한정된다
// 테넌트는 인증(헤더·키)으로만 정한다. 본문이나 쿼리에 실린 tenantId 는 버린다.
// (많은 라우트가 { tenantId: req.tenantId, ...req.body } 형태라 그대로 두면 본문 값이 이긴다.)
app.use((req, res, next) => {
  for (const src of [req.body, req.query]) {
    if (src && typeof src === 'object' && !Array.isArray(src)) { delete src.tenantId; delete src.tenant_id; }
  }
  next();
});

app.use(require('./middlewares/bodyShape'));
// API 게이트웨이 통계: 라우트별 호출 수·오류 수·응답 시간 (GATEWAY_METRICS=false 로 끔)
app.use(require('./apigateway/gatewayService').metricsMiddleware());

// 많은 라우트가 catch (err) 에서 err.message 를 그대로 응답에 싣는다. DB 내부 문구(테이블·컬럼 이름,
// 제약 조건)가 밖으로 나가지 않도록 응답 직전에 한 번 걸러 일반 문구로 바꾸고, 원문은 로그에 남긴다.
const INTERNAL_ERROR_TEXT = /constraint failed|SQLITE_|no such (column|table)|datatype mismatch|syntax error|Too (few|many) parameter|can only bind/i;
app.use((req, res, next) => {
  const json = res.json.bind(res);
  res.json = (body) => {
    if (body && typeof body === 'object' && res.statusCode >= 400) {
      for (const key of ['message', 'error']) {
        if (typeof body[key] === 'string' && INTERNAL_ERROR_TEXT.test(body[key])) {
          logger.warn('내부 오류 문구를 응답에서 가림', { method: req.method, path: req.path, status: res.statusCode, original: body[key] });
          body = { ...body, [key]: /NOT NULL|constraint/i.test(body[key]) ? '필수 값이 빠졌거나 형식이 올바르지 않습니다' : '요청을 처리할 수 없습니다' };
        }
      }
    }
    return json(body);
  };
  next();
});

// 쿼리 값 정리. 핸들러들은 쿼리 값을 문자열로 가정하고 곧바로 SQL 에 바인딩하거나 parseInt 한다.
//   - ?status[]=x, ?a[b]=c 처럼 배열·객체로 들어온 값은 문자열 하나로 줄이거나 버린다 (바인딩 오류 방지)
//   - limit·offset·page·days 같은 숫자 항목이 숫자가 아니거나 음수이면 버려서 기본값이 쓰이게 한다
const NUMERIC_QUERY = new Set(['limit', 'offset', 'page', 'pageSize', 'perPage', 'size', 'days', 'hours', 'minutes', 'months', 'weeks', 'top', 'n', 'count', 'window', 'threshold', 'minSends', 'min', 'max']);
const MAX_LIMIT = 10000;
app.use((req, res, next) => {
  const q = req.query;
  if (q && typeof q === 'object') {
    for (const key of Object.keys(q)) {
      let v = q[key];
      if (Array.isArray(v)) v = v.filter(x => typeof x === 'string').pop();
      if (typeof v !== 'string') { delete q[key]; continue; }
      if (NUMERIC_QUERY.has(key)) {
        const n = Number(v);
        if (v.trim() === '' || !Number.isFinite(n) || n < 0) { delete q[key]; continue; }
        if (key === 'limit' && n > MAX_LIMIT) v = String(MAX_LIMIT);
      }
      q[key] = v;
    }
  }
  next();
});
app.use('/api/', rateLimit({
  // IP 당 분당 요청 수. 프록시 뒤에서 여러 사용자가 한 IP 로 보이면 RATE_LIMIT_PER_MINUTE 로 올린다.
  windowMs: 60000, max: parseInt(process.env.RATE_LIMIT_PER_MINUTE, 10) || 300,
  message: { success: false, message: '요청이 너무 많습니다' },
}));

// ── Swagger
app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec, {
  customSiteTitle: 'Notification API v13 Docs',
  customCss: '.swagger-ui .topbar{background:#151827}',
  swaggerOptions: { persistAuthorization: true, displayRequestDuration: true },
}));
app.get('/api/docs.json', (req, res) => res.json(swaggerSpec));

// ── 추적 픽셀/링크 (인증 없음)
app.use('/track', trackingRoutes);

// ── Prometheus
app.use('/metrics', metricsRoutes);

// ── API 라우터
app.use('/api/sms',       smsRoutes);
app.use('/api/email',     emailRoutes);
app.use('/api/kakao',     kakaoRoutes);
app.use('/api/i18n',      i18nRoutes);
app.use('/api/export',    exportRoutes);
app.use('/api/tenants',   tenantRoutes);
app.use('/api/tracking',  requireApiKey('admin'), trackingRoutes);
app.use('/api/broadcast', broadcastRoutes);
app.use('/api/contacts',  contactRoutes);
app.use('/api/ab',        abRoutes);
app.use('/api/ab',        abExtraRoutes);   // abRoutes 에 없는 경로만 여기로 넘어온다
app.use('/api/outbound-webhooks', outboundWebhookRoutes);
app.use('/api/subscriptions',    subscriptionRoutes);
app.use('/api/analytics',        analyticsRoutes);
app.use('/api/failover',         failoverRoutes);
app.use('/api/personalization',  personalizationRoutes);
app.use('/api/flows',            flowRoutes);
app.use('/api/audit',            auditRoutes);
app.use('/api/delivery',         deliveryRoutes);
app.use('/api/billing',          billingRoutes);
app.use('/api/center',           centerRoutes);
app.use('/api/providers',        providerRouterRoutes);
app.use('/api/search',           searchRoutes);
app.use('/api/omnichannel',      omnichannelRoutes);
app.use('/api/send-rules',       sendRulesRoutes);
app.use('/api/digest',           digestRoutes);
app.use('/api/segments',         segmentRoutes);
app.use('/api/sse',              sseRoutes);
app.use('/api/template-versions', templateVersionRoutes);
app.use('/api/adv-schedule',      advScheduleRoutes);
app.use('/api/quota',            quotaRoutes);
app.use('/api/retry-rules',       retryRuleRoutes);
app.use('/api/templates', requireApiKey('admin'), templateRoutes);
app.use('/api/logs',      requireApiKey('admin'), logRoutes);
app.use('/api/webhooks',  webhookRoutes);
app.use('/api/schedule',  requireApiKey('sms'),   scheduleRoutes);
app.use('/api/blocklist', requireApiKey('admin'), blockRoutes);
app.use('/api/keys',      apiKeyRoutes);
app.use('/api/reports',   requireApiKey('admin'), reportRoutes);
app.use('/api/queue',     queueRoutes);
app.use('/api/metrics',   metricsRoutes);

// ── v21~v33 라우트 (각 라우터가 내부에서 requireApiKey로 인증)
app.use('/healthz',             healthzRoutes);
// GraphQL: 플레이그라운드 HTML만 공개, 쿼리 엔드포인트는 admin 키 필요
app.use('/api/graphql', (req, res, next) =>
  (req.method === 'GET' && req.path === '/playground') ? next() : requireApiKey('admin')(req, res, next),
  graphqlRoutes);
app.use('/api/gdpr',            gdprRoutes);
app.use('/api/sla',             slaRoutes);
app.use('/api/send-time',       sendTimeRoutes);
app.use('/api/sentiment',       sentimentRoutes);
app.use('/api/inbox',           inboxRoutes);
app.use('/api/threads',         threadRoutes);
app.use('/api/plugins',         pluginRoutes);
app.use('/api/pipeline',        pipelineRoutes);
app.use('/api/custom-metrics',  customMetricsRoutes);
app.use('/api/workspaces',      workspaceRoutes);
app.use('/api/collab',          collabRoutes);
app.use('/api/marketplace',     marketplaceRoutes);
app.use('/api/webhook-debug',   webhookDebuggerRoutes);
app.use('/api/ai-composer',     aiComposerRoutes);
app.use('/api/prediction',      predictionRoutes);
app.use('/api/smart-retry',     smartRetryRoutes);
app.use('/api/streaming',       streamingRoutes);
app.use('/api/adv-export',      advExportRouter);
app.use('/api/sys-monitor',     sysMonitorRouter);
app.use('/api/contact-import',  contactImportRoutes);
app.use('/api/forms',           formsRouter);
app.use('/api/ncv2',            notifV2Router);
app.use('/api/gateway',         apiGatewayRoutes);
app.use('/api/rl',              rateLimitV2Routes);
app.use('/api/campaigns',       campaignBuilderRoutes);
app.use('/api/journey',         journeyRouter);
app.use('/api/ab-analytics',    abAnalyticsRouter);
app.use('/api/calendar',        contentCalendarRoutes);
app.use('/api/simulator',       simulatorRouter);
app.use('/api/widgets',         widgetEngineRouter);
app.use('/api/billing-v2',      billingV2Routes);
app.use('/api/dsl',             ruleDslRouter);
app.use('/api/openapi',         openApiRouter);

// ── 정적 페이지
app.get('/admin',   (req, res) => res.sendFile(path.join(__dirname, 'admin/dashboard.html')));
app.get('/monitor', (req, res) => res.sendFile(path.join(__dirname, 'realtime/monitor.html')));

// ── 헬스체크
// 서버가 제공하는 기능 목록 (/ 와 /health 가 함께 쓴다)
const FEATURES = [
      'sms','email','kakao','templates','scheduled-jobs','blocklist',
      'webhooks','attachments','reports','sdk','swagger','websocket',
      'bull-queue','i18n','prometheus-metrics','csv-export','excel-export',
      'multi-tenant','email-tracking','broadcast-campaigns','contacts-groups',
      'ab-testing','dashboard-v2','ci-cd',
      'outbound-webhooks','retry-rules','sdk-v2',
      'subscription-manager','quota-management','email-designer',
      'event-bus','analytics','api-usage-stats',
      'failover-chain','personalization-engine','flow-automation',
      'audit-log','enhanced-health','per-key-rate-limit','sdk-v3',
      'delivery-report','billing-invoice','e2e-tests',
      'notification-center','provider-router','message-search',
      'omnichannel-send','send-rules-engine','home-dashboard',
      'digest-send','user-segmentation','realtime-sse',
      'template-versioning','advanced-scheduling',
      'graphql-api','gdpr-compliance','sla-monitoring',
      'send-time-optimization','sentiment-analysis','language-detection',
      'unified-inbox','message-threads','badge-push',
      'plugin-system','inbound-pipeline','admin-cli',
      'custom-metrics','multi-workspace','v25-final',
      'collab-alerts','template-marketplace','webhook-debugger',
      'ai-message-composer','engagement-prediction','smart-retry',
      'event-streaming','advanced-export','system-monitor',
      'contact-import-pipeline','dynamic-form-builder','notif-center-v2',
      'api-gateway','rate-limit-v2','v30-final',
      'campaign-automation','journey-map','ab-analytics-v2',
      'content-calendar','send-simulator','widget-engine',
      'billing-dashboard-v2','rule-dsl-engine','openapi-generator',
    ];
const VERSION = require('../package.json').version;

app.get('/health', async (req, res) => {
  const redisOk = await isRedisAvailable().catch(() => false);
  res.json({
    status: 'ok', version: VERSION, timestamp: new Date().toISOString(),
    redis: { available: redisOk },
    features: FEATURES,
  });
});

// ── 루트: 서버 소개와 주요 링크
app.get('/', (req, res) => {
  res.json({
    name: 'Notification Server',
    version: VERSION,
    features: FEATURES,
    links: {
      dashboard: '/admin', docs: '/api/docs', openapi: '/api/openapi/spec.json',
      graphql: '/api/graphql/playground', health: '/healthz/full',
    },
  });
});

app.use((req, res) => res.status(404).json({ success: false, message: `경로 없음: ${req.path}` }));
app.use((err, req, res, next) => {
  // 요청 쪽 잘못(깨진 JSON, 너무 큰 본문, 잘못된 URL 인코딩 등)은 4xx 로 그대로 답한다.
  const status = err.status || err.statusCode;
  if (status >= 400 && status < 500) {
    const message = err.type === 'entity.parse.failed' ? '요청 본문이 올바른 JSON 이 아닙니다'
      : err.type === 'entity.too.large' ? '요청 본문이 너무 큽니다' : (err.expose ? err.message : '잘못된 요청입니다');
    return res.status(status).json({ success: false, message });
  }
  // DB 제약 위반은 빠진 필수 값, 없는 대상 참조, 중복에서 온다.
  if (typeof err.code === 'string' && err.code.startsWith('SQLITE_CONSTRAINT')) {
    logger.warn('제약 위반', { method: req.method, path: req.path, error: err.message });
    if (err.code.includes('UNIQUE') || err.code.includes('PRIMARYKEY')) return res.status(409).json({ success: false, message: '이미 존재하는 값입니다' });
    if (err.code.includes('FOREIGNKEY')) return res.status(404).json({ success: false, message: '참조하는 대상을 찾을 수 없습니다' });
    return res.status(400).json({ success: false, message: '필수 값이 빠졌거나 형식이 올바르지 않습니다' });
  }
  // 서비스 계층은 입력 검증 실패를 new Error('… 필수') 로 알린다 (대부분의 라우트는 이를 잡아 400 으로 답한다).
  // 잡지 않은 라우트에서 올라온 것도 같은 뜻이므로 400 으로 답한다. TypeError 등 프로그램 오류는 500 그대로.
  if (err.constructor === Error && !err.code && err.message && err.message.length < 200) {
    return res.status(/없음|찾을 수 없/.test(err.message) ? 404 : 400).json({ success: false, message: err.message });
  }
  logger.error('서버 에러', { method: req.method, path: req.path, error: err.message, stack: err.stack });
  res.status(500).json({ success: false, message: '서버 내부 오류' });
});

// 이벤트 버스 핸들러 등록
try { setupEventHandlers(); } catch (err) { logger.warn('[EventBus] 핸들러 등록 실패', { error: err.message }); }
try { registerSendRules(); } catch (err) { logger.warn('[SendRules] 이벤트 연결 실패', { error: err.message }); }
try {
  const stSvc = require('./sendtime/sendTimeService');
  const eb    = require('./eventbus/eventBus');
  eb.register('email.open',  'sendtime-open',  p => { if (p.recipient) stSvc.recordEngagement(p.tenantId||'default', p.recipient, 'EMAIL', 'open'); });
  eb.register('email.click', 'sendtime-click', p => { if (p.recipient) stSvc.recordEngagement(p.tenantId||'default', p.recipient, 'EMAIL', 'click'); });
  eb.register('send.success','sendtime-send',  p => { if (p.recipient) stSvc.recordSend(p.tenantId||'default', p.recipient, p.channel||'EMAIL'); });
} catch {}
try { sseSvc.connectToEventBus(); } catch {}
try { autoLoadPlugins(app); } catch (e) { logger.warn('[Plugin] 자동 로드 실패', { error: e.message }); }
try { bridgeStreaming(); } catch (err) { logger.warn('[Init] bridgeStreaming 실패', { error: err.message }); }
try { connectJourney(); } catch (err) { logger.warn('[Init] connectJourney 실패', { error: err.message }); }
try { startMonitor(60000); } catch {}

if (process.env.NODE_ENV !== 'test') {
  // 시간이 되면 실행되어야 하는 기능들(고급 예약, 재발송, 다이제스트, 에스컬레이션 등)
  require('./background/backgroundJobs').start();
  initSocketServer(httpServer);
  httpServer.listen(PORT, async () => {
    const redisOk = await isRedisAvailable().catch(() => false);
    logger.info(`🚀 Notification Server v${VERSION} → http://localhost:${PORT}`);
    logger.info(`🎛  관리자 대시보드   → http://localhost:${PORT}/admin`);
    logger.info(`📡  실시간 모니터    → http://localhost:${PORT}/monitor`);
    logger.info(`📖  API 문서         → http://localhost:${PORT}/api/docs`);
    logger.info(`📈  Prometheus       → http://localhost:${PORT}/metrics`);
    logger.info(`🔧  큐 모드          → ${redisOk ? 'Bull Queue' : '직접 실행'}`);
    scheduler.start();
    startReportScheduler();
    if (redisOk && process.env.INLINE_WORKER !== 'false') {
      require('./queue/worker');
    }
  });
  const shutdown = async (sig) => {
    logger.info(`[${sig}] 종료`);
    scheduler.stop();
    require('./background/backgroundJobs').stop();
    const { closeAllQueues } = require('./queue/queueConfig');
    try { await closeAllQueues(); } catch (err) { logger.warn('[Queue] 종료 중 오류 (무시)', { error: err.message }); }
    httpServer.close(() => {
      // 공유 DB 연결을 정리한다 (WAL 을 본 파일에 합친 뒤 닫는다)
      try { require('./services/emailService').closeSmtp(); } catch { /* 무시 */ }
      try { require('./db/connection').closeShared(); } catch (err) { logger.warn('[DB] 종료 중 오류 (무시)', { error: err.message }); }
      process.exit(0);
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  // 예약 작업·이벤트 구독 등 요청 밖에서 난 Promise 거부로 서버가 내려가지 않게 기록만 한다.
  process.on('unhandledRejection', (reason) => {
    logger.error('처리되지 않은 Promise 거부', { error: reason && reason.message ? reason.message : String(reason), stack: reason && reason.stack });
  });
  process.on('SIGINT',  () => shutdown('SIGINT'));
}

module.exports = app;
