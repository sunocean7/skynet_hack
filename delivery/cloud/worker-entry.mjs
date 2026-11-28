import {handleConsultation} from './gateway.mjs';

const frontendOrigins = new Set([
  'https://flawlessfreak.github.io',
  'https://sky-signal-1hp.alsimbaevkarim.chatgpt.site',
]);
const statusPath = '/api/demo-ai/status';
const interpretPath = '/api/demo-ai/interpret';
const period = 60_000;
const buckets = new Uint16Array(512);
let windowStart = 0;
let total = 0;
let salt;

// This only absorbs bursts in the current Worker isolate. No address is retained.
function admit(request) {
  const now = Date.now();
  if (now - windowStart >= period) {
    windowStart = now;
    total = 0;
    buckets.fill(0);
  }
  if (total >= 80) return false;
  const ip = request.headers.get('CF-Connecting-IP');
  if (ip) {
    salt ??= crypto.getRandomValues(new Uint32Array(1))[0];
    let hash = salt;
    for (let i = 0; i < ip.length; ++i) hash = Math.imul(hash ^ ip.charCodeAt(i), 16777619);
    const slot = (hash >>> 0) % buckets.length;
    if (buckets[slot] >= 16) return false;
    ++buckets[slot];
  }
  ++total;
  return true;
}

function json(status, code) {
  return Response.json({error: code}, {status});
}

function withHeaders(response, allowedOrigin) {
  const headers = new Headers(response.headers);
  headers.set('Vary', 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers');
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'no-referrer');
  if (allowedOrigin) headers.set('Access-Control-Allow-Origin', allowedOrigin);
  return new Response(response.body, {status: response.status, headers});
}

export default {
  async fetch(request, env) {
    const {pathname, search} = new URL(request.url);
    const origin = request.headers.get('Origin');
    const allowedOrigin = frontendOrigins.has(origin) ? origin : null;
    if (search || (pathname !== statusPath && pathname !== interpretPath)) {
      return withHeaders(json(404, 'unknown_route'), allowedOrigin);
    }
    if (!allowedOrigin && (origin !== null || pathname === interpretPath)) {
      return withHeaders(json(403, 'origin_denied'), null);
    }
    const method = pathname === statusPath ? 'GET' : 'POST';
    if (request.method === 'OPTIONS' && allowedOrigin) {
      const askedMethod = request.headers.get('Access-Control-Request-Method');
      const askedHeaders = (request.headers.get('Access-Control-Request-Headers') || '')
        .split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
      if (askedMethod !== method || askedHeaders.some(header => header !== 'content-type')) {
        return withHeaders(json(403, 'preflight_denied'), allowedOrigin);
      }
      return withHeaders(new Response(null, {status: 204, headers: {
        'Access-Control-Allow-Methods': method,
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '300',
      }}), allowedOrigin);
    }
    if (request.method !== method) return withHeaders(json(405, 'method_not_allowed'), allowedOrigin);
    if (pathname === interpretPath && env.XKIRO_API_KEY && !admit(request)) {
      const response = json(429, 'rate_limit');
      response.headers.set('Retry-After', String(Math.max(1, Math.ceil((windowStart + period - Date.now()) / 1000))));
      return withHeaders(response, allowedOrigin);
    }
    try {
      return withHeaders(await handleConsultation(request, env), allowedOrigin);
    } catch {
      return withHeaders(json(503, 'unavailable'), allowedOrigin);
    }
  },
};
