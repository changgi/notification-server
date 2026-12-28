// tests/smtp.e2e.test.js
// 가짜 전송 계층이 아니라 **실제 SMTP 프로토콜**로 보낸다.
// 테스트 안에서 SMTP 서버를 127.0.0.1 에 띄우고, 서버 코드가 실제 nodemailer 로 접속·인증·전송한
// 메시지를 그대로 받아 확인한다. (외부 메일 서비스의 계정 정책·스팸 판정 등은 여기서 확인할 수 없다)
const { SMTPServer } = require('smtp-server');
const path = require('path');
const fs = require('fs');
const os = require('os');

const received = [];
let smtp, request, app, db;

beforeAll(async () => {
  smtp = new SMTPServer({
    disabledCommands: ['STARTTLS'],
    allowInsecureAuth: true,
    onAuth(auth, session, cb) {
      if (auth.username === 'mailer' && auth.password === 'secret') return cb(null, { user: auth.username });
      cb(new Error('Invalid login'));
    },
    onData(stream, session, cb) {
      let raw = '';
      stream.on('data', c => { raw += c; });
      stream.on('end', () => { received.push({ from: session.envelope.mailFrom.address, to: session.envelope.rcptTo.map(r => r.address), raw }); cb(); });
    },
  });
  await new Promise(resolve => smtp.listen(0, '127.0.0.1', resolve));

  Object.assign(process.env, {
    SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.server.address().port), SMTP_SECURE: 'false',
    SMTP_USER: 'mailer', SMTP_PASS: 'secret', SMTP_FROM_NAME: 'Notifier', SMTP_FROM_EMAIL: 'no-reply@sender.test',
  });
  request = require('supertest');
  app = require('../src/index');
  db = require('../src/db/database');
});
afterAll(() => new Promise(resolve => smtp.close(resolve)));

const AUTH = () => ({ Authorization: `Bearer ${process.env.MASTER_API_KEY}` });

test('POST /api/email/send → SMTP 서버가 메시지를 받고, 이력은 success', async () => {
  const r = await request(app).post('/api/email/send').set(AUTH())
    .send({ to: ['a@rcpt.test', 'b@rcpt.test'], cc: 'c@rcpt.test', subject: 'Order 1234 confirmed', html: '<p>Thank you for your order.</p>' });
  expect(r.status).toBe(200);
  expect(r.body.data.messageId).toEqual(expect.stringMatching(/^<.+@.+>$/));

  expect(received).toHaveLength(1);
  const mail = received[0];
  expect(mail.from).toBe('no-reply@sender.test');
  expect(mail.to.sort()).toEqual(['a@rcpt.test', 'b@rcpt.test', 'c@rcpt.test']);
  expect(mail.raw).toMatch(/^Subject: Order 1234 confirmed\r?$/m);
  expect(mail.raw).toMatch(/^From: "?Notifier"? <no-reply@sender\.test>\r?$/m);
  expect(mail.raw).toContain('Thank you for your order.');

  const log = db.prepare('SELECT * FROM send_logs WHERE id = ?').get(r.body.data.logId);
  expect(log).toMatchObject({ status: 'success', type: 'EMAIL', message_id: r.body.data.messageId });
});

test('첨부 파일(multipart)이 메일에 실려 간다', async () => {
  const file = path.join(os.tmpdir(), `notif-attach-${process.pid}.txt`);
  fs.writeFileSync(file, 'attachment body 12345');
  const before = received.length;
  const r = await request(app).post('/api/email/send').set(AUTH())
    .field('to', 'files@rcpt.test').field('subject', 'With attachment').field('text', 'see attached')
    .attach('files', file, 'report.txt');
  fs.unlinkSync(file);
  expect(r.status).toBe(200);
  expect(r.body.data.attachments).toBe(1);
  const mail = received[before];
  expect(mail.raw).toMatch(/filename="?report\.txt"?/);
  expect(mail.raw).toContain(Buffer.from('attachment body 12345').toString('base64'));
});

