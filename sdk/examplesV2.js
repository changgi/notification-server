// sdk/examplesV2.js  (v11)
// SDK v2 사용 예시
'use strict';

const NotificationClientV2 = require('./NotificationClientV2');

const client = new NotificationClientV2({
  baseUrl : 'http://localhost:3000',
  apiKey  : 'your-api-key-here',
  tenantId: 'default',
});

async function main() {

  // ────────────────────────────────────────────────────────────────
  // 1. 발신 웹훅 등록 & 테스트
  // ────────────────────────────────────────────────────────────────
  console.log('\n── 1. 발신 웹훅 ──');
  const wh = await client.outboundWebhooks.create({
    name       : '발송 결과 알림',
    url        : 'https://webhook.site/your-uuid',
    events     : ['send.success', 'send.failed', 'open', 'click'],
    retryCount : 3,
    timeoutMs  : 5000,
  });
  // 발급된 비밀값은 로그에 남기지 않는다 — 이 응답에서 한 번만 확인하고 안전한 곳에 보관한다
  console.log('웹훅 생성:', wh.data.id, '/ 발급된 비밀값은 응답에서 한 번만 보입니다');

  // 테스트 전송
  try {
    const testResult = await client.outboundWebhooks.test(wh.data.id);
    console.log('테스트 전송 성공:', testResult);
  } catch (e) {
    console.log('테스트 전송 실패 (수신 서버 필요):', e.message);
  }

  // 웹훅 목록
  const whs = await client.outboundWebhooks.list();
  console.log('웹훅 수:', whs.data.length);


  // ────────────────────────────────────────────────────────────────
  // 2. 재발송 규칙 설정
  // ────────────────────────────────────────────────────────────────
  console.log('\n── 2. 재발송 규칙 ──');

  // SMS 실패 → 즉시 재시도
  const smsRetry = await client.retryRules.create({
    name          : 'SMS 실패 즉시 재발송',
    triggerChannel: 'SMS',
    action        : 'retry_same',
    delaySeconds  : 0,
    maxAttempts   : 2,
    priority      : 10,
  });
  console.log('SMS 재발송 규칙 생성:', smsRetry.data.id);

  // 이메일 실패 → 60초 후 SMS 폴백
  const emailFallback = await client.retryRules.create({
    name            : '이메일 실패 → SMS 폴백',
    triggerChannel  : 'EMAIL',
    action          : 'fallback',
    fallbackChannel : 'SMS',
    delaySeconds    : 60,
    maxAttempts     : 1,
    priority        : 20,
  });
  console.log('이메일 폴백 규칙 생성:', emailFallback.data.id);

  // 규칙 목록 + 통계
  const stats = await client.retryRules.stats();
  console.log('재발송 규칙 통계:', stats.data);


  // ────────────────────────────────────────────────────────────────
  // 3. 연락처 & 그룹 관리
  // ────────────────────────────────────────────────────────────────
  console.log('\n── 3. 연락처 & 그룹 ──');

  const c1 = await client.contacts.upsert({ address: 'user1@example.com', channel: 'EMAIL', name: '홍길동' });
  const c2 = await client.contacts.upsert({ address: '01012345678',        channel: 'SMS',   name: '이순신' });
  console.log('연락처 생성:', c1.data.id, c2.data.id);

  const grp = await client.contacts.createGroup({ name: '4월 교육 대상자', description: '2026년 4월 교육 신청자' });
  console.log('그룹 생성:', grp.data.id);

  await client.contacts.addMembers(grp.data.id, [c1.data.id]);
  console.log('그룹 멤버 추가 완료');

  const recipients = await client.contacts.getRecipients(grp.data.id);
  console.log('그룹 수신자:', recipients.count, '명');


  // ────────────────────────────────────────────────────────────────
  // 4. A/B 테스트 생성 & 실행
  // ────────────────────────────────────────────────────────────────
  console.log('\n── 4. A/B 테스트 ──');

  const ab = await client.abTest.create({
    name        : '4월 교육 공지 제목 A/B',
    winnerMetric: 'open',
    variants    : [
      { name: 'A', subject: '[긴급] 4월 교육 안내', content: '안녕하세요. 4월 교육을 안내드립니다.', splitPct: 50 },
      { name: 'B', subject: '4월 교육 일정 공지',           content: '4월 교육 일정을 공지합니다.',         splitPct: 50 },
    ],
  });
  console.log('A/B 테스트 생성:', ab.data.id);

  // 상태 변경
  await client.abTest.setStatus(ab.data.id, 'running');
  console.log('테스트 상태: running');

  // 승자 판정 (발송 후)
  const winner = await client.abTest.winner(ab.data.id);
  console.log('승자:', winner.data?.name || '(데이터 없음)');


  // ────────────────────────────────────────────────────────────────
  // 5. A/B 테스트 + 그룹 파이프라인 (원스톱)
  // ────────────────────────────────────────────────────────────────
  console.log('\n── 5. A/B 파이프라인 ──');
  try {
    const pipeline = await client.runAbTestPipeline({
      name        : '파이프라인 테스트',
      winnerMetric: 'click',
      variants    : [
        { name: '안내형', subject: '교육 안내드립니다', content: '교육 A',  splitPct: 60 },
        { name: '강조형', subject: '[필독] 교육 공지', content: '교육 B',  splitPct: 40 },
      ],
      groupIds: [grp.data.id],
      channel : 'EMAIL',
    });
    console.log('파이프라인 결과:', pipeline);
  } catch (e) {
    console.log('파이프라인 (수신자 필요):', e.message);
  }


  // ────────────────────────────────────────────────────────────────
  // 6. 발송 이력 & 리포트
  // ────────────────────────────────────────────────────────────────
  console.log('\n── 6. 이력 & 리포트 ──');
  const logs = await client.getLogs({ channel: 'EMAIL', limit: 5 });
  console.log('최근 이메일 발송:', logs.data?.length || 0, '건');

  const report = await client.getReport({
    from: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
    to  : new Date().toISOString().slice(0, 10),
  });
  console.log('주간 리포트:', report.data);


  // ────────────────────────────────────────────────────────────────
  // 7. 재발송 실행 이력 조회
  // ────────────────────────────────────────────────────────────────
  console.log('\n── 7. 재발송 실행 이력 ──');
  const execs = await client.retryRules.allExecs({ status: 'pending' });
  console.log('대기 중인 재발송:', execs.pagination?.total || 0, '건');

  console.log('\n✅ SDK v2 예시 완료');
}

main().catch(console.error);
