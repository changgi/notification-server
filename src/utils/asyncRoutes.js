// src/utils/asyncRoutes.js
// async 라우트 핸들러가 던진 오류를 Express 의 오류 처리기로 넘긴다.
//
// Express 4 는 핸들러가 돌려준 Promise 를 보지 않는다. try/catch 없는 async 핸들러에서 오류가 나면
// 응답은 영영 오지 않고, "처리되지 않은 Promise 거부"로 Node 프로세스가 통째로 종료된다.
// (요청 하나가 서버 전체를 내릴 수 있다.) 모든 라우터를 고치는 대신 Layer 한 곳에서 받아 next(err) 로 넘긴다.
// 반드시 라우터들을 require 하기 전에 한 번 불러야 한다.
const Layer = require('express/lib/router/layer');

if (!Layer.prototype.__asyncPatched) {
  const original = Layer.prototype.handle_request;
  Layer.prototype.handle_request = function handleRequest(req, res, next) {
    const fn = this.handle;
    if (fn.length > 3) return next();   // 오류 처리기(인자 4개)는 일반 요청에서 건너뛴다 (원래 동작)
    try {
      const result = fn(req, res, next);
      if (result && typeof result.then === 'function') {
        result.then(undefined, (err) => next(err || new Error('알 수 없는 오류')));
      }
    } catch (err) {
      next(err);
    }
  };
  Layer.prototype.handle_request.original = original;
  Layer.prototype.__asyncPatched = true;
}
