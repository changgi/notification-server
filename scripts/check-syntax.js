#!/usr/bin/env node
// 모든 JS 소스의 구문을 검사한다 (node --check). CI의 첫 관문.
'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOTS = ['src', 'sdk', 'cli', 'tests', 'scripts'];
const files = [];
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); }
    else if (e.name.endsWith('.js')) files.push(p);
  }
};
ROOTS.filter(fs.existsSync).forEach(walk);

let failed = 0;
for (const f of files) {
  try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); }
  catch (err) { failed++; console.error(`✗ ${f}\n${err.stderr}`); }
}
console.log(`구문 검사: ${files.length - failed}/${files.length} 통과`);
process.exit(failed ? 1 : 0);
