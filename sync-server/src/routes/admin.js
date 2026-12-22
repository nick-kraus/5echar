import { randomId, generateReadableSignupCode, normalizeSignupCode, sha256Base64Url } from '../crypto.js';
import { ApiError, parseJsonBody, matchRoute } from '../http.js';
import {
  RESET_TTL_MS, requireAdmin, areSignupsEnabled, createToken,
  revokeUserTokens, formatUser, formatCampaignRow, formatTokenRow
} from '../auth.js';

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

  const codeDelMatch = method === 'DELETE' && matchRoute(pathname, /^\/api\/admin\/signup-codes\/([^/]+)$/);
  if (codeDelMatch) {
    requireAdmin(token);
    const [codeId] = codeDelMatch;
    const now = new Date().toISOString();
    const upd = await env.DB.prepare(
      `UPDATE signup_codes SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`
    ).bind(now, codeId).run();
    if (!upd?.meta?.changes) throw new ApiError('Signup code not found or already revoked.', 404);
    return ok({ ok: true, revokedAt: now });
  }

  const userResetMatch = method === 'POST' && matchRoute(pathname, /^\/api\/admin\/users\/([^/]+)\/reset-token$/);
  if (userResetMatch) {
    requireAdmin(token);
    const [targetUserId] = userResetMatch;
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

  const adminUserMatch = (method === 'PATCH' || method === 'DELETE') && matchRoute(pathname, /^\/api\/admin\/users\/([^/]+)$/);
  if (adminUserMatch) {
    requireAdmin(token);
    const [targetUserId] = adminUserMatch;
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

export { handleAdmin };
