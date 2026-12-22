import {
  DUMMY_SALT, encoder, randomId, normalizeSignupCode, sha256Base64Url,
  derivePassphraseHash, timingSafeEqualBytes, hashNewPassphrase,
  verifyUserPassphrase, issueRecoveryCode
} from '../crypto.js';
import { ApiError, parseJsonBody, getClientIpKey } from '../http.js';
import {
  API_VERSION, enforceRateLimit, recordAuthFailure, clearAuthFailures,
  revokeUserTokens, requirePassphrase, validateUsername,
  isServerInitialized, areSignupsEnabled, formatCampaignRow, issueSessionResponse
} from '../auth.js';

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

async function handleAccountAuth(ctx) {
  const { request, env, pathname, method, ok, token } = ctx;

  if (method === 'POST' && pathname === '/api/auth/logout') {
    await env.DB.prepare(
      `UPDATE tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`
    ).bind(new Date().toISOString(), token.id).run();
    return ok({ ok: true });
  }

  if (method === 'POST' && pathname === '/api/auth/recovery-code') {
    if (!token.user_id || token.user_disabled_at) {
      throw new ApiError('Account session required.', 403);
    }
    const data = await parseJsonBody(request);
    const passphrase = String(data.passphrase || '');
    if (!passphrase) throw new ApiError('Current passphrase is required.', 400);

    const ipKey = `ip:${getClientIpKey(request)}`;
    const userKey = `rec:${token.user_id}`;
    await enforceRateLimit(env, [ipKey, userKey]);
    const user = await env.DB.prepare(`SELECT * FROM users WHERE id = ?`).bind(token.user_id).first();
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
    return ok({ recoveryCode: recovery.code });
  }

  if (method === 'GET' && pathname === '/api/me') {
    let campaign = null;
    if (token.campaign_id) {
      const cRow = await env.DB.prepare(`SELECT * FROM campaigns WHERE id = ?`).bind(token.campaign_id).first();
      if (cRow) campaign = formatCampaignRow(cRow);
    }
    return ok({
      tokenId: token.id,
      role: token.role,
      userId: token.user_id || '',
      username: token.username || '',
      displayName: token.display_name || token.username || '',
      campaignId: token.campaign_id || '',
      characterId: token.character_id || '',
      label: token.label || '',
      campaign
    });
  }

  return null;
}

export { handlePublicAuth, handleAccountAuth };
