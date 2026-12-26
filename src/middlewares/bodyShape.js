// src/middlewares/bodyShape.js
// 요청 본문에서 "이 이름이면 이 형식"이 분명한 항목의 형식을 한 곳에서 확인한다.
// 서비스 함수들은 ids.map(...), channel.toUpperCase() 처럼 형식을 가정하고 쓰기 때문에,
// 형식이 틀리면 TypeError 로 500 이 났다. 여기서 400 으로 돌려보낸다.
const ARRAYS  = ['ids', 'recipients', 'contactIds', 'messages', 'nodes', 'items', 'steps', 'channels'];
const STRINGS = ['name', 'channel', 'type', 'recipient', 'title', 'dslText', 'eventType', 'address', 'locale', 'strategy', 'status', 'severity'];

module.exports = function bodyShape(req, res, next) {
  const body = req.body;
  if (body === undefined || body === null) return next();
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  if (typeof body !== 'object' || Array.isArray(body)) {
    // express.json() 은 객체·배열만 통과시킨다. 배열 본문을 받는 경로는 없다.
    return Array.isArray(body) ? res.status(400).json({ success: false, message: '요청 본문은 JSON 객체여야 합니다' }) : next();
  }
  for (const key of ARRAYS) {
    if (body[key] !== undefined && body[key] !== null && !Array.isArray(body[key])) {
      return res.status(400).json({ success: false, message: `${key} 는 배열이어야 합니다` });
    }
  }
  for (const key of STRINGS) {
    if (body[key] !== undefined && body[key] !== null && typeof body[key] !== 'string') {
      return res.status(400).json({ success: false, message: `${key} 는 문자열이어야 합니다` });
    }
  }
  next();
};
