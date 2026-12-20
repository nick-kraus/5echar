import { PUBLIC_SHARE_URL } from './constants.js';
import { isPlainObject, toNum } from './utils.js';
import { bytesToBase64Url, base64UrlToBytes } from './share.js';

const CAMPAIGN_AUTH_DB_NAME = '5echar-campaign-v1';
const CAMPAIGN_AUTH_STORE = 'auth';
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
  const isLocal = parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
  if (parsed.protocol !== 'https:' && !isLocal) return '';
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
}

function encodeServerInviteFragment({ url, token, campaignId = '', charId = '' } = {}) {
  const normUrl = normalizeServerUrl(url);
  const cleanToken = String(token || '').trim();
  if (!normUrl || !cleanToken) throw new Error('Server URL and invite token are required.');
  const payload = { u: normUrl, t: cleanToken };
  if (campaignId) payload.c = String(campaignId);
  if (charId) payload.ch = String(charId);
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  return `#server=${bytesToBase64Url(bytes)}`;
}

function decodeServerInviteFragment(hashStr) {
  const raw = String(hashStr || '').trim();
  if (!raw.startsWith('#server=')) return null;
  const b64u = raw.slice('#server='.length).split('&')[0].trim();
  if (!b64u) return null;
  try {
    const json = new TextDecoder('utf-8', { fatal: true }).decode(base64UrlToBytes(b64u));
    const obj = JSON.parse(json);
    if (!isPlainObject(obj)) return null;
    const url = normalizeServerUrl(obj.u || obj.url || '');
    const token = String(obj.t || obj.token || '').trim();
    if (!url || !token) return null;
    return {
      url,
      token,
      campaignId: String(obj.c || obj.campaignId || ''),
      charId: String(obj.ch || obj.charId || '')
    };
  } catch {
    return null;
  }
}

function buildServerInviteUrl(inviteObj, baseHref = '') {
  const fragment = encodeServerInviteFragment(inviteObj);
  let base = PUBLIC_SHARE_URL;
  if (baseHref) {
    try {
      const u = new URL(String(baseHref));
      if (u.protocol === 'https:' || (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1'))) {
        base = `${u.origin}${u.pathname}`;
      }
    } catch {
      base = PUBLIC_SHARE_URL;
    }
  }
  return `${base}${fragment}`;
}

function parseCampaignAuthStorage(raw) {
  try {
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!isPlainObject(obj)) return null;
    const serverUrl = normalizeServerUrl(obj.serverUrl || '');
    const token = String(obj.token || '').trim();
    const role = ['dm', 'player', 'join', 'viewer'].includes(obj.role) ? obj.role : '';
    if (!serverUrl || !token || !role) return null;
    return {
      serverUrl,
      token,
      role,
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

  const portraitRaw = typeof details.portrait === 'string' && details.portrait.startsWith('data:image/')
    ? details.portrait
    : '';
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

export {
  CAMPAIGN_AUTH_DB_NAME, CAMPAIGN_AUTH_STORE, CAMPAIGN_AUTH_RECORD_KEY,
  normalizeServerUrl, encodeServerInviteFragment, decodeServerInviteFragment,
  buildServerInviteUrl, parseCampaignAuthStorage, buildCharacterPartySummary,
  sortPartySummaries, formatRelativeTime
};
