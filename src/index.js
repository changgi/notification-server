// src/index.js (v33 - BillingV2 + RuleDSL + OpenAPIGen + Full Test Suite)
require('dotenv').config();
const http    = require('http');
const express = require('express');
const morgan  = require('morgan');
const rateLimit = require('express-rate-limit');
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

// ── 서비스
const { requireApiKey }         = require('./auth/apiKeyAuth');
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
try { initTenantTables(); } catch {}
try { const db = require('./db/database'); if (typeof initV9Tables === 'function') initV9Tables(db); } catch {}
try { initContactTables(); } catch {}
try { initAbTestTables(); } catch {}
try { initOutboundWebhookTables(); } catch {}
try { initSubscriptionTables(); } catch {}
try { initAnalyticsTables(); } catch {}
try { initFailoverTables(); } catch {}
try { initAuditTables(); } catch {}
try { initDeliveryTables(); } catch {}
try { initCenterTables(); }  catch {}
try { initOmnichannelTables(); } catch {}
try { initDigestTables(); }  catch {}
try { initVersionTables(); }    catch {}
try { initGdprTables(); }      catch {}
try { initSendTimeTables(); }  catch {}
try { initInboxTables(); }     catch {}
try { initPluginTables(); }         catch {}
try { initCustomMetricsTables(); }  catch {}
try { initCollabTables(); }          catch {}
try { initAiComposerTables(); }      catch {}
try { initStreamingTables(); }       catch {}
try { initContactImportTables(); }   catch {}
try { initGatewayTables(); }          catch {}
try { initCampaignBuilderTables(); }  catch {}
try { initCalendarTables(); }         catch {}
try { initBillingV2Tables(); }        catch {}
try { initRuleDslTables(); }          catch {}
try { initSimulatorTables(); }        catch {}
try { initWidgetTables(); }           catch {}
try { initJourneyTables(); }          catch {}
try { initAbAnalyticsTables(); }      catch {}
try { initRateLimitV2Tables(); }     catch {}
try { initFormBuilderTables(); }     catch {}
try { initCenterV2Tables(); }        catch {}
try { createDefaultForms(); }        catch {}
try { initAdvExportTables(); }      catch {}
try { initMonitorTables(); }        catch {}
try { initPredictionTables(); }      catch {}
try { initSmartRetryTables(); }      catch {}
try { initMarketplaceTables(); }    catch {}
try { initDebuggerTables(); }       catch {}
try { initWorkspaceTables(); }      catch {}
try { seedBuiltinMetrics(); }       catch {}
try { initPipelineTables(); }  catch {}
try { createSamplePlugin(); }  catch {}
try { initThreadTables(); }    catch {}
try { initSentimentTables(); } catch {}
try { initSlaTables(); }       catch {}
try { initAdvScheduleTables(); } catch {}
try { initSegmentTables(); } catch {}
try { initSendRulesTables(); }   catch {}
try { initRouterTables(); }  catch {}
try { initSearchTables(); }  catch {}
try { initBillingTables(); } catch {}
try { initPersonalizationTables(); } catch {}
try { initFlowTables(); } catch {}
try { initQuotaTables(); } catch {}
try { initRetryRuleTables(); } catch {}

// ── 미들웨어
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(morgan('combined', { stream: { write: m => logger.info(m.trim()) } }));
app.use(httpMetricsMiddleware);
app.use(localeMiddleware);
app.use(tenantMiddleware);
app.use('/api/', rateLimit({
  windowMs: 60000, max: 300,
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

// ── 정적 페이지
app.get('/admin',   (req, res) => res.sendFile(path.join(__dirname, 'admin/dashboard.html')));
app.get('/monitor', (req, res) => res.sendFile(path.join(__dirname, 'realtime/monitor.html')));

// ── 헬스체크
app.get('/health', async (req, res) => {
  const redisOk = await isRedisAvailable().catch(() => false);
  res.json({
    status: 'ok', version: '10.0.0', timestamp: new Date().toISOString(),
    redis: { available: redisOk },
    features: [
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
    ],
  });
});

app.use((req, res) => res.status(404).json({ success: false, message: `경로 없음: ${req.path}` }));
app.use((err, req, res, next) => {
  logger.error('서버 에러', { error: err.message });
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
try { bridgeStreaming(); } catch {}
try { connectJourney(); } catch {}
try { startMonitor(60000); } catch {}

if (process.env.NODE_ENV !== 'test') {
  initSocketServer(httpServer);
  httpServer.listen(PORT, async () => {
    const redisOk = await isRedisAvailable().catch(() => false);
    logger.info(`🚀 Notification Server v33 → http://localhost:${PORT}`);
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
    const { closeAllQueues } = require('./queue/queueConfig');
    await closeAllQueues();
    httpServer.close(() => process.exit(0));
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT',  () => shutdown('SIGINT'));
}

module.exports = app;
