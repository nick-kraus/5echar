import { SIGNUP_WORDS, SIGNUP_WORD_COUNT } from './signup-words.js';

const PBKDF2_ITERATIONS = 100000;
const RECOVERY_WORD_COUNT = 8;
const encoder = new TextEncoder();
const DUMMY_SALT = new Uint8Array(16).fill(0x5e);

function bytesToBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(b64u) {
  const norm = String(b64u || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = norm.length % 4 === 0 ? '' : '='.repeat(4 - (norm.length % 4));
  const bin = atob(norm + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function randomId(prefix) {
  return `${prefix}_${randomToken(12)}`;
}

function randomToken(byteLen = 32) {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

function generateWordPassphrase(wordCount = SIGNUP_WORD_COUNT) {
  const rand = new Uint16Array(wordCount);
  crypto.getRandomValues(rand);
  const words = [];
  for (let i = 0; i < wordCount; i++) {
    words.push(SIGNUP_WORDS[rand[i] & 0x3ff]);
  }
  return words.join('-');
}

function generateReadableSignupCode() {
  return generateWordPassphrase(SIGNUP_WORD_COUNT);
}

function generateRecoveryCode() {
  return generateWordPassphrase(RECOVERY_WORD_COUNT);
}

function normalizeSignupCode(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

async function sha256Base64Url(text) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(String(text)));
  return bytesToBase64Url(new Uint8Array(digest));
}

async function derivePassphraseHash(passphrase, saltBytes) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(String(passphrase)),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    key,
    256
  );
  return new Uint8Array(bits);
}

function timingSafeEqualBytes(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function hashNewPassphrase(passphrase) {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const hashBytes = await derivePassphraseHash(passphrase, salt);
  return { hashB64: bytesToBase64Url(hashBytes), saltB64: bytesToBase64Url(salt) };
}

async function verifyUserPassphrase(passphrase, user) {
  const expected = base64UrlToBytes(user.password_hash);
  const actual = await derivePassphraseHash(passphrase, base64UrlToBytes(user.password_salt));
  return timingSafeEqualBytes(expected, actual);
}

async function issueRecoveryCode() {
  const code = generateRecoveryCode();
  const hash = await sha256Base64Url(normalizeSignupCode(code));
  return { code, hash };
}

export {
  PBKDF2_ITERATIONS, RECOVERY_WORD_COUNT, DUMMY_SALT, encoder,
  bytesToBase64Url, base64UrlToBytes, randomId, randomToken,
  generateReadableSignupCode, generateRecoveryCode, normalizeSignupCode,
  sha256Base64Url, derivePassphraseHash, timingSafeEqualBytes,
  hashNewPassphrase, verifyUserPassphrase, issueRecoveryCode
};
