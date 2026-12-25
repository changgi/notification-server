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
