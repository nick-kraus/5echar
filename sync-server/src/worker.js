import { SIGNUP_WORDS, SIGNUP_WORD_COUNT } from './signup-words.js';

const FORMAT_ID = 'dnd5e-character-sheet';
const API_VERSION = 2;
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_PORTRAIT_CHARS = 45000;
const PBKDF2_ITERATIONS = 100000;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 24 * 60 * 60 * 1000;
const AUTH_WINDOW_MS = 15 * 60 * 1000;
const AUTH_MAX_FAILURES = 10;
const MAX_CAMPAIGNS_PER_DM = 10;
const MAX_CHARS_PER_CAMPAIGN = 25;
const USERNAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,31}$/;
const RECOVERY_WORD_COUNT = 8;
const DEFAULT_ALLOWED_ORIGINS = 'https://nick-kraus.github.io,http://localhost:8000';
const VALID_VISIBILITIES = new Set(['full', 'summary', 'none']);
const VALID_ADMIN_INVITE_ROLES = new Set(['dm', 'join', 'player', 'viewer']);
const VALID_DM_INVITE_ROLES = new Set(['join', 'player', 'viewer']);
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
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return `${prefix}_${bytesToBase64Url(bytes)}`;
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

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function toNum(v, fallback = 0) {
  if (typeof v === 'boolean' || v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function toNullableNum(v) {
  if (typeof v === 'boolean' || v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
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

async function readJsonBody(request, corsHeaders) {
  const lenHeader = request.headers.get('Content-Length');
  if (lenHeader) {
    const n = Number(lenHeader);
    if (Number.isFinite(n) && n > MAX_BODY_BYTES) {
      return { error: errorResponse('Request exceeds 1 MB limit.', 413, corsHeaders) };
    }
  }
  let raw = '';
  try {
    raw = await request.text();
  } catch {
    return { error: errorResponse('Could not read request body.', 400, corsHeaders) };
  }
  const byteLen = encoder.encode(raw).length;
  if (byteLen > MAX_BODY_BYTES) {
    return { error: errorResponse('Request exceeds 1 MB limit.', 413, corsHeaders) };
  }
  if (!raw.trim()) return { data: {} };
  try {
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) {
      return { error: errorResponse('JSON body must be an object.', 400, corsHeaders) };
    }
    return { data: parsed };
  } catch {
    return { error: errorResponse('Invalid JSON body.', 400, corsHeaders) };
  }
}

function getClientIpKey(request) {
  const cfIp = request.headers.get('CF-Connecting-IP');
  if (cfIp && cfIp.trim()) return cfIp.trim().slice(0, 64);
  const fwd = request.headers.get('X-Forwarded-For');
  if (fwd && fwd.trim()) return fwd.split(',')[0].trim().slice(0, 64);
  return 'unknown';
}

async function checkRateLimit(env, keys) {
  const now = Date.now();
  for (const key of keys) {
    const row = await env.DB.prepare(
      `SELECT locked_until FROM auth_attempts WHERE key = ?`
    ).bind(key).first();
    const lockedUntil = Number(row?.locked_until) || 0;
    if (lockedUntil > now) {
      return { limited: true, retryAfterSec: Math.max(1, Math.ceil((lockedUntil - now) / 1000)) };
    }
  }
  return { limited: false, retryAfterSec: 0 };
}

async function recordAuthFailure(env, keys) {
  const now = Date.now();
  for (const key of keys) {
    const row = await env.DB.prepare(
      `SELECT count, window_start, locked_until FROM auth_attempts WHERE key = ?`
    ).bind(key).first();
    if (!row || (now - (Number(row.window_start) || 0) > AUTH_WINDOW_MS && (Number(row.locked_until) || 0) <= now)) {
      await env.DB.prepare(
        `INSERT OR REPLACE INTO auth_attempts (key, count, window_start, locked_until) VALUES (?, 1, ?, 0)`
      ).bind(key, now).run();
    } else {
      const nextCount = (Number(row.count) || 0) + 1;
      const lockedUntil = nextCount >= AUTH_MAX_FAILURES ? now + AUTH_WINDOW_MS : 0;
      await env.DB.prepare(
        `UPDATE auth_attempts SET count = ?, locked_until = ? WHERE key = ?`
      ).bind(nextCount, lockedUntil, key).run();
    }
  }
}

async function clearAuthFailures(env, keys) {
  for (const key of keys) {
    await env.DB.prepare(`DELETE FROM auth_attempts WHERE key = ?`).bind(key).run();
  }
}

function isServerAdmin(token) {
  return token?.role === 'admin' && !token.user_disabled_at;
}

function isDmAccount(token) {
  return token?.role === 'dm' && Boolean(token.user_id) && !token.user_disabled_at;
}

function isCampaignManager(token, campaign) {
  if (!token || !campaign || token.user_disabled_at) return false;
  if (token.role === 'admin') return true;
  if (token.role === 'dm') {
    if (token.user_id) return Boolean(campaign.owner_user_id) && campaign.owner_user_id === token.user_id;
    return Boolean(token.campaign_id) && token.campaign_id === campaign.id;
  }
  return false;
}

function validateUsername(raw) {
  const username = String(raw || '').trim();
  if (!USERNAME_RE.test(username)) {
    return { error: 'Username must be 2-32 characters (letters, numbers, ".", "_", or "-").' };
  }
  return { username };
}

function formatUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name || row.username,
    role: row.role,
    disabledAt: row.disabled_at || '',
    createdAt: row.created_at || ''
  };
}

function validateCharacterPayload(payload) {
  if (!isPlainObject(payload)) return 'Missing character payload object.';
  if (payload.format !== FORMAT_ID) return `Unrecognized format. Expected "${FORMAT_ID}".`;
  if (!Number.isInteger(payload.schemaVersion) || payload.schemaVersion < 1) {
    return 'Missing or invalid schemaVersion.';
  }
  if (!isPlainObject(payload.character)) return 'Missing character data.';
  return '';
}

function extractSummary(payload, clientSummary = null) {
  const c = isPlainObject(payload?.character) ? payload.character : {};
  const cs = isPlainObject(clientSummary) ? clientSummary : {};
  const ab = isPlainObject(c.abilities) ? c.abilities : {};
  const combat = isPlainObject(c.combat) ? c.combat : {};
  const status = isPlainObject(c.status) ? c.status : {};
  const sp = isPlainObject(c.spellcasting) ? c.spellcasting : {};
  const skills = isPlainObject(c.skills) ? c.skills : {};
  const skillOv = isPlainObject(c.skillOverrides) ? c.skillOverrides : {};
  const details = isPlainObject(c.details) ? c.details : {};

  const classes = Array.isArray(c.classes) && c.classes.length > 0
    ? c.classes.filter(isPlainObject)
    : [{ name: '', level: 1 }];
  const totalLevel = Math.max(
    1,
    classes.reduce((sum, cl) => sum + Math.max(1, Math.round(toNum(cl.level, 1))), 0)
  );
  const classSummary = classes
    .map(cl => {
      const nm = String(cl.name || '').trim();
      const lv = Math.max(1, Math.round(toNum(cl.level, 1)));
      return nm ? `${nm} ${lv}` : `Level ${lv}`;
    })
    .join(' / ');

  const pbAuto = Math.min(6, Math.ceil(Math.min(20, totalLevel) / 4) + 1);
  const pb = toNullableNum(c.proficiencyBonusOverride) ?? pbAuto;
  const dexMod = Math.floor((Math.min(30, Math.max(1, Math.round(toNum(ab.dex, 10)))) - 10) / 2);
  const wisMod = Math.floor((Math.min(30, Math.max(1, Math.round(toNum(ab.wis, 10)))) - 10) / 2);
  const percRank = Math.round(toNum(skills.perception, 0));
  const percTotal = toNullableNum(skillOv.perception) ?? (wisMod + percRank * pb);
  const spellAb = ['int', 'wis', 'cha'].includes(sp.ability) ? sp.ability : 'int';
  const spellAbMod = Math.floor((Math.min(30, Math.max(1, Math.round(toNum(ab[spellAb], 10)))) - 10) / 2);
  const hasSpells = Boolean(
    String(sp.className || '').trim()
    || (Array.isArray(sp.cantrips) && sp.cantrips.length > 0)
    || (isPlainObject(sp.levels) && Object.values(sp.levels).some(l => isPlainObject(l) && (toNum(l.slotsTotal, 0) > 0 || (Array.isArray(l.spells) && l.spells.length > 0))))
    || (isPlainObject(sp.pactMagic) && toNum(sp.pactMagic.slotsTotal, 0) > 0)
    || toNullableNum(sp.saveDcOverride) !== null
  );

  const portraitRaw = typeof details.portrait === 'string' && details.portrait.startsWith('data:image/')
    ? details.portrait
    : '';
  const portrait = portraitRaw && portraitRaw.length <= MAX_PORTRAIT_CHARS ? portraitRaw : '';

  const pickInt = (key, fallback) => {
    const n = toNullableNum(cs[key]);
    return n !== null ? Math.round(n) : fallback;
  };
  const pickNullableInt = (key, fallback) => {
    if (key in cs) {
      if (cs[key] === null) return null;
      const n = toNullableNum(cs[key]);
      if (n !== null) return Math.round(n);
    }
    return fallback;
  };

  return {
    name: String(c.name ?? '').trim().slice(0, 120) || 'Unnamed Character',
    playerName: String(c.playerName ?? '').trim().slice(0, 80),
    classSummary: String(cs.classSummary || classSummary).slice(0, 120),
    totalLevel: Math.max(1, pickInt('totalLevel', totalLevel)),
    hpCurrent: pickInt('hpCurrent', Math.round(toNum(combat.hpCurrent, 0))),
    hpMax: Math.max(0, pickInt('hpMax', Math.max(0, Math.round(toNum(combat.hpMax, 0))))),
    hpTemp: Math.max(0, pickInt('hpTemp', Math.max(0, Math.round(toNum(combat.hpTemp, 0))))),
    ac: pickInt('ac', Math.round(toNum(combat.ac, 10))),
    passivePerception: pickInt('passivePerception', 10 + percTotal),
    spellSaveDc: pickNullableInt('spellSaveDc', hasSpells ? (toNullableNum(sp.saveDcOverride) ?? (8 + pb + spellAbMod)) : null),
    initiative: pickInt('initiative', toNullableNum(combat.initiativeOverride) ?? dexMod),
    speed: String(cs.speed ?? combat.speed ?? '30 ft').slice(0, 40),
    exhaustion: Math.min(6, Math.max(0, Math.round(toNum(status.exhaustion, 0)))),
    conditions: Array.isArray(status.conditions)
      ? status.conditions.filter(x => typeof x === 'string').map(x => x.slice(0, 32)).slice(0, 20)
      : [],
    concentration: String(status.concentration ?? '').trim().slice(0, 80),
    portrait
  };
}

function parseBearerToken(request) {
  const auth = request.headers.get('Authorization') || '';
  const m = auth.match(/^Bearer\s+(\S+)$/i);
  return m ? m[1].trim() : '';
}

async function getAuthenticatedToken(request, env) {
  const raw = parseBearerToken(request);
  if (!raw) return null;
  const hash = await sha256Base64Url(raw);
  const row = await env.DB.prepare(
    `SELECT t.id, t.role, t.user_id, t.campaign_id, t.character_id, t.label, t.created_at, t.expires_at, t.revoked_at,
            u.username, u.display_name, u.disabled_at AS user_disabled_at
     FROM tokens t
     LEFT JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = ? AND t.revoked_at IS NULL`
  ).bind(hash).first();
  if (!row) return null;
  if (row.role === 'reset') return null;
  if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) return null;
  if (row.user_id && row.user_disabled_at) return null;
  return row;
}

