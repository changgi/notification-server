// tests/api.test.js
// 주요 REST 엔드포인트 통합 테스트. 외부 발송(SMS·이메일·카카오)만 목으로 대체하고
// DB·인증·라우팅은 실제 코드를 쓴다. 환경 준비는 tests/helpers/setupEnv.js.

// DB는 목을 쓰지 않는다. tests/helpers/setupEnv.js 가 임시 파일을 지정하고
// 서버가 실제 스키마를 만든다.

jest.mock('../src/services/smsService',   () => ({
  sendSms:      jest.fn().mockResolvedValue({ messageId:'sms-001',success:true }),
  sendSmsBulk:  jest.fn().mockResolvedValue({ requestId:'bulk-001',success:true }),
  getSmsStatus: jest.fn().mockResolvedValue({ status:'COMPLETED' }),
}));
jest.mock('../src/services/emailService', () => ({ sendEmail:    jest.fn().mockResolvedValue({ messageId:'email-001',success:true }) }));
jest.mock('../src/kakao/kakaoService',    () => ({ sendAlimtalk: jest.fn().mockResolvedValue({ messageId:'kakao-001',success:true }) }));
jest.mock('../src/realtime/socketServer', () => ({
  initSocketServer:jest.fn(),emitSendLog:jest.fn(),emitStatsNow:jest.fn(),emitSendUpdate:jest.fn()
}));
jest.mock('../src/reports/reportService', () => ({ startReportScheduler:jest.fn() }));
jest.mock('../src/alerts/alertService',   () => ({ recordFailure:jest.fn(),sendCriticalAlert:jest.fn() }));
jest.mock('../src/metrics/metricsService',() => ({
  httpMetricsMiddleware:(req,_,next)=>next(),recordSend:jest.fn(),updateGauges:jest.fn()
}));

const request = require('supertest');
const app     = require('../src/index');
const { sendSms } = require('../src/services/smsService');
const AUTH    = { Authorization:`Bearer ${process.env.MASTER_API_KEY}` };

// ── 헬스체크
describe('GET /health', () => {
  test('200 + ok', async () => {
    const r = await request(app).get('/health');
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('ok');
    expect(Array.isArray(r.body.features)).toBe(true);
  });
});

// ── SMS
describe('/api/sms/send', () => {
  test('정상 발송', async () => {
    const r = await request(app).post('/api/sms/send').set(AUTH)
      .send({ to:'01012345678', content:'테스트', type:'SMS' });
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
    expect(r.body.data.logId).toBeGreaterThan(0);
  });
  test('Dry Run', async () => {
    const r = await request(app).post('/api/sms/send?dry_run=true').set(AUTH)
      .send({ to:'01099999999', content:'드라이런' });
    expect(r.status).toBe(200);
    expect(r.body.dryRun).toBe(true);
    expect(sendSms).not.toHaveBeenCalledWith(expect.objectContaining({ to:'01099999999' }));
  });
  test('인증 없음 → 401', async () => {
    const r = await request(app).post('/api/sms/send').send({ to:'01012345678',content:'내용' });
    expect(r.status).toBe(401);
  });
  test('수신번호 누락 → 400', async () => {
    const r = await request(app).post('/api/sms/send').set(AUTH).send({ content:'내용' });
    expect(r.status).toBe(400);
  });
  test('내용 누락 → 400', async () => {
    const r = await request(app).post('/api/sms/send').set(AUTH).send({ to:'01012345678' });
    expect(r.status).toBe(400);
  });
});

describe('/api/sms/send-bulk', () => {
  test('대량 5건 발송', async () => {
    const r = await request(app).post('/api/sms/send-bulk').set(AUTH)
      .send({ messages: Array.from({length:5},(_,i)=>({ to:`0101234000${i}`,content:`대량${i}` })) });
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
  });
  test('1001건 초과 → 400', async () => {
    const r = await request(app).post('/api/sms/send-bulk').set(AUTH)
      .send({ messages: Array.from({length:1001},(_,i)=>({ to:`0100000${i}`,content:'내용' })) });
    expect(r.status).toBe(400);
  });
});

// ── 이메일
describe('/api/email/send', () => {
  test('SMTP 발송', async () => {
    const r = await request(app).post('/api/email/send').set(AUTH)
      .send({ to:'test@example.com',subject:'테스트',text:'내용',provider:'smtp' });
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
  });
  test('수신자 없음 → 400', async () => {
    const r = await request(app).post('/api/email/send').set(AUTH).send({ subject:'제목',text:'내용' });
    expect(r.status).toBe(400);
  });
  test('제목 없음 → 400', async () => {
    const r = await request(app).post('/api/email/send').set(AUTH).send({ to:'a@b.com',text:'내용' });
    expect(r.status).toBe(400);
  });
});

