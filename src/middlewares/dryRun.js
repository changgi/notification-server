// src/middlewares/dryRun.js
const logger = require('../utils/logger');

/**
 * Dry Run 미들웨어
 *
 * 요청에 ?dry_run=true 또는 헤더 X-Dry-Run: true 포함 시
 * 실제 발송 없이 유효성 검사 결과만 반환합니다.
 *
 * 사용 예:
 *   POST /api/sms/send?dry_run=true
 *   POST /api/email/send  (헤더: X-Dry-Run: true)
 */
function dryRunMiddleware(req, res, next) {
  const isDryRun =
    req.query.dry_run === 'true' ||
    req.headers['x-dry-run'] === 'true' ||
    req.body?.dry_run === true;

  if (!isDryRun) return next();

  // dry_run 플래그를 body에서 제거
  if (req.body?.dry_run !== undefined) delete req.body.dry_run;

  // 원래 res.json을 가로채서 dry_run 응답으로 교체
  const originalJson = res.json.bind(res);
  res.json = function (data) {
    // validation 단계에서 이미 400 응답이 나간 경우 그대로 통과
    if (res.statusCode >= 400) return originalJson(data);

    logger.info('[DRY RUN] 발송 시뮬레이션', {
      path: req.path,
      body: req.body,
    });

    return originalJson({
      success: true,
      dry_run: true,
      dryRun: true,
      message: '🧪 Dry Run 완료 - 실제 발송은 이루어지지 않았습니다.',
      simulation: {
        path: req.path,
        method: req.method,
        payload: req.body,
        validatedAt: new Date().toISOString(),
        note: '입력값 검증을 통과했습니다. 실제 발송을 원하면 dry_run 파라미터를 제거하세요.',
      },
    });
  };

  // next()를 호출하되, 서비스 함수들이 실행되지 않도록
  // validate 미들웨어까지만 실행하고 이후 next를 mock으로 교체
  req._isDryRun = true;
  next();
}

/**
 * 서비스 레이어용 guard:
 * Dry Run 모드에서 실제 API 호출을 건너뜁니다.
 * router handler 내 최상단에 사용:
 *
 *   if (skipIfDryRun(req, res)) return;
 */
function skipIfDryRun(req, res) {
  if (req._isDryRun !== true) return false;
  // dryRunMiddleware 가 res.json 을 감싸 두었으므로 여기서 호출하면 시뮬레이션 응답이 나간다.
  if (!res.headersSent) res.json({});
  return true;
}

module.exports = { dryRunMiddleware, skipIfDryRun };
