import {
  CAMPAIGN_AUTH_DB_NAME, CAMPAIGN_AUTH_STORE, CAMPAIGN_HANDOFF_STORE, CAMPAIGN_DB_VERSION,
  CAMPAIGN_AUTH_RECORD_KEY, normalizeServerUrl, parseCampaignAuthStorage,
  buildCampaignSheetsZip, buildSameOriginPartyTabUrl
} from './campaign-helpers.js';
import { triggerBlobDownload } from './utils.js';
import { createIdbKvStore } from './storage.js';

const LOCAL_HANDOFF_TTL_MS = 5 * 60 * 1000;
const TRUSTED_SERVERS_KEY = 'trustedServers';
const LAST_SERVER_URL_KEY = 'lastServerUrl';
const MAX_TRUSTED_SERVERS = 50;
const campaignStore = createIdbKvStore(CAMPAIGN_AUTH_DB_NAME, CAMPAIGN_AUTH_STORE, {
  version: CAMPAIGN_DB_VERSION,
  extraStores: [CAMPAIGN_HANDOFF_STORE]
});

async function getStoredCampaignAuth() {
  return parseCampaignAuthStorage(await campaignStore.get(CAMPAIGN_AUTH_RECORD_KEY));
}

async function saveStoredCampaignAuth(auth) {
  const parsed = parseCampaignAuthStorage(auth);
  if (!parsed) return null;
  await campaignStore.put(CAMPAIGN_AUTH_RECORD_KEY, parsed);
  return parsed;
}

async function clearStoredCampaignAuth() {
  await campaignStore.del(CAMPAIGN_AUTH_RECORD_KEY);
}

async function getTrustedCampaignServers() {
  const raw = await campaignStore.get(TRUSTED_SERVERS_KEY);
  return Array.isArray(raw) ? raw.map(normalizeServerUrl).filter(Boolean) : [];
}

async function rememberTrustedCampaignServer(serverUrl) {
  const normUrl = normalizeServerUrl(serverUrl);
  if (!normUrl) return;
  const existing = await getTrustedCampaignServers();
  const next = [normUrl, ...existing.filter(u => u !== normUrl)].slice(0, MAX_TRUSTED_SERVERS);
  await campaignStore.put(TRUSTED_SERVERS_KEY, next);
}

async function getLastCampaignServerUrl() {
  return normalizeServerUrl(await campaignStore.get(LAST_SERVER_URL_KEY));
}

async function rememberLastCampaignServerUrl(serverUrl) {
  const normUrl = normalizeServerUrl(serverUrl);
  if (!normUrl) return;
  await campaignStore.put(LAST_SERVER_URL_KEY, normUrl);
}

function describeActiveSession(auth) {
  const roleLabel = auth.username ? `${auth.role.toUpperCase()} (${auth.username})` : auth.role.toUpperCase();
  return `${roleLabel} session on ${auth.serverUrl}`;
}

async function confirmServerInviteConnect(serverUrl, { currentAuth = null } = {}) {
  const normUrl = normalizeServerUrl(serverUrl);
  if (!normUrl) return false;
  const existing = currentAuth !== undefined && currentAuth !== null ? currentAuth : await getStoredCampaignAuth();
  const trusted = await getTrustedCampaignServers();
  const isTrusted = trusted.includes(normUrl) || (existing && existing.serverUrl === normUrl);
  if (typeof confirm !== 'function') return true;
  if (!isTrusted && existing) {
    return confirm(`Connect to unrecognized campaign server:\n${normUrl}\n\nOnly continue if you trust the DM hosting this server. This will replace your current ${describeActiveSession(existing)}.`);
  }
  if (!isTrusted) {
    return confirm(`Connect to campaign server:\n${normUrl}\n\nOnly continue if you trust the DM hosting this server.`);
  }
  if (existing) {
    return confirm(`This invite link will replace your current ${describeActiveSession(existing)}. Continue?`);
  }
  return true;
}

async function confirmReplaceActiveSession(actionDesc, currentAuth = null) {
  const existing = currentAuth !== undefined && currentAuth !== null ? currentAuth : await getStoredCampaignAuth();
  if (!existing || typeof confirm !== 'function') return true;
  return confirm(`${actionDesc} will sign you out of your current ${describeActiveSession(existing)}. Continue?`);
}

function purgeExpiredHandoffs(store, now) {
  const cursorReq = store.openCursor();
  cursorReq.onsuccess = () => {
    const cursor = cursorReq.result;
    if (!cursor) return;
    const val = cursor.value;
    if (!val || !val.createdAt || (now - Number(val.createdAt) > LOCAL_HANDOFF_TTL_MS)) {
      cursor.delete();
    }
    cursor.continue();
  };
}

