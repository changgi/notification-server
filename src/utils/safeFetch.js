// src/utils/safeFetch.js
// 사용자가 지정한 주소(웹훅 등)로 서버가 요청을 보낼 때 쓰는 fetch.
//
// 막는 것 (SSRF): http/https 가 아닌 주소, 그리고 이름을 풀었을 때 내부망으로 향하는 주소 —
//   루프백(127.0.0.0/8, ::1), 사설망(10/8, 172.16/12, 192.168/16, fc00::/7),
//   링크 로컬·클라우드 메타데이터(169.254/16, fe80::/10), CGNAT(100.64/10), 0.0.0.0/8, 멀티캐스트 등.
// 리다이렉트는 따라가지 않는다 (공개 주소가 내부 주소로 넘겨 주는 우회를 막기 위해).
//
// 사내망의 수신 서버로 웹훅을 보내야 하면:
//   WEBHOOK_ALLOWED_HOSTS=hooks.internal.example,10.0.5.20   (쉼표로 구분한 호스트 이름·IP)
//   WEBHOOK_ALLOW_PRIVATE=true                                (검사를 끔. 개발 환경용)
//
// 한계: 이름 확인과 실제 접속 사이에 DNS 응답이 바뀌는 경우(DNS rebinding)까지는 막지 못한다.
const dns = require('dns').promises;
const net = require('net');

class UnsafeUrlError extends Error {
  constructor(message) { super(message); this.name = 'UnsafeUrlError'; this.code = 'UNSAFE_URL'; this.status = 400; }
}

function ipv4ToInt(ip) { return ip.split('.').reduce((n, o) => (n << 8) + Number(o), 0) >>> 0; }
const V4_BLOCKED = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
].map(([base, bits]) => [ipv4ToInt(base), bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0]);

function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) {
    const n = ipv4ToInt(ip);
    return V4_BLOCKED.some(([base, mask]) => ((n & mask) >>> 0) === base);
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    if (mapped) return isPrivateAddress(mapped[1]);
    if (lower === '::' || lower === '::1') return true;
    const first = parseInt(lower.split(':')[0] || '0', 16);
    if ((first & 0xfe00) === 0xfc00) return true;   // fc00::/7  고유 로컬
    if ((first & 0xffc0) === 0xfe80) return true;   // fe80::/10 링크 로컬
    if ((first & 0xff00) === 0xff00) return true;   // ff00::/8  멀티캐스트
    if (lower.startsWith('::ffff:') || lower.startsWith('64:ff9b:')) return true;  // 16진 표기의 IPv4 매핑·NAT64
    return false;
  }
  return true;   // IP 로 해석되지 않으면 안전하다고 보지 않는다
}

const allowedHosts = () => (process.env.WEBHOOK_ALLOWED_HOSTS || '').split(',').map(h => h.trim().toLowerCase()).filter(Boolean);

/** 주소가 외부 공개 주소인지 확인한다. 아니면 UnsafeUrlError. */
async function assertPublicUrl(rawUrl) {
  let url;
  try { url = new URL(String(rawUrl)); } catch { throw new UnsafeUrlError('올바른 URL 이 아닙니다'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new UnsafeUrlError('http 또는 https 주소만 사용할 수 있습니다');
  if (process.env.WEBHOOK_ALLOW_PRIVATE === 'true') return url;

  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (allowedHosts().includes(host)) return url;

  let addresses;
  if (net.isIP(host)) addresses = [host];
  else {
    try { addresses = (await dns.lookup(host, { all: true, verbatim: true })).map(a => a.address); }
    catch { throw new UnsafeUrlError(`호스트 이름을 확인할 수 없습니다: ${host}`); }
  }
  if (!addresses.length || addresses.some(isPrivateAddress)) {
    throw new UnsafeUrlError(`내부망 주소로는 요청을 보낼 수 없습니다: ${host}`);
  }
  return url;
}

/**
 * 외부 공개 주소로만 나가는 fetch. 리다이렉트는 따라가지 않는다.
 * 부르는 쪽이 signal 을 주지 않으면 WEBHOOK_TIMEOUT_MS(기본 10초) 뒤에 끊는다 —
 * 응답하지 않는 수신 서버 때문에 요청·작업이 끝없이 매달리지 않게 한다.
 */
async function safeFetch(rawUrl, options = {}) {
  const url = await assertPublicUrl(rawUrl);
  const timeoutMs = Math.max(100, parseInt(process.env.WEBHOOK_TIMEOUT_MS, 10) || 10000);
  return fetch(url, { signal: AbortSignal.timeout(timeoutMs), ...options, redirect: 'manual' });
}

module.exports = { safeFetch, assertPublicUrl, isPrivateAddress, UnsafeUrlError };
