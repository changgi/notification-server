// src/advschedule/cron.js
// 표준 5칸 cron 식(분 시 일 월 요일)의 다음 실행 시각을 계산한다.
// 각 칸은 *, 숫자, 목록(1,15), 범위(1-5), 간격(*/5, 10-40/10)을 쓸 수 있다. 요일은 0~7 (0과 7이 일요일).
// 시간대를 주면 그 시간대의 달력으로, 주지 않으면 서버의 현지 시간으로 해석한다.
'use strict';

const RANGES = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];

function parseField(text, [min, max]) {
  const allowed = new Set();
  for (const part of String(text).split(',')) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part.trim());
    if (!m) return null;
    const step = m[2] ? parseInt(m[2], 10) : 1;
    if (step < 1) return null;
    let from, to;
    if (m[1] === '*') { from = min; to = max; }
    else if (m[1].includes('-')) { [from, to] = m[1].split('-').map(Number); }
    else { from = Number(m[1]); to = m[2] ? max : from; }
    if (from < min || to > max || from > to) return null;
    for (let v = from; v <= to; v += step) allowed.add(v);
  }
  return allowed.size ? allowed : null;
}

/** @returns {{minute:Set,hour:Set,dom:Set,month:Set,dow:Set,domAny:boolean,dowAny:boolean}|null} 잘못된 식이면 null */
function parseCron(expr) {
  const parts = String(expr || '').trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const fields = parts.map((p, i) => parseField(p, RANGES[i]));
  if (fields.some(f => !f)) return null;
  const [minute, hour, dom, month, dow] = fields;
  if (dow.has(7)) { dow.add(0); dow.delete(7); }
  return { minute, hour, dom, month, dow, domAny: parts[2] === '*', dowAny: parts[4] === '*' };
}

// 주어진 시간대에서 본 달력 값. timeZone 이 없으면 서버의 현지 시간.
const formatters = new Map();
function partsIn(date, timeZone) {
  if (!timeZone) {
    return { minute: date.getMinutes(), hour: date.getHours(), day: date.getDate(), month: date.getMonth() + 1, dow: date.getDay() };
  }
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short' });
    formatters.set(timeZone, f);
  }
  const p = {};
  for (const { type, value } of f.formatToParts(date)) p[type] = value;
  return { minute: +p.minute, hour: +p.hour % 24, day: +p.day, month: +p.month, dow: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}

/** 쓸 수 있는 시간대 이름인가 (예: Asia/Seoul, America/New_York, UTC) */
function isValidTimeZone(timeZone) {
  try { new Intl.DateTimeFormat('en-US', { timeZone }); return true; } catch { return false; }
}

function dayMatches(c, p) {
  const domOk = c.dom.has(p.day), dowOk = c.dow.has(p.dow);
  // cron 관례: 일과 요일을 둘 다 지정하면 둘 중 하나만 맞아도 실행
  return (!c.domAny && !c.dowAny) ? (domOk || dowOk) : (domOk && dowOk);
}

/**
 * from 이후(포함하지 않음) 처음으로 식에 맞는 분. 4년 안에 없으면 null.
 * @param {string} [timeZone] 식을 해석할 시간대. 생략하면 서버의 현지 시간.
 */
function nextCron(expr, from = new Date(), timeZone) {
  const c = parseCron(expr);
  if (!c) return null;
  if (timeZone && !isValidTimeZone(timeZone)) return null;
  const MIN = 60000;
  let t = Math.floor(from.getTime() / MIN) * MIN + MIN;
  const limit = from.getTime() + 4 * 366 * 86400000;
  while (t <= limit) {
    const p = partsIn(new Date(t), timeZone);
    // 맞지 않는 칸이 클수록 크게 건너뛴다. 건너뛴 뒤에는 그 시간대의 값을 다시 읽으므로 서머타임에도 어긋나지 않는다.
    if (!c.month.has(p.month) || !dayMatches(c, p) || !c.hour.has(p.hour)) { t += (60 - p.minute) * MIN; continue; }
    if (c.minute.has(p.minute)) return new Date(t);
    t += MIN;
  }
  return null;
}

module.exports = { parseCron, nextCron, isValidTimeZone, partsIn };