// ── 카카오
describe('/api/kakao/alimtalk', () => {
  test('알림톡 발송', async () => {
    const r = await request(app).post('/api/kakao/alimtalk').set(AUTH)
      .send({ to:'01012345678',templateCode:'EDU_WELCOME',variables:{} });
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
  });
  test('수신번호 없음 → 400', async () => {
    const r = await request(app).post('/api/kakao/alimtalk').set(AUTH).send({ templateCode:'EDU' });
    expect(r.status).toBe(400);
  });
});

// ── 템플릿
describe('/api/templates', () => {
  let tplId;
  test('생성', async () => {
    const r = await request(app).post('/api/templates').set(AUTH)
      .send({ name:`tpl_${Date.now()}`,type:'SMS',content:'안녕 {{name}}님' });
    expect(r.status).toBe(201);
    tplId = r.body.data.id;
  });
  test('목록', async () => {
    const r = await request(app).get('/api/templates').set(AUTH);
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.data)).toBe(true);
  });
  test('단건', async () => {
    const r = await request(app).get(`/api/templates/${tplId}`).set(AUTH);
    expect(r.status).toBe(200);
    expect(r.body.data.id).toBe(tplId);
  });
  test('삭제', async () => {
    const r = await request(app).delete(`/api/templates/${tplId}`).set(AUTH);
    expect(r.status).toBe(200);
  });
  test('없는 ID 삭제 → 404', async () => {
    const r = await request(app).delete('/api/templates/999999').set(AUTH);
    expect(r.status).toBe(404);
  });
});

// ── 발송 이력
describe('GET /api/logs', () => {
  beforeAll(async () => {
    await request(app).post('/api/sms/send').set(AUTH).send({ to:'01011110000',content:'이력1' });
    await request(app).post('/api/sms/send').set(AUTH).send({ to:'01022220000',content:'이력2' });
  });
  test('목록', async () => {
    const r = await request(app).get('/api/logs').set(AUTH);
    expect(r.status).toBe(200);
    expect(r.body.data.length).toBeGreaterThan(0);
  });
  test('type 필터', async () => {
    const r = await request(app).get('/api/logs?type=SMS').set(AUTH);
    expect(r.body.data.every(l=>l.type==='SMS')).toBe(true);
  });
  test('페이지네이션', async () => {
    const r = await request(app).get('/api/logs?page=1&limit=2').set(AUTH);
    expect(r.body.pagination).toBeDefined();
    expect(r.body.data.length).toBeLessThanOrEqual(2);
  });
});

// ── 수신거부
describe('/api/blocklist', () => {
  test('등록', async () => {
    const r = await request(app).post('/api/blocklist').set(AUTH)
      .send({ address:'block@example.com',channel:'EMAIL',reason:'테스트' });
    expect(r.status).toBe(201);
  });
  test('목록', async () => {
    const r = await request(app).get('/api/blocklist').set(AUTH);
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.data)).toBe(true);
  });
  test('해제', async () => {
    const r = await request(app).delete('/api/blocklist').set(AUTH)
      .send({ address:'block@example.com',channel:'EMAIL' });
    expect(r.status).toBe(200);
  });
  test('address 없음 → 400', async () => {
    const r = await request(app).post('/api/blocklist').set(AUTH).send({ channel:'SMS' });
    expect(r.status).toBe(400);
  });
});

// ── API Keys
describe('/api/keys', () => {
  let keyId, keyValue;
  test('발급', async () => {
    const r = await request(app).post('/api/keys').set(AUTH)
      .send({ name:'test-key',scopes:'sms',rateLimit:60 });
    expect(r.status).toBe(201);
    expect(r.body.data.key).toMatch(/^nk_/);
    keyId = r.body.data.id; keyValue = r.body.data.key;
  });
  test('목록', async () => {
    const r = await request(app).get('/api/keys').set(AUTH);
    expect(r.body.data.some(k=>k.id===keyId)).toBe(true);
  });
  test('발급된 키로 SMS 발송', async () => {
    const r = await request(app).post('/api/sms/send')
      .set({ Authorization:`Bearer ${keyValue}` })
      .send({ to:'01099990000',content:'새키테스트' });
    expect(r.status).toBe(200);
  });
  test('폐기', async () => {
    const r = await request(app).delete(`/api/keys/${keyId}`).set(AUTH);
    expect(r.status).toBe(200);
  });
  test('폐기된 키 → 401', async () => {
    const r = await request(app).post('/api/sms/send')
      .set({ Authorization:`Bearer ${keyValue}` })
      .send({ to:'01099990000',content:'폐기키' });
    expect(r.status).toBe(401);
  });
});

