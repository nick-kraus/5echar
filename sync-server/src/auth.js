import { randomId, randomToken, sha256Base64Url } from './crypto.js';
import { ApiError } from './http.js';

const API_VERSION = 2;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 24 * 60 * 60 * 1000;
const AUTH_WINDOW_MS = 15 * 60 * 1000;
const AUTH_MAX_FAILURES = 10;
const USERNAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,31}$/;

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

function validateUsername(raw) {
  const username = String(raw || '').trim();
  if (!USERNAME_RE.test(username)) {
    throw new ApiError('Username must be 2-32 characters (letters, numbers, ".", "_", or "-").', 400);
  }
  return username;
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

export {
  API_VERSION, SESSION_TTL_MS, RESET_TTL_MS, AUTH_WINDOW_MS, AUTH_MAX_FAILURES, USERNAME_RE,
  enforceRateLimit, recordAuthFailure, clearAuthFailures, revokeUserTokens,
  requirePassphrase, validateUsername, isServerAdmin, isDmAccount, isCampaignManager,
  requireAdmin, requireCampaign, requireCampaignManager,
  parseBearerToken, getAuthenticatedToken, isServerInitialized, areSignupsEnabled, createToken,
  formatUser, formatCampaignRow, parseSummaryJson, formatTokenRow, formatCharListItem,
  actorLabel, issueSessionResponse, conflictResponse
};
