import { randomId } from '../crypto.js';
import { ApiError, parseJsonBody, matchRoute } from '../http.js';
import { validateCharacterPayload, extractSummary } from '../summary.js';
import {
  isServerAdmin, isDmAccount, isCampaignManager,
  requireCampaign, requireCampaignManager, createToken,
  formatCampaignRow, formatTokenRow, formatCharListItem,
  actorLabel, conflictResponse
} from '../auth.js';

const MAX_CAMPAIGNS_PER_DM = 10;
const MAX_CHARS_PER_CAMPAIGN = 25;
const VALID_VISIBILITIES = new Set(['full', 'summary', 'none']);
const VALID_ADMIN_INVITE_ROLES = new Set(['dm', 'join', 'player', 'viewer']);
const VALID_DM_INVITE_ROLES = new Set(['join', 'player', 'viewer']);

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

  const cmpMatch = (method === 'PATCH' || method === 'DELETE') && matchRoute(pathname, /^\/api\/campaigns\/([^/]+)$/);
  if (cmpMatch) {
    const [cmpId] = cmpMatch;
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

  const cmpCharsMatch = (method === 'GET' || method === 'POST') && matchRoute(pathname, /^\/api\/campaigns\/([^/]+)\/characters$/);
  if (cmpCharsMatch) {
    const [cmpId] = cmpCharsMatch;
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

  const charMatch = (method === 'GET' || method === 'PUT' || method === 'DELETE') && matchRoute(pathname, /^\/api\/characters\/([^/]+)$/);
  if (charMatch) {
    const [charId] = charMatch;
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

  const invListMatch = (method === 'GET' || method === 'POST') && matchRoute(pathname, /^\/api\/campaigns\/([^/]+)\/invites$/);
  if (invListMatch) {
    const [cmpId] = invListMatch;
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

  const invDelMatch = method === 'DELETE' && matchRoute(pathname, /^\/api\/invites\/([^/]+)$/);
  if (invDelMatch) {
    const [tokId] = invDelMatch;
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

export { handleCampaigns, handleCharacters, handleInvites };