// ── 브로드캐스트
describe('/api/broadcast', () => {
  let cid;
  test('생성', async () => {
    const r = await request(app).post('/api/broadcast').set(AUTH)
      .send({ name:'API 캠페인',type:'SMS',content:'안녕 {{name}}님' });
    expect(r.status).toBe(201);
    cid = r.body.data.id;
  });
  test('목록', async () => {
    const r = await request(app).get('/api/broadcast').set(AUTH);
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.data)).toBe(true);
  });
  test('수신자 등록', async () => {
    const r = await request(app).post(`/api/broadcast/${cid}/recipients`).set(AUTH)
      .send({ recipients:[{ recipient:'01011111111',variables:{name:'홍길동'} }] });
    expect(r.status).toBe(200);
  });
  test('수신자 통계', async () => {
    const r = await request(app).get(`/api/broadcast/${cid}/recipients/stats`).set(AUTH);
    expect(r.status).toBe(200);
    expect(r.body.data.total).toBeGreaterThan(0);
  });
  test('취소', async () => {
    const r = await request(app).delete(`/api/broadcast/${cid}`).set(AUTH);
    expect(r.status).toBe(200);
  });
  test('name 없음 → 400', async () => {
    const r = await request(app).post('/api/broadcast').set(AUTH).send({ type:'SMS',content:'내용' });
    expect(r.status).toBe(400);
  });
});

// ── 연락처 (address + channel 모델)
describe('/api/contacts', () => {
  let cid, gid;
  const address = `c${Date.now()}@test.com`;
  test('생성', async () => {
    const r = await request(app).post('/api/contacts').set(AUTH)
      .send({ address,channel:'EMAIL',name:'API 테스터',variables:{ dept:'기록' } });
    expect(r.status).toBe(201);
    expect(r.body.data.address).toBe(address);
    expect(r.body.data.variables.dept).toBe('기록');
    cid = r.body.data.id;
  });
  test('같은 주소로 다시 저장하면 갱신된다 (upsert)', async () => {
    const r = await request(app).post('/api/contacts').set(AUTH)
      .send({ address,channel:'EMAIL',name:'수정완료' });
    expect(r.status).toBe(201);
    expect(r.body.data.id).toBe(cid);
    expect(r.body.data.name).toBe('수정완료');
  });
  test('목록', async () => {
    const r = await request(app).get('/api/contacts').set(AUTH);
    expect(r.status).toBe(200);
    expect(r.body.pagination.total).toBeGreaterThan(0);
  });
  test('단건', async () => {
    const r = await request(app).get(`/api/contacts/${cid}`).set(AUTH);
    expect(r.body.data.id).toBe(cid);
  });
  test('그룹 생성', async () => {
    const r = await request(app).post('/api/contacts/groups').set(AUTH)
      .send({ name:`그룹${Date.now()}`,description:'테스트 그룹' });
    expect(r.status).toBe(201);
    gid = r.body.data.id;
  });
  test('그룹 목록', async () => {
    const r = await request(app).get('/api/contacts/groups/list').set(AUTH);
    expect(r.body.data.some(g=>g.id===gid)).toBe(true);
  });
  test('그룹 멤버 추가', async () => {
    const r = await request(app).post(`/api/contacts/groups/${gid}/members`).set(AUTH)
      .send({ contactIds:[cid] });
    expect(r.status).toBe(200);
  });
  test('그룹 수신자 조회', async () => {
    const r = await request(app).get(`/api/contacts/groups/${gid}/recipients`).set(AUTH);
    expect(r.body.data.length).toBe(1);
    expect(r.body.data[0].recipient).toBe(address);
  });
  test('그룹 멤버 제거', async () => {
    const r = await request(app).delete(`/api/contacts/groups/${gid}/members/${cid}`).set(AUTH);
    expect(r.status).toBe(200);
    const after = await request(app).get(`/api/contacts/groups/${gid}/recipients`).set(AUTH);
    expect(after.body.data.length).toBe(0);
  });
  test('삭제(비활성화)', async () => {
    const r = await request(app).delete(`/api/contacts/${cid}`).set(AUTH);
    expect(r.status).toBe(200);
    const after = await request(app).get(`/api/contacts/${cid}`).set(AUTH);
    expect(after.body.data.is_active).toBe(0);
  });
  test('address 없음 → 400', async () => {
    const r = await request(app).post('/api/contacts').set(AUTH).send({ name:'이름만' });
    expect(r.status).toBe(400);
  });
});

