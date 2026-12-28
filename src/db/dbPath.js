// src/db/dbPath.js
// SQLite 파일 경로의 단일 출처.
// DB_PATH 환경 변수가 있으면 그 경로를, 없으면 <프로젝트>/data/notifications.db 를 쓴다.
// 모든 서비스가 이 값을 써야 DB가 한 파일로 유지된다.
'use strict';
const path = require('path');
const fs = require('fs');
require('./bindBooleans');   // true/false 를 1/0 으로 바인딩 (모든 서비스가 이 파일을 거친다)

const DB_PATH = process.env.DB_PATH
  ? path.resolve(process.env.DB_PATH)
  : path.join(__dirname, '../../data', 'notifications.db');

const dir = path.dirname(DB_PATH);
if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

module.exports = DB_PATH;
