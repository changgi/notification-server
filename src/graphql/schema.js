// src/graphql/schema.js  (v21)
// GraphQL 스키마 — 발송 이력, 템플릿, 분석, 구독 조회
'use strict';

const { buildSchema } = require('graphql');

const typeDefs = `
  scalar JSON
  scalar DateTime

  # ── 발송 로그 ──────────────────────────────────────────────────
  type SendLog {
    id:         Int!
    tenantId:   String
    channel:    String
    recipient:  String
    subject:    String
    status:     String
    provider:   String
    createdAt:  String
    metadata:   String
  }

  type SendLogPage {
    data:       [SendLog!]!
    total:      Int!
    page:       Int!
    totalPages: Int!
  }

  # ── 템플릿 ────────────────────────────────────────────────────
  type Template {
    id:        Int!
    tenantId:  String
    name:      String!
    channel:   String
    subject:   String
    body:      String
    createdAt: String
  }

  # ── 구독 ──────────────────────────────────────────────────────
  type Subscription {
    id:       Int!
    address:  String!
    channel:  String!
    category: String
    status:   String!
    optInAt:  String
    optOutAt: String
  }

  type SubscriptionStats {
    total:        Int
    active:       Int
    unsubscribed: Int
    bounced:      Int
    complained:   Int
  }

  # ── 분석 ──────────────────────────────────────────────────────
  type AnalyticsSummary {
    totalSent:      Int
    totalFailed:    Int
    totalOpens:     Int
    totalClicks:    Int
    openRate:       Float
    clickRate:      Float
    failRate:       Float
  }

  type ChannelStats {
    channel:    String!
    sent:       Int
    failed:     Int
    openRate:   Float
    clickRate:  Float
    failRate:   Float
  }

  type DailyTrend {
    date:   String!
    sent:   Int
    failed: Int
    opens:  Int
    clicks: Int
  }

  # ── 딜리버리 ──────────────────────────────────────────────────
  type DeliveryReport {
    messageId:   String
    channel:     String
    recipient:   String
    status:      String
    provider:    String
    sentAt:      String
    deliveredAt: String
    openedAt:    String
    failReason:  String
  }

  # ── 세그먼트 ──────────────────────────────────────────────────
  type Segment {
    id:           Int!
    name:         String!
    type:         String
    memberCount:  Int
    isActive:     Int
    lastComputed: String
  }

  # ── SLA ────────────────────────────────────────────────────────
  type SlaStatus {
    channel:         String!
    successRate:     Float
    avgDeliveryMs:   Float
    p99DeliveryMs:   Float
    incidentCount:   Int
    slaTarget:       Float
    compliant:       Boolean
  }

  # ── GDPR ──────────────────────────────────────────────────────
  type GdprRequest {
    id:         Int!
    type:       String!
    subject:    String!
    status:     String!
    createdAt:  String
    completedAt: String
  }

  # ── 쿼리 ──────────────────────────────────────────────────────
  type Query {
    # 발송 이력
    logs(tenantId: String, channel: String, status: String,
         recipient: String, page: Int, limit: Int): SendLogPage

    # 단건 로그
    log(id: Int!): SendLog

    # 템플릿
    templates(tenantId: String, channel: String): [Template!]!
    template(id: Int!): Template

    # 구독
    subscriptions(tenantId: String, channel: String, status: String,
                  page: Int, limit: Int): [Subscription!]!
    subscriptionStats(tenantId: String): SubscriptionStats

    # 분석
    analyticsSummary(tenantId: String, from: String, to: String): AnalyticsSummary
    analyticsChannels(tenantId: String, from: String, to: String): [ChannelStats!]!
    dailyTrend(tenantId: String, channel: String, last: Int): [DailyTrend!]!

    # 딜리버리
    deliveryReports(tenantId: String, channel: String, status: String,
                    page: Int, limit: Int): [DeliveryReport!]!

    # 세그먼트
    segments(tenantId: String): [Segment!]!
    segmentRecipients(id: Int!, tenantId: String): [String!]!

    # SLA
    slaStatus(tenantId: String): [SlaStatus!]!

    # GDPR
    gdprRequests(tenantId: String, page: Int, limit: Int): [GdprRequest!]!

    # 서버 상태
    serverInfo: String
  }

  # ── 뮤테이션 ──────────────────────────────────────────────────
  type SendResult {
    success:   Boolean!
    messageId: String
    message:   String
  }

  type Mutation {
    # 이메일 발송
    sendEmail(to: String!, subject: String!, html: String!,
              tenantId: String): SendResult

    # SMS 발송
    sendSms(to: String!, content: String!,
            tenantId: String): SendResult

    # 구독
    subscribe(address: String!, channel: String!,
              category: String, tenantId: String): Subscription

    unsubscribe(address: String!, channel: String!,
                category: String, tenantId: String): Subscription

    # 템플릿 생성
    createTemplate(name: String!, channel: String!,
                   subject: String, body: String!,
                   tenantId: String): Template

    # 세그먼트 계산
    computeSegment(id: Int!): Int

    # GDPR 삭제 요청
    gdprDeleteRequest(address: String!, reason: String,
                      tenantId: String): GdprRequest
  }
`;

module.exports = { typeDefs };