test('허용되지 않는 확장자의 첨부는 거부되고 전송되지 않는다', async () => {
  const file = path.join(os.tmpdir(), `notif-attach-${process.pid}.exe`);
  fs.writeFileSync(file, 'MZ');
  const before = received.length;
  const r = await request(app).post('/api/email/send').set(AUTH())
    .field('to', 'files@rcpt.test').field('subject', 'bad').field('text', 'x').attach('files', file, 'tool.exe');
  fs.unlinkSync(file);
  expect(r.status).toBeGreaterThanOrEqual(400);
  expect(received.length).toBe(before);
});

test('수신거부 대상이 섞여 있으면 SMTP 접속 전에 막힌다', async () => {
  await request(app).post('/api/blocklist').set(AUTH()).send({ address: 'optout@rcpt.test', channel: 'EMAIL' });
  const before = received.length;
  const r = await request(app).post('/api/email/send').set(AUTH()).send({ to: 'ok@rcpt.test', bcc: 'optout@rcpt.test', subject: 's', text: 't' });
  expect(r.status).toBe(403);
  expect(received.length).toBe(before);
});

test('CSV 업로드로 연락처 가져오기 (multipart, 메모리 저장)', async () => {
  const csv = 'name,channel,address\n김하나,EMAIL,hana@rcpt.test\n이둘,SMS,01055556666\n';
  const r = await request(app).post('/api/contacts/import/csv').set(AUTH()).attach('file', Buffer.from(csv, 'utf8'), 'contacts.csv');
  expect(r.status).toBe(200);
  expect(r.body.data.imported).toBe(2);
});

test('SMTP 인증이 틀리면 실패로 응답하고 이력도 failed', async () => {
  jest.resetModules();
  process.env.SMTP_PASS = 'wrong';
  process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'notif-smtp-')), 'b.db');
  const app2 = require('../src/index');
  const db2 = require('../src/db/database');
  const before = received.length;
  const r = await request(app2).post('/api/email/send').set(AUTH()).send({ to: 'x@rcpt.test', subject: 's', text: 't' });
  expect(r.status).toBeGreaterThanOrEqual(400);
  expect(received.length).toBe(before);
  expect(db2.prepare("SELECT status FROM send_logs WHERE recipient = 'x@rcpt.test'").get().status).toBe('failed');
});

describe('SMTP 연결 재사용 (SMTP_POOL)', () => {
  // 독립된 SMTP 서버와 독립된 모듈 인스턴스로, 접속 횟수를 센다
  async function sendFive(pool) {
    let connections = 0, mails = 0;
    const server = new SMTPServer({ disabledCommands: ['STARTTLS'], authOptional: true,
      onConnect(session, cb) { connections++; cb(); },
      onData(stream, session, cb) { stream.on('data', () => {}); stream.on('end', () => { mails++; cb(); }); } });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const saved = { ...process.env };
    Object.assign(process.env, { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(server.server.address().port), SMTP_SECURE: 'false', SMTP_FROM_EMAIL: 'pool@sender.test' });
    delete process.env.SMTP_USER; delete process.env.SMTP_PASS;
    if (pool) process.env.SMTP_POOL = 'true'; else delete process.env.SMTP_POOL;
    try {
      let email;
      jest.isolateModules(() => { email = require('../src/services/emailService'); });
      for (let i = 0; i < 5; i++) await email.sendEmail({ system: true, to: `p${i}@rcpt.test`, subject: 's', text: 't' });
      if (email.closeSmtp) email.closeSmtp();
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
      await new Promise(resolve => server.close(resolve));
    }
    return { connections, mails };
  }

  test('기본: 메일마다 새로 접속한다', async () => {
    expect(await sendFive(false)).toEqual({ connections: 5, mails: 5 });
  });

  test('SMTP_POOL=true: 한 번 접속해 여러 통을 보낸다', async () => {
    expect(await sendFive(true)).toEqual({ connections: 1, mails: 5 });
  });
});