async function isServerInitialized(env) {
  const meta = await env.DB.prepare(
    `SELECT value FROM server_meta WHERE key = 'initialized'`
  ).first();
  if (meta?.value) return true;
  const user = await env.DB.prepare(`SELECT id FROM users LIMIT 1`).first();
  return Boolean(user?.id);
}

async function areSignupsEnabled(env) {
  const row = await env.DB.prepare(
    `SELECT value FROM server_meta WHERE key = 'signups_enabled'`
  ).first();
  return !row || row.value !== '0';
}

async function createToken(env, { role, userId = null, campaignId = null, characterId = null, label = '', ttlMs = null }) {
  const raw = randomToken(32);
  const hash = await sha256Base64Url(raw);
  const id = randomId('tok');
  const nowMs = Date.now();
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = ttlMs ? new Date(nowMs + ttlMs).toISOString() : null;
  await env.DB.prepare(
    `INSERT INTO tokens (id, token_hash, role, user_id, campaign_id, character_id, label, created_at, expires_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
  ).bind(id, hash, role, userId, campaignId, characterId, String(label || '').slice(0, 100), createdAt, expiresAt).run();
  return {
    id,
    token: raw,
    role,
    userId: userId || '',
    campaignId: campaignId || '',
    characterId: characterId || '',
    label: String(label || '').slice(0, 100),
    createdAt,
    expiresAt: expiresAt || ''
  };
}

function formatCampaignRow(row, charCount = undefined) {
  const out = {
    id: row.id,
    name: row.name,
    ownerUserId: row.owner_user_id || '',
    partyVisibility: row.party_visibility,
    allowPlayerCreate: Boolean(row.allow_player_create),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
  if (row.owner_username !== undefined) out.ownerUsername = row.owner_username || '';
  if (row.owner_display_name !== undefined) out.ownerDisplayName = row.owner_display_name || row.owner_username || '';
  if (charCount !== undefined) out.characterCount = Number(charCount) || 0;
  return out;
}

function formatCharListItem(row, token, campaign) {
  let summary = {};
  try {
    summary = JSON.parse(row.summary_json || '{}');
  } catch {
    summary = {};
  }
  const isMgr = isCampaignManager(token, campaign);
  const sameCampaign = token.campaign_id === row.campaign_id;
  const isOwner = token.role === 'player' && token.character_id === row.id;
  const canEdit = isMgr || isOwner;
  const canViewSheet = isMgr
    || (token.role === 'viewer' && sameCampaign)
    || isOwner
    || (sameCampaign && row.party_visibility === 'full');
  return {
    id: row.id,
    campaignId: row.campaign_id,
    name: row.name,
    playerName: row.player_name,
    version: Number(row.version) || 1,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by || '',
    canEdit,
    canViewSheet,
    summary
  };
}

function actorLabel(token, fallback = 'DM') {
  return token?.display_name || token?.username || token?.label || fallback;
}

export async function handleRequest(request, env) {
  const corsHeaders = buildCorsHeaders(request, env);
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return errorResponse('Invalid URL.', 400, corsHeaders);
  }

  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method.toUpperCase();

  try {
    // GET /api/health
    if (method === 'GET' && pathname === '/api/health') {
      const initialized = await isServerInitialized(env);
      const signupsEnabled = initialized ? await areSignupsEnabled(env) : false;
      return jsonResponse({ ok: true, initialized, signupsEnabled, apiVersion: API_VERSION }, 200, corsHeaders);
    }

    // POST /api/setup (claim uninitialized server as Server Admin)
    if (method === 'POST' && pathname === '/api/setup') {
      if (await isServerInitialized(env)) {
        return errorResponse('Server is already initialized. Sign in with your account.', 409, corsHeaders);
      }
      const { data, error } = await readJsonBody(request, corsHeaders);
      if (error) return error;
      const { username, error: uErr } = validateUsername(data.username || 'admin');
      if (uErr) return errorResponse(uErr, 400, corsHeaders);
      const passphrase = String(data.passphrase || '');
      if (passphrase.length < 8) {
        return errorResponse('Passphrase must be at least 8 characters.', 400, corsHeaders);
      }
      const displayName = String(data.displayName || username).trim().slice(0, 80) || username;

      // Atomic initialization lock prevents concurrent double-setup races.
      const lockRes = await env.DB.prepare(
        `INSERT OR IGNORE INTO server_meta (key, value) VALUES ('initialized', '1')`
      ).run();
      if (!lockRes?.meta?.changes) {
        return errorResponse('Server is already initialized.', 409, corsHeaders);
      }
      await env.DB.prepare(
        `INSERT OR REPLACE INTO server_meta (key, value) VALUES ('signups_enabled', '1')`
      ).run();

      const salt = new Uint8Array(16);
      crypto.getRandomValues(salt);
      const hashBytes = await derivePassphraseHash(passphrase, salt);
      const recoveryCode = generateRecoveryCode();
      const recoveryHash = await sha256Base64Url(normalizeSignupCode(recoveryCode));
      const userId = randomId('usr');
      const now = new Date().toISOString();
      await env.DB.prepare(
        `INSERT INTO users (id, username, display_name, password_hash, password_salt, recovery_code_hash, role, disabled_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'admin', NULL, ?)`
      ).bind(userId, username, displayName, bytesToBase64Url(hashBytes), bytesToBase64Url(salt), recoveryHash, now).run();

      const tok = await createToken(env, { role: 'admin', userId, label: displayName, ttlMs: SESSION_TTL_MS });
      return jsonResponse({
        token: tok.token,
        role: 'admin',
        tokenId: tok.id,
        recoveryCode,
        user: { id: userId, username, displayName, role: 'admin', disabledAt: '', createdAt: now }
      }, 201, corsHeaders);
    }

    // POST /api/auth/register (self-serve DM account creation using a server signup code)
    if (method === 'POST' && pathname === '/api/auth/register') {
      if (!(await isServerInitialized(env))) {
        return errorResponse('Server has not been initialized yet.', 409, corsHeaders);
      }
      const { data, error } = await readJsonBody(request, corsHeaders);
      if (error) return error;
      const ipKey = `ip:${getClientIpKey(request)}`;
      const rawUser = String(data.username || '').trim().toLowerCase();
      const rateKeys = rawUser ? [ipKey, `reg:${rawUser}`] : [ipKey];
      const rl = await checkRateLimit(env, rateKeys);
      if (rl.limited) {
        return errorResponse(`Too many attempts. Try again in ${rl.retryAfterSec}s.`, 429, corsHeaders, { retryAfterSec: rl.retryAfterSec });
      }
      if (!(await areSignupsEnabled(env))) {
        return errorResponse('New DM signups are currently disabled on this server.', 403, corsHeaders);
      }
      const { username, error: uErr } = validateUsername(data.username);
      if (uErr) return errorResponse(uErr, 400, corsHeaders);
      const passphrase = String(data.passphrase || '');
      if (passphrase.length < 8) {
        return errorResponse('Passphrase must be at least 8 characters.', 400, corsHeaders);
      }
      const normCode = normalizeSignupCode(data.signupCode);
      if (!normCode) return errorResponse('A signup code is required.', 400, corsHeaders);

      const codeHash = await sha256Base64Url(normCode);
      const codeRow = await env.DB.prepare(
        `SELECT id, max_uses, uses_count, revoked_at FROM signup_codes WHERE code_hash = ?`
      ).bind(codeHash).first();
      if (!codeRow || codeRow.revoked_at || (codeRow.max_uses !== null && Number(codeRow.uses_count) >= Number(codeRow.max_uses))) {
        await recordAuthFailure(env, rateKeys);
        return errorResponse('Invalid, revoked, or exhausted signup code.', 403, corsHeaders);
      }

      // Check username uniqueness before consuming a use of the signup code.
      const existingUser = await env.DB.prepare(`SELECT id FROM users WHERE username = ?`).bind(username).first();
      if (existingUser) {
        return errorResponse('That username is already taken.', 409, corsHeaders);
      }

      const consume = await env.DB.prepare(
        `UPDATE signup_codes
         SET uses_count = uses_count + 1
         WHERE id = ? AND revoked_at IS NULL AND (max_uses IS NULL OR uses_count < max_uses)`
      ).bind(codeRow.id).run();
      if (!consume?.meta?.changes) {
        await recordAuthFailure(env, rateKeys);
        return errorResponse('Signup code has been revoked or reached its limit.', 403, corsHeaders);
      }

      const displayName = String(data.displayName || username).trim().slice(0, 80) || username;
      const salt = new Uint8Array(16);
      crypto.getRandomValues(salt);
      const hashBytes = await derivePassphraseHash(passphrase, salt);
      const recoveryCode = generateRecoveryCode();
      const recoveryHash = await sha256Base64Url(normalizeSignupCode(recoveryCode));
      const userId = randomId('usr');
      const now = new Date().toISOString();
      try {
        await env.DB.prepare(
          `INSERT INTO users (id, username, display_name, password_hash, password_salt, recovery_code_hash, role, disabled_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'dm', NULL, ?)`
        ).bind(userId, username, displayName, bytesToBase64Url(hashBytes), bytesToBase64Url(salt), recoveryHash, now).run();
      } catch (err) {
        // Roll back consumed signup code count if username race occurred.
        await env.DB.prepare(
          `UPDATE signup_codes SET uses_count = MAX(0, uses_count - 1) WHERE id = ?`
        ).bind(codeRow.id).run();
        if (String(err?.message || '').toLowerCase().includes('unique')) {
          return errorResponse('That username is already taken.', 409, corsHeaders);
        }
        throw err;
      }

      await clearAuthFailures(env, [`reg:${username.toLowerCase()}`]);
      const tok = await createToken(env, { role: 'dm', userId, label: displayName, ttlMs: SESSION_TTL_MS });
      return jsonResponse({
        token: tok.token,
        role: 'dm',
        tokenId: tok.id,
        recoveryCode,
        user: { id: userId, username, displayName, role: 'dm', disabledAt: '', createdAt: now }
      }, 201, corsHeaders);
    }

    // POST /api/auth/login
    if (method === 'POST' && pathname === '/api/auth/login') {
      if (!(await isServerInitialized(env))) {
        return errorResponse('Server has not been initialized yet.', 409, corsHeaders);
      }
      const { data, error } = await readJsonBody(request, corsHeaders);
      if (error) return error;
      const username = String(data.username || '').trim();
      const passphrase = String(data.passphrase || '');
      if (!username || !passphrase) {
        return errorResponse('Username and passphrase are required.', 400, corsHeaders);
      }
      const ipKey = `ip:${getClientIpKey(request)}`;
      const userKey = `user:${username.toLowerCase()}`;
      const rl = await checkRateLimit(env, [ipKey, userKey]);
      if (rl.limited) {
        return errorResponse(`Too many failed attempts. Try again in ${rl.retryAfterSec}s.`, 429, corsHeaders, { retryAfterSec: rl.retryAfterSec });
      }

      const user = await env.DB.prepare(`SELECT * FROM users WHERE username = ?`).bind(username).first();
      if (!user) {
        await derivePassphraseHash(passphrase, DUMMY_SALT);
        await recordAuthFailure(env, [ipKey, userKey]);
        return errorResponse('Invalid username or passphrase.', 401, corsHeaders);
      }
      const expected = base64UrlToBytes(user.password_hash);
      const actual = await derivePassphraseHash(passphrase, base64UrlToBytes(user.password_salt));
      if (!timingSafeEqualBytes(expected, actual)) {
        await recordAuthFailure(env, [ipKey, userKey]);
        return errorResponse('Invalid username or passphrase.', 401, corsHeaders);
      }
      if (user.disabled_at) {
        return errorResponse('This account has been disabled by the server admin.', 403, corsHeaders);
      }

      await clearAuthFailures(env, [userKey]);
      const tok = await createToken(env, {
        role: user.role,
        userId: user.id,
        label: String(data.label || user.display_name || user.username).slice(0, 80),
        ttlMs: SESSION_TTL_MS
      });
      return jsonResponse({
        token: tok.token,
        role: user.role,
        tokenId: tok.id,
        user: formatUser(user)
      }, 200, corsHeaders);
    }

    // POST /api/auth/reset (redeem single-use admin-issued reset link OR one-time 8-word recovery code)
    if (method === 'POST' && pathname === '/api/auth/reset') {
      const { data, error } = await readJsonBody(request, corsHeaders);
      if (error) return error;
      const ipKey = `ip:${getClientIpKey(request)}`;
      const rawResetToken = String(data.token || '').trim();
      const rawRecoveryCode = String(data.recoveryCode || '').trim();
      const rawUsername = String(data.username || '').trim();
      const passphrase = String(data.passphrase || '');
      if (passphrase.length < 8) return errorResponse('New passphrase must be at least 8 characters.', 400, corsHeaders);

      if (rawRecoveryCode) {
        const userKey = rawUsername ? `user:${rawUsername.toLowerCase()}` : '';
        const rateKeys = userKey ? [ipKey, userKey] : [ipKey];
        const rl = await checkRateLimit(env, rateKeys);
        if (rl.limited) {
          return errorResponse(`Too many attempts. Try again in ${rl.retryAfterSec}s.`, 429, corsHeaders, { retryAfterSec: rl.retryAfterSec });
        }
        if (!rawUsername) return errorResponse('Username is required.', 400, corsHeaders);
        const normRecovery = normalizeSignupCode(rawRecoveryCode);
        if (!normRecovery) return errorResponse('Recovery code is required.', 400, corsHeaders);

        const recoveryHash = await sha256Base64Url(normRecovery);
        const user = await env.DB.prepare(`SELECT * FROM users WHERE username = ?`).bind(rawUsername).first();
        const storedBytes = user?.recovery_code_hash ? encoder.encode(String(user.recovery_code_hash)) : encoder.encode('0'.repeat(43));
        const givenBytes = encoder.encode(recoveryHash);
        const matched = Boolean(user?.recovery_code_hash) && timingSafeEqualBytes(storedBytes, givenBytes);
        if (!matched) {
          await recordAuthFailure(env, rateKeys);
          return errorResponse('Invalid username or recovery code.', 401, corsHeaders);
        }

        const salt = new Uint8Array(16);
        crypto.getRandomValues(salt);
        const hashBytes = await derivePassphraseHash(passphrase, salt);
        const nextRecoveryCode = generateRecoveryCode();
        const nextRecoveryHash = await sha256Base64Url(normalizeSignupCode(nextRecoveryCode));
        const upd = await env.DB.prepare(
          `UPDATE users
           SET password_hash = ?, password_salt = ?, recovery_code_hash = ?
           WHERE id = ? AND recovery_code_hash = ?`
        ).bind(bytesToBase64Url(hashBytes), bytesToBase64Url(salt), nextRecoveryHash, user.id, user.recovery_code_hash).run();
        if (!upd?.meta?.changes) {
          await recordAuthFailure(env, rateKeys);
          return errorResponse('Invalid username or recovery code.', 401, corsHeaders);
        }

        const now = new Date().toISOString();
        await env.DB.prepare(
          `UPDATE tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`
        ).bind(now, user.id).run();
        await clearAuthFailures(env, userKey ? [userKey] : []);

        if (user.disabled_at) {
          return jsonResponse({
            ok: true,
            disabled: true,
            recoveryCode: nextRecoveryCode,
            message: 'Passphrase updated, but this account is currently disabled.'
          }, 200, corsHeaders);
        }
        const tok = await createToken(env, {
          role: user.role,
          userId: user.id,
          label: user.display_name || user.username,
          ttlMs: SESSION_TTL_MS
        });
        return jsonResponse({
          token: tok.token,
          role: user.role,
          tokenId: tok.id,
          recoveryCode: nextRecoveryCode,
          user: formatUser(user)
        }, 200, corsHeaders);
      }

      const rl = await checkRateLimit(env, [ipKey]);
      if (rl.limited) {
        return errorResponse(`Too many attempts. Try again in ${rl.retryAfterSec}s.`, 429, corsHeaders, { retryAfterSec: rl.retryAfterSec });
      }
      if (!rawResetToken) return errorResponse('Reset token or recovery code is required.', 400, corsHeaders);

      const resetHash = await sha256Base64Url(rawResetToken);
      const resetRow = await env.DB.prepare(
        `SELECT id, user_id, expires_at FROM tokens WHERE token_hash = ? AND role = 'reset' AND revoked_at IS NULL`
      ).bind(resetHash).first();
      if (!resetRow || !resetRow.user_id || (resetRow.expires_at && Date.parse(resetRow.expires_at) <= Date.now())) {
        await recordAuthFailure(env, [ipKey]);
        return errorResponse('Invalid or expired password reset link.', 401, corsHeaders);
      }

      const user = await env.DB.prepare(`SELECT * FROM users WHERE id = ?`).bind(resetRow.user_id).first();
      if (!user) return errorResponse('User not found.', 404, corsHeaders);

      const salt = new Uint8Array(16);
      crypto.getRandomValues(salt);
      const hashBytes = await derivePassphraseHash(passphrase, salt);
      await env.DB.prepare(
        `UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?`
      ).bind(bytesToBase64Url(hashBytes), bytesToBase64Url(salt), user.id).run();

      const now = new Date().toISOString();
      // Revoke the reset token and every prior session for this user.
      await env.DB.prepare(
        `UPDATE tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`
      ).bind(now, user.id).run();

      if (user.disabled_at) {
        return jsonResponse({ ok: true, disabled: true, message: 'Passphrase updated, but this account is currently disabled.' }, 200, corsHeaders);
      }
      const tok = await createToken(env, {
        role: user.role,
        userId: user.id,
        label: user.display_name || user.username,
        ttlMs: SESSION_TTL_MS
      });
      return jsonResponse({
        token: tok.token,
        role: user.role,
        tokenId: tok.id,
        user: formatUser(user)
      }, 200, corsHeaders);
    }

    // Require auth for all remaining /api/* endpoints
    if (!pathname.startsWith('/api/')) {
      return errorResponse('Not found.', 404, corsHeaders);
    }
    const token = await getAuthenticatedToken(request, env);
    if (!token) {
      return errorResponse('Authentication required or token expired/revoked.', 401, corsHeaders);
    }

    // POST /api/auth/logout
    if (method === 'POST' && pathname === '/api/auth/logout') {
      const now = new Date().toISOString();
      await env.DB.prepare(
        `UPDATE tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`
      ).bind(now, token.id).run();
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }

    // POST /api/auth/recovery-code (generate a fresh 8-word one-time recovery code; requires current passphrase)
    if (method === 'POST' && pathname === '/api/auth/recovery-code') {
      if (!token.user_id || token.user_disabled_at) {
        return errorResponse('Account session required.', 403, corsHeaders);
      }
      const { data, error } = await readJsonBody(request, corsHeaders);
      if (error) return error;
      const passphrase = String(data.passphrase || '');
      if (!passphrase) return errorResponse('Current passphrase is required.', 400, corsHeaders);

      const ipKey = `ip:${getClientIpKey(request)}`;
      const userKey = `rec:${token.user_id}`;
      const rl = await checkRateLimit(env, [ipKey, userKey]);
      if (rl.limited) {
        return errorResponse(`Too many attempts. Try again in ${rl.retryAfterSec}s.`, 429, corsHeaders, { retryAfterSec: rl.retryAfterSec });
      }
      const user = await env.DB.prepare(`SELECT * FROM users WHERE id = ?`).bind(token.user_id).first();
      if (!user) return errorResponse('User not found.', 404, corsHeaders);
      const expected = base64UrlToBytes(user.password_hash);
      const actual = await derivePassphraseHash(passphrase, base64UrlToBytes(user.password_salt));
      if (!timingSafeEqualBytes(expected, actual)) {
        await recordAuthFailure(env, [ipKey, userKey]);
        return errorResponse('Current passphrase is incorrect.', 401, corsHeaders);
      }
      await clearAuthFailures(env, [userKey]);
      const recoveryCode = generateRecoveryCode();
      const recoveryHash = await sha256Base64Url(normalizeSignupCode(recoveryCode));
      await env.DB.prepare(
        `UPDATE users SET recovery_code_hash = ? WHERE id = ?`
      ).bind(recoveryHash, user.id).run();
      return jsonResponse({ recoveryCode }, 200, corsHeaders);
    }

    // GET /api/me
    if (method === 'GET' && pathname === '/api/me') {
      let campaign = null;
      if (token.campaign_id) {
        const cRow = await env.DB.prepare(`SELECT * FROM campaigns WHERE id = ?`).bind(token.campaign_id).first();
        if (cRow) campaign = formatCampaignRow(cRow);
      }
      return jsonResponse({
        tokenId: token.id,
        role: token.role,
        userId: token.user_id || '',
        username: token.username || '',
        displayName: token.display_name || token.username || '',
        campaignId: token.campaign_id || '',
        characterId: token.character_id || '',
        label: token.label || '',
        campaign
      }, 200, corsHeaders);
    }

    // --- Admin Routes ---
    if (pathname === '/api/admin/overview' && method === 'GET') {
      if (!isServerAdmin(token)) return errorResponse('Server admin access required.', 403, corsHeaders);
      const cmpRows = await env.DB.prepare(
        `SELECT c.*, u.username AS owner_username, u.display_name AS owner_display_name,
                (SELECT COUNT(*) FROM characters ch WHERE ch.campaign_id = c.id) AS char_count,
                (SELECT COALESCE(SUM(LENGTH(ch.payload_json)), 0) FROM characters ch WHERE ch.campaign_id = c.id) AS payload_bytes,
                (SELECT COUNT(*) FROM tokens t WHERE t.campaign_id = c.id AND t.revoked_at IS NULL AND t.role != 'reset') AS active_invite_count,
                (SELECT COUNT(*) FROM tokens t WHERE t.campaign_id = c.id AND t.role = 'dm' AND t.revoked_at IS NULL) AS dm_count
         FROM campaigns c
         LEFT JOIN users u ON u.id = c.owner_user_id
         ORDER BY c.updated_at DESC, c.name ASC`
      ).all();
      const userRows = await env.DB.prepare(
        `SELECT u.id, u.username, u.display_name, u.role, u.disabled_at, u.created_at,
                (SELECT COUNT(*) FROM campaigns c WHERE c.owner_user_id = u.id) AS campaign_count
         FROM users u
         ORDER BY (u.role = 'admin') DESC, u.created_at ASC`
      ).all();
      const codeRows = await env.DB.prepare(
        `SELECT id, code_hint, label, max_uses, uses_count, created_at, revoked_at
         FROM signup_codes
         ORDER BY (revoked_at IS NOT NULL) ASC, created_at DESC`
      ).all();
      const tokRows = await env.DB.prepare(
        `SELECT t.id, t.role, t.user_id, t.campaign_id, t.character_id, t.label, t.created_at, t.expires_at, t.revoked_at,
                c.name AS campaign_name, u.username AS owner_username
         FROM tokens t
         LEFT JOIN campaigns c ON c.id = t.campaign_id
         LEFT JOIN users u ON u.id = t.user_id
         ORDER BY (t.revoked_at IS NOT NULL) ASC, t.created_at DESC`
      ).all();

      const campaigns = (cmpRows.results || []).map(r => ({
        ...formatCampaignRow(r, r.char_count),
        payloadBytes: Number(r.payload_bytes) || 0,
        activeInviteCount: Number(r.active_invite_count) || 0,
        dmCount: Number(r.dm_count) || 0
      }));
      const users = (userRows.results || []).map(u => ({
        id: u.id,
        username: u.username,
        displayName: u.display_name || u.username,
        role: u.role,
        disabledAt: u.disabled_at || '',
        createdAt: u.created_at,
        campaignCount: Number(u.campaign_count) || 0,
        isCurrent: u.id === token.user_id
      }));
      const signupCodes = (codeRows.results || []).map(s => ({
        id: s.id,
        codeHint: s.code_hint || '',
        label: s.label || '',
        maxUses: s.max_uses === null || s.max_uses === undefined ? null : Number(s.max_uses),
        usesCount: Number(s.uses_count) || 0,
        createdAt: s.created_at,
        revokedAt: s.revoked_at || ''
      }));
      const tokens = (tokRows.results || []).map(t => ({
        id: t.id,
        role: t.role,
        userId: t.user_id || '',
        username: t.owner_username || '',
        campaignId: t.campaign_id || '',
        campaignName: t.campaign_name || '',
        characterId: t.character_id || '',
        label: t.label || '',
        createdAt: t.created_at,
        expiresAt: t.expires_at || '',
        revokedAt: t.revoked_at || '',
        isCurrent: t.id === token.id
      }));
      const stats = {
        campaignCount: campaigns.length,
        userCount: users.length,
        characterCount: campaigns.reduce((sum, c) => sum + c.characterCount, 0),
        activeTokenCount: tokens.filter(t => !t.revokedAt && (!t.expiresAt || Date.parse(t.expiresAt) > Date.now())).length,
        totalPayloadBytes: campaigns.reduce((sum, c) => sum + c.payloadBytes, 0)
      };
      const signupsEnabled = await areSignupsEnabled(env);
      return jsonResponse({ stats, settings: { signupsEnabled }, campaigns, users, signupCodes, tokens }, 200, corsHeaders);
    }

    if (pathname === '/api/admin/settings' && method === 'PATCH') {
      if (!isServerAdmin(token)) return errorResponse('Server admin access required.', 403, corsHeaders);
      const { data, error } = await readJsonBody(request, corsHeaders);
      if (error) return error;
      if (data.signupsEnabled !== undefined) {
        await env.DB.prepare(
          `INSERT OR REPLACE INTO server_meta (key, value) VALUES ('signups_enabled', ?)`
        ).bind(data.signupsEnabled ? '1' : '0').run();
      }
      const signupsEnabled = await areSignupsEnabled(env);
      return jsonResponse({ settings: { signupsEnabled } }, 200, corsHeaders);
    }

    if (pathname === '/api/admin/signup-codes' && method === 'POST') {
      if (!isServerAdmin(token)) return errorResponse('Server admin access required.', 403, corsHeaders);
      const { data, error } = await readJsonBody(request, corsHeaders);
      if (error) return error;
      const code = generateReadableSignupCode();
      const codeHash = await sha256Base64Url(normalizeSignupCode(code));
      const codeParts = code.split('-');
      const codeHint = codeParts.length >= 2
        ? `${codeParts[0]}-…-${codeParts[codeParts.length - 1]}`
        : `${code.slice(0, 3)}-…-${code.slice(-4)}`;
      const label = String(data.label || 'DM Signup').trim().slice(0, 80) || 'DM Signup';
      const maxUses = data.maxUses === null || data.maxUses === undefined || data.maxUses === ''
        ? null
        : Math.max(1, Math.min(1000, Math.round(Number(data.maxUses))));
      if (maxUses !== null && !Number.isFinite(maxUses)) {
        return errorResponse('Invalid maxUses value.', 400, corsHeaders);
      }
      const id = randomId('sgc');
      const now = new Date().toISOString();
      await env.DB.prepare(
        `INSERT INTO signup_codes (id, code_hash, code_hint, label, max_uses, uses_count, created_by_user_id, created_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?, NULL)`
      ).bind(id, codeHash, codeHint, label, maxUses, token.user_id || null, now).run();
      return jsonResponse({
        signupCode: { id, code, codeHint, label, maxUses, usesCount: 0, createdAt: now, revokedAt: '' }
      }, 201, corsHeaders);
    }

    const codeDelMatch = pathname.match(/^\/api\/admin\/signup-codes\/([^/]+)$/);
    if (codeDelMatch && method === 'DELETE') {
      if (!isServerAdmin(token)) return errorResponse('Server admin access required.', 403, corsHeaders);
      const codeId = decodeURIComponent(codeDelMatch[1]);
      const now = new Date().toISOString();
      const upd = await env.DB.prepare(
        `UPDATE signup_codes SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`
      ).bind(now, codeId).run();
      if (!upd?.meta?.changes) return errorResponse('Signup code not found or already revoked.', 404, corsHeaders);
      return jsonResponse({ ok: true, revokedAt: now }, 200, corsHeaders);
    }

    const userResetMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/reset-token$/);
    if (userResetMatch && method === 'POST') {
      if (!isServerAdmin(token)) return errorResponse('Server admin access required.', 403, corsHeaders);
      const targetUserId = decodeURIComponent(userResetMatch[1]);
      const user = await env.DB.prepare(`SELECT id, username, display_name FROM users WHERE id = ?`).bind(targetUserId).first();
      if (!user) return errorResponse('User not found.', 404, corsHeaders);
      const now = new Date().toISOString();
      // Revoke any previous unused reset tokens for this user.
      await env.DB.prepare(
        `UPDATE tokens SET revoked_at = ? WHERE user_id = ? AND role = 'reset' AND revoked_at IS NULL`
      ).bind(now, targetUserId).run();
      const created = await createToken(env, {
        role: 'reset',
        userId: targetUserId,
        label: `Password Reset (${user.username})`,
        ttlMs: RESET_TTL_MS
      });
      return jsonResponse({
        reset: { id: created.id, token: created.token, username: user.username, expiresAt: created.expiresAt }
      }, 201, corsHeaders);
    }

    const adminUserMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)$/);
    if (adminUserMatch) {
      if (!isServerAdmin(token)) return errorResponse('Server admin access required.', 403, corsHeaders);
      const targetUserId = decodeURIComponent(adminUserMatch[1]);
      const user = await env.DB.prepare(`SELECT * FROM users WHERE id = ?`).bind(targetUserId).first();
      if (!user) return errorResponse('User not found.', 404, corsHeaders);

      if (method === 'PATCH') {
        const { data, error } = await readJsonBody(request, corsHeaders);
        if (error) return error;
        if (targetUserId === token.user_id && data.disabled) {
          return errorResponse('Cannot disable your own admin account.', 400, corsHeaders);
        }
        const now = new Date().toISOString();
        const disabledAt = data.disabled ? now : null;
        await env.DB.prepare(`UPDATE users SET disabled_at = ? WHERE id = ?`).bind(disabledAt, targetUserId).run();
        if (disabledAt) {
          await env.DB.prepare(
            `UPDATE tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`
          ).bind(now, targetUserId).run();
        }
        const updated = await env.DB.prepare(`SELECT * FROM users WHERE id = ?`).bind(targetUserId).first();
        return jsonResponse({ user: formatUser(updated) }, 200, corsHeaders);
      }

      if (method === 'DELETE') {
        if (targetUserId === token.user_id) {
          return errorResponse('Cannot delete your own admin account.', 400, corsHeaders);
        }
        await env.DB.prepare(`DELETE FROM users WHERE id = ?`).bind(targetUserId).run();
        return jsonResponse({ ok: true }, 200, corsHeaders);
      }
    }

    // --- Campaign Routes ---
    if (method === 'GET' && pathname === '/api/campaigns') {
      if (isServerAdmin(token)) {
        const rows = await env.DB.prepare(
          `SELECT c.*, u.username AS owner_username, u.display_name AS owner_display_name, COUNT(ch.id) AS char_count
           FROM campaigns c
           LEFT JOIN users u ON u.id = c.owner_user_id
           LEFT JOIN characters ch ON ch.campaign_id = c.id
           GROUP BY c.id
           ORDER BY c.updated_at DESC, c.name ASC`
        ).all();
        return jsonResponse({
          campaigns: (rows.results || []).map(r => formatCampaignRow(r, r.char_count))
        }, 200, corsHeaders);
      }
      if (isDmAccount(token)) {
        const rows = await env.DB.prepare(
          `SELECT c.*, u.username AS owner_username, u.display_name AS owner_display_name, COUNT(ch.id) AS char_count
           FROM campaigns c
           LEFT JOIN users u ON u.id = c.owner_user_id
           LEFT JOIN characters ch ON ch.campaign_id = c.id
           WHERE c.owner_user_id = ?
           GROUP BY c.id
           ORDER BY c.updated_at DESC, c.name ASC`
        ).bind(token.user_id).all();
        return jsonResponse({
          campaigns: (rows.results || []).map(r => formatCampaignRow(r, r.char_count))
        }, 200, corsHeaders);
      }
      if (!token.campaign_id) return jsonResponse({ campaigns: [] }, 200, corsHeaders);
      const row = await env.DB.prepare(
        `SELECT c.*, COUNT(ch.id) AS char_count
         FROM campaigns c
         LEFT JOIN characters ch ON ch.campaign_id = c.id
         WHERE c.id = ?
         GROUP BY c.id`
      ).bind(token.campaign_id).first();
      return jsonResponse({
        campaigns: row ? [formatCampaignRow(row, row.char_count)] : []
      }, 200, corsHeaders);
    }

    if (method === 'POST' && pathname === '/api/campaigns') {
      if (!isServerAdmin(token) && !isDmAccount(token)) {
        return errorResponse('Sign in with a DM or admin account to create a campaign.', 403, corsHeaders);
      }
      const { data, error } = await readJsonBody(request, corsHeaders);
      if (error) return error;
      if (!isServerAdmin(token)) {
        const cntRow = await env.DB.prepare(
          `SELECT COUNT(*) AS cnt FROM campaigns WHERE owner_user_id = ?`
        ).bind(token.user_id).first();
        if ((Number(cntRow?.cnt) || 0) >= MAX_CAMPAIGNS_PER_DM) {
          return errorResponse(`Campaign limit reached (max ${MAX_CAMPAIGNS_PER_DM} per DM).`, 403, corsHeaders);
        }
      }
      const name = String(data.name || '').trim().slice(0, 120);
      if (!name) return errorResponse('Campaign name is required.', 400, corsHeaders);
      const partyVisibility = VALID_VISIBILITIES.has(data.partyVisibility) ? data.partyVisibility : 'full';
      const allowPlayerCreate = data.allowPlayerCreate === undefined ? 1 : (data.allowPlayerCreate ? 1 : 0);
      const id = randomId('cmp');
      const now = new Date().toISOString();
      await env.DB.prepare(
        `INSERT INTO campaigns (id, name, owner_user_id, party_visibility, allow_player_create, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).bind(id, name, token.user_id || null, partyVisibility, allowPlayerCreate, now, now).run();
      return jsonResponse({
        campaign: {
          id,
          name,
          ownerUserId: token.user_id || '',
          ownerUsername: token.username || '',
          ownerDisplayName: token.display_name || token.username || '',
          partyVisibility,
          allowPlayerCreate: Boolean(allowPlayerCreate),
          createdAt: now,
          updatedAt: now,
          characterCount: 0
        }
      }, 201, corsHeaders);
    }

    const cmpMatch = pathname.match(/^\/api\/campaigns\/([^/]+)$/);
    if (cmpMatch) {
      const cmpId = decodeURIComponent(cmpMatch[1]);
      const existing = await env.DB.prepare(`SELECT * FROM campaigns WHERE id = ?`).bind(cmpId).first();
      if (!existing) return errorResponse('Campaign not found.', 404, corsHeaders);

      if (method === 'PATCH') {
        if (!isCampaignManager(token, existing)) {
          return errorResponse('Campaign manager access required.', 403, corsHeaders);
        }
        const { data, error } = await readJsonBody(request, corsHeaders);
        if (error) return error;
        const name = data.name !== undefined ? String(data.name || '').trim().slice(0, 120) : existing.name;
        if (!name) return errorResponse('Campaign name cannot be empty.', 400, corsHeaders);
        const partyVisibility = data.partyVisibility !== undefined
          ? (VALID_VISIBILITIES.has(data.partyVisibility) ? data.partyVisibility : null)
          : existing.party_visibility;
        if (!partyVisibility) return errorResponse('Invalid partyVisibility.', 400, corsHeaders);
        const allowPlayerCreate = data.allowPlayerCreate !== undefined
          ? (data.allowPlayerCreate ? 1 : 0)
          : existing.allow_player_create;
        const now = new Date().toISOString();
        await env.DB.prepare(
          `UPDATE campaigns SET name = ?, party_visibility = ?, allow_player_create = ?, updated_at = ?
           WHERE id = ?`
        ).bind(name, partyVisibility, allowPlayerCreate, now, cmpId).run();
        const updated = await env.DB.prepare(`SELECT * FROM campaigns WHERE id = ?`).bind(cmpId).first();
        return jsonResponse({ campaign: formatCampaignRow(updated) }, 200, corsHeaders);
      }

      if (method === 'DELETE') {
        const canDelete = isServerAdmin(token) || (isDmAccount(token) && existing.owner_user_id === token.user_id);
        if (!canDelete) {
          return errorResponse('Only the campaign owner or server admin can delete this campaign.', 403, corsHeaders);
        }
        await env.DB.prepare(`DELETE FROM campaigns WHERE id = ?`).bind(cmpId).run();
        return jsonResponse({ ok: true }, 200, corsHeaders);
      }
    }

    const cmpCharsMatch = pathname.match(/^\/api\/campaigns\/([^/]+)\/characters$/);
    if (cmpCharsMatch) {
      const cmpId = decodeURIComponent(cmpCharsMatch[1]);
      const campaign = await env.DB.prepare(`SELECT * FROM campaigns WHERE id = ?`).bind(cmpId).first();
      if (!campaign) return errorResponse('Campaign not found.', 404, corsHeaders);
      const isMgr = isCampaignManager(token, campaign);
      if (!isMgr && token.campaign_id !== cmpId) {
        return errorResponse('Not authorized for this campaign.', 403, corsHeaders);
      }

      if (method === 'GET') {
        let rows;
        if (isMgr || token.role === 'viewer') {
          rows = await env.DB.prepare(
            `SELECT ch.id, ch.campaign_id, ch.name, ch.player_name, ch.summary_json, ch.version, ch.updated_at, ch.updated_by,
                    c.party_visibility
             FROM characters ch
             JOIN campaigns c ON c.id = ch.campaign_id
             WHERE ch.campaign_id = ?
             ORDER BY ch.name COLLATE NOCASE ASC`
          ).bind(cmpId).all();
        } else if (token.role === 'player') {
          if (campaign.party_visibility === 'none') {
            rows = await env.DB.prepare(
              `SELECT ch.id, ch.campaign_id, ch.name, ch.player_name, ch.summary_json, ch.version, ch.updated_at, ch.updated_by,
                      c.party_visibility
               FROM characters ch
               JOIN campaigns c ON c.id = ch.campaign_id
               WHERE ch.campaign_id = ? AND ch.id = ?`
            ).bind(cmpId, token.character_id || '').all();
          } else {
            rows = await env.DB.prepare(
              `SELECT ch.id, ch.campaign_id, ch.name, ch.player_name, ch.summary_json, ch.version, ch.updated_at, ch.updated_by,
                      c.party_visibility
               FROM characters ch
               JOIN campaigns c ON c.id = ch.campaign_id
               WHERE ch.campaign_id = ?
               ORDER BY ch.name COLLATE NOCASE ASC`
            ).bind(cmpId).all();
          }
        } else {
          if (campaign.party_visibility === 'none') {
            return jsonResponse({ campaign: formatCampaignRow(campaign), characters: [] }, 200, corsHeaders);
          }
          rows = await env.DB.prepare(
            `SELECT ch.id, ch.campaign_id, ch.name, ch.player_name, ch.summary_json, ch.version, ch.updated_at, ch.updated_by,
                    c.party_visibility
             FROM characters ch
             JOIN campaigns c ON c.id = ch.campaign_id
             WHERE ch.campaign_id = ?
             ORDER BY ch.name COLLATE NOCASE ASC`
          ).bind(cmpId).all();
        }
        return jsonResponse({
          campaign: formatCampaignRow(campaign),
          characters: (rows.results || []).map(r => formatCharListItem(r, token, campaign))
        }, 200, corsHeaders);
      }

      if (method === 'POST') {
        if (!isMgr) {
          if (token.role !== 'join') {
            return errorResponse('Only the DM or a campaign join invite can add a character.', 403, corsHeaders);
          }
          if (!campaign.allow_player_create) {
            return errorResponse('The DM has disabled new players joining this campaign.', 403, corsHeaders);
          }
        }
        if (!isServerAdmin(token)) {
          const cntRow = await env.DB.prepare(
            `SELECT COUNT(*) AS cnt FROM characters WHERE campaign_id = ?`
          ).bind(cmpId).first();
          if ((Number(cntRow?.cnt) || 0) >= MAX_CHARS_PER_CAMPAIGN) {
            return errorResponse(`Character limit reached (max ${MAX_CHARS_PER_CAMPAIGN} per campaign).`, 403, corsHeaders);
          }
        }
        const { data, error } = await readJsonBody(request, corsHeaders);
        if (error) return error;
        const payload = data.payload;
        const vErr = validateCharacterPayload(payload);
        if (vErr) return errorResponse(vErr, 400, corsHeaders);

        const summary = extractSummary(payload, data.summary);
        const id = randomId('chr');
        const now = new Date().toISOString();
        const updatedBy = isMgr
          ? actorLabel(token, isServerAdmin(token) ? 'Admin' : 'DM')
          : (summary.playerName || summary.name);
        await env.DB.prepare(
          `INSERT INTO characters (id, campaign_id, name, player_name, summary_json, payload_json, version, updated_at, updated_by)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`
        ).bind(
          id, cmpId, summary.name, summary.playerName,
          JSON.stringify(summary), JSON.stringify(payload), now, updatedBy
        ).run();
        await env.DB.prepare(`UPDATE campaigns SET updated_at = ? WHERE id = ?`).bind(now, cmpId).run();

        let playerToken = null;
        if (token.role === 'join') {
          const minted = await createToken(env, {
            role: 'player',
            campaignId: cmpId,
            characterId: id,
            label: summary.playerName ? `${summary.name} (${summary.playerName})` : summary.name
          });
          playerToken = minted.token;
        }
        return jsonResponse({
          character: {
            id,
            campaignId: cmpId,
            name: summary.name,
            playerName: summary.playerName,
            version: 1,
            updatedAt: now,
            updatedBy,
            canEdit: true,
            canViewSheet: true,
            summary
          },
          playerToken
        }, 201, corsHeaders);
      }
    }

    const charMatch = pathname.match(/^\/api\/characters\/([^/]+)$/);
    if (charMatch) {
      const charId = decodeURIComponent(charMatch[1]);
      const row = await env.DB.prepare(
        `SELECT ch.*, c.party_visibility, c.owner_user_id
         FROM characters ch
         JOIN campaigns c ON c.id = ch.campaign_id
         WHERE ch.id = ?`
      ).bind(charId).first();
      if (!row) return errorResponse('Character not found.', 404, corsHeaders);

      const cmpObj = { id: row.campaign_id, owner_user_id: row.owner_user_id };
      const isMgr = isCampaignManager(token, cmpObj);
      const isOwner = token.role === 'player' && token.character_id === row.id;
      const sameCampaign = token.campaign_id === row.campaign_id;

      if (method === 'GET') {
        const canView = isMgr
          || (token.role === 'viewer' && sameCampaign)
          || isOwner
          || (sameCampaign && row.party_visibility === 'full' && (token.role === 'player' || token.role === 'join'));
        if (!canView) return errorResponse('You do not have permission to open this full character sheet.', 403, corsHeaders);
        const canEdit = isMgr || isOwner;
        let payload = null;
        try {
          payload = JSON.parse(row.payload_json);
        } catch {
          return errorResponse('Stored character payload is corrupted.', 500, corsHeaders);
        }
        let summary = {};
        try {
          summary = JSON.parse(row.summary_json || '{}');
        } catch {
          summary = {};
        }
        return jsonResponse({
          id: row.id,
          campaignId: row.campaign_id,
          name: row.name,
          playerName: row.player_name,
          version: Number(row.version) || 1,
          updatedAt: row.updated_at,
          updatedBy: row.updated_by || '',
          canEdit,
          summary,
          payload
        }, 200, corsHeaders);
      }

      if (method === 'PUT') {
        if (!isMgr && !isOwner) {
          return errorResponse('Read-only access: you cannot edit this character.', 403, corsHeaders);
        }
        const { data, error } = await readJsonBody(request, corsHeaders);
        if (error) return error;
        const vErr = validateCharacterPayload(data.payload);
        if (vErr) return errorResponse(vErr, 400, corsHeaders);

        const currentVer = Number(row.version) || 1;
        const expectedVer = data.expectedVersion !== undefined ? Number(data.expectedVersion) : currentVer;
        if (!Number.isInteger(expectedVer) || expectedVer !== currentVer) {
          return errorResponse('This character was updated somewhere else.', 409, corsHeaders, {
            currentVersion: currentVer,
            updatedAt: row.updated_at,
            updatedBy: row.updated_by || ''
          });
        }

        const summary = extractSummary(data.payload, data.summary);
        const now = new Date().toISOString();
        const updatedBy = isMgr
          ? actorLabel(token, isServerAdmin(token) ? 'Admin' : 'DM')
          : (summary.playerName || token.label || summary.name);
        const upd = await env.DB.prepare(
          `UPDATE characters
           SET name = ?, player_name = ?, summary_json = ?, payload_json = ?,
               version = version + 1, updated_at = ?, updated_by = ?
           WHERE id = ? AND version = ?`
        ).bind(
          summary.name, summary.playerName, JSON.stringify(summary), JSON.stringify(data.payload),
          now, updatedBy, charId, currentVer
        ).run();

        if (!upd?.meta?.changes) {
          const latest = await env.DB.prepare(
            `SELECT version, updated_at, updated_by FROM characters WHERE id = ?`
          ).bind(charId).first();
          return errorResponse('This character was updated somewhere else.', 409, corsHeaders, {
            currentVersion: Number(latest?.version) || currentVer + 1,
            updatedAt: latest?.updated_at || now,
            updatedBy: latest?.updated_by || ''
          });
        }
        await env.DB.prepare(`UPDATE campaigns SET updated_at = ? WHERE id = ?`).bind(now, row.campaign_id).run();
        return jsonResponse({
          id: charId,
          campaignId: row.campaign_id,
          version: currentVer + 1,
          updatedAt: now,
          updatedBy,
          summary
        }, 200, corsHeaders);
      }

      if (method === 'DELETE') {
        if (!isMgr) return errorResponse('Campaign manager access required.', 403, corsHeaders);
        await env.DB.prepare(`DELETE FROM characters WHERE id = ?`).bind(charId).run();
        return jsonResponse({ ok: true }, 200, corsHeaders);
      }
    }

    // Invites: /api/campaigns/:id/invites
    const invListMatch = pathname.match(/^\/api\/campaigns\/([^/]+)\/invites$/);
    if (invListMatch) {
      const cmpId = decodeURIComponent(invListMatch[1]);
      const campaign = await env.DB.prepare(`SELECT * FROM campaigns WHERE id = ?`).bind(cmpId).first();
      if (!campaign) return errorResponse('Campaign not found.', 404, corsHeaders);
      if (!isCampaignManager(token, campaign)) {
        return errorResponse('Campaign manager access required.', 403, corsHeaders);
      }

      if (method === 'GET') {
        const rows = isServerAdmin(token)
          ? await env.DB.prepare(
            `SELECT id, role, campaign_id, character_id, label, created_at, expires_at, revoked_at
             FROM tokens WHERE campaign_id = ? AND role != 'reset'
             ORDER BY created_at DESC`
          ).bind(cmpId).all()
          : await env.DB.prepare(
            `SELECT id, role, campaign_id, character_id, label, created_at, expires_at, revoked_at
             FROM tokens WHERE campaign_id = ? AND role IN ('join', 'player', 'viewer')
             ORDER BY created_at DESC`
          ).bind(cmpId).all();
        return jsonResponse({
          invites: (rows.results || []).map(r => ({
            id: r.id,
            role: r.role,
            campaignId: r.campaign_id,
            characterId: r.character_id || '',
            label: r.label || '',
            createdAt: r.created_at,
            expiresAt: r.expires_at || '',
            revokedAt: r.revoked_at || ''
          }))
        }, 200, corsHeaders);
      }

      if (method === 'POST') {
        const { data, error } = await readJsonBody(request, corsHeaders);
        if (error) return error;
        const requestedRole = String(data.role || 'join');
        if (requestedRole === 'dm' && !isServerAdmin(token)) {
          return errorResponse('Only the server admin can create scoped DM links.', 403, corsHeaders);
        }
        const allowedRoles = isServerAdmin(token) ? VALID_ADMIN_INVITE_ROLES : VALID_DM_INVITE_ROLES;
        if (!allowedRoles.has(requestedRole)) {
          return errorResponse('Invalid invite role.', 400, corsHeaders);
        }
        let characterId = null;
        if (requestedRole === 'player') {
          characterId = String(data.characterId || '').trim() || null;
          if (!characterId) return errorResponse('characterId is required for player invites.', 400, corsHeaders);
          const ch = await env.DB.prepare(
            `SELECT id FROM characters WHERE id = ? AND campaign_id = ?`
          ).bind(characterId, cmpId).first();
          if (!ch) return errorResponse('Character not found in this campaign.', 404, corsHeaders);
        }
        const defaultLabel = requestedRole === 'dm'
          ? 'Campaign DM Link'
          : (requestedRole === 'join' ? 'Campaign Join Link' : requestedRole === 'viewer' ? 'Party Viewer Link' : 'Player Link');
        const label = String(data.label || defaultLabel).slice(0, 100);
        const created = await createToken(env, { role: requestedRole, campaignId: cmpId, characterId, label });
        return jsonResponse({ invite: created }, 201, corsHeaders);
      }
    }

    // Revoke invite/session: DELETE /api/invites/:tokenId
    const invDelMatch = pathname.match(/^\/api\/invites\/([^/]+)$/);
    if (invDelMatch && method === 'DELETE') {
      const tokId = decodeURIComponent(invDelMatch[1]);
      if (tokId === token.id) {
        return errorResponse('Cannot revoke your active session token. Use Sign Out instead.', 400, corsHeaders);
      }
      const target = await env.DB.prepare(
        `SELECT t.id, t.role, t.campaign_id, t.revoked_at, c.owner_user_id
         FROM tokens t
         LEFT JOIN campaigns c ON c.id = t.campaign_id
         WHERE t.id = ?`
      ).bind(tokId).first();
      if (!target || target.revoked_at) {
        return errorResponse('Invite or session not found or already revoked.', 404, corsHeaders);
      }
      const canRevoke = isServerAdmin(token)
        || (VALID_DM_INVITE_ROLES.has(target.role) && target.campaign_id && isCampaignManager(token, { id: target.campaign_id, owner_user_id: target.owner_user_id }));
      if (!canRevoke) {
        return errorResponse('Not authorized to revoke this token.', 403, corsHeaders);
      }
      const now = new Date().toISOString();
      await env.DB.prepare(
        `UPDATE tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`
      ).bind(now, tokId).run();
      return jsonResponse({ ok: true, revokedAt: now }, 200, corsHeaders);
    }

    return errorResponse('Endpoint not found.', 404, corsHeaders);
  } catch (err) {
    console.error('Worker error:', err);
    return errorResponse('Internal server error.', 500, corsHeaders);
  }
}

export { generateReadableSignupCode, generateRecoveryCode, normalizeSignupCode, RECOVERY_WORD_COUNT };

export default {
  fetch: handleRequest
};
