const FORMAT_ID = 'dnd5e-character-sheet';
const API_VERSION = 1;
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_PORTRAIT_CHARS = 45000;
const PBKDF2_ITERATIONS = 100000;
const DEFAULT_ALLOWED_ORIGINS = 'https://nick-kraus.github.io,http://localhost:8000';
const VALID_VISIBILITIES = new Set(['full', 'summary', 'none']);
const VALID_INVITE_ROLES = new Set(['join', 'player', 'viewer']);
const encoder = new TextEncoder();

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
    if (allowed.includes('*')) {
      headers.set('Access-Control-Allow-Origin', origin);
      headers.set('Vary', 'Origin');
    } else if (allowed.includes(origin.replace(/\/+$/, ''))) {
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
    `SELECT id, role, campaign_id, character_id, label, created_at, revoked_at
     FROM tokens WHERE token_hash = ? AND revoked_at IS NULL`
  ).bind(hash).first();
  return row || null;
}

async function isServerInitialized(env) {
  const row = await env.DB.prepare(
    `SELECT value FROM server_meta WHERE key = 'dm_password_hash'`
  ).first();
  return Boolean(row && row.value);
}

async function createToken(env, { role, campaignId = null, characterId = null, label = '' }) {
  const raw = randomToken(32);
  const hash = await sha256Base64Url(raw);
  const id = randomId('tok');
  const now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO tokens (id, token_hash, role, campaign_id, character_id, label, created_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`
  ).bind(id, hash, role, campaignId, characterId, String(label || '').slice(0, 100), now).run();
  return { id, token: raw, role, campaignId, characterId, label: String(label || '').slice(0, 100), createdAt: now };
}

function formatCampaignRow(row, charCount = undefined) {
  const out = {
    id: row.id,
    name: row.name,
    partyVisibility: row.party_visibility,
    allowPlayerCreate: Boolean(row.allow_player_create),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
  if (charCount !== undefined) out.characterCount = Number(charCount) || 0;
  return out;
}

function formatCharListItem(row, token) {
  let summary = {};
  try {
    summary = JSON.parse(row.summary_json || '{}');
  } catch {
    summary = {};
  }
  const isOwner = token.role === 'player' && token.character_id === row.id;
  const canEdit = token.role === 'dm' || isOwner;
  const canViewSheet = token.role === 'dm'
    || token.role === 'viewer'
    || isOwner
    || row.party_visibility === 'full';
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
      return jsonResponse({ ok: true, initialized, apiVersion: API_VERSION }, 200, corsHeaders);
    }

    // POST /api/setup (claim uninitialized server)
    if (method === 'POST' && pathname === '/api/setup') {
      if (await isServerInitialized(env)) {
        return errorResponse('Server is already initialized. Sign in with the DM passphrase.', 409, corsHeaders);
      }
      const { data, error } = await readJsonBody(request, corsHeaders);
      if (error) return error;
      const passphrase = String(data.passphrase || '');
      if (passphrase.length < 8) {
        return errorResponse('DM passphrase must be at least 8 characters.', 400, corsHeaders);
      }
      const salt = new Uint8Array(16);
      crypto.getRandomValues(salt);
      const hashBytes = await derivePassphraseHash(passphrase, salt);
      const saltB64 = bytesToBase64Url(salt);
      const hashB64 = bytesToBase64Url(hashBytes);
      // Use INSERT OR IGNORE to prevent concurrent double-setup races.
      const insertHash = await env.DB.prepare(
        `INSERT OR IGNORE INTO server_meta (key, value) VALUES ('dm_password_hash', ?)`
      ).bind(hashB64).run();
      if (!insertHash?.meta?.changes) {
        return errorResponse('Server is already initialized.', 409, corsHeaders);
      }
      await env.DB.prepare(
        `INSERT OR REPLACE INTO server_meta (key, value) VALUES ('dm_password_salt', ?)`
      ).bind(saltB64).run();
      const dmTok = await createToken(env, { role: 'dm', label: 'DM' });
      return jsonResponse({ token: dmTok.token, role: 'dm', tokenId: dmTok.id }, 201, corsHeaders);
    }

    // POST /api/auth/dm
    if (method === 'POST' && pathname === '/api/auth/dm') {
      const hashRow = await env.DB.prepare(
        `SELECT value FROM server_meta WHERE key = 'dm_password_hash'`
      ).first();
      const saltRow = await env.DB.prepare(
        `SELECT value FROM server_meta WHERE key = 'dm_password_salt'`
      ).first();
      if (!hashRow?.value || !saltRow?.value) {
        return errorResponse('Server has not been initialized yet.', 409, corsHeaders);
      }
      const { data, error } = await readJsonBody(request, corsHeaders);
      if (error) return error;
      const passphrase = String(data.passphrase || '');
      if (!passphrase) return errorResponse('Passphrase is required.', 400, corsHeaders);
      const expected = base64UrlToBytes(hashRow.value);
      const actual = await derivePassphraseHash(passphrase, base64UrlToBytes(saltRow.value));
      if (!timingSafeEqualBytes(expected, actual)) {
        return errorResponse('Invalid DM passphrase.', 401, corsHeaders);
      }
      const dmTok = await createToken(env, { role: 'dm', label: String(data.label || 'DM').slice(0, 80) });
      return jsonResponse({ token: dmTok.token, role: 'dm', tokenId: dmTok.id }, 200, corsHeaders);
    }

    // Require auth for all remaining /api/* endpoints
    if (!pathname.startsWith('/api/')) {
      return errorResponse('Not found.', 404, corsHeaders);
    }
    const token = await getAuthenticatedToken(request, env);
    if (!token) {
      return errorResponse('Authentication required or token revoked.', 401, corsHeaders);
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
        campaignId: token.campaign_id || '',
        characterId: token.character_id || '',
        label: token.label || '',
        campaign
      }, 200, corsHeaders);
    }

    // GET /api/campaigns
    if (method === 'GET' && pathname === '/api/campaigns') {
      if (token.role === 'dm') {
        const rows = await env.DB.prepare(
          `SELECT c.*, COUNT(ch.id) AS char_count
           FROM campaigns c
           LEFT JOIN characters ch ON ch.campaign_id = c.id
           GROUP BY c.id
           ORDER BY c.updated_at DESC, c.name ASC`
        ).all();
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

    // POST /api/campaigns (DM only)
    if (method === 'POST' && pathname === '/api/campaigns') {
      if (token.role !== 'dm') return errorResponse('DM access required.', 403, corsHeaders);
      const { data, error } = await readJsonBody(request, corsHeaders);
      if (error) return error;
      const name = String(data.name || '').trim().slice(0, 120);
      if (!name) return errorResponse('Campaign name is required.', 400, corsHeaders);
      const partyVisibility = VALID_VISIBILITIES.has(data.partyVisibility) ? data.partyVisibility : 'full';
      const allowPlayerCreate = data.allowPlayerCreate === undefined ? 1 : (data.allowPlayerCreate ? 1 : 0);
      const id = randomId('cmp');
      const now = new Date().toISOString();
      await env.DB.prepare(
        `INSERT INTO campaigns (id, name, party_visibility, allow_player_create, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).bind(id, name, partyVisibility, allowPlayerCreate, now, now).run();
      return jsonResponse({
        campaign: {
          id, name, partyVisibility, allowPlayerCreate: Boolean(allowPlayerCreate),
          createdAt: now, updatedAt: now, characterCount: 0
        }
      }, 201, corsHeaders);
    }

    // Campaign routes: /api/campaigns/:id
    const cmpMatch = pathname.match(/^\/api\/campaigns\/([^/]+)$/);
    if (cmpMatch) {
      const cmpId = decodeURIComponent(cmpMatch[1]);
      if (token.role !== 'dm') return errorResponse('DM access required.', 403, corsHeaders);
      const existing = await env.DB.prepare(`SELECT * FROM campaigns WHERE id = ?`).bind(cmpId).first();
      if (!existing) return errorResponse('Campaign not found.', 404, corsHeaders);

      if (method === 'PATCH') {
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
        await env.DB.prepare(`DELETE FROM campaigns WHERE id = ?`).bind(cmpId).run();
        return jsonResponse({ ok: true }, 200, corsHeaders);
      }
    }

    // Campaign characters: /api/campaigns/:id/characters
    const cmpCharsMatch = pathname.match(/^\/api\/campaigns\/([^/]+)\/characters$/);
    if (cmpCharsMatch) {
      const cmpId = decodeURIComponent(cmpCharsMatch[1]);
      const campaign = await env.DB.prepare(`SELECT * FROM campaigns WHERE id = ?`).bind(cmpId).first();
      if (!campaign) return errorResponse('Campaign not found.', 404, corsHeaders);
      if (token.role !== 'dm' && token.campaign_id !== cmpId) {
        return errorResponse('Not authorized for this campaign.', 403, corsHeaders);
      }

      if (method === 'GET') {
        let rows;
        if (token.role === 'dm' || token.role === 'viewer') {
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
          // join token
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
          characters: (rows.results || []).map(r => formatCharListItem(r, token))
        }, 200, corsHeaders);
      }

      if (method === 'POST') {
        if (token.role !== 'dm') {
          if (token.role !== 'join') {
            return errorResponse('Only the DM or a campaign join invite can add a character.', 403, corsHeaders);
          }
          if (!campaign.allow_player_create) {
            return errorResponse('The DM has disabled new players joining this campaign.', 403, corsHeaders);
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
        const updatedBy = token.role === 'dm' ? 'DM' : (summary.playerName || summary.name);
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

    // Character routes: /api/characters/:id
    const charMatch = pathname.match(/^\/api\/characters\/([^/]+)$/);
    if (charMatch) {
      const charId = decodeURIComponent(charMatch[1]);
      const row = await env.DB.prepare(
        `SELECT ch.*, c.party_visibility
         FROM characters ch
         JOIN campaigns c ON c.id = ch.campaign_id
         WHERE ch.id = ?`
      ).bind(charId).first();
      if (!row) return errorResponse('Character not found.', 404, corsHeaders);

      const isOwner = token.role === 'player' && token.character_id === row.id;
      const sameCampaign = token.campaign_id === row.campaign_id;

      if (method === 'GET') {
        const canView = token.role === 'dm'
          || (token.role === 'viewer' && sameCampaign)
          || isOwner
          || (sameCampaign && row.party_visibility === 'full' && (token.role === 'player' || token.role === 'join'));
        if (!canView) return errorResponse('You do not have permission to open this full character sheet.', 403, corsHeaders);
        const canEdit = token.role === 'dm' || isOwner;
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
        if (token.role !== 'dm' && !isOwner) {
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
        const updatedBy = token.role === 'dm' ? 'DM' : (summary.playerName || token.label || summary.name);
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
        if (token.role !== 'dm') return errorResponse('DM access required.', 403, corsHeaders);
        await env.DB.prepare(`DELETE FROM characters WHERE id = ?`).bind(charId).run();
        return jsonResponse({ ok: true }, 200, corsHeaders);
      }
    }

    // Invites: /api/campaigns/:id/invites
    const invListMatch = pathname.match(/^\/api\/campaigns\/([^/]+)\/invites$/);
    if (invListMatch) {
      if (token.role !== 'dm') return errorResponse('DM access required.', 403, corsHeaders);
      const cmpId = decodeURIComponent(invListMatch[1]);
      const campaign = await env.DB.prepare(`SELECT id FROM campaigns WHERE id = ?`).bind(cmpId).first();
      if (!campaign) return errorResponse('Campaign not found.', 404, corsHeaders);

      if (method === 'GET') {
        const rows = await env.DB.prepare(
          `SELECT id, role, campaign_id, character_id, label, created_at, revoked_at
           FROM tokens WHERE campaign_id = ?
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
            revokedAt: r.revoked_at || ''
          }))
        }, 200, corsHeaders);
      }

      if (method === 'POST') {
        const { data, error } = await readJsonBody(request, corsHeaders);
        if (error) return error;
        const role = VALID_INVITE_ROLES.has(data.role) ? data.role : 'join';
        let characterId = null;
        if (role === 'player') {
          characterId = String(data.characterId || '').trim() || null;
          if (!characterId) return errorResponse('characterId is required for player invites.', 400, corsHeaders);
          const ch = await env.DB.prepare(
            `SELECT id FROM characters WHERE id = ? AND campaign_id = ?`
          ).bind(characterId, cmpId).first();
          if (!ch) return errorResponse('Character not found in this campaign.', 404, corsHeaders);
        }
        const label = String(data.label || (role === 'join' ? 'Campaign Join Link' : role === 'viewer' ? 'Party Viewer Link' : 'Player Link')).slice(0, 100);
        const created = await createToken(env, { role, campaignId: cmpId, characterId, label });
        return jsonResponse({ invite: created }, 201, corsHeaders);
      }
    }

    // Revoke invite: DELETE /api/invites/:tokenId
    const invDelMatch = pathname.match(/^\/api\/invites\/([^/]+)$/);
    if (invDelMatch && method === 'DELETE') {
      if (token.role !== 'dm') return errorResponse('DM access required.', 403, corsHeaders);
      const tokId = decodeURIComponent(invDelMatch[1]);
      if (tokId === token.id) {
        return errorResponse('Cannot revoke your active DM session token.', 400, corsHeaders);
      }
      const now = new Date().toISOString();
      const upd = await env.DB.prepare(
        `UPDATE tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`
      ).bind(now, tokId).run();
      if (!upd?.meta?.changes) return errorResponse('Invite not found or already revoked.', 404, corsHeaders);
      return jsonResponse({ ok: true, revokedAt: now }, 200, corsHeaders);
    }

    return errorResponse('Endpoint not found.', 404, corsHeaders);
  } catch (err) {
    console.error('Worker error:', err);
    return errorResponse('Internal server error.', 500, corsHeaders);
  }
}

export default {
  fetch: handleRequest
};
