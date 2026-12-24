// sdk/examples.js
// SDK 사용 예제 모음

const NotificationClient = require('./NotificationClient');

const client = new NotificationClient({
  baseUrl: 'http://localhost:3000',
  apiKey:  'nk_your_api_key_here',
  // dryRun: true,   // 테스트 시 활성화
});

async function runExamples() {

  // ────────────────────────────────────────────
  // 1. 서버 상태 확인
  // ────────────────────────────────────────────
  const health = await client.health();
  console.log('서버 상태:', health.status);

  // ────────────────────────────────────────────
  // 2. SMS 단건 발송
  // ────────────────────────────────────────────
  const smsResult = await client.sms.send({
    to: '01012345678',
    content: '안녕하세요! 교육 신청이 완료되었습니다.',
  });
  console.log('SMS 발송:', smsResult.data.requestId);

  // ────────────────────────────────────────────
  // 3. 템플릿 생성 + SMS 발송
  // ────────────────────────────────────────────
  const tpl = await client.templates.create({
    name: 'edu_confirm',
    type: 'BOTH',
    subject: '{{name}}님, 교육 신청 완료',
    content: '{{name}}님! {{course}} 교육({{date}})이 신청되었습니다.',
    html: '<h2>{{name}}님 환영합니다</h2><p>{{course}} 교육이 {{date}}에 시작됩니다.</p>',
    variables: ['name', 'course', 'date'],
  });

  const vars = { name: '홍길동', course: '기록관리 기초', date: '2025-04-01' };

  await client.sms.sendTemplate({ to: '01012345678', template: tpl.data.id, variables: vars });
  await client.email.sendTemplate({
    to: 'user@archives.go.kr',
    template: 'edu_confirm',
    variables: vars,
    provider: 'smtp',
  });

  // ────────────────────────────────────────────
  // 4. 대량 SMS 발송
  // ────────────────────────────────────────────
  await client.sms.sendBulk({
    type: 'SMS',
    messages: [
      { to: '01011111111', content: '홍길동님 교육 안내입니다.' },
      { to: '01022222222', content: '이순신님 교육 안내입니다.' },
      { to: '01033333333', content: '강감찬님 교육 안내입니다.' },
    ],
  });

  // ────────────────────────────────────────────
  // 5. 예약 발송 (내일 오전 9시)
  // ────────────────────────────────────────────
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);

  await client.schedule.create({
    type: 'EMAIL',
    provider: 'smtp',
    recipient: 'user@archives.go.kr',
    template: 'edu_confirm',
    variables: vars,
    scheduledAt: tomorrow.toISOString(),
    retryMax: 3,
  });

  // ────────────────────────────────────────────
  // 6. 수신거부 관리
  // ────────────────────────────────────────────
  await client.blocklist.add({ address: '01099999999', channel: 'SMS', reason: 'user_request' });
  const checkResult = await client.blocklist.check('01099999999', 'SMS');
  console.log('수신거부 여부:', checkResult.data.blocked); // true

  await client.blocklist.remove({ address: '01099999999', channel: 'SMS' });

  // ────────────────────────────────────────────
  // 7. 발송 이력 조회
  // ────────────────────────────────────────────
  const logs = await client.logs.list({
    type: 'SMS', status: 'success',
    from: '2025-01-01', to: '2025-12-31',
    page: 1, limit: 10,
  });
  console.log(`발송 이력: ${logs.pagination.total}건`);

  // ────────────────────────────────────────────
  // 8. 리포트 발송
  // ────────────────────────────────────────────
  await client.reports.send({
    type: 'daily',
    recipients: ['admin@archives.go.kr'],
  });

  // ────────────────────────────────────────────
  // 9. Dry Run (실제 발송 없이 테스트)
  // ────────────────────────────────────────────
  const dryClient = new NotificationClient({
    baseUrl: 'http://localhost:3000',
    apiKey:  'nk_your_api_key_here',
    dryRun:  true,
  });
  const dryResult = await dryClient.sms.send({ to: '01012345678', content: 'Dry Run 테스트' });
  console.log('Dry Run:', dryResult.dry_run, dryResult.message);
}

runExamples().catch(console.error);