async function idbPutLocalTabHandoff(id, record) {
  if (!id || !record?.rawText) return false;
  const now = Date.now();
  const basePayload = {
    rawText: String(record.rawText),
    fileName: String(record.fileName || ''),
    lastModified: Number(record.lastModified) || 0,
    createdAt: now
  };
  const write = async includeHandle => {
    const db = await campaignStore.open();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(CAMPAIGN_HANDOFF_STORE, 'readwrite');
        const store = tx.objectStore(CAMPAIGN_HANDOFF_STORE);
        purgeExpiredHandoffs(store, now);
        store.put({ ...basePayload, handle: includeHandle ? (record.handle || null) : null }, id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('Failed to store tab handoff'));
        tx.onabort = () => reject(tx.error || new Error('Tab handoff transaction aborted'));
      });
    } finally {
      db.close();
    }
  };
  try {
    await write(Boolean(record.handle));
    return true;
  } catch {
    if (record.handle) {
      try {
        await write(false);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
}

async function idbTakeLocalTabHandoff(id) {
  if (!id) return null;
  const now = Date.now();
  try {
    const db = await campaignStore.open();
    let result = null;
    try {
      result = await new Promise((resolve, reject) => {
        const tx = db.transaction(CAMPAIGN_HANDOFF_STORE, 'readwrite');
        const store = tx.objectStore(CAMPAIGN_HANDOFF_STORE);
        let found = null;
        const getReq = store.get(id);
        getReq.onsuccess = () => {
          found = getReq.result || null;
          store.delete(id);
        };
        purgeExpiredHandoffs(store, now);
        tx.oncomplete = () => resolve(found);
        tx.onerror = () => reject(tx.error || new Error('Failed to read tab handoff'));
        tx.onabort = () => reject(tx.error || new Error('Tab handoff read aborted'));
      });
    } finally {
      db.close();
    }
    if (!result || !result.rawText || !result.createdAt || (now - Number(result.createdAt) > LOCAL_HANDOFF_TTL_MS)) {
      return null;
    }
    return result;
  } catch {
    return null;
  }
}

async function campaignFetch(serverUrl, path, { method = 'GET', token = '', body = undefined, timeoutMs = 15000 } = {}) {
  const base = normalizeServerUrl(serverUrl);
  if (!base) throw new Error('Invalid campaign server URL.');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let rawBody;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    rawBody = JSON.stringify(body);
  }
  try {
    const res = await fetch(`${base}${path}`, { method, headers, body: rawBody, signal: controller.signal });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = null; }
    if (!res.ok) {
      const err = new Error(json?.error || `Server returned HTTP ${res.status}`);
      err.status = res.status;
      err.data = json;
      throw err;
    }
    return json;
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error('Request to campaign server timed out.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function formatBytes(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

let zipExportInFlight = false;

async function copyTextToClipboard(text, promptLabel = 'Copy this link:') {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    if (typeof prompt === 'function') prompt(promptLabel, text);
    return false;
  }
}

async function downloadCampaignSheetsZip({
  serverUrl,
  token,
  scope = 'campaign',
  campaignId = '',
  campaignName = '',
  onProgress = null
} = {}) {
  let targetCampaigns = [];
  if (scope === 'server') {
    const cmpRes = await campaignFetch(serverUrl, '/api/campaigns', { token });
    targetCampaigns = Array.isArray(cmpRes?.campaigns) ? cmpRes.campaigns : [];
  } else {
    if (!campaignId) throw new Error('Select a campaign to export.');
    targetCampaigns = [{ id: campaignId, name: campaignName || 'campaign' }];
  }

  const buckets = [];
  const queue = [];
  for (const cmp of targetCampaigns) {
    const listRes = await campaignFetch(
      serverUrl,
      `/api/campaigns/${encodeURIComponent(cmp.id)}/characters`,
      { token }
    );
    const chars = Array.isArray(listRes?.characters) ? listRes.characters : [];
    const cmpIdx = buckets.length;
    buckets.push({ name: cmp.name || 'campaign', characters: [] });
    for (const ch of chars) {
      queue.push({ cmpIdx, charId: ch.id, charName: ch.name || 'character' });
    }
  }

  if (queue.length === 0) {
    return { count: 0, campaignCount: 0, fileName: '', bytesLength: 0 };
  }

  let completed = 0;
  let nextIdx = 0;
  const concurrency = Math.min(4, queue.length);
  onProgress?.(0, queue.length);

  async function worker() {
    while (nextIdx < queue.length) {
      const i = nextIdx++;
      const item = queue[i];
      const res = await campaignFetch(
        serverUrl,
        `/api/characters/${encodeURIComponent(item.charId)}`,
        { token }
      );
      buckets[item.cmpIdx].characters.push({
        name: res?.name || item.charName,
        payload: res?.payload ?? {}
      });
      completed++;
      onProgress?.(completed, queue.length);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, worker));

  const nonEmptyCampaigns = buckets.filter(b => b.characters.length > 0);
  const zip = buildCampaignSheetsZip({
    scope,
    label: campaignName || nonEmptyCampaigns[0]?.name || 'campaign',
    campaigns: nonEmptyCampaigns
  });
  triggerBlobDownload(new Blob([zip.bytes], { type: 'application/zip' }), zip.fileName);
  return {
    count: zip.count,
    campaignCount: nonEmptyCampaigns.length,
    fileName: zip.fileName,
    bytesLength: zip.bytes.length
  };
}

function bindTablistKeys(tablistEl) {
  if (!tablistEl) return;
  tablistEl.addEventListener('keydown', e => {
    const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
    if (!keys.includes(e.key)) return;
    const tabs = Array.from(tablistEl.querySelectorAll('[role="tab"]'))
      .filter(el => !el.disabled && !el.classList.contains('hidden'));
    if (tabs.length < 2) return;
    const idx = tabs.indexOf(document.activeElement);
    if (idx < 0) return;
    e.preventDefault();
    let nextIdx = idx;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = tabs.length - 1;
    tabs[nextIdx].focus();
    tabs[nextIdx].click();
  });
}

async function withBusy(btn, busyText, fn) {
  if (btn?.disabled) return;
  const prevText = btn ? btn.textContent : '';
  if (btn) {
    btn.disabled = true;
    if (busyText) btn.textContent = busyText;
  }
  try {
    return await fn();
  } finally {
    if (btn) {
      btn.disabled = false;
      if (busyText) btn.textContent = prevText;
    }
  }
}

function setStatusMessage(el, msg, type = 'info') {
  if (!el) return;
  if (!msg) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  el.textContent = msg;
  el.className = `party-status-msg${type === 'warning' ? ' warning' : type === 'error' ? ' error' : ''}`;
}

function setTabActive(btn, active, attr = 'aria-selected') {
  if (!btn) return;
  btn.classList.toggle('active', active);
  btn.setAttribute(attr, active ? 'true' : 'false');
}

async function authenticateCampaignToken(serverUrl, token, { preferredCampaignId = '', knownMe = null, persist = saveStoredCampaignAuth } = {}) {
  const normUrl = normalizeServerUrl(serverUrl);
  if (!normUrl || !token) throw new Error('Enter a valid server URL and invite link.');
  const me = knownMe || await campaignFetch(normUrl, '/api/me', { token });
  const auth = await persist({
    serverUrl: normUrl,
    token,
    role: me.role,
    userId: me.userId || '',
    username: me.username || '',
    displayName: me.displayName || me.username || '',
    campaignId: preferredCampaignId || me.campaignId || '',
    characterId: me.characterId || '',
    label: me.label || ''
  });
  await rememberTrustedCampaignServer(normUrl);
  await rememberLastCampaignServerUrl(normUrl);
  return { auth, me };
}

function resolveCampaignCharRedirect(auth, openCharId, baseHref) {
  const targetCharId = openCharId || (auth?.role === 'player' ? auth.characterId : '');
  if (!targetCharId || !auth?.campaignId) return '';
  return buildSameOriginPartyTabUrl({ mode: 'server', campaignId: auth.campaignId, charId: targetCharId }, baseHref);
}

async function signOutCampaignSession(auth) {
  if (auth?.serverUrl && auth?.token) {
    try {
      await campaignFetch(auth.serverUrl, '/api/auth/logout', { method: 'POST', token: auth.token });
    } catch { /* ignore */ }
  }
  await clearStoredCampaignAuth();
}

async function runZipExportFlow({ auth, scope, campaignId = '', campaignName = '', buttons = [], setStatus }) {
  if (!auth || zipExportInFlight) return;
  zipExportInFlight = true;
  const activeBtns = buttons.filter(Boolean);
  activeBtns.forEach(b => { b.disabled = true; });
  try {
    setStatus(scope === 'server' ? 'Listing server campaigns…' : 'Listing campaign sheets…', 'info');
    const res = await downloadCampaignSheetsZip({
      serverUrl: auth.serverUrl,
      token: auth.token,
      scope,
      campaignId,
      campaignName,
      onProgress: (done, total) => setStatus(`Exporting ${done} / ${total} character sheets…`, 'info')
    });
    if (res.count === 0) {
      setStatus(scope === 'server' ? 'No character sheets on this server yet.' : `No character sheets in "${campaignName || 'campaign'}" yet.`, 'info');
    } else {
      setStatus(
        scope === 'server'
          ? `Downloaded ${res.fileName} (${res.count} sheet${res.count === 1 ? '' : 's'} across ${res.campaignCount} campaign${res.campaignCount === 1 ? '' : 's'}).`
          : `Downloaded ${res.fileName} (${res.count} sheet${res.count === 1 ? '' : 's'}).`,
        'info'
      );
    }
  } catch (err) {
    setStatus(`Export failed: ${err.message}`, 'error');
  } finally {
    activeBtns.forEach(b => { b.disabled = false; });
    zipExportInFlight = false;
  }
}

export {
  getStoredCampaignAuth,
  saveStoredCampaignAuth,
  clearStoredCampaignAuth,
  getTrustedCampaignServers,
  rememberTrustedCampaignServer,
  getLastCampaignServerUrl,
  rememberLastCampaignServerUrl,
  confirmServerInviteConnect,
  confirmReplaceActiveSession,
  idbPutLocalTabHandoff,
  idbTakeLocalTabHandoff,
  campaignFetch,
  formatBytes,
  copyTextToClipboard,
  downloadCampaignSheetsZip,
  bindTablistKeys,
  withBusy,
  setStatusMessage,
  setTabActive,
  authenticateCampaignToken,
  resolveCampaignCharRedirect,
  signOutCampaignSession,
  runZipExportFlow
};