// ── A/B 테스트 (splitPct 합계 100)
describe('/api/ab', () => {
  let tid;
  const variants = (a,b) => [{ name:'A',splitPct:a,content:'A 내용' },{ name:'B',splitPct:b,content:'B 내용' }];
  test('생성', async () => {
    const r = await request(app).post('/api/ab').set(AUTH).send({ name:'API AB',variants:variants(50,50) });
    expect(r.status).toBe(201);
    expect(r.body.data.variants.length).toBe(2);
    tid = r.body.data.id;
  });
  test('목록', async () => {
    const r = await request(app).get('/api/ab').set(AUTH);
    expect(r.body.data.some(t=>t.id===tid)).toBe(true);
  });
  test('단건 (변형 통계 포함)', async () => {
    const r = await request(app).get(`/api/ab/${tid}`).set(AUTH);
    expect(r.body.data.id).toBe(tid);
    expect(r.body.data.variants.length).toBe(2);
  });
  test('수신자 분배', async () => {
    const recipients = Array.from({length:10},(_,i)=>`u${i}@test.com`);
    const r = await request(app).post(`/api/ab/${tid}/distribute`).set(AUTH).send({ recipients });
    expect(r.status).toBe(200);
    expect(r.body.data.reduce((n,v)=>n+v.count,0)).toBe(10);
  });
  test('상태 변경', async () => {
    const r = await request(app).patch(`/api/ab/${tid}/status`).set(AUTH).send({ status:'running' });
    expect(r.status).toBe(200);
    const bad = await request(app).patch(`/api/ab/${tid}/status`).set(AUTH).send({ status:'없는상태' });
    expect(bad.status).toBe(400);
  });
  test('variants < 2 → 400', async () => {
    const r = await request(app).post('/api/ab').set(AUTH)
      .send({ name:'1개',variants:[{ name:'A',splitPct:100,content:'A' }] });
    expect(r.status).toBe(400);
  });
  test('splitPct 합계 != 100 → 400', async () => {
    const r = await request(app).post('/api/ab').set(AUTH).send({ name:'비율오류',variants:variants(30,30) });
    expect(r.status).toBe(400);
  });
});

// ── 예약
describe('/api/schedule', () => {
  let jid;
  const futureTime = new Date(Date.now()+86400000).toISOString();
  test('예약 생성', async () => {
    const r = await request(app).post('/api/schedule').set(AUTH)
      .send({ type:'SMS',recipient:'01012345678',content:'예약문자',scheduledAt:futureTime });
    expect(r.status).toBe(201);
    jid = r.body.data.jobId;
    expect(jid).toBeGreaterThan(0);
  });
  test('목록', async () => {
    const r = await request(app).get('/api/schedule').set(AUTH);
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.data)).toBe(true);
  });
  test('취소', async () => {
    const r = await request(app).delete(`/api/schedule/${jid}`).set(AUTH);
    expect(r.status).toBe(200);
    const again = await request(app).delete(`/api/schedule/${jid}`).set(AUTH);
    expect(again.status).toBe(404);   // 이미 취소된 잡
  });
});

// ── 추적
describe('/track + /api/tracking', () => {
  test('GET /api/tracking 목록', async () => {
    const r = await request(app).get('/api/tracking').set(AUTH);
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
  });
  test('GET /track/open/:id → 1x1 GIF', async () => {
    const r = await request(app).get('/track/open/nonexistentid')
      .set('User-Agent','TestBrowser/1.0');
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toContain('image/gif');
  });
  test('GET /track/click/invalid → 404', async () => {
    const r = await request(app).get('/track/click/nonexistentid');
    expect(r.status).toBe(404);
  });
});

// ── 큐
describe('GET /api/queue/stats', () => {
  test('200 + available false', async () => {
    const r = await request(app).get('/api/queue/stats').set(AUTH);
    expect(r.status).toBe(200);
    expect(r.body.data.available).toBe(false);
  });
});

// ── 404
describe('404', () => {
  test('없는 경로', async () => {
    const r = await request(app).get('/api/nonexistent');
    expect(r.status).toBe(404);
    expect(r.body.success).toBe(false);
  });
});
