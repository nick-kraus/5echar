import { PUBLIC_SHARE_URL } from './constants.js';
import { isPlainObject, toNum, sanitizeImageDataUrl, isSafeAppOrigin } from './utils.js';
import { bytesToBase64Url, base64UrlToBytes } from './share.js';
import { buildZipBytes, makeSafeArchiveSlug, allocateUniqueName } from './zip.js';

const CAMPAIGN_AUTH_DB_NAME = '5echar-campaign-v1';
const CAMPAIGN_AUTH_STORE = 'auth';
const CAMPAIGN_HANDOFF_STORE = 'handoff';
const CAMPAIGN_DB_VERSION = 2;
const CAMPAIGN_AUTH_RECORD_KEY = 'current';
const MAX_SUMMARY_PORTRAIT_CHARS = 45000;

function normalizeServerUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  let candidate = s;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) {
    candidate = /^localhost(?::\d+)?(?:\/|$)|^127\.0\.0\.1(?::\d+)?(?:\/|$)/i.test(candidate)
      ? `http://${candidate}`
      : `https://${candidate}`;
  }
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return '';
  }
  if (!isSafeAppOrigin(parsed)) return '';
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
}

function encodeJsonFragment(prefix, payload) {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  return `${prefix}${bytesToBase64Url(bytes)}`;
}

function decodeJsonFragment(hashStr, prefix) {
  const raw = String(hashStr || '').trim();
  if (!raw.startsWith(prefix)) return null;
  const b64u = raw.slice(prefix.length).split('&')[0].trim();
  if (!b64u) return null;
  try {
    const obj = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(base64UrlToBytes(b64u)));
    return isPlainObject(obj) ? obj : null;
  } catch {
    return null;
  }
}

function encodeServerInviteFragment({ url, token, campaignId = '', charId = '' } = {}) {
  const normUrl = normalizeServerUrl(url);
  const cleanToken = String(token || '').trim();
  if (!normUrl || !cleanToken) throw new Error('Server URL and invite token are required.');
  const payload = { u: normUrl, t: cleanToken };
  if (campaignId) payload.c = String(campaignId);
  if (charId) payload.ch = String(charId);
  return encodeJsonFragment('#server=', payload);
}

function decodeServerInviteFragment(hashStr) {
  const obj = decodeJsonFragment(hashStr, '#server=');
  if (!obj) return null;
  const url = normalizeServerUrl(obj.u || obj.url || '');
  const token = String(obj.t || obj.token || '').trim();
  if (!url || !token) return null;
  return {
    url,
    token,
    campaignId: String(obj.c || obj.campaignId || ''),
    charId: String(obj.ch || obj.charId || '')
  };
}

function resolveAppPageUrl(baseHref = '', pageFile = '') {
  let base = PUBLIC_SHARE_URL;
  if (baseHref) {
    try {
      const u = new URL(String(baseHref));
      if (isSafeAppOrigin(u)) {
        base = `${u.origin}${u.pathname}`;
      }
    } catch {
      base = PUBLIC_SHARE_URL;
    }
  }
  base = base.replace(/(?:index|party|server|server-guide)\.html$/i, '');
  if (!base.endsWith('/')) base += '/';
  const cleanPage = String(pageFile || '').replace(/^\/+/, '');
  return `${base}${cleanPage}`;
}

function buildServerInviteUrl(inviteObj, baseHref = '', pageFile = '') {
  const targetPage = pageFile !== '' ? pageFile : (inviteObj?.charId ? '' : 'party.html');
  return `${resolveAppPageUrl(baseHref, targetPage)}${encodeServerInviteFragment(inviteObj)}`;
}

function encodeServerSignupFragment({ url, code } = {}) {
  const normUrl = normalizeServerUrl(url);
  const cleanCode = String(code || '').trim();
  if (!normUrl || !cleanCode) throw new Error('Server URL and signup code are required.');
  return encodeJsonFragment('#signup=', { u: normUrl, k: cleanCode });
}

function decodeServerSignupFragment(hashStr) {
  const obj = decodeJsonFragment(hashStr, '#signup=');
  if (!obj) return null;
  const url = normalizeServerUrl(obj.u || obj.url || '');
  const code = String(obj.k || obj.code || '').trim();
  return url && code ? { url, code } : null;
}

function buildServerSignupUrl(obj, baseHref = '') {
  return `${resolveAppPageUrl(baseHref, 'server.html')}${encodeServerSignupFragment(obj)}`;
}

