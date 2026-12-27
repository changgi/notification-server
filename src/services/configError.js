// src/services/configError.js
// 발송사 설정(환경 변수)이 빠져 있을 때 던지는 오류.
// 설정 없이 호출하면 발송사가 돌려주는 알아보기 힘든 오류("Invalid sender undefined", 서명 오류 등) 대신
// 무엇을 설정해야 하는지 알려 준다. 서버 쪽 설정 문제이므로 503 으로 답한다.
'use strict';

class NotConfiguredError extends Error {
  constructor(what, missing) {
    super(`${what} 설정이 없습니다: ${missing.join(', ')}`);
    this.name = 'NotConfiguredError';
    this.code = 'NOT_CONFIGURED';
    this.status = 503;
    this.response = { status: 503 };   // 라우트들은 err.response.status 를 응답 코드로 쓴다
  }
}

/** 빠진 환경 변수가 있으면 NotConfiguredError */
function requireEnv(what, names) {
  const missing = names.filter(n => !process.env[n]);
  if (missing.length) throw new NotConfiguredError(what, missing);
}

module.exports = { NotConfiguredError, requireEnv };
