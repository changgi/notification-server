'use strict';
// ESLint 10 flat config — 기존 .eslintrc.json 과 같은 규칙·전역을 유지한다.
//   · Node 스크립트(src·sdk·cli·scripts)는 Node 전역
//   · tests/** 는 추가로 Jest 전역
const globals = require('globals');

// Node 19+ 의 전역 crypto 와 파일마다 `const crypto = require('crypto')` 선언이 부딪히지 않도록
// 예전 eslintrc(env: node) 와 같이 crypto 는 전역에서 뺀다.
const nodeGlobals = { ...globals.node };
delete nodeGlobals.crypto;

module.exports = [
  {
    ignores: ['node_modules/**', 'coverage/**', 'data/**', 'junit.xml'],
  },
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: nodeGlobals,
    },
    linterOptions: {
      // eslintrc 시절과 같이 사용하지 않는 eslint-disable 주석은 경고하지 않는다
      reportUnusedDisableDirectives: 'off',
    },
    rules: {
      'no-undef': 'error',
      'no-dupe-keys': 'error',
      'no-dupe-args': 'error',
      'no-unreachable': 'error',
      'no-const-assign': 'error',
      'no-redeclare': 'error',
      'no-func-assign': 'error',
      'no-self-assign': 'error',
      'no-cond-assign': 'error',
      'no-unsafe-negation': 'error',
      'use-isnan': 'error',
      'valid-typeof': 'error',
      'getter-return': 'error',
    },
  },
  {
    files: ['tests/**/*.js'],
    languageOptions: {
      globals: { ...globals.jest },
    },
  },
];