function encodePasswordResetFragment({ url, token, username = '' } = {}) {
  const normUrl = normalizeServerUrl(url);
  const cleanToken = String(token || '').trim();
  if (!normUrl || !cleanToken) throw new Error('Server URL and reset token are required.');
  const payload = { u: normUrl, t: cleanToken };
  if (username) payload.n = String(username).trim();
  return encodeJsonFragment('#reset=', payload);
}

function decodePasswordResetFragment(hashStr) {
  const obj = decodeJsonFragment(hashStr, '#reset=');
  if (!obj) return null;
  const url = normalizeServerUrl(obj.u || obj.url || '');
  const token = String(obj.t || obj.token || '').trim();
  return url && token ? { url, token, username: String(obj.n || obj.username || '').trim() } : null;
}

function buildPasswordResetUrl(obj, baseHref = '') {
  return `${resolveAppPageUrl(baseHref, 'server.html')}${encodePasswordResetFragment(obj)}`;
}

function encodePartyTabFragment(opts = {}) {
  if (opts?.mode === 'server') {
    const campaignId = String(opts.campaignId || '').trim();
    const charId = String(opts.charId || '').trim();
    if (!campaignId || !charId) {
      throw new Error('Campaign ID and character ID are required for a server party tab link.');
    }
    return `#party-tab=server:${encodeURIComponent(campaignId)}:${encodeURIComponent(charId)}`;
  }
  if (opts?.mode === 'local') {
    const handoffId = String(opts.handoffId || '').trim();
    if (!handoffId) {
      throw new Error('Handoff ID is required for a local party tab link.');
    }
    return `#party-tab=local:${encodeURIComponent(handoffId)}`;
  }
  throw new Error('Invalid party tab mode.');
}

function decodePartyTabFragment(hashStr) {
  const raw = String(hashStr || '').trim();
  if (!raw.startsWith('#party-tab=')) return null;
  const spec = raw.slice('#party-tab='.length).split('&')[0].trim();
  if (!spec) return null;
  const parts = spec.split(':');
  try {
    if (parts[0] === 'server' && parts.length === 3) {
      const campaignId = decodeURIComponent(parts[1]).trim();
      const charId = decodeURIComponent(parts[2]).trim();
      if (!campaignId || !charId) return null;
      return { mode: 'server', campaignId, charId };
    }
    if (parts[0] === 'local' && parts.length === 2) {
      const handoffId = decodeURIComponent(parts[1]).trim();
      if (!handoffId) return null;
      return { mode: 'local', handoffId };
    }
  } catch {
    return null;
  }
  return null;
}

function buildSameOriginPartyTabUrl(tabOpts, baseHref = '') {
  return `${resolveAppPageUrl(baseHref, '')}${encodePartyTabFragment(tabOpts)}`;
}

function isCampaignManagerRole(role) {
  return role === 'admin' || role === 'dm';
}

function parseCampaignAuthStorage(raw) {
  try {
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!isPlainObject(obj)) return null;
    const serverUrl = normalizeServerUrl(obj.serverUrl || '');
    const token = String(obj.token || '').trim();
    const role = ['admin', 'dm', 'player', 'join', 'viewer'].includes(obj.role) ? obj.role : '';
    if (!serverUrl || !token || !role) return null;
    return {
      serverUrl,
      token,
      role,
      userId: String(obj.userId || ''),
      username: String(obj.username || ''),
      displayName: String(obj.displayName || ''),
      campaignId: String(obj.campaignId || ''),
      characterId: String(obj.characterId || ''),
      label: String(obj.label || '')
    };
  } catch {
    return null;
  }
}

