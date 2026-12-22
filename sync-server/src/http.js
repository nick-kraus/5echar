const MAX_BODY_BYTES = 1024 * 1024;
const DEFAULT_ALLOWED_ORIGINS = 'https://nick-kraus.github.io,http://localhost:8000';
const encoder = new TextEncoder();

class ApiError extends Error {
  constructor(message, status, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function toNum(v, fallback = 0) {
  if (typeof v === 'boolean' || v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function toNullableNum(v) {
  return toNum(v, null);
}

function parseAllowedOrigins(env) {
  const raw = typeof env?.ALLOWED_ORIGINS === 'string' && env.ALLOWED_ORIGINS.trim()
    ? env.ALLOWED_ORIGINS
    : DEFAULT_ALLOWED_ORIGINS;
  return raw.split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean);
}

function buildCorsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = parseAllowedOrigins(env);
  const headers = new Headers();
  if (origin) {
    if (allowed.includes('*') || allowed.includes(origin.replace(/\/+$/, ''))) {
      headers.set('Access-Control-Allow-Origin', origin);
      headers.set('Vary', 'Origin');
    }
  }
  headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  headers.set('Access-Control-Max-Age', '86400');
  return headers;
}

function jsonResponse(data, status, corsHeaders) {
  const headers = new Headers(corsHeaders);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  return new Response(JSON.stringify(data), { status, headers });
}

function errorResponse(message, status, corsHeaders, extra = {}) {
  return jsonResponse({ error: message, ...extra }, status, corsHeaders);
}

async function parseJsonBody(request) {
  const lenHeader = request.headers.get('Content-Length');
  if (lenHeader) {
    const n = Number(lenHeader);
    if (Number.isFinite(n) && n > MAX_BODY_BYTES) {
      throw new ApiError('Request exceeds 1 MB limit.', 413);
    }
  }
  let raw = '';
  try {
    raw = await request.text();
  } catch {
    throw new ApiError('Could not read request body.', 400);
  }
  if (encoder.encode(raw).length > MAX_BODY_BYTES) {
    throw new ApiError('Request exceeds 1 MB limit.', 413);
  }
  if (!raw.trim()) return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ApiError('Invalid JSON body.', 400);
  }
  if (!isPlainObject(parsed)) throw new ApiError('JSON body must be an object.', 400);
  return parsed;
}

function getClientIpKey(request) {
  const cfIp = request.headers.get('CF-Connecting-IP');
  if (cfIp && cfIp.trim()) return cfIp.trim().slice(0, 64);
  const fwd = request.headers.get('X-Forwarded-For');
  if (fwd && fwd.trim()) return fwd.split(',')[0].trim().slice(0, 64);
  return 'unknown';
}

function matchRoute(pathname, pattern) {
  const m = pathname.match(pattern);
  if (!m) return null;
  try {
    return m.slice(1).map(seg => decodeURIComponent(seg));
  } catch {
    throw new ApiError('Invalid path parameter.', 400);
  }
}

export {
  MAX_BODY_BYTES, DEFAULT_ALLOWED_ORIGINS, ApiError,
  isPlainObject, toNum, toNullableNum,
  parseAllowedOrigins, buildCorsHeaders, jsonResponse, errorResponse,
  parseJsonBody, getClientIpKey, matchRoute
};
