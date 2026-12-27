// src/advschedule/cron.js
// 표준 5칸 cron 식(분 시 일 월 요일)의 다음 실행 시각을 계산한다.
// 각 칸은 *, 숫자, 목록(1,15), 범위(1-5), 간격(*/5, 10-40/10)을 쓸 수 있다. 요일은 0~7 (0과 7이 일요일).
// 시각은 서버의 현지 시간 기준이다.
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

function matches(c, d) {
  if (!c.minute.has(d.getMinutes()) || !c.hour.has(d.getHours()) || !c.month.has(d.getMonth() + 1)) return false;
  const domOk = c.dom.has(d.getDate()), dowOk = c.dow.has(d.getDay());
  // cron 관례: 일과 요일을 둘 다 지정하면 둘 중 하나만 맞아도 실행
  if (!c.domAny && !c.dowAny) return domOk || dowOk;
  return domOk && dowOk;
}

/** from 이후(포함하지 않음) 처음으로 식에 맞는 분. 4년 안에 없으면 null */
function nextCron(expr, from = new Date()) {
  const c = parseCron(expr);
  if (!c) return null;
  const next = new Date(from);
  next.setSeconds(0, 0);
  next.setMinutes(next.getMinutes() + 1);
  const limit = from.getTime() + 4 * 366 * 86400000;
  while (next.getTime() <= limit) {
    if (!c.month.has(next.getMonth() + 1)) { next.setMonth(next.getMonth() + 1, 1); next.setHours(0, 0, 0, 0); continue; }
    if (!c.hour.has(next.getHours())) { next.setHours(next.getHours() + 1, 0, 0, 0); continue; }
    if (matches(c, next)) return new Date(next);
    next.setMinutes(next.getMinutes() + 1);
  }
  return null;
}

module.exports = { parseCron, nextCron };