function buildCharacterPartySummary(character, derived = null) {
  const c = isPlainObject(character) ? character : {};
  const combat = isPlainObject(c.combat) ? c.combat : {};
  const status = isPlainObject(c.status) ? c.status : {};
  const details = isPlainObject(c.details) ? c.details : {};
  const sp = isPlainObject(c.spellcasting) ? c.spellcasting : {};
  const d = isPlainObject(derived) ? derived : {};

  const classes = Array.isArray(c.classes) && c.classes.length > 0 ? c.classes : [{ name: '', level: 1 }];
  const totalLevel = Number.isFinite(d.totalLevel)
    ? d.totalLevel
    : Math.max(1, classes.reduce((sum, cl) => sum + Math.max(1, Math.round(toNum(cl?.level, 1))), 0));
  const classSummary = d.classSummary || classes
    .map(cl => {
      const nm = String(cl?.name || '').trim();
      const lv = Math.max(1, Math.round(toNum(cl?.level, 1)));
      return nm ? `${nm} ${lv}` : `Level ${lv}`;
    })
    .join(' / ');

  const hasSpells = Boolean(
    String(sp.className || '').trim()
    || (Array.isArray(sp.cantrips) && sp.cantrips.length > 0)
    || (isPlainObject(sp.levels) && Object.values(sp.levels).some(l => isPlainObject(l) && (toNum(l.slotsTotal, 0) > 0 || (Array.isArray(l.spells) && l.spells.length > 0))))
    || (isPlainObject(sp.pactMagic) && toNum(sp.pactMagic.slotsTotal, 0) > 0)
    || (sp.saveDcOverride !== null && sp.saveDcOverride !== undefined && sp.saveDcOverride !== '')
  );

  const portraitRaw = sanitizeImageDataUrl(details.portrait);
  const portrait = portraitRaw && portraitRaw.length <= MAX_SUMMARY_PORTRAIT_CHARS ? portraitRaw : '';

  return {
    name: String(c.name || '').trim() || 'Unnamed Character',
    playerName: String(c.playerName || '').trim(),
    classSummary,
    totalLevel,
    hpCurrent: Math.round(toNum(combat.hpCurrent, 0)),
    hpMax: Math.max(0, Math.round(toNum(d.hpMax ?? combat.hpMax, 0))),
    hpTemp: Math.max(0, Math.round(toNum(combat.hpTemp, 0))),
    ac: Math.round(toNum(d.ac ?? combat.ac, 10)),
    passivePerception: Math.round(toNum(d.passivePerception, 10)),
    spellSaveDc: hasSpells && Number.isFinite(d.spellSaveDc) ? Math.round(d.spellSaveDc) : null,
    initiative: Math.round(toNum(d.initiative, 0)),
    speed: String(d.speed ?? combat.speed ?? '30 ft'),
    exhaustion: Math.min(6, Math.max(0, Math.round(toNum(status.exhaustion, 0)))),
    conditions: Array.isArray(status.conditions) ? status.conditions.filter(x => typeof x === 'string') : [],
    concentration: String(status.concentration || '').trim(),
    portrait
  };
}

function sortPartySummaries(list, sortKey = 'name', dir = 'asc') {
  const arr = Array.isArray(list) ? [...list] : [];
  const mult = dir === 'desc' ? -1 : 1;
  const val = item => {
    const s = isPlainObject(item?.summary) ? item.summary : {};
    switch (sortKey) {
      case 'hp': return toNum(s.hpCurrent, 0);
      case 'ac': return toNum(s.ac, 0);
      case 'passive': return toNum(s.passivePerception, 0);
      case 'init': return toNum(s.initiative, 0);
      case 'dc': return s.spellSaveDc === null || s.spellSaveDc === undefined ? -1 : toNum(s.spellSaveDc, -1);
      case 'updated': return Date.parse(item?.updatedAt || '') || 0;
      case 'player': return String(item?.playerName || s.playerName || '').toLowerCase();
      case 'name':
      default: return String(item?.name || s.name || '').toLowerCase();
    }
  };
  arr.sort((a, b) => {
    const va = val(a);
    const vb = val(b);
    if (typeof va === 'string' && typeof vb === 'string') {
      return va.localeCompare(vb) * mult;
    }
    if (va === vb) {
      return String(a?.name || a?.summary?.name || '').localeCompare(String(b?.name || b?.summary?.name || ''));
    }
    return (va < vb ? -1 : 1) * mult;
  });
  return arr;
}

