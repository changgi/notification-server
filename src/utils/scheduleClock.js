// src/utils/scheduleClock.js
// "매일 9시", "매주 월요일" 같은 정시 작업(다이제스트, 정기 내보내기, 야간 정리)이 기준으로 삼는 시계.
//
// 이전에는 서버의 현지 시간을 썼다. Docker 이미지는 UTC 로 돌기 때문에 "9시"로 설정한 다이제스트가
// 한국 시간 18시에 나갔다. 이제 SCHEDULE_TIMEZONE (기본 Asia/Seoul) 을 기준으로 한다.
'use strict';
const logger = require('./logger');
const { partsIn, isValidTimeZone } = require('../advschedule/cron');

const DEFAULT_TZ = 'Asia/Seoul';
let warned = null;

function scheduleTimeZone() {
  const tz = process.env.SCHEDULE_TIMEZONE || DEFAULT_TZ;
  if (isValidTimeZone(tz)) return tz;
  if (warned !== tz) { warned = tz; logger.warn(`[Schedule] SCHEDULE_TIMEZONE 값을 알 수 없어 ${DEFAULT_TZ} 를 씁니다`, { value: tz }); }
  return DEFAULT_TZ;
}

/**
 * 기준 시간대에서 본 달력 값.
 * @param {Date} [date]
 * @returns {{ minute: number, hour: number, day: number, month: number, dow: number, key: string }}
 *          dow: 0=일 … 6=토, key: "월-일 시" (같은 시(時)인지 비교할 때 쓴다)
 */
function clockParts(date = new Date()) {
  const p = partsIn(date, scheduleTimeZone());
  return { ...p, key: `${p.month}-${p.day} ${p.hour}` };
}

module.exports = { clockParts, scheduleTimeZone };
