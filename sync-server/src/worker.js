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
const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;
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

class ApiError extends Error {
  constructor(message, status, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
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

async function enforceRateLimit(env, keys, msg = 'Too many attempts.') {
  const now = Date.now();
  for (const key of keys) {
    const row = await env.DB.prepare(
      `SELECT locked_until FROM auth_attempts WHERE key = ?`
    ).bind(key).first();
    const lockedUntil = Number(row?.locked_until) || 0;
    if (lockedUntil > now) {
      const retryAfterSec = Math.max(1, Math.ceil((lockedUntil - now) / 1000));
      throw new ApiError(`${msg} Try again in ${retryAfterSec}s.`, 429, { retryAfterSec });
    }
  }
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

async function revokeUserTokens(env, userId, now = new Date().toISOString()) {
  await env.DB.prepare(
    `UPDATE tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`
  ).bind(now, userId).run();
}

function requirePassphrase(raw, msg = 'Passphrase must be at least 8 characters.') {
  const passphrase = String(raw || '');
  if (passphrase.length < 8) throw new ApiError(msg, 400);
  return passphrase;
}

function requireAdmin(token) {
  if (!isServerAdmin(token)) throw new ApiError('Server admin access required.', 403);
}

async function requireCampaign(env, cmpId) {
  const campaign = await env.DB.prepare(`SELECT * FROM campaigns WHERE id = ?`).bind(cmpId).first();
  if (!campaign) throw new ApiError('Campaign not found.', 404);
  return campaign;
}

function requireCampaignManager(token, campaign) {
  if (!isCampaignManager(token, campaign)) throw new ApiError('Campaign manager access required.', 403);
}

async function recordAuthFailure(env, keys) {
  const now = Date.now();
  const lockUntil = now + AUTH_WINDOW_MS;
  const stmts = keys.map(key =>
    env.DB.prepare(
      `INSERT INTO auth_attempts (key, count, window_start, locked_until)
       VALUES (?, 1, ?, 0)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE
           WHEN (? - auth_attempts.window_start > ?) AND auth_attempts.locked_until <= ? THEN 1
           ELSE auth_attempts.count + 1
         END,
         window_start = CASE
           WHEN (? - auth_attempts.window_start > ?) AND auth_attempts.locked_until <= ? THEN ?
           ELSE auth_attempts.window_start
         END,
         locked_until = CASE
           WHEN (? - auth_attempts.window_start > ?) AND auth_attempts.locked_until <= ? THEN 0
           WHEN (auth_attempts.count + 1) >= ? THEN ?
           ELSE auth_attempts.locked_until
         END`
    ).bind(
      key, now,
      now, AUTH_WINDOW_MS, now,
      now, AUTH_WINDOW_MS, now, now,
      now, AUTH_WINDOW_MS, now, AUTH_MAX_FAILURES, lockUntil
    )
  );
  stmts.push(
    env.DB.prepare(
      `DELETE FROM auth_attempts WHERE locked_until <= ? AND window_start < ?`
    ).bind(now, now - AUTH_WINDOW_MS)
  );
  if (typeof env.DB.batch === 'function') {
    await env.DB.batch(stmts);
  } else {
    for (const s of stmts) await s.run();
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
    throw new ApiError('Username must be 2-32 characters (letters, numbers, ".", "_", or "-").', 400);
  }
  return username;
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

  const abilityMod = key => Math.floor((Math.min(30, Math.max(1, Math.round(toNum(ab[key], 10)))) - 10) / 2);
  const pbAuto = Math.min(6, Math.ceil(Math.min(20, totalLevel) / 4) + 1);
  const pb = toNullableNum(c.proficiencyBonusOverride) ?? pbAuto;
  const dexMod = abilityMod('dex');
  const wisMod = abilityMod('wis');
  const percRank = Math.round(toNum(skills.perception, 0));
  const percTotal = toNullableNum(skillOv.perception) ?? (wisMod + percRank * pb);
  const spellAb = ['int', 'wis', 'cha'].includes(sp.ability) ? sp.ability : 'int';
  const spellAbMod = abilityMod(spellAb);
  const hasSpells = Boolean(
    String(sp.className || '').trim()
    || (Array.isArray(sp.cantrips) && sp.cantrips.length > 0)
    || (isPlainObject(sp.levels) && Object.values(sp.levels).some(l => isPlainObject(l) && (toNum(l.slotsTotal, 0) > 0 || (Array.isArray(l.spells) && l.spells.length > 0))))
    || (isPlainObject(sp.pactMagic) && toNum(sp.pactMagic.slotsTotal, 0) > 0)
    || toNullableNum(sp.saveDcOverride) !== null
  );

  const rawPortraitStr = typeof details.portrait === 'string' ? details.portrait.trim() : '';
  const portraitRaw = SAFE_IMAGE_DATA_URL_RE.test(rawPortraitStr) ? rawPortraitStr : '';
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
    hpMax: Math.max(0, pickInt('hpMax', Math.round(toNum(combat.hpMax, 0)))),
    hpTemp: Math.max(0, pickInt('hpTemp', Math.round(toNum(combat.hpTemp, 0)))),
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

function parseSummaryJson(raw) {
  try {
    return JSON.parse(raw || '{}');
  } catch {
    return {};
  }
}

function formatTokenRow(t, extra = {}) {
  return {
    id: t.id,
    role: t.role,
    campaignId: t.campaign_id || '',
    characterId: t.character_id || '',
    label: t.label || '',
    createdAt: t.created_at,
    expiresAt: t.expires_at || '',
    revokedAt: t.revoked_at || '',
    ...extra
  };
}

function formatCharListItem(row, token, campaign) {
  const summary = parseSummaryJson(row.summary_json);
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

async function issueSessionResponse(ctx, user, { status = 200, label = '', extra = {} } = {}) {
  const tok = await createToken(ctx.env, {
    role: user.role,
    userId: user.id,
    label: String(label || user.display_name || user.username).slice(0, 80),
    ttlMs: SESSION_TTL_MS
  });
  return ctx.ok({
    token: tok.token,
    role: user.role,
    tokenId: tok.id,
    ...extra,
    user: formatUser(user)
  }, status);
}

function conflictResponse(currentVersion, updatedAt, updatedBy) {
  throw new ApiError('This character was updated somewhere else.', 409, {
    currentVersion,
    updatedAt,
    updatedBy: updatedBy || ''
  });
}

async function handlePublicAuth(ctx) {
  const { request, env, pathname, method, ok } = ctx;

  if (method === 'GET' && pathname === '/api/health') {
    const initialized = await isServerInitialized(env);
    const signupsEnabled = initialized ? await areSignupsEnabled(env) : false;
    return ok({ ok: true, initialized, signupsEnabled, apiVersion: API_VERSION });
  }

  if (method === 'POST' && pathname === '/api/setup') {
    if (await isServerInitialized(env)) {
      throw new ApiError('Server is already initialized. Sign in with your account.', 409);
    }
    const data = await parseJsonBody(request);
    const username = validateUsername(data.username || 'admin');
    const passphrase = requirePassphrase(data.passphrase);
    const displayName = String(data.displayName || username).trim().slice(0, 80) || username;

    const { hashB64, saltB64 } = await hashNewPassphrase(passphrase);
    const recovery = await issueRecoveryCode();
    const userId = randomId('usr');
    const now = new Date().toISOString();

    // Commit initialization flags and admin user atomically so concurrent setups or mid-flight errors cannot brick /api/setup.
    const setupStmts = [
      env.DB.prepare(`INSERT INTO server_meta (key, value) VALUES ('initialized', '1')`),
      env.DB.prepare(`INSERT OR REPLACE INTO server_meta (key, value) VALUES ('signups_enabled', '1')`),
      env.DB.prepare(
        `INSERT INTO users (id, username, display_name, password_hash, password_salt, recovery_code_hash, role, disabled_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'admin', NULL, ?)`
      ).bind(userId, username, displayName, hashB64, saltB64, recovery.hash, now)
    ];
    try {
      if (typeof env.DB.batch === 'function') {
        await env.DB.batch(setupStmts);
      } else {
        for (const s of setupStmts) await s.run();
      }
    } catch (err) {
      if (/UNIQUE|PRIMARY KEY|CONSTRAINT/i.test(String(err?.message || ''))) {
        throw new ApiError('Server is already initialized.', 409);
      }
      throw err;
    }

    const user = { id: userId, username, display_name: displayName, role: 'admin', disabled_at: '', created_at: now };
    return issueSessionResponse(ctx, user, { status: 201, label: displayName, extra: { recoveryCode: recovery.code } });
  }

  if (method === 'POST' && pathname === '/api/auth/register') {
    if (!(await isServerInitialized(env))) throw new ApiError('Server has not been initialized yet.', 409);
    const data = await parseJsonBody(request);
    const ipKey = `ip:${getClientIpKey(request)}`;
    const rawUser = String(data.username || '').trim().toLowerCase();
    const rateKeys = rawUser ? [ipKey, `reg:${rawUser}`] : [ipKey];
    await enforceRateLimit(env, rateKeys);
    if (!(await areSignupsEnabled(env))) {
      throw new ApiError('New DM signups are currently disabled on this server.', 403);
    }
    const username = validateUsername(data.username);
    const passphrase = requirePassphrase(data.passphrase);
    const normCode = normalizeSignupCode(data.signupCode);
    if (!normCode) throw new ApiError('A signup code is required.', 400);

    const codeHash = await sha256Base64Url(normCode);
    const codeRow = await env.DB.prepare(
      `SELECT id, max_uses, uses_count, revoked_at FROM signup_codes WHERE code_hash = ?`
    ).bind(codeHash).first();
    if (!codeRow || codeRow.revoked_at || (codeRow.max_uses !== null && Number(codeRow.uses_count) >= Number(codeRow.max_uses))) {
      await recordAuthFailure(env, rateKeys);
      throw new ApiError('Invalid, revoked, or exhausted signup code.', 403);
    }

    const existingUser = await env.DB.prepare(`SELECT id FROM users WHERE username = ?`).bind(username).first();
    if (existingUser) throw new ApiError('That username is already taken.', 409);

    const consume = await env.DB.prepare(
      `UPDATE signup_codes
       SET uses_count = uses_count + 1
       WHERE id = ? AND revoked_at IS NULL AND (max_uses IS NULL OR uses_count < max_uses)`
    ).bind(codeRow.id).run();
    if (!consume?.meta?.changes) {
      await recordAuthFailure(env, rateKeys);
      throw new ApiError('Signup code has been revoked or reached its limit.', 403);
    }

    const displayName = String(data.displayName || username).trim().slice(0, 80) || username;
    const { hashB64, saltB64 } = await hashNewPassphrase(passphrase);
    const recovery = await issueRecoveryCode();
    const userId = randomId('usr');
    const now = new Date().toISOString();
    try {
      await env.DB.prepare(
        `INSERT INTO users (id, username, display_name, password_hash, password_salt, recovery_code_hash, role, disabled_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'dm', NULL, ?)`
      ).bind(userId, username, displayName, hashB64, saltB64, recovery.hash, now).run();
    } catch (err) {
      // Roll back consumed signup code count if username race occurred.
      await env.DB.prepare(
        `UPDATE signup_codes SET uses_count = MAX(0, uses_count - 1) WHERE id = ?`
      ).bind(codeRow.id).run();
      if (String(err?.message || '').toLowerCase().includes('unique')) {
        throw new ApiError('That username is already taken.', 409);
      }
      throw err;
    }

    await clearAuthFailures(env, [`reg:${username.toLowerCase()}`]);
    const user = { id: userId, username, display_name: displayName, role: 'dm', disabled_at: '', created_at: now };
    return issueSessionResponse(ctx, user, { status: 201, label: displayName, extra: { recoveryCode: recovery.code } });
  }

  if (method === 'POST' && pathname === '/api/auth/login') {
    if (!(await isServerInitialized(env))) throw new ApiError('Server has not been initialized yet.', 409);
    const data = await parseJsonBody(request);
    const username = String(data.username || '').trim();
    const passphrase = String(data.passphrase || '');
    if (!username || !passphrase) throw new ApiError('Username and passphrase are required.', 400);
    const ipKey = `ip:${getClientIpKey(request)}`;
    const userKey = `user:${username.toLowerCase()}`;
    await enforceRateLimit(env, [ipKey, userKey], 'Too many failed attempts.');

    const user = await env.DB.prepare(`SELECT * FROM users WHERE username = ?`).bind(username).first();
    if (!user) {
      await derivePassphraseHash(passphrase, DUMMY_SALT);
      await recordAuthFailure(env, [ipKey, userKey]);
      throw new ApiError('Invalid username or passphrase.', 401);
    }
    if (!(await verifyUserPassphrase(passphrase, user))) {
      await recordAuthFailure(env, [ipKey, userKey]);
      throw new ApiError('Invalid username or passphrase.', 401);
    }
    if (user.disabled_at) throw new ApiError('This account has been disabled by the server admin.', 403);

    await clearAuthFailures(env, [userKey]);
    return issueSessionResponse(ctx, user, { label: data.label });
  }

  if (method === 'POST' && pathname === '/api/auth/reset') {
    const data = await parseJsonBody(request);
    const ipKey = `ip:${getClientIpKey(request)}`;
    const rawResetToken = String(data.token || '').trim();
    const rawRecoveryCode = String(data.recoveryCode || '').trim();
    const rawUsername = String(data.username || '').trim();
    const passphrase = requirePassphrase(data.passphrase, 'New passphrase must be at least 8 characters.');

    let user = null;
    let nextRecoveryCode = null;
    let clearKeys = [];

    if (rawRecoveryCode) {
      const userKey = rawUsername ? `user:${rawUsername.toLowerCase()}` : '';
      const rateKeys = userKey ? [ipKey, userKey] : [ipKey];
      await enforceRateLimit(env, rateKeys);
      if (!rawUsername) throw new ApiError('Username is required.', 400);
      const normRecovery = normalizeSignupCode(rawRecoveryCode);
      if (!normRecovery) throw new ApiError('Recovery code is required.', 400);

      const recoveryHash = await sha256Base64Url(normRecovery);
      user = await env.DB.prepare(`SELECT * FROM users WHERE username = ?`).bind(rawUsername).first();
      const storedBytes = user?.recovery_code_hash ? encoder.encode(String(user.recovery_code_hash)) : encoder.encode('0'.repeat(43));
      const matched = Boolean(user?.recovery_code_hash) && timingSafeEqualBytes(storedBytes, encoder.encode(recoveryHash));
      if (!matched) {
        await recordAuthFailure(env, rateKeys);
        throw new ApiError('Invalid username or recovery code.', 401);
      }

      const { hashB64, saltB64 } = await hashNewPassphrase(passphrase);
      const nextRecovery = await issueRecoveryCode();
      const upd = await env.DB.prepare(
        `UPDATE users
         SET password_hash = ?, password_salt = ?, recovery_code_hash = ?
         WHERE id = ? AND recovery_code_hash = ?`
      ).bind(hashB64, saltB64, nextRecovery.hash, user.id, user.recovery_code_hash).run();
      if (!upd?.meta?.changes) {
        await recordAuthFailure(env, rateKeys);
        throw new ApiError('Invalid username or recovery code.', 401);
      }
      nextRecoveryCode = nextRecovery.code;
      clearKeys = userKey ? [userKey] : [];
    } else {
      await enforceRateLimit(env, [ipKey]);
      if (!rawResetToken) throw new ApiError('Reset token or recovery code is required.', 400);

      const resetHash = await sha256Base64Url(rawResetToken);
      const resetRow = await env.DB.prepare(
        `SELECT id, user_id, expires_at FROM tokens WHERE token_hash = ? AND role = 'reset' AND revoked_at IS NULL`
      ).bind(resetHash).first();
      if (!resetRow || !resetRow.user_id || (resetRow.expires_at && Date.parse(resetRow.expires_at) <= Date.now())) {
        await recordAuthFailure(env, [ipKey]);
        throw new ApiError('Invalid or expired password reset link.', 401);
      }
      user = await env.DB.prepare(`SELECT * FROM users WHERE id = ?`).bind(resetRow.user_id).first();
      if (!user) throw new ApiError('User not found.', 404);

      const { hashB64, saltB64 } = await hashNewPassphrase(passphrase);
      const nextRecovery = await issueRecoveryCode();
      const consume = await env.DB.prepare(
        `UPDATE tokens SET revoked_at = ? WHERE id = ? AND role = 'reset' AND revoked_at IS NULL`
      ).bind(new Date().toISOString(), resetRow.id).run();
      if (!consume?.meta?.changes) {
        await recordAuthFailure(env, [ipKey]);
        throw new ApiError('Invalid or expired password reset link.', 401);
      }
      await env.DB.prepare(
        `UPDATE users SET password_hash = ?, password_salt = ?, recovery_code_hash = ? WHERE id = ?`
      ).bind(hashB64, saltB64, nextRecovery.hash, user.id).run();
      nextRecoveryCode = nextRecovery.code;
    }

    await revokeUserTokens(env, user.id);
    if (clearKeys.length) await clearAuthFailures(env, clearKeys);
    const extra = nextRecoveryCode ? { recoveryCode: nextRecoveryCode } : {};
    if (user.disabled_at) {
      return ok({
        ok: true,
        disabled: true,
        ...extra,
        message: 'Passphrase updated, but this account is currently disabled.'
      });
    }
    return issueSessionResponse(ctx, user, { extra });
  }

  return null;
}

async function handleAdmin(ctx) {
  const { request, env, pathname, method, ok, token } = ctx;

  if (pathname === '/api/admin/overview' && method === 'GET') {
    requireAdmin(token);
    const [cmpRows, userRows, codeRows, tokRows] = await Promise.all([
      env.DB.prepare(
        `SELECT c.*, u.username AS owner_username, u.display_name AS owner_display_name,
                (SELECT COUNT(*) FROM characters ch WHERE ch.campaign_id = c.id) AS char_count,
                (SELECT COALESCE(SUM(LENGTH(ch.payload_json)), 0) FROM characters ch WHERE ch.campaign_id = c.id) AS payload_bytes,
                (SELECT COUNT(*) FROM tokens t WHERE t.campaign_id = c.id AND t.revoked_at IS NULL AND t.role != 'reset') AS active_invite_count,
                (SELECT COUNT(*) FROM tokens t WHERE t.campaign_id = c.id AND t.role = 'dm' AND t.revoked_at IS NULL) AS dm_count
         FROM campaigns c
         LEFT JOIN users u ON u.id = c.owner_user_id
         ORDER BY c.updated_at DESC, c.name ASC`
      ).all(),
      env.DB.prepare(
        `SELECT u.id, u.username, u.display_name, u.role, u.disabled_at, u.created_at,
                (SELECT COUNT(*) FROM campaigns c WHERE c.owner_user_id = u.id) AS campaign_count
         FROM users u
         ORDER BY (u.role = 'admin') DESC, u.created_at ASC`
      ).all(),
      env.DB.prepare(
        `SELECT id, code_hint, label, max_uses, uses_count, created_at, revoked_at
         FROM signup_codes
         ORDER BY (revoked_at IS NOT NULL) ASC, created_at DESC`
      ).all(),
      env.DB.prepare(
        `SELECT t.id, t.role, t.user_id, t.campaign_id, t.character_id, t.label, t.created_at, t.expires_at, t.revoked_at,
                c.name AS campaign_name, u.username AS owner_username
         FROM tokens t
         LEFT JOIN campaigns c ON c.id = t.campaign_id
         LEFT JOIN users u ON u.id = t.user_id
         ORDER BY (t.revoked_at IS NOT NULL) ASC, t.created_at DESC`
      ).all()
    ]);

    const campaigns = (cmpRows.results || []).map(r => ({
      ...formatCampaignRow(r, r.char_count),
      payloadBytes: Number(r.payload_bytes) || 0,
      activeInviteCount: Number(r.active_invite_count) || 0,
      dmCount: Number(r.dm_count) || 0
    }));
    const users = (userRows.results || []).map(u => ({
      ...formatUser(u),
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
    const tokens = (tokRows.results || []).map(t => formatTokenRow(t, {
      userId: t.user_id || '',
      username: t.owner_username || '',
      campaignName: t.campaign_name || '',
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
    return ok({ stats, settings: { signupsEnabled }, campaigns, users, signupCodes, tokens });
  }

  if (pathname === '/api/admin/settings' && method === 'PATCH') {
    requireAdmin(token);
    const data = await parseJsonBody(request);
    if (data.signupsEnabled !== undefined) {
      await env.DB.prepare(
        `INSERT OR REPLACE INTO server_meta (key, value) VALUES ('signups_enabled', ?)`
      ).bind(data.signupsEnabled ? '1' : '0').run();
    }
    return ok({ settings: { signupsEnabled: await areSignupsEnabled(env) } });
  }

  if (pathname === '/api/admin/signup-codes' && method === 'POST') {
    requireAdmin(token);
    const data = await parseJsonBody(request);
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
    if (maxUses !== null && !Number.isFinite(maxUses)) throw new ApiError('Invalid maxUses value.', 400);
    const id = randomId('sgc');
    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO signup_codes (id, code_hash, code_hint, label, max_uses, uses_count, created_by_user_id, created_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, NULL)`
    ).bind(id, codeHash, codeHint, label, maxUses, token.user_id || null, now).run();
    return ok({
      signupCode: { id, code, codeHint, label, maxUses, usesCount: 0, createdAt: now, revokedAt: '' }
    }, 201);
  }

  const codeDelMatch = pathname.match(/^\/api\/admin\/signup-codes\/([^/]+)$/);
  if (codeDelMatch && method === 'DELETE') {
    requireAdmin(token);
    const codeId = decodeURIComponent(codeDelMatch[1]);
    const now = new Date().toISOString();
    const upd = await env.DB.prepare(
      `UPDATE signup_codes SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`
    ).bind(now, codeId).run();
    if (!upd?.meta?.changes) throw new ApiError('Signup code not found or already revoked.', 404);
    return ok({ ok: true, revokedAt: now });
  }

  const userResetMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/reset-token$/);
  if (userResetMatch && method === 'POST') {
    requireAdmin(token);
    const targetUserId = decodeURIComponent(userResetMatch[1]);
    const user = await env.DB.prepare(`SELECT id, username, display_name FROM users WHERE id = ?`).bind(targetUserId).first();
    if (!user) throw new ApiError('User not found.', 404);
    const now = new Date().toISOString();
    await env.DB.prepare(
      `UPDATE tokens SET revoked_at = ? WHERE user_id = ? AND role = 'reset' AND revoked_at IS NULL`
    ).bind(now, targetUserId).run();
    const created = await createToken(env, {
      role: 'reset',
      userId: targetUserId,
      label: `Password Reset (${user.username})`,
      ttlMs: RESET_TTL_MS
    });
    return ok({
      reset: { id: created.id, token: created.token, username: user.username, expiresAt: created.expiresAt }
    }, 201);
  }

  const adminUserMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)$/);
  if (adminUserMatch && (method === 'PATCH' || method === 'DELETE')) {
    requireAdmin(token);
    const targetUserId = decodeURIComponent(adminUserMatch[1]);
    const user = await env.DB.prepare(`SELECT * FROM users WHERE id = ?`).bind(targetUserId).first();
    if (!user) throw new ApiError('User not found.', 404);

    if (method === 'PATCH') {
      const data = await parseJsonBody(request);
      if (targetUserId === token.user_id && data.disabled) {
        throw new ApiError('Cannot disable your own admin account.', 400);
      }
      const now = new Date().toISOString();
      const disabledAt = data.disabled ? now : null;
      await env.DB.prepare(`UPDATE users SET disabled_at = ? WHERE id = ?`).bind(disabledAt, targetUserId).run();
      if (disabledAt) await revokeUserTokens(env, targetUserId, now);
      const updated = await env.DB.prepare(`SELECT * FROM users WHERE id = ?`).bind(targetUserId).first();
      return ok({ user: formatUser(updated) });
    }

    if (targetUserId === token.user_id) throw new ApiError('Cannot delete your own admin account.', 400);
    await env.DB.prepare(`DELETE FROM users WHERE id = ?`).bind(targetUserId).run();
    return ok({ ok: true });
  }

  return null;
}

async function handleCampaigns(ctx) {
  const { request, env, pathname, method, ok, token } = ctx;

  if (method === 'GET' && pathname === '/api/campaigns') {
    if (isServerAdmin(token) || isDmAccount(token)) {
      const whereClause = isServerAdmin(token) ? '' : 'WHERE c.owner_user_id = ?';
      const stmt = env.DB.prepare(
        `SELECT c.*, u.username AS owner_username, u.display_name AS owner_display_name, COUNT(ch.id) AS char_count
         FROM campaigns c
         LEFT JOIN users u ON u.id = c.owner_user_id
         LEFT JOIN characters ch ON ch.campaign_id = c.id
         ${whereClause}
         GROUP BY c.id
         ORDER BY c.updated_at DESC, c.name ASC`
      );
      const rows = isServerAdmin(token) ? await stmt.all() : await stmt.bind(token.user_id).all();
      return ok({ campaigns: (rows.results || []).map(r => formatCampaignRow(r, r.char_count)) });
    }
    if (!token.campaign_id) return ok({ campaigns: [] });
    // Scoped tokens omit the users JOIN so ownerUsername/ownerDisplayName stay private.
    const row = await env.DB.prepare(
      `SELECT c.*, COUNT(ch.id) AS char_count
       FROM campaigns c
       LEFT JOIN characters ch ON ch.campaign_id = c.id
       WHERE c.id = ?
       GROUP BY c.id`
    ).bind(token.campaign_id).first();
    return ok({ campaigns: row ? [formatCampaignRow(row, row.char_count)] : [] });
  }

  if (method === 'POST' && pathname === '/api/campaigns') {
    if (!isServerAdmin(token) && !isDmAccount(token)) {
      throw new ApiError('Sign in with a DM or admin account to create a campaign.', 403);
    }
    const data = await parseJsonBody(request);
    if (!isServerAdmin(token)) {
      const cntRow = await env.DB.prepare(
        `SELECT COUNT(*) AS cnt FROM campaigns WHERE owner_user_id = ?`
      ).bind(token.user_id).first();
      if ((Number(cntRow?.cnt) || 0) >= MAX_CAMPAIGNS_PER_DM) {
        throw new ApiError(`Campaign limit reached (max ${MAX_CAMPAIGNS_PER_DM} per DM).`, 403);
      }
    }
    const name = String(data.name || '').trim().slice(0, 120);
    if (!name) throw new ApiError('Campaign name is required.', 400);
    const partyVisibility = VALID_VISIBILITIES.has(data.partyVisibility) ? data.partyVisibility : 'full';
    const allowPlayerCreate = data.allowPlayerCreate === undefined ? 1 : (data.allowPlayerCreate ? 1 : 0);
    const id = randomId('cmp');
    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO campaigns (id, name, owner_user_id, party_visibility, allow_player_create, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).bind(id, name, token.user_id || null, partyVisibility, allowPlayerCreate, now, now).run();
    return ok({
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
    }, 201);
  }

  const cmpMatch = pathname.match(/^\/api\/campaigns\/([^/]+)$/);
  if (cmpMatch && (method === 'PATCH' || method === 'DELETE')) {
    const cmpId = decodeURIComponent(cmpMatch[1]);
    const existing = await requireCampaign(env, cmpId);

    if (method === 'PATCH') {
      requireCampaignManager(token, existing);
      const data = await parseJsonBody(request);
      const name = data.name !== undefined ? String(data.name || '').trim().slice(0, 120) : existing.name;
      if (!name) throw new ApiError('Campaign name cannot be empty.', 400);
      const partyVisibility = data.partyVisibility !== undefined
        ? (VALID_VISIBILITIES.has(data.partyVisibility) ? data.partyVisibility : null)
        : existing.party_visibility;
      if (!partyVisibility) throw new ApiError('Invalid partyVisibility.', 400);
      const allowPlayerCreate = data.allowPlayerCreate !== undefined
        ? (data.allowPlayerCreate ? 1 : 0)
        : existing.allow_player_create;
      const now = new Date().toISOString();
      await env.DB.prepare(
        `UPDATE campaigns SET name = ?, party_visibility = ?, allow_player_create = ?, updated_at = ?
         WHERE id = ?`
      ).bind(name, partyVisibility, allowPlayerCreate, now, cmpId).run();
      const updated = await env.DB.prepare(`SELECT * FROM campaigns WHERE id = ?`).bind(cmpId).first();
      return ok({ campaign: formatCampaignRow(updated) });
    }

    const canDelete = isServerAdmin(token) || (isDmAccount(token) && existing.owner_user_id === token.user_id);
    if (!canDelete) {
      throw new ApiError('Only the campaign owner or server admin can delete this campaign.', 403);
    }
    await env.DB.prepare(`DELETE FROM campaigns WHERE id = ?`).bind(cmpId).run();
    return ok({ ok: true });
  }

  return null;
}

async function handleCharacters(ctx) {
  const { request, env, pathname, method, ok, token } = ctx;

  const cmpCharsMatch = pathname.match(/^\/api\/campaigns\/([^/]+)\/characters$/);
  if (cmpCharsMatch && (method === 'GET' || method === 'POST')) {
    const cmpId = decodeURIComponent(cmpCharsMatch[1]);
    const campaign = await requireCampaign(env, cmpId);
    const isMgr = isCampaignManager(token, campaign);
    if (!isMgr && token.campaign_id !== cmpId) {
      throw new ApiError('Not authorized for this campaign.', 403);
    }

    if (method === 'GET') {
      const hideOthers = !isMgr && token.role !== 'viewer' && campaign.party_visibility === 'none';
      if (hideOthers && token.role !== 'player') {
        return ok({ campaign: formatCampaignRow(campaign), characters: [] });
      }
      const sql = `SELECT ch.id, ch.campaign_id, ch.name, ch.player_name, ch.summary_json, ch.version, ch.updated_at, ch.updated_by,
                          c.party_visibility
                   FROM characters ch
                   JOIN campaigns c ON c.id = ch.campaign_id
                   WHERE ch.campaign_id = ?${hideOthers ? ' AND ch.id = ?' : ''}
                   ORDER BY ch.name COLLATE NOCASE ASC`;
      const stmt = env.DB.prepare(sql);
      const rows = hideOthers ? await stmt.bind(cmpId, token.character_id || '').all() : await stmt.bind(cmpId).all();
      return ok({
        campaign: formatCampaignRow(campaign),
        characters: (rows.results || []).map(r => formatCharListItem(r, token, campaign))
      });
    }

    if (!isMgr) {
      if (token.role !== 'join') {
        throw new ApiError('Only the DM or a campaign join invite can add a character.', 403);
      }
      if (!campaign.allow_player_create) {
        throw new ApiError('The DM has disabled new players joining this campaign.', 403);
      }
    }
    if (!isServerAdmin(token)) {
      const cntRow = await env.DB.prepare(
        `SELECT COUNT(*) AS cnt FROM characters WHERE campaign_id = ?`
      ).bind(cmpId).first();
      if ((Number(cntRow?.cnt) || 0) >= MAX_CHARS_PER_CAMPAIGN) {
        throw new ApiError(`Character limit reached (max ${MAX_CHARS_PER_CAMPAIGN} per campaign).`, 403);
      }
    }
    const data = await parseJsonBody(request);
    const vErr = validateCharacterPayload(data.payload);
    if (vErr) throw new ApiError(vErr, 400);

    const summary = extractSummary(data.payload, data.summary);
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
      JSON.stringify(summary), JSON.stringify(data.payload), now, updatedBy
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
    return ok({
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
    }, 201);
  }

  const charMatch = pathname.match(/^\/api\/characters\/([^/]+)$/);
  if (charMatch && (method === 'GET' || method === 'PUT' || method === 'DELETE')) {
    const charId = decodeURIComponent(charMatch[1]);
    const row = await env.DB.prepare(
      `SELECT ch.*, c.party_visibility, c.owner_user_id
       FROM characters ch
       JOIN campaigns c ON c.id = ch.campaign_id
       WHERE ch.id = ?`
    ).bind(charId).first();
    if (!row) throw new ApiError('Character not found.', 404);

    const cmpObj = { id: row.campaign_id, owner_user_id: row.owner_user_id };
    const isMgr = isCampaignManager(token, cmpObj);
    const isOwner = token.role === 'player' && token.character_id === row.id;
    const sameCampaign = token.campaign_id === row.campaign_id;

    if (method === 'GET') {
      const canView = isMgr
        || (token.role === 'viewer' && sameCampaign)
        || isOwner
        || (sameCampaign && row.party_visibility === 'full' && (token.role === 'player' || token.role === 'join'));
      if (!canView) throw new ApiError('You do not have permission to open this full character sheet.', 403);
      let payload;
      try {
        payload = JSON.parse(row.payload_json);
      } catch {
        throw new ApiError('Stored character payload is corrupted.', 500);
      }
      const { canViewSheet: _, ...charMeta } = formatCharListItem(row, token, cmpObj);
      return ok({ ...charMeta, payload });
    }

    if (method === 'PUT') {
      if (!isMgr && !isOwner) {
        throw new ApiError('Read-only access: you cannot edit this character.', 403);
      }
      const data = await parseJsonBody(request);
      const vErr = validateCharacterPayload(data.payload);
      if (vErr) throw new ApiError(vErr, 400);

      const currentVer = Number(row.version) || 1;
      const expectedVer = data.expectedVersion !== undefined ? Number(data.expectedVersion) : currentVer;
      if (!Number.isInteger(expectedVer) || expectedVer !== currentVer) {
        conflictResponse(currentVer, row.updated_at, row.updated_by);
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
        conflictResponse(Number(latest?.version) || currentVer + 1, latest?.updated_at || now, latest?.updated_by);
      }
      await env.DB.prepare(`UPDATE campaigns SET updated_at = ? WHERE id = ?`).bind(now, row.campaign_id).run();
      return ok({ id: charId, campaignId: row.campaign_id, version: currentVer + 1, updatedAt: now, updatedBy, summary });
    }

    requireCampaignManager(token, cmpObj);
    await env.DB.prepare(`DELETE FROM characters WHERE id = ?`).bind(charId).run();
    return ok({ ok: true });
  }

  return null;
}

async function handleInvites(ctx) {
  const { request, env, pathname, method, ok, token } = ctx;

  const invListMatch = pathname.match(/^\/api\/campaigns\/([^/]+)\/invites$/);
  if (invListMatch && (method === 'GET' || method === 'POST')) {
    const cmpId = decodeURIComponent(invListMatch[1]);
    const campaign = await requireCampaign(env, cmpId);
    requireCampaignManager(token, campaign);

    if (method === 'GET') {
      const roleFilter = isServerAdmin(token) ? `role != 'reset'` : `role IN ('join', 'player', 'viewer')`;
      const rows = await env.DB.prepare(
        `SELECT id, role, campaign_id, character_id, label, created_at, expires_at, revoked_at
         FROM tokens WHERE campaign_id = ? AND ${roleFilter}
         ORDER BY created_at DESC`
      ).bind(cmpId).all();
      return ok({ invites: (rows.results || []).map(r => formatTokenRow(r)) });
    }

    const data = await parseJsonBody(request);
    const requestedRole = String(data.role || 'join');
    if (requestedRole === 'dm' && !isServerAdmin(token)) {
      throw new ApiError('Only the server admin can create scoped DM links.', 403);
    }
    const allowedRoles = isServerAdmin(token) ? VALID_ADMIN_INVITE_ROLES : VALID_DM_INVITE_ROLES;
    if (!allowedRoles.has(requestedRole)) throw new ApiError('Invalid invite role.', 400);

    let characterId = null;
    if (requestedRole === 'player') {
      characterId = String(data.characterId || '').trim() || null;
      if (!characterId) throw new ApiError('characterId is required for player invites.', 400);
      const ch = await env.DB.prepare(
        `SELECT id FROM characters WHERE id = ? AND campaign_id = ?`
      ).bind(characterId, cmpId).first();
      if (!ch) throw new ApiError('Character not found in this campaign.', 404);
    }
    const defaultLabels = {
      dm: 'Campaign DM Link',
      join: 'Campaign Join Link',
      viewer: 'Party Viewer Link',
      player: 'Player Link'
    };
    const label = String(data.label || defaultLabels[requestedRole]).slice(0, 100);
    const created = await createToken(env, { role: requestedRole, campaignId: cmpId, characterId, label });
    return ok({ invite: created }, 201);
  }

  const invDelMatch = pathname.match(/^\/api\/invites\/([^/]+)$/);
  if (invDelMatch && method === 'DELETE') {
    const tokId = decodeURIComponent(invDelMatch[1]);
    if (tokId === token.id) {
      throw new ApiError('Cannot revoke your active session token. Use Sign Out instead.', 400);
    }
    const target = await env.DB.prepare(
      `SELECT t.id, t.role, t.campaign_id, t.revoked_at, c.owner_user_id
       FROM tokens t
       LEFT JOIN campaigns c ON c.id = t.campaign_id
       WHERE t.id = ?`
    ).bind(tokId).first();
    if (!target || target.revoked_at) {
      throw new ApiError('Invite or session not found or already revoked.', 404);
    }
    const canRevoke = isServerAdmin(token)
      || (VALID_DM_INVITE_ROLES.has(target.role) && target.campaign_id && isCampaignManager(token, { id: target.campaign_id, owner_user_id: target.owner_user_id }));
    if (!canRevoke) throw new ApiError('Not authorized to revoke this token.', 403);
    const now = new Date().toISOString();
    await env.DB.prepare(
      `UPDATE tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`
    ).bind(now, tokId).run();
    return ok({ ok: true, revokedAt: now });
  }

  return null;
}

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS server_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'dm')),
    recovery_code_hash TEXT,
    disabled_at TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS signup_codes (
    id TEXT PRIMARY KEY,
    code_hash TEXT NOT NULL UNIQUE,
    code_hint TEXT NOT NULL DEFAULT '',
    label TEXT NOT NULL DEFAULT '',
    max_uses INTEGER,
    uses_count INTEGER NOT NULL DEFAULT 0,
    created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    revoked_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS campaigns (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    owner_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    party_visibility TEXT NOT NULL DEFAULT 'full' CHECK (party_visibility IN ('full', 'summary', 'none')),
    allow_player_create INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_campaigns_owner ON campaigns(owner_user_id)`,
  `CREATE TABLE IF NOT EXISTS characters (
    id TEXT PRIMARY KEY,
    campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    player_name TEXT NOT NULL DEFAULT '',
    summary_json TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    updated_by TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE INDEX IF NOT EXISTS idx_characters_campaign ON characters(campaign_id)`,
  `CREATE TABLE IF NOT EXISTS tokens (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL CHECK (role IN ('admin', 'dm', 'player', 'join', 'viewer', 'reset')),
    user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    campaign_id TEXT REFERENCES campaigns(id) ON DELETE CASCADE,
    character_id TEXT REFERENCES characters(id) ON DELETE CASCADE,
    label TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    expires_at TEXT,
    revoked_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_tokens_hash ON tokens(token_hash)`,
  `CREATE INDEX IF NOT EXISTS idx_tokens_user ON tokens(user_id)`,
  `CREATE TABLE IF NOT EXISTS auth_attempts (
    key TEXT PRIMARY KEY,
    count INTEGER NOT NULL DEFAULT 0,
    window_start INTEGER NOT NULL,
    locked_until INTEGER NOT NULL DEFAULT 0
  )`
];

const KNOWN_MIGRATIONS = ['0001_init.sql', '0002_recovery_codes.sql'];
const D1_MIGRATIONS_TABLE_DDL = `CREATE TABLE IF NOT EXISTS "d1_migrations"(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE,
  applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
)`;

const schemaReadyByDb = new WeakMap();

async function ensureSchema(db) {
  if (!db) return;
  let promise = schemaReadyByDb.get(db);
  if (!promise) {
    promise = (async () => {
      try {
        const applied = await db.prepare(
          `SELECT name FROM "d1_migrations" WHERE name = ?`
        ).bind('0002_recovery_codes.sql').first();
        if (applied) return;
      } catch {
        // d1_migrations table does not exist yet; proceed with full schema initialization.
      }
      const ddlStmts = [D1_MIGRATIONS_TABLE_DDL, ...SCHEMA_STATEMENTS].map(sql => db.prepare(sql));
      if (typeof db.batch === 'function') {
        await db.batch(ddlStmts);
      } else {
        for (const stmt of ddlStmts) await stmt.run();
      }
      const cols = await db.prepare('PRAGMA table_info(users)').all();
      if (!(cols?.results || []).some(c => c.name === 'recovery_code_hash')) {
        await db.prepare('ALTER TABLE users ADD COLUMN recovery_code_hash TEXT').run();
      }
      const seedStmts = KNOWN_MIGRATIONS.map(name =>
        db.prepare(`INSERT OR IGNORE INTO "d1_migrations" (name) VALUES (?)`).bind(name)
      );
      if (typeof db.batch === 'function') {
        await db.batch(seedStmts);
      } else {
        for (const stmt of seedStmts) await stmt.run();
      }
    })().catch(err => {
      schemaReadyByDb.delete(db);
      throw err;
    });
    schemaReadyByDb.set(db, promise);
  }
  await promise;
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

  const ctx = {
    request,
    env,
    url,
    pathname: url.pathname.replace(/\/+$/, '') || '/',
    method: request.method.toUpperCase(),
    corsHeaders,
    ok: (data, status = 200) => jsonResponse(data, status, corsHeaders),
    token: null
  };

  try {
    await ensureSchema(env?.DB);
    const publicRes = await handlePublicAuth(ctx);
    if (publicRes) return publicRes;

    if (!ctx.pathname.startsWith('/api/')) throw new ApiError('Not found.', 404);
    ctx.token = await getAuthenticatedToken(request, env);
    if (!ctx.token) throw new ApiError('Authentication required or token expired/revoked.', 401);

    if (ctx.method === 'POST' && ctx.pathname === '/api/auth/logout') {
      await env.DB.prepare(
        `UPDATE tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`
      ).bind(new Date().toISOString(), ctx.token.id).run();
      return ctx.ok({ ok: true });
    }

    if (ctx.method === 'POST' && ctx.pathname === '/api/auth/recovery-code') {
      if (!ctx.token.user_id || ctx.token.user_disabled_at) {
        throw new ApiError('Account session required.', 403);
      }
      const data = await parseJsonBody(request);
      const passphrase = String(data.passphrase || '');
      if (!passphrase) throw new ApiError('Current passphrase is required.', 400);

      const ipKey = `ip:${getClientIpKey(request)}`;
      const userKey = `rec:${ctx.token.user_id}`;
      await enforceRateLimit(env, [ipKey, userKey]);
      const user = await env.DB.prepare(`SELECT * FROM users WHERE id = ?`).bind(ctx.token.user_id).first();
      if (!user) throw new ApiError('User not found.', 404);
      if (!(await verifyUserPassphrase(passphrase, user))) {
        await recordAuthFailure(env, [ipKey, userKey]);
        throw new ApiError('Current passphrase is incorrect.', 401);
      }
      await clearAuthFailures(env, [userKey]);
      const recovery = await issueRecoveryCode();
      await env.DB.prepare(
        `UPDATE users SET recovery_code_hash = ? WHERE id = ?`
      ).bind(recovery.hash, user.id).run();
      return ctx.ok({ recoveryCode: recovery.code });
    }

    if (ctx.method === 'GET' && ctx.pathname === '/api/me') {
      let campaign = null;
      if (ctx.token.campaign_id) {
        const cRow = await env.DB.prepare(`SELECT * FROM campaigns WHERE id = ?`).bind(ctx.token.campaign_id).first();
        if (cRow) campaign = formatCampaignRow(cRow);
      }
      return ctx.ok({
        tokenId: ctx.token.id,
        role: ctx.token.role,
        userId: ctx.token.user_id || '',
        username: ctx.token.username || '',
        displayName: ctx.token.display_name || ctx.token.username || '',
        campaignId: ctx.token.campaign_id || '',
        characterId: ctx.token.character_id || '',
        label: ctx.token.label || '',
        campaign
      });
    }

    for (const handler of [handleAdmin, handleCampaigns, handleCharacters, handleInvites]) {
      const res = await handler(ctx);
      if (res) return res;
    }

    throw new ApiError('Endpoint not found.', 404);
  } catch (err) {
    if (err instanceof ApiError) {
      return errorResponse(err.message, err.status, corsHeaders, err.extra);
    }
    console.error('Worker error:', err);
    return errorResponse('Internal server error.', 500, corsHeaders);
  }
}

export { generateReadableSignupCode, generateRecoveryCode, normalizeSignupCode, RECOVERY_WORD_COUNT };

export default {
  fetch: handleRequest
};