function formatRelativeTime(isoStr) {
  const ms = Date.parse(isoStr || '');
  if (!Number.isFinite(ms)) return '';
  const diffSec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

function buildPartyDashboardUrl(campaignId = '') {
  return campaignId
    ? `./party.html?mode=server&c=${encodeURIComponent(campaignId)}`
    : './party.html?mode=server';
}

function pickDefaultCampaignId(campaigns, currentId = '', authCampaignId = '') {
  const list = Array.isArray(campaigns) ? campaigns : [];
  if (currentId && list.some(c => c.id === currentId)) return currentId;
  if (authCampaignId && list.some(c => c.id === authCampaignId)) return authCampaignId;
  return list[0]?.id || '';
}

function formatCampaignAccountLabel(auth) {
  if (!auth) return '';
  const roleLabel = auth.username ? `${auth.username} (${auth.role.toUpperCase()})` : auth.role.toUpperCase();
  return `${roleLabel} · ${auth.serverUrl}`;
}

function formatBackupDateStamp(now = new Date()) {
  const y = String(now.getFullYear());
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function buildCampaignSheetsZip({ scope = 'campaign', label = '', campaigns = [], now = new Date() } = {}) {
  const dateStamp = formatBackupDateStamp(now);
  const cmpList = Array.isArray(campaigns) ? campaigns : [];
  const folder = scope === 'server'
    ? `5echar-server-backup-${dateStamp}`
    : `${makeSafeArchiveSlug(label || cmpList[0]?.name, 'campaign')}-${dateStamp}`;
  const fileNames = [];
  const entries = [];
  const usedFolders = new Set();

  for (const cmp of cmpList) {
    const chars = Array.isArray(cmp?.characters) ? cmp.characters : [];
    if (chars.length === 0) continue;

    const cmpDir = scope === 'server'
      ? `${folder}/${allocateUniqueName(usedFolders, makeSafeArchiveSlug(cmp?.name, 'campaign'))}`
      : folder;

    const usedFiles = new Set();
    for (const ch of chars) {
      const file = allocateUniqueName(usedFiles, makeSafeArchiveSlug(ch?.name, 'character'), '.5echar');
      const path = `${cmpDir}/${file}`;
      fileNames.push(path);
      const content = typeof ch?.payload === 'string'
        ? ch.payload
        : `${JSON.stringify(ch?.payload ?? {}, null, 2)}\n`;
      entries.push({ path, content });
    }
  }

  return {
    fileName: `${folder}.zip`,
    folder,
    fileNames,
    count: entries.length,
    bytes: buildZipBytes(entries, now)
  };
}

const SERVER_CHECK_RETRY_DELAYS_MS = [30000, 30000, 60000];

function isRetryableServerCheckError(err) {
  const status = Number(err?.status);
  if (!Number.isFinite(status) || status <= 0) return true;
  return status >= 500;
}

function formatServerCheckError(err, { retryIndex = 0, maxRetries = 0, retryDelaySec = 0 } = {}) {
  const reason = String(err?.message || 'Unknown error');
  if (retryIndex > 0 && retryIndex <= maxRetries && retryDelaySec > 0) {
    const waitLabel = retryDelaySec === 60
      ? '1 minute'
      : retryDelaySec === 1
        ? '1 second'
        : `${retryDelaySec} seconds`;
    return `Could not reach server (${reason}). Newly deployed Cloudflare Workers can take 1-2 minutes for DNS and TLS setup. Trying again automatically in ${waitLabel} (retry ${retryIndex} of ${maxRetries}), or click Check Server to retry now.`;
  }
  if (maxRetries > 0 && retryIndex > maxRetries) {
    return `Could not reach server after ${maxRetries} automatic retries (${reason}). If you just deployed a new Cloudflare Worker, wait a minute for DNS and TLS setup and try again, or verify the URL and ALLOWED_ORIGINS.`;
  }
  return `Could not reach server: ${reason}`;
}

export {
  CAMPAIGN_AUTH_DB_NAME, CAMPAIGN_AUTH_STORE, CAMPAIGN_HANDOFF_STORE, CAMPAIGN_DB_VERSION,
  CAMPAIGN_AUTH_RECORD_KEY,
  SERVER_CHECK_RETRY_DELAYS_MS, isRetryableServerCheckError, formatServerCheckError,
  resolveAppPageUrl,
  normalizeServerUrl, encodeServerInviteFragment, decodeServerInviteFragment,
  buildServerInviteUrl,
  encodeServerSignupFragment, decodeServerSignupFragment, buildServerSignupUrl,
  encodePasswordResetFragment, decodePasswordResetFragment, buildPasswordResetUrl,
  encodePartyTabFragment, decodePartyTabFragment, buildSameOriginPartyTabUrl,
  isCampaignManagerRole, parseCampaignAuthStorage, buildCharacterPartySummary,
  sortPartySummaries, formatRelativeTime,
  buildPartyDashboardUrl, pickDefaultCampaignId, formatCampaignAccountLabel,
  makeSafeArchiveSlug, formatBackupDateStamp, buildCampaignSheetsZip
};
