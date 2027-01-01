// src/utils/escapeHtml.js
// HTML 텍스트·속성 값에 값을 넣기 전에 태그로 해석되지 않게 바꾼다.
// (수신거부 안내 페이지, 폼 렌더 HTML 처럼 서버가 문자열로 HTML 을 조립하는 곳에서 쓴다)
'use strict';

const MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => MAP[c]);
}

module.exports = { escapeHtml };
