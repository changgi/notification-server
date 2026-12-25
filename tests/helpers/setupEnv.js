// tests/helpers/setupEnv.js
// 모든 테스트 파일이 로드되기 전에 실행된다 (package.json jest.setupFiles).
// 테스트 파일마다 별도의 임시 SQLite 파일을 쓰게 해서
//  - 개발용 data/notifications.db 를 건드리지 않고
//  - 테스트 파일끼리 데이터가 섞이지 않게 한다.
// 스키마는 흉내 내지 않고 서버 코드가 실제로 만드는 것을 그대로 쓴다.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';
process.env.MASTER_API_KEY = process.env.MASTER_API_KEY || 'nk_test_master_key_12345';
process.env.RATE_LIMIT_PER_MINUTE = process.env.RATE_LIMIT_PER_MINUTE || '100000';   // 테스트가 한도에 걸리지 않게

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notif-test-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 무시 */ } });
