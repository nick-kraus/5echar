import { DROPBOX_APP_KEY } from './constants.js';
import { isPlainObject, slugify } from './utils.js';
import { bytesToBase64Url } from './share.js';

function encodeDropboxApiArg(argObj) {
  return JSON.stringify(argObj).replace(/[\u007F-\uFFFF]/g, ch =>
    '\\u' + ('0000' + ch.charCodeAt(0).toString(16)).slice(-4)
  );
}

function normalizeDropboxPath(rawName, fallbackBase = 'character') {
  const cleaned = String(rawName ?? '')
    .trim()
    .replace(/^[\\/]+/, '')
    .replace(/[\\/]+/g, '-')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim();
  let file = /^\.+(?:5echar|json)?$/i.test(cleaned)
    ? ''
    : cleaned.replace(/^\.+/, '').trim();
  if (!file) file = slugify(fallbackBase);
  if (!/\.(?:5echar|json)$/i.test(file)) file += '.5echar';
  return `/${file}`;
}

function isDropboxSupportedOrigin(loc = typeof window !== 'undefined' ? window.location : null) {
  if (!loc || typeof loc.protocol !== 'string') return false;
  if (loc.protocol === 'https:') return true;
  if (loc.protocol === 'http:' && (loc.hostname === 'localhost' || loc.hostname === '127.0.0.1')) return true;
  return false;
}

function getDropboxRedirectUri(loc = typeof window !== 'undefined' ? window.location : null) {
  if (!loc || !loc.origin || loc.origin === 'null') return '';
  const cleanPath = String(loc.pathname || '/').replace(/\/index\.html$/i, '/');
  return `${loc.origin}${cleanPath}`;
}

function buildDropboxAuthorizeUrl({ clientId = DROPBOX_APP_KEY, redirectUri, codeChallenge, state }) {
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    token_access_type: 'offline',
    state
  });
  return `https://www.dropbox.com/oauth2/authorize?${params.toString()}`;
}

function parseDropboxAuthStorage(raw) {
  try {
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (!isPlainObject(obj)) return null;
    const accessToken = typeof obj.accessToken === 'string' ? obj.accessToken : '';
    const refreshToken = typeof obj.refreshToken === 'string' ? obj.refreshToken : '';
    if (!accessToken && !refreshToken) return null;
    return {
      accessToken,
      refreshToken,
      expiresAt: Number(obj.expiresAt) || 0,
      accountName: String(obj.accountName || ''),
      accountEmail: String(obj.accountEmail || '')
    };
  } catch {
    return null;
  }
}


function generatePkceVerifier() {
  const bytes = new Uint8Array(48);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

async function computePkceChallenge(verifier) {
  const data = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return bytesToBase64Url(new Uint8Array(digest));
}


function normalizeGDriveFileName(rawName, fallbackBase = 'character') {
  const cleaned = String(rawName ?? '')
    .trim()
    .replace(/[\\/]+/g, '-')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim();
  let file = cleaned || slugify(fallbackBase);
  if (!/\.(?:5echar|json)$/i.test(file)) file += '.5echar';
  return file;
}

function buildGDriveMultipartBody(metadata, jsonText, boundary = '') {
  const metaJson = JSON.stringify(metadata);
  let b = String(boundary || '').trim() || `5echar_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  while (metaJson.includes(b) || String(jsonText ?? '').includes(b)) {
    b = `5echar_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  }
  const body =
    `--${b}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${metaJson}\r\n` +
    `--${b}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${jsonText}\r\n` +
    `--${b}--`;
  return {
    contentType: `multipart/related; boundary=${b}`,
    body
  };
}

function parseGDriveAuthStorage(raw) {
  try {
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (!isPlainObject(obj)) return null;
    const accessToken = typeof obj.accessToken === 'string' ? obj.accessToken : '';
    const accountEmail = String(obj.accountEmail || '');
    if (!accessToken && !accountEmail) return null;
    return {
      accessToken,
      expiresAt: Number(obj.expiresAt) || 0,
      accountName: String(obj.accountName || ''),
      accountEmail,
      folderId: String(obj.folderId || '')
    };
  } catch {
    return null;
  }
}

function isGDriveTokenValid(auth, now = Date.now()) {
  return Boolean(auth && auth.accessToken && (!auth.expiresAt || now < auth.expiresAt - 60000));
}


export {
  encodeDropboxApiArg, normalizeDropboxPath, isDropboxSupportedOrigin,
  getDropboxRedirectUri, buildDropboxAuthorizeUrl, parseDropboxAuthStorage,
  generatePkceVerifier, computePkceChallenge,
  normalizeGDriveFileName, buildGDriveMultipartBody, parseGDriveAuthStorage, isGDriveTokenValid
};
