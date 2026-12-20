import {
  CAMPAIGN_AUTH_DB_NAME, CAMPAIGN_AUTH_STORE, CAMPAIGN_AUTH_RECORD_KEY,
  normalizeServerUrl, decodeServerInviteFragment, buildServerInviteUrl,
  parseCampaignAuthStorage, buildCharacterPartySummary, sortPartySummaries, formatRelativeTime
} from '../campaign-helpers.js';
import { $, escHtml } from '../utils.js';
import { computeDerived } from '../derived.js';
import { parseAndLoadJsonText, serializeEnvelope } from '../model.js';
import { state, history, SUPPORTS_FS_OPEN } from '../state.js';
import {
  setDirty, showNotice, hideNotice, updateFileBadge, persistSessionNow, flushHistoryCommit,
  rememberAndFocusModal, restoreModalFocus
} from './core.js';
import { buildSerializedJson, applyLoadedJson, downloadJsonCopy } from './file-io.js';

let campaignAuthCache = null;
let campaignAuthHydrated = false;
let campaignsCache = [];
let selectedCampaignId = '';
let serverPartyList = [];
let invitesCache = [];
let localBinderEntries = [];
let partyMode = 'local'; // 'local' | 'server'
let partyDisplay = 'cards'; // 'cards' | 'table'
let partySortKey = 'name';
let partySortDir = 'asc';
let partyAutoRefreshTimer = null;
let partyViewOpen = false;
let pendingConflict = null;
let lastServerHealth = null;
let inviteInputExpanded = false;

// --- IndexedDB session persistence (no localStorage / document.cookie) ---
function idbOpenCampaignDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(CAMPAIGN_AUTH_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(CAMPAIGN_AUTH_STORE)) {
        db.createObjectStore(CAMPAIGN_AUTH_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

async function idbPutCampaignAuth(auth) {
  if (!auth) return;
  try {
    const db = await idbOpenCampaignDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(CAMPAIGN_AUTH_STORE, 'readwrite');
      tx.objectStore(CAMPAIGN_AUTH_STORE).put(auth, CAMPAIGN_AUTH_RECORD_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch { /* private mode fallback: memory only */ }
}

async function idbGetCampaignAuth() {
  try {
    const db = await idbOpenCampaignDb();
    const val = await new Promise((resolve, reject) => {
      const tx = db.transaction(CAMPAIGN_AUTH_STORE, 'readonly');
      const req = tx.objectStore(CAMPAIGN_AUTH_STORE).get(CAMPAIGN_AUTH_RECORD_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return parseCampaignAuthStorage(val);
  } catch {
    return null;
  }
}

async function idbDeleteCampaignAuth() {
  try {
    const db = await idbOpenCampaignDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(CAMPAIGN_AUTH_STORE, 'readwrite');
      tx.objectStore(CAMPAIGN_AUTH_STORE).delete(CAMPAIGN_AUTH_RECORD_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch { /* ignore */ }
}

function getCampaignAuth() {
  return campaignAuthCache;
}

async function setCampaignAuth(auth) {
  campaignAuthCache = auth ? parseCampaignAuthStorage(auth) : null;
  campaignAuthHydrated = true;
  if (campaignAuthCache) {
    await idbPutCampaignAuth(campaignAuthCache);
  } else {
    await idbDeleteCampaignAuth();
  }
  updateCampaignHeaderUI();
}

function clearCampaignCharLink() {
  state.currentCampaignCharId = '';
  state.currentCampaignId = '';
  state.currentCampaignVersion = 0;
  state.currentSheetReadOnly = false;
  state.currentLocalBinderId = '';
  renderReadOnlyBanner();
}

// --- Fetch helper ---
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

function setCampaignModalStatus(msg, type = 'info') {
  const el = $('campaignModalStatus');
  if (!el) return;
  if (!msg) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  el.textContent = msg;
  el.className = `party-status-msg${type === 'warning' ? ' warning' : type === 'error' ? ' error' : ''}`;
}

function setPartyStatus(msg, type = 'info') {
  const el = $('partyStatusMsg');
  if (!el) return;
  if (!msg) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  el.textContent = msg;
  el.className = `party-status-msg${type === 'warning' ? ' warning' : type === 'error' ? ' error' : ''}`;
}

function updateCampaignHeaderUI() {
  const btn = $('btnPartyView');
  if (!btn) return;
  const auth = getCampaignAuth();
  btn.textContent = auth ? 'Party ●' : 'Party';
  btn.title = auth
    ? `Open Party Dashboard (${auth.role.toUpperCase()} on ${auth.serverUrl})`
    : 'Open DM Party View (drop local .5echar files or connect a Campaign Server)';
}

function renderReadOnlyBanner() {
  const banner = $('readOnlySheetBanner');
  if (!banner) return;
  const show = Boolean(state.character && state.currentSheetReadOnly);
  banner.classList.toggle('hidden', !show);
}

function getActiveSwitcherSource() {
  if (state.currentLocalBinderId && localBinderEntries.length > 0) {
    return { mode: 'local', list: localBinderEntries };
  }
  if (getCampaignAuth() && state.currentCampaignCharId && serverPartyList.length > 0) {
    return { mode: 'server', list: serverPartyList };
  }
  return null;
}

function renderPartySwitcherBar() {
  const bar = $('partySwitcherBar');
  if (!bar) return;
  const src = state.character ? getActiveSwitcherSource() : null;
  if (!src) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
    return;
  }
  bar.classList.remove('hidden');
  bar.innerHTML = '';

  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'party-pill';
  backBtn.textContent = '← Party';
  backBtn.addEventListener('click', () => {
    if (src.mode === 'local') notifyLocalBinderCharacterUpdated();
    openPartyView(src.mode);
  });
  bar.appendChild(backBtn);

  const sep = document.createElement('span');
  sep.className = 'party-switcher-sep';
  bar.appendChild(sep);

  src.list.forEach(entry => {
    const isCurrent = src.mode === 'local'
      ? entry.id === state.currentLocalBinderId
      : entry.id === state.currentCampaignCharId;
    const viewable = src.mode === 'local' || entry.canViewSheet !== false;
    if (!viewable && !isCurrent) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `party-pill${isCurrent ? ' active' : ''}`;
    const nameSpan = document.createElement('span');
    nameSpan.textContent = entry.summary?.name || entry.name || 'Unnamed';
    btn.appendChild(nameSpan);
    if (entry.summary?.hpCurrent <= 0 && entry.summary?.hpMax > 0) {
      const dot = document.createElement('span');
      dot.className = 'party-pill-dot is-down';
      dot.title = 'At 0 HP';
      btn.appendChild(dot);
    } else if (entry.summary?.concentration) {
      const dot = document.createElement('span');
      dot.className = 'party-pill-dot';
      dot.title = `Concentrating: ${entry.summary.concentration}`;
      btn.appendChild(dot);
    }
    btn.addEventListener('click', () => {
      if (isCurrent) return;
      if (src.mode === 'local') {
        notifyLocalBinderCharacterUpdated();
        openLocalBinderEntry(entry);
      } else {
        openServerCharacter(entry.id);
      }
    });
    bar.appendChild(btn);
  });
}

function stopAutoRefresh() {
  if (partyAutoRefreshTimer !== null) {
    clearInterval(partyAutoRefreshTimer);
    partyAutoRefreshTimer = null;
  }
}

function syncAutoRefreshTimer() {
  stopAutoRefresh();
  const toggle = $('togglePartyAutoRefresh');
  if (partyViewOpen && partyMode === 'server' && getCampaignAuth() && toggle?.checked) {
    partyAutoRefreshTimer = setInterval(() => {
      if (partyViewOpen && partyMode === 'server' && getCampaignAuth()) {
        refreshServerParty({ quiet: true });
      }
    }, 30000);
  }
}

function openPartyView(preferredMode = '') {
  if (!($('partyView'))) return;
  if (preferredMode === 'server' && getCampaignAuth()) partyMode = 'server';
  else if (preferredMode === 'local') partyMode = 'local';
  else if (!preferredMode) partyMode = getCampaignAuth() ? 'server' : 'local';

  if (state.character && state.currentLocalBinderId) {
    notifyLocalBinderCharacterUpdated();
  }

  partyViewOpen = true;
  setPartyStatus('', 'info');
  state.guideOpen = false;
  $('guideView')?.classList.add('hidden');
  $('startScreen')?.classList.add('hidden');
  $('sheetContainer')?.classList.add('hidden');
  $('partyView')?.classList.remove('hidden');
  const backLabel = state.character ? '← Back to Sheet' : '← Back to Start';
  const closeBtn = $('btnClosePartyView');
  if (closeBtn) closeBtn.textContent = backLabel;
  renderPartyView();
  if (partyMode === 'server' && getCampaignAuth()) {
    refreshCampaignsAndParty({ quiet: true });
  }
  syncAutoRefreshTimer();
  window.scrollTo({ top: 0 });
}

function closePartyView() {
  if (!partyViewOpen) return;
  partyViewOpen = false;
  stopAutoRefresh();
  $('partyView')?.classList.add('hidden');
  if (state.character) {
    $('sheetContainer')?.classList.remove('hidden');
    renderPartySwitcherBar();
    renderReadOnlyBanner();
  } else {
    $('startScreen')?.classList.remove('hidden');
  }
}

// --- Local Party Binder (multi-file drop without any server) ---
async function addLocalFilesToBinder(fileList, handles = []) {
  if (!fileList || fileList.length === 0) return;
  let added = 0;
  const errors = [];
  for (let i = 0; i < fileList.length; i++) {
    const file = fileList[i];
    const handle = handles[i] || null;
    try {
      const rawText = await file.text();
      const loaded = parseAndLoadJsonText(rawText);
      const derived = computeDerived(loaded.character);
      const summary = buildCharacterPartySummary(loaded.character, derived);
      const existingIdx = localBinderEntries.findIndex(e =>
        (handle && e.handle && e.fileName === file.name) || (!handle && e.fileName === file.name && e.name === summary.name)
      );
      const entry = {
        id: existingIdx >= 0 ? localBinderEntries[existingIdx].id : `local_${Date.now().toString(36)}_${i}_${Math.random().toString(36).slice(2, 6)}`,
        fileName: file.name || `${summary.name}.5echar`,
        handle,
        rawText,
        lastModified: Number(file.lastModified) || Date.now(),
        updatedAt: new Date(Number(file.lastModified) || Date.now()).toISOString(),
        name: summary.name,
        playerName: summary.playerName,
        canEdit: true,
        canViewSheet: true,
        summary
      };
      if (existingIdx >= 0) localBinderEntries[existingIdx] = entry;
      else localBinderEntries.push(entry);
      added++;
    } catch (err) {
      errors.push(`${file.name}: ${err.message}`);
    }
  }
  partyMode = 'local';
  renderPartyView();
  if (errors.length) {
    setPartyStatus(`Loaded ${added} character(s). Skipped: ${errors.join('; ')}`, 'warning');
  } else if (added > 0) {
    setPartyStatus(`Loaded ${added} character file(s) into Local Party Binder.`, 'info');
  }
}

async function pickLocalPartyFiles() {
  if (SUPPORTS_FS_OPEN) {
    try {
      const handles = await window.showOpenFilePicker({
        multiple: true,
        types: [{ description: 'D&D 5e Character File', accept: { 'application/json': ['.5echar', '.json'] } }],
        excludeAcceptAllOption: false
      });
      if (!handles || !handles.length) return;
      const files = [];
      for (const h of handles) {
        files.push(await h.getFile());
      }
      await addLocalFilesToBinder(files, handles);
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }
  const inp = $('localBinderFileInput');
  if (inp) {
    inp.value = '';
    inp.click();
  }
}

async function refreshLocalBinderFromDisk() {
  let refreshed = 0;
  const warnings = [];
  for (const entry of localBinderEntries) {
    if (!entry.handle) continue;
    try {
      const file = await entry.handle.getFile();
      const rawText = await file.text();
      const loaded = parseAndLoadJsonText(rawText);
      const summary = buildCharacterPartySummary(loaded.character, computeDerived(loaded.character));
      entry.rawText = rawText;
      entry.fileName = file.name || entry.fileName;
      entry.lastModified = Number(file.lastModified) || Date.now();
      entry.updatedAt = new Date(entry.lastModified).toISOString();
      entry.name = summary.name;
      entry.playerName = summary.playerName;
      entry.summary = summary;
      refreshed++;
    } catch (err) {
      warnings.push(`${entry.fileName}: ${err.message}`);
    }
  }
  renderPartyView();
  if (warnings.length) {
    setPartyStatus(`Refreshed ${refreshed} file(s). Could not re-read: ${warnings.join('; ')}`, 'warning');
  } else {
    setPartyStatus(refreshed > 0 ? `Refreshed ${refreshed} file(s) from disk.` : 'No disk-linked files to refresh.', 'info');
  }
}

function addCurrentCharacterToLocalBinder() {
  if (!state.character) return;
  const { jsonText } = buildSerializedJson();
  const summary = buildCharacterPartySummary(state.character, computeDerived(state.character));
  const id = state.currentLocalBinderId || `local_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const existingIdx = localBinderEntries.findIndex(e => e.id === id);
  const entry = {
    id,
    fileName: state.currentFileName || `${summary.name}.5echar`,
    handle: state.currentFileHandle || null,
    rawText: jsonText,
    lastModified: Date.now(),
    updatedAt: new Date().toISOString(),
    name: summary.name,
    playerName: summary.playerName,
    canEdit: true,
    canViewSheet: true,
    summary
  };
  if (existingIdx >= 0) localBinderEntries[existingIdx] = entry;
  else localBinderEntries.push(entry);
  state.currentLocalBinderId = id;
  partyMode = 'local';
  renderPartyView();
  setPartyStatus(`Added "${summary.name}" to Local Party Binder.`, 'info');
}

function notifyLocalBinderCharacterUpdated() {
  if (!state.character || !state.currentLocalBinderId) return;
  const entry = localBinderEntries.find(e => e.id === state.currentLocalBinderId);
  if (!entry) return;
  const { jsonText } = buildSerializedJson();
  const summary = buildCharacterPartySummary(state.character, computeDerived(state.character));
  entry.rawText = jsonText;
  entry.name = summary.name;
  entry.playerName = summary.playerName;
  entry.summary = summary;
  entry.updatedAt = new Date().toISOString();
  renderPartySwitcherBar();
}

function openLocalBinderEntry(entry) {
  if (!entry) return;
  if (state.character && state.isDirty && !confirm('You have unsaved changes. Switch to this character anyway?')) {
    return;
  }
  closePartyView();
  clearCampaignCharLink();
  state.currentLocalBinderId = entry.id;
  applyLoadedJson(entry.rawText, entry.handle || null, entry.fileName, entry.lastModified || 0, {
    preserveStoredHandle: Boolean(entry.handle)
  });
  state.currentLocalBinderId = entry.id;
  renderPartySwitcherBar();
  renderReadOnlyBanner();
}

// --- Campaign Server API flows ---
async function hydrateCampaignSession() {
  if (campaignAuthHydrated) return campaignAuthCache;
  campaignAuthCache = await idbGetCampaignAuth();
  campaignAuthHydrated = true;
  updateCampaignHeaderUI();
  return campaignAuthCache;
}

async function maybeHandleServerInviteHash() {
  const hash = typeof window !== 'undefined' ? window.location.hash : '';
  const invite = decodeServerInviteFragment(hash);
  if (!invite) return false;

  // Strip the sensitive invite token from the address bar immediately
  try {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  } catch { /* ignore */ }

  return await connectWithToken(invite.url, invite.token, {
    preferredCampaignId: invite.campaignId,
    openCharId: invite.charId
  });
}

async function connectWithToken(serverUrl, token, { preferredCampaignId = '', openCharId = '' } = {}) {
  const normUrl = normalizeServerUrl(serverUrl);
  if (!normUrl || !token) {
    setCampaignModalStatus('Enter a valid server URL and invite link.', 'error');
    return false;
  }
  try {
    const me = await campaignFetch(normUrl, '/api/me', { token });
    const auth = {
      serverUrl: normUrl,
      token,
      role: me.role,
      campaignId: preferredCampaignId || me.campaignId || '',
      characterId: me.characterId || '',
      label: me.label || ''
    };
    await setCampaignAuth(auth);
    selectedCampaignId = auth.campaignId || '';
    partyMode = 'server';
    closeCampaignModal();
    await refreshCampaignsAndParty({ quiet: false });

    if (openCharId) {
      await openServerCharacter(openCharId);
      return true;
    }
    if (auth.role === 'player' && auth.characterId) {
      await openServerCharacter(auth.characterId);
      return true;
    }
    openPartyView('server');
    showNotice(
      auth.role === 'join'
        ? `Connected to "${me.campaign?.name || 'campaign'}". Upload or use your character to join!`
        : `Connected to campaign server (${auth.role.toUpperCase()}).`,
      'info'
    );
    return true;
  } catch (err) {
    openCampaignModal({ statusMessage: `Could not connect: ${err.message}`, statusType: 'error' });
    return false;
  }
}

async function refreshCampaignsAndParty({ quiet = false } = {}) {
  const auth = getCampaignAuth();
  if (!auth) return;
  try {
    const cmpRes = await campaignFetch(auth.serverUrl, '/api/campaigns', { token: auth.token });
    campaignsCache = Array.isArray(cmpRes?.campaigns) ? cmpRes.campaigns : [];
    if (!selectedCampaignId || !campaignsCache.some(c => c.id === selectedCampaignId)) {
      selectedCampaignId = auth.campaignId && campaignsCache.some(c => c.id === auth.campaignId)
        ? auth.campaignId
        : (campaignsCache[0]?.id || '');
    }
    renderCampaignModal();
    await refreshServerParty({ quiet });
  } catch (err) {
    if (err.status === 401) {
      await setCampaignAuth(null);
      serverPartyList = [];
      campaignsCache = [];
      setPartyStatus('Campaign session expired or revoked. Reconnect in Campaign Server…', 'warning');
      renderPartyView();
      return;
    }
    if (!quiet) setPartyStatus(`Could not load campaigns: ${err.message}`, 'error');
  }
}

async function refreshServerParty({ quiet = false } = {}) {
  const auth = getCampaignAuth();
  if (!auth || !selectedCampaignId) {
    serverPartyList = [];
    renderPartyView();
    return;
  }
  try {
    const res = await campaignFetch(auth.serverUrl, `/api/campaigns/${encodeURIComponent(selectedCampaignId)}/characters`, {
      token: auth.token
    });
    serverPartyList = Array.isArray(res?.characters) ? res.characters : [];
    if (res?.campaign) {
      const idx = campaignsCache.findIndex(c => c.id === res.campaign.id);
      if (idx >= 0) campaignsCache[idx] = { ...campaignsCache[idx], ...res.campaign };
      else campaignsCache.push(res.campaign);
    }
    renderPartyView();
    renderPartySwitcherBar();
    if (!quiet) setPartyStatus(`Synced ${serverPartyList.length} character(s).`, 'info');
  } catch (err) {
    if (err.status === 401) {
      await setCampaignAuth(null);
      serverPartyList = [];
      setPartyStatus('Campaign token expired or was revoked.', 'warning');
      renderPartyView();
      return;
    }
    if (!quiet) setPartyStatus(`Could not refresh party: ${err.message}`, 'error');
  }
}

async function openServerCharacter(charId) {
  const auth = getCampaignAuth();
  if (!auth || !charId) return;
  if (state.character && state.isDirty && !confirm('You have unsaved changes. Replace the current sheet with this campaign character?')) {
    return;
  }
  try {
    const res = await campaignFetch(auth.serverUrl, `/api/characters/${encodeURIComponent(charId)}`, {
      token: auth.token
    });
    const rawText = JSON.stringify(res.payload);
    closePartyView();
    state.currentLocalBinderId = '';
    applyLoadedJson(rawText, null, `${res.name || 'character'}.5echar`, Date.parse(res.updatedAt || '') || 0, {
      campaignCharId: res.id,
      campaignId: res.campaignId,
      campaignVersion: Number(res.version) || 1,
      readOnly: !res.canEdit
    });
    renderPartySwitcherBar();
    renderReadOnlyBanner();
    showNotice(
      res.canEdit
        ? `Opened "${res.name}" from Campaign Server (v${res.version}). Save (Ctrl+S) syncs updates.`
        : `Opened "${res.name}" in read-only mode. Use Download Copy to save your own local file.`,
      'info'
    );
  } catch (err) {
    setPartyStatus(`Could not open character: ${err.message}`, 'error');
    if (partyViewOpen) return;
    showNotice(`Could not open character: ${err.message}`, 'error');
  }
}

async function saveCurrentCharacterToCampaign({ forceVersion = null } = {}) {
  const auth = getCampaignAuth();
  if (!auth || !state.character || !state.currentCampaignCharId) return false;
  if (state.currentSheetReadOnly) {
    showNotice('This character is read-only. Use Menu → Download Copy to keep your own version.', 'warning');
    return false;
  }
  if (state.saveInFlight) return false;
  state.saveInFlight = true;
  const saveRev = state.editRevision;
  const { envelope } = buildSerializedJson();
  const summary = buildCharacterPartySummary(state.character, computeDerived(state.character));
  const expectedVersion = forceVersion !== null ? forceVersion : (Number(state.currentCampaignVersion) || 1);

  try {
    const res = await campaignFetch(auth.serverUrl, `/api/characters/${encodeURIComponent(state.currentCampaignCharId)}`, {
      method: 'PUT',
      token: auth.token,
      body: { expectedVersion, payload: envelope, summary }
    });
    state.currentCampaignVersion = Number(res.version) || expectedVersion + 1;
    state.currentFileLastModified = Date.parse(res.updatedAt || '') || Date.now();
    state.preservedEnvelope = envelope;
    const listEntry = serverPartyList.find(c => c.id === state.currentCampaignCharId);
    if (listEntry) {
      listEntry.version = state.currentCampaignVersion;
      listEntry.updatedAt = res.updatedAt;
      listEntry.updatedBy = res.updatedBy || '';
      listEntry.summary = res.summary || summary;
      listEntry.name = (res.summary || summary).name;
    }
    updateFileBadge();
    renderPartySwitcherBar();
    if (state.editRevision === saveRev) {
      flushHistoryCommit();
      history.markSaved(state.character);
      const t = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setDirty(false, `✓ Synced ${t} (v${state.currentCampaignVersion})`);
      hideNotice();
    } else {
      showNotice('Synced earlier edits, but newer changes are still unsaved. Save again when ready.', 'warning');
    }
    return true;
  } catch (err) {
    if (err.status === 409) {
      pendingConflict = {
        charId: state.currentCampaignCharId,
        currentVersion: Number(err.data?.currentVersion) || expectedVersion + 1,
        updatedAt: err.data?.updatedAt || '',
        updatedBy: err.data?.updatedBy || 'someone else'
      };
      openConflictModal(pendingConflict);
      return false;
    }
    if (err.status === 401) {
      await setCampaignAuth(null);
      showNotice('Campaign session expired or revoked. Use Download Copy or reconnect.', 'error');
      return false;
    }
    showNotice(`Could not sync to campaign server: ${err.message}`, 'error');
    return false;
  } finally {
    state.saveInFlight = false;
  }
}

async function uploadCharacterToCampaign(envelope, derivedObj = null, { openAfter = true } = {}) {
  const auth = getCampaignAuth();
  if (!auth) return false;
  const cmpId = selectedCampaignId || auth.campaignId;
  if (!cmpId) {
    setPartyStatus('Select or create a campaign first.', 'warning');
    return false;
  }
  const summary = buildCharacterPartySummary(envelope.character, derivedObj);
  try {
    const res = await campaignFetch(auth.serverUrl, `/api/campaigns/${encodeURIComponent(cmpId)}/characters`, {
      method: 'POST',
      token: auth.token,
      body: { payload: envelope, summary }
    });
    if (res.playerToken) {
      // Upgrade join invite token into scoped player token bound to this new character
      await setCampaignAuth({
        serverUrl: auth.serverUrl,
        token: res.playerToken,
        role: 'player',
        campaignId: cmpId,
        characterId: res.character.id,
        label: summary.playerName || summary.name
      });
    }
    await refreshServerParty({ quiet: true });
    if (openAfter && res.character?.id) {
      await openServerCharacter(res.character.id);
    } else {
      setPartyStatus(`Added "${summary.name}" to the campaign.`, 'info');
    }
    return true;
  } catch (err) {
    setPartyStatus(`Could not upload character: ${err.message}`, 'error');
    return false;
  }
}

// --- Conflict modal ---
function openConflictModal(info) {
  const backdrop = $('conflictModalBackdrop');
  if (!backdrop) return;
  const textEl = $('conflictModalText');
  if (textEl) {
    const who = info?.updatedBy || 'someone else';
    const when = info?.updatedAt ? ` (${formatRelativeTime(info.updatedAt)})` : '';
    textEl.textContent = `This character was updated on the server by ${who}${when} (version ${info?.currentVersion || '?'}). How would you like to resolve this?`;
  }
  backdrop.classList.remove('hidden');
  rememberAndFocusModal(backdrop, $('btnConflictReload'));
}

function closeConflictModal() {
  pendingConflict = null;
  restoreModalFocus($('conflictModalBackdrop'));
}

// --- Rendering Party Dashboard ---
function renderPartyCards(items, auth) {
  const grid = $('partyCardsGrid');
  if (!grid) return;
  grid.innerHTML = '';

  items.forEach(entry => {
    const s = entry.summary || {};
    const hpPct = s.hpMax > 0 ? Math.min(100, Math.max(0, Math.round((s.hpCurrent / s.hpMax) * 100))) : 0;
    const isDown = s.hpMax > 0 && s.hpCurrent <= 0;

    const card = document.createElement('article');
    card.className = `pc-card${isDown ? ' is-down' : ''}`;

    const head = document.createElement('div');
    head.className = 'pc-card-head';
    if (s.portrait) {
      const img = document.createElement('img');
      img.className = 'pc-avatar';
      img.src = s.portrait;
      img.alt = `${s.name || 'Character'} portrait`;
      head.appendChild(img);
    } else {
      const fb = document.createElement('div');
      fb.className = 'pc-avatar-fallback';
      fb.textContent = (s.name || '?').trim().charAt(0).toUpperCase() || '?';
      head.appendChild(fb);
    }

    const idDiv = document.createElement('div');
    idDiv.className = 'pc-id';
    const h3 = document.createElement('h3');
    h3.className = 'pc-name';
    h3.textContent = s.name || entry.name || 'Unnamed';
    const sub = document.createElement('div');
    sub.className = 'pc-sub';
    sub.textContent = [s.classSummary, s.playerName ? `Player: ${s.playerName}` : ''].filter(Boolean).join(' · ') || 'Level 1';
    idDiv.append(h3, sub);
    head.appendChild(idDiv);
    card.appendChild(head);

    // HP bar
    const hpWrap = document.createElement('div');
    hpWrap.className = 'pc-hp-wrap';
    const hpLbl = document.createElement('div');
    hpLbl.className = 'pc-hp-label';
    hpLbl.innerHTML = `<span>HP</span><span>${s.hpCurrent ?? 0} / ${s.hpMax ?? 0}${s.hpTemp > 0 ? ` (+${s.hpTemp})` : ''}</span>`;
    const hpTrack = document.createElement('div');
    hpTrack.className = 'pc-hp-track';
    const hpFill = document.createElement('div');
    hpFill.className = `pc-hp-fill${hpPct <= 25 ? ' is-low' : hpPct <= 50 ? ' is-mid' : ''}`;
    hpFill.style.width = `${hpPct}%`;
    hpTrack.appendChild(hpFill);
    hpWrap.append(hpLbl, hpTrack);
    card.appendChild(hpWrap);

    // Core stat strip
    const stats = document.createElement('div');
    stats.className = 'pc-stats';
    const initStr = `${(s.initiative ?? 0) >= 0 ? '+' : ''}${s.initiative ?? 0}`;
    [
      ['AC', s.ac ?? 10],
      ['PASSIVE', s.passivePerception ?? 10],
      ['SPELL DC', s.spellSaveDc ?? '—'],
      ['INIT', initStr]
    ].forEach(([lbl, val]) => {
      const box = document.createElement('div');
      box.className = 'pc-stat-box';
      box.innerHTML = `<div class="pc-stat-lbl">${lbl}</div><div class="pc-stat-val">${escHtml(String(val))}</div>`;
      stats.appendChild(box);
    });
    card.appendChild(stats);

    // Status tags
    const tags = document.createElement('div');
    tags.className = 'pc-tags';
    if (s.concentration) {
      const t = document.createElement('span');
      t.className = 'pc-tag is-conc';
      t.textContent = `Conc: ${s.concentration}`;
      tags.appendChild(t);
    }
    if (s.exhaustion > 0) {
      const t = document.createElement('span');
      t.className = 'pc-tag is-exh';
      t.textContent = `Exhaustion ${s.exhaustion}`;
      tags.appendChild(t);
    }
    (Array.isArray(s.conditions) ? s.conditions : []).forEach(cond => {
      const t = document.createElement('span');
      t.className = 'pc-tag';
      t.textContent = cond;
      tags.appendChild(t);
    });
    card.appendChild(tags);

    const metaRow = document.createElement('div');
    metaRow.className = 'pc-meta-row';
    const updTxt = entry.updatedAt ? `Updated ${formatRelativeTime(entry.updatedAt)}` : '';
    const roleTxt = partyMode === 'local'
      ? (entry.fileName || 'Local file')
      : (entry.canEdit ? 'Can edit' : 'Read-only');
    metaRow.textContent = [roleTxt, updTxt].filter(Boolean).join(' · ');
    card.appendChild(metaRow);

    // Actions
    const actions = document.createElement('div');
    actions.className = 'pc-actions';
    const canOpen = partyMode === 'local' || entry.canViewSheet !== false;
    if (canOpen) {
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'btn btn-xs btn-primary';
      openBtn.textContent = 'Open Sheet';
      openBtn.addEventListener('click', () => {
        if (partyMode === 'local') openLocalBinderEntry(entry);
        else openServerCharacter(entry.id);
      });
      actions.appendChild(openBtn);
    }
    if (partyMode === 'server' && auth?.role === 'dm') {
      const tabBtn = document.createElement('button');
      tabBtn.type = 'button';
      tabBtn.className = 'btn btn-xs';
      tabBtn.textContent = 'New Tab';
      tabBtn.title = 'Open this sheet in a separate browser tab';
      tabBtn.addEventListener('click', () => {
        const url = buildServerInviteUrl({
          url: auth.serverUrl,
          token: auth.token,
          campaignId: entry.campaignId,
          charId: entry.id
        }, window.location.href);
        window.open(url, '_blank', 'noopener');
      });
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn btn-xs';
      copyBtn.textContent = 'Copy Link';
      copyBtn.title = 'Create and copy a direct edit link for this player';
      copyBtn.addEventListener('click', () => createAndCopyInvite('player', entry.id, `${entry.name} Player Link`));
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-xs btn-ghost';
      delBtn.style.color = 'var(--accent)';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', () => deleteServerCharacter(entry));
      actions.append(tabBtn, copyBtn, delBtn);
    } else if (partyMode === 'local') {
      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'btn btn-xs btn-ghost';
      rmBtn.style.color = 'var(--accent)';
      rmBtn.textContent = 'Remove';
      rmBtn.addEventListener('click', () => {
        localBinderEntries = localBinderEntries.filter(e => e.id !== entry.id);
        if (state.currentLocalBinderId === entry.id) state.currentLocalBinderId = '';
        renderPartyView();
      });
      actions.appendChild(rmBtn);
    }
    card.appendChild(actions);
    grid.appendChild(card);
  });
}

function renderPartyTable(items, auth) {
  const tbody = $('partyTableBody');
  if (!tbody) return;
  tbody.innerHTML = '';
  items.forEach(entry => {
    const s = entry.summary || {};
    const tr = document.createElement('tr');
    const statusParts = [];
    if (s.concentration) statusParts.push(`Conc: ${s.concentration}`);
    if (s.exhaustion > 0) statusParts.push(`Exh ${s.exhaustion}`);
    if (Array.isArray(s.conditions) && s.conditions.length) statusParts.push(s.conditions.join(', '));
    const initStr = `${(s.initiative ?? 0) >= 0 ? '+' : ''}${s.initiative ?? 0}`;

    tr.innerHTML = `
      <td><strong>${escHtml(s.name || entry.name || 'Unnamed')}</strong><div style="font-size:10.5px;color:var(--text-muted);">${escHtml(s.classSummary || '')}</div></td>
      <td>${escHtml(s.playerName || '—')}</td>
      <td class="num">${s.hpCurrent ?? 0} / ${s.hpMax ?? 0}${s.hpTemp > 0 ? `<div style="font-size:9.5px;color:var(--text-muted);">+${s.hpTemp} tmp</div>` : ''}</td>
      <td class="num">${s.ac ?? 10}</td>
      <td class="num">${s.passivePerception ?? 10}</td>
      <td class="num">${s.spellSaveDc ?? '—'}</td>
      <td class="num">${initStr}</td>
      <td>${escHtml(statusParts.join(' · ') || '—')}</td>
      <td><div class="party-table-actions"></div></td>
    `;
    const act = tr.querySelector('.party-table-actions');
    const canOpen = partyMode === 'local' || entry.canViewSheet !== false;
    if (canOpen) {
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'btn btn-xs btn-primary';
      openBtn.textContent = 'Open';
      openBtn.addEventListener('click', () => {
        if (partyMode === 'local') openLocalBinderEntry(entry);
        else openServerCharacter(entry.id);
      });
      act.appendChild(openBtn);
    }
    if (partyMode === 'server' && auth?.role === 'dm') {
      const tabBtn = document.createElement('button');
      tabBtn.type = 'button';
      tabBtn.className = 'btn btn-xs';
      tabBtn.textContent = '↗';
      tabBtn.title = 'Open in new tab';
      tabBtn.addEventListener('click', () => {
        const url = buildServerInviteUrl({
          url: auth.serverUrl,
          token: auth.token,
          campaignId: entry.campaignId,
          charId: entry.id
        }, window.location.href);
        window.open(url, '_blank', 'noopener');
      });
      act.appendChild(tabBtn);
    }
    tbody.appendChild(tr);
  });
}

function renderPartyView() {
  const auth = getCampaignAuth();
  const isServer = partyMode === 'server';

  $('btnPartyModeLocal')?.classList.toggle('active', !isServer);
  $('btnPartyModeServer')?.classList.toggle('active', isServer);
  $('localBinderBar')?.classList.toggle('hidden', isServer);
  $('partyServerControls')?.classList.toggle('hidden', !isServer);

  const hasLocalHandles = localBinderEntries.some(e => Boolean(e.handle));
  $('btnRefreshLocalBinder')?.classList.toggle('hidden', !hasLocalHandles);
  $('btnAddCurrentToBinder')?.classList.toggle('hidden', !state.character);
  $('btnClearLocalBinder')?.classList.toggle('hidden', localBinderEntries.length === 0);

  const cmpSel = $('partyCampaignSelect');
  if (cmpSel) {
    cmpSel.innerHTML = '';
    if (campaignsCache.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'No campaigns yet';
      cmpSel.appendChild(opt);
    } else {
      campaignsCache.forEach(cmp => {
        const opt = document.createElement('option');
        opt.value = cmp.id;
        opt.textContent = cmp.name;
        if (cmp.id === selectedCampaignId) opt.selected = true;
        cmpSel.appendChild(opt);
      });
    }
    cmpSel.disabled = !auth || campaignsCache.length === 0;
  }

  $('btnManageCampaign')?.classList.toggle('hidden', !auth || auth.role !== 'dm');
  $('btnUploadCurrentToServer')?.classList.toggle('hidden', !isServer || !auth || auth.role !== 'dm' || !state.character || !selectedCampaignId);

  const joinBanner = $('campaignJoinBanner');
  if (joinBanner) {
    const showJoin = Boolean(isServer && auth && auth.role === 'join' && selectedCampaignId);
    joinBanner.classList.toggle('hidden', !showJoin);
    if (showJoin) {
      const cmp = campaignsCache.find(c => c.id === selectedCampaignId);
      const info = $('campaignJoinInfo');
      if (info) info.textContent = `Invited to join "${cmp?.name || 'campaign'}". Upload your existing .5echar file or join with the open sheet.`;
      $('btnJoinWithCurrent')?.classList.toggle('hidden', !state.character);
    }
  }

  const rawList = isServer ? serverPartyList : localBinderEntries;
  const sorted = sortPartySummaries(rawList, partySortKey, partySortDir);

  $('btnPartyViewCards')?.classList.toggle('active', partyDisplay === 'cards');
  $('btnPartyViewTable')?.classList.toggle('active', partyDisplay === 'table');

  const emptyEl = $('partyEmptyState');
  const grid = $('partyCardsGrid');
  const tbl = $('partyTableWrap');

  if (isServer && !auth) {
    emptyEl.classList.remove('hidden');
    emptyEl.innerHTML = 'Not connected to a Campaign Server yet. Click <strong>Campaign Server…</strong> to connect or set up your own free Cloudflare Worker.';
    grid.classList.add('hidden');
    tbl.classList.add('hidden');
    return;
  }

  if (sorted.length === 0) {
    emptyEl.classList.remove('hidden');
    emptyEl.innerHTML = isServer
      ? 'No characters in this campaign yet. Share a <strong>Campaign Join Link</strong> from <strong>Campaign &amp; Invites</strong> or upload a character above.'
      : 'No local characters loaded yet. Drop one or more <code>.5echar</code> files above or click <strong>+ Add Character Files…</strong>.';
    grid.classList.add('hidden');
    tbl.classList.add('hidden');
    return;
  }

  emptyEl.classList.add('hidden');
  grid.classList.toggle('hidden', partyDisplay !== 'cards');
  tbl.classList.toggle('hidden', partyDisplay !== 'table');
  if (partyDisplay === 'cards') renderPartyCards(sorted, auth);
  else renderPartyTable(sorted, auth);
}

// --- DM Campaign & Invite Manager Modal ---
async function copyText(text, successMsg) {
  try {
    await navigator.clipboard.writeText(text);
    setCampaignModalStatus(successMsg, 'info');
    if (partyViewOpen) setPartyStatus(successMsg, 'info');
  } catch {
    prompt('Copy this invite link:', text);
  }
}

async function createAndCopyInvite(role, characterId = '', label = '') {
  const auth = getCampaignAuth();
  if (!auth || auth.role !== 'dm' || !selectedCampaignId) return;
  try {
    const res = await campaignFetch(auth.serverUrl, `/api/campaigns/${encodeURIComponent(selectedCampaignId)}/invites`, {
      method: 'POST',
      token: auth.token,
      body: { role, characterId, label }
    });
    const url = buildServerInviteUrl({
      url: auth.serverUrl,
      token: res.invite.token,
      campaignId: selectedCampaignId,
      charId: characterId
    }, window.location.href);
    await copyText(url, `Copied ${role === 'join' ? 'Campaign Join Link' : role === 'viewer' ? 'Read-Only Party Link' : 'Player Edit Link'}.`);
    await refreshInvitesList();
  } catch (err) {
    setCampaignModalStatus(`Could not create invite: ${err.message}`, 'error');
  }
}

async function refreshInvitesList() {
  const auth = getCampaignAuth();
  if (!auth || auth.role !== 'dm' || !selectedCampaignId) {
    invitesCache = [];
    renderInvitesList();
    return;
  }
  try {
    const res = await campaignFetch(auth.serverUrl, `/api/campaigns/${encodeURIComponent(selectedCampaignId)}/invites`, {
      token: auth.token
    });
    invitesCache = Array.isArray(res?.invites) ? res.invites : [];
    renderInvitesList();
  } catch {
    invitesCache = [];
    renderInvitesList();
  }
}

function renderInvitesList() {
  const container = $('campaignInviteList');
  if (!container) return;
  container.innerHTML = '';
  if (invitesCache.length === 0) {
    container.innerHTML = '<div style="font-size:11.5px;color:var(--text-muted);font-style:italic;">No invite links created yet.</div>';
    return;
  }
  invitesCache.forEach(inv => {
    const row = document.createElement('div');
    row.className = `campaign-invite-row${inv.revokedAt ? ' is-revoked' : ''}`;
    const info = document.createElement('span');
    info.textContent = `${inv.label || inv.role} · ${inv.role.toUpperCase()}${inv.revokedAt ? ' (revoked)' : ''}`;
    row.appendChild(info);
    if (!inv.revokedAt) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-xs btn-ghost';
      btn.style.color = 'var(--accent)';
      btn.textContent = 'Revoke';
      btn.addEventListener('click', async () => {
        const auth = getCampaignAuth();
        if (!auth) return;
        try {
          await campaignFetch(auth.serverUrl, `/api/invites/${encodeURIComponent(inv.id)}`, {
            method: 'DELETE',
            token: auth.token
          });
          await refreshInvitesList();
        } catch (err) {
          setCampaignModalStatus(`Could not revoke invite: ${err.message}`, 'error');
        }
      });
      row.appendChild(btn);
    }
    container.appendChild(row);
  });
}

async function deleteServerCharacter(entry) {
  const auth = getCampaignAuth();
  if (!auth || auth.role !== 'dm' || !entry?.id) return;
  if (!confirm(`Delete "${entry.name}" from this campaign? This cannot be undone.`)) return;
  try {
    await campaignFetch(auth.serverUrl, `/api/characters/${encodeURIComponent(entry.id)}`, {
      method: 'DELETE',
      token: auth.token
    });
    if (state.currentCampaignCharId === entry.id) clearCampaignCharLink();
    await refreshServerParty({ quiet: true });
    setPartyStatus(`Removed "${entry.name}".`, 'info');
  } catch (err) {
    setPartyStatus(`Could not delete character: ${err.message}`, 'error');
  }
}

function renderCampaignModal() {
  const auth = getCampaignAuth();
  $('campaignConnectPane')?.classList.toggle('hidden', Boolean(auth));
  $('campaignManagePane')?.classList.toggle('hidden', !auth);

  if (!auth) {
    $('campaignSetupBox')?.classList.toggle('hidden', !lastServerHealth || lastServerHealth.initialized !== false);
    $('campaignLoginBox')?.classList.toggle('hidden', !lastServerHealth || lastServerHealth.initialized !== true);
    $('campaignInvitePasteBox')?.classList.toggle('hidden', !inviteInputExpanded);
    return;
  }

  $('campaignConnectedMeta').textContent = `${auth.serverUrl} · ${auth.role.toUpperCase()}`;
  const isDm = auth.role === 'dm';
  $('campaignDmControls')?.classList.toggle('hidden', !isDm);
  if (!isDm) return;

  const sel = $('campaignModalSelect');
  if (sel) {
    sel.innerHTML = '';
    campaignsCache.forEach(c => {
      const opt = document.createElement('option');
      opt.value = c.id;
      opt.textContent = `${c.name} (${c.characterCount ?? 0})`;
      if (c.id === selectedCampaignId) opt.selected = true;
      sel.appendChild(opt);
    });
  }
  const activeCmp = campaignsCache.find(c => c.id === selectedCampaignId);
  $('campaignActiveSettings')?.classList.toggle('hidden', !activeCmp);
  if (activeCmp) {
    $('campaignVisibilitySelect').value = activeCmp.partyVisibility || 'full';
    $('campaignAllowJoinToggle').checked = Boolean(activeCmp.allowPlayerCreate);
  }
}

async function openCampaignModal({ statusMessage = '', statusType = 'info' } = {}) {
  const backdrop = $('campaignModalBackdrop');
  if (!backdrop) return;
  backdrop.classList.remove('hidden');
  setCampaignModalStatus(statusMessage, statusType);
  renderCampaignModal();
  rememberAndFocusModal(backdrop, $('btnCloseCampaignModal'));
  if (!campaignAuthHydrated) {
    await hydrateCampaignSession();
    renderCampaignModal();
  }
  if (getCampaignAuth()?.role === 'dm') {
    await refreshCampaignsAndParty({ quiet: true });
    await refreshInvitesList();
  }
}

function closeCampaignModal() {
  restoreModalFocus($('campaignModalBackdrop'));
}

// --- Wiring ---
function initCampaignUI() {
  if (!$('campaignModalBackdrop')) return;

  $('btnPartyView')?.addEventListener('click', () => {
    if (partyViewOpen) closePartyView();
    else openPartyView();
  });
  $('btnOpenPartyMenu')?.addEventListener('click', () => {
    $('fileMenu')?.classList.add('hidden');
    $('btnFileMenu')?.setAttribute('aria-expanded', 'false');
    openPartyView();
  });
  $('btnStartParty')?.addEventListener('click', () => openPartyView('local'));
  $('btnStartCampaign')?.addEventListener('click', () => openCampaignModal());
  $('btnOpenCampaign')?.addEventListener('click', () => {
    $('fileMenu')?.classList.add('hidden');
    $('btnFileMenu')?.setAttribute('aria-expanded', 'false');
    openCampaignModal();
  });
  $('btnCloseCampaignModal')?.addEventListener('click', closeCampaignModal);
  $('campaignModalBackdrop')?.addEventListener('click', e => {
    if (e.target === $('campaignModalBackdrop')) closeCampaignModal();
  });
  $('btnClosePartyView')?.addEventListener('click', closePartyView);

  $('btnPartyModeLocal')?.addEventListener('click', () => {
    partyMode = 'local';
    setPartyStatus('', 'info');
    stopAutoRefresh();
    renderPartyView();
  });
  $('btnPartyModeServer')?.addEventListener('click', () => {
    partyMode = 'server';
    setPartyStatus('', 'info');
    renderPartyView();
    if (getCampaignAuth()) refreshCampaignsAndParty({ quiet: true });
    syncAutoRefreshTimer();
  });
  $('btnPartyViewCards')?.addEventListener('click', () => {
    partyDisplay = 'cards';
    renderPartyView();
  });
  $('btnPartyViewTable')?.addEventListener('click', () => {
    partyDisplay = 'table';
    renderPartyView();
  });
  $('togglePartyAutoRefresh')?.addEventListener('change', syncAutoRefreshTimer);
  $('btnRefreshParty')?.addEventListener('click', () => {
    if (partyMode === 'server') refreshServerParty({ quiet: false });
    else refreshLocalBinderFromDisk();
  });
  $('btnManageCampaign')?.addEventListener('click', () => openCampaignModal());
  $('partyCampaignSelect')?.addEventListener('change', e => {
    selectedCampaignId = e.target.value;
    refreshServerParty({ quiet: true });
    refreshInvitesList();
  });

  // Sortable table headers
  document.querySelectorAll('.party-sort-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.sortKey || 'name';
      if (partySortKey === key) partySortDir = partySortDir === 'asc' ? 'desc' : 'asc';
      else { partySortKey = key; partySortDir = 'asc'; }
      renderPartyView();
    });
  });

  // Local Party Binder dropzone & controls
  $('btnAddLocalPartyFiles')?.addEventListener('click', pickLocalPartyFiles);
  $('localBinderFileInput')?.addEventListener('change', async e => {
    await addLocalFilesToBinder(e.target.files);
  });
  $('btnAddCurrentToBinder')?.addEventListener('click', addCurrentCharacterToLocalBinder);
  $('btnRefreshLocalBinder')?.addEventListener('click', refreshLocalBinderFromDisk);
  $('btnClearLocalBinder')?.addEventListener('click', () => {
    localBinderEntries = [];
    state.currentLocalBinderId = '';
    setPartyStatus('', 'info');
    renderPartyView();
    renderPartySwitcherBar();
  });
  const dropzone = $('localBinderDropzone');
  if (dropzone) {
    ['dragenter', 'dragover'].forEach(ev => {
      dropzone.addEventListener(ev, e => {
        e.preventDefault();
        dropzone.classList.add('is-dragover');
      });
    });
    ['dragleave', 'drop'].forEach(ev => {
      dropzone.addEventListener(ev, e => {
        e.preventDefault();
        dropzone.classList.remove('is-dragover');
      });
    });
    dropzone.addEventListener('drop', async e => {
      const files = e.dataTransfer?.files;
      if (files && files.length > 0) await addLocalFilesToBinder(files);
    });
  }

  // Read-only download copy button
  $('btnReadOnlyDownload')?.addEventListener('click', () => {
    downloadJsonCopy();
    showNotice('Downloaded a local copy of this character.', 'info');
  });

  // Upload current character / Join campaign
  $('btnUploadCurrentToServer')?.addEventListener('click', async () => {
    if (!state.character) return;
    const { envelope } = buildSerializedJson();
    await uploadCharacterToCampaign(envelope, computeDerived(state.character), { openAfter: false });
  });
  $('btnJoinWithCurrent')?.addEventListener('click', async () => {
    if (!state.character) return;
    const { envelope } = buildSerializedJson();
    await uploadCharacterToCampaign(envelope, computeDerived(state.character), { openAfter: true });
  });
  $('btnJoinWithFile')?.addEventListener('click', () => {
    const inp = $('joinUploadFileInput');
    if (inp) { inp.value = ''; inp.click(); }
  });
  $('joinUploadFileInput')?.addEventListener('change', async e => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const loaded = parseAndLoadJsonText(text);
      const env = serializeEnvelope(loaded.character, loaded.preservedEnvelope);
      await uploadCharacterToCampaign(env, computeDerived(loaded.character), { openAfter: true });
    } catch (err) {
      setPartyStatus(`Could not load that file: ${err.message}`, 'error');
    }
  });

  // Connect modal actions
  $('btnCampaignCheckServer')?.addEventListener('click', async () => {
    const url = normalizeServerUrl($('campaignServerUrlInput').value);
    if (!url) {
      setCampaignModalStatus('Enter a valid HTTPS URL (or http://localhost).', 'error');
      return;
    }
    try {
      setCampaignModalStatus('Checking server…', 'info');
      lastServerHealth = await campaignFetch(url, '/api/health');
      $('campaignServerUrlInput').value = url;
      setCampaignModalStatus(
        lastServerHealth.initialized
          ? 'Server found. Enter your DM passphrase to sign in.'
          : 'Fresh server detected! Choose a DM passphrase (8+ characters) to claim it.',
        'info'
      );
      renderCampaignModal();
    } catch (err) {
      lastServerHealth = null;
      setCampaignModalStatus(`Could not reach server: ${err.message}`, 'error');
      renderCampaignModal();
    }
  });
  $('btnToggleInvitePaste')?.addEventListener('click', () => {
    inviteInputExpanded = !inviteInputExpanded;
    renderCampaignModal();
  });
  $('btnConnectInviteLink')?.addEventListener('click', async () => {
    const raw = $('campaignInviteLinkInput').value.trim();
    const hashPart = raw.includes('#server=') ? raw.slice(raw.indexOf('#server=')) : raw;
    const inv = decodeServerInviteFragment(hashPart);
    if (!inv) {
      setCampaignModalStatus('That does not look like a valid invite link.', 'error');
      return;
    }
    await connectWithToken(inv.url, inv.token, { preferredCampaignId: inv.campaignId, openCharId: inv.charId });
  });
  $('btnCampaignSetupSubmit')?.addEventListener('click', async () => {
    const url = normalizeServerUrl($('campaignServerUrlInput').value);
    const pass = $('campaignSetupPassInput').value;
    if (!url || pass.length < 8) {
      setCampaignModalStatus('Enter a valid server URL and a passphrase of at least 8 characters.', 'error');
      return;
    }
    try {
      const res = await campaignFetch(url, '/api/setup', { method: 'POST', body: { passphrase: pass } });
      $('campaignSetupPassInput').value = '';
      await connectWithToken(url, res.token);
    } catch (err) {
      setCampaignModalStatus(`Setup failed: ${err.message}`, 'error');
    }
  });
  $('btnCampaignLoginSubmit')?.addEventListener('click', async () => {
    const url = normalizeServerUrl($('campaignServerUrlInput').value);
    const pass = $('campaignLoginPassInput').value;
    if (!url || !pass) {
      setCampaignModalStatus('Enter your server URL and DM passphrase.', 'error');
      return;
    }
    try {
      const res = await campaignFetch(url, '/api/auth/dm', { method: 'POST', body: { passphrase: pass } });
      $('campaignLoginPassInput').value = '';
      await connectWithToken(url, res.token);
    } catch (err) {
      setCampaignModalStatus(`Sign-in failed: ${err.message}`, 'error');
    }
  });
  $('btnCampaignDisconnect')?.addEventListener('click', async () => {
    await setCampaignAuth(null);
    clearCampaignCharLink();
    serverPartyList = [];
    campaignsCache = [];
    selectedCampaignId = '';
    lastServerHealth = null;
    stopAutoRefresh();
    updateFileBadge();
    renderCampaignModal();
    renderPartyView();
    setCampaignModalStatus('Disconnected from campaign server.', 'info');
  });
  $('btnCampaignOpenPartyFromModal')?.addEventListener('click', () => {
    closeCampaignModal();
    openPartyView('server');
  });
  $('btnCreateCampaign')?.addEventListener('click', async () => {
    const auth = getCampaignAuth();
    const name = $('campaignNewNameInput').value.trim();
    if (!auth || !name) return;
    try {
      const res = await campaignFetch(auth.serverUrl, '/api/campaigns', {
        method: 'POST',
        token: auth.token,
        body: { name, partyVisibility: 'full', allowPlayerCreate: true }
      });
      $('campaignNewNameInput').value = '';
      selectedCampaignId = res.campaign.id;
      await refreshCampaignsAndParty({ quiet: true });
      await refreshInvitesList();
      setCampaignModalStatus(`Created campaign "${res.campaign.name}".`, 'info');
    } catch (err) {
      setCampaignModalStatus(`Could not create campaign: ${err.message}`, 'error');
    }
  });
  $('campaignModalSelect')?.addEventListener('change', async e => {
    selectedCampaignId = e.target.value;
    renderCampaignModal();
    await refreshServerParty({ quiet: true });
    await refreshInvitesList();
  });
  $('campaignVisibilitySelect')?.addEventListener('change', async e => {
    const auth = getCampaignAuth();
    if (!auth || !selectedCampaignId) return;
    try {
      await campaignFetch(auth.serverUrl, `/api/campaigns/${encodeURIComponent(selectedCampaignId)}`, {
        method: 'PATCH',
        token: auth.token,
        body: { partyVisibility: e.target.value }
      });
      await refreshCampaignsAndParty({ quiet: true });
      setCampaignModalStatus('Updated teammate visibility.', 'info');
    } catch (err) {
      setCampaignModalStatus(`Update failed: ${err.message}`, 'error');
    }
  });
  $('campaignAllowJoinToggle')?.addEventListener('change', async e => {
    const auth = getCampaignAuth();
    if (!auth || !selectedCampaignId) return;
    try {
      await campaignFetch(auth.serverUrl, `/api/campaigns/${encodeURIComponent(selectedCampaignId)}`, {
        method: 'PATCH',
        token: auth.token,
        body: { allowPlayerCreate: Boolean(e.target.checked) }
      });
      await refreshCampaignsAndParty({ quiet: true });
    } catch (err) {
      setCampaignModalStatus(`Update failed: ${err.message}`, 'error');
    }
  });
  $('btnCopyJoinInvite')?.addEventListener('click', () => createAndCopyInvite('join', '', 'Campaign Join Link'));
  $('btnCopyViewerInvite')?.addEventListener('click', () => createAndCopyInvite('viewer', '', 'Read-Only Party Link'));
  $('btnDeleteCampaign')?.addEventListener('click', async () => {
    const auth = getCampaignAuth();
    const cmp = campaignsCache.find(c => c.id === selectedCampaignId);
    if (!auth || !cmp) return;
    if (!confirm(`Delete campaign "${cmp.name}" and all characters inside it?`)) return;
    try {
      await campaignFetch(auth.serverUrl, `/api/campaigns/${encodeURIComponent(cmp.id)}`, {
        method: 'DELETE',
        token: auth.token
      });
      selectedCampaignId = '';
      await refreshCampaignsAndParty({ quiet: true });
      await refreshInvitesList();
      setCampaignModalStatus(`Deleted campaign "${cmp.name}".`, 'info');
    } catch (err) {
      setCampaignModalStatus(`Delete failed: ${err.message}`, 'error');
    }
  });

  // Conflict modal
  $('btnCloseConflictModal')?.addEventListener('click', closeConflictModal);
  $('btnConflictReload')?.addEventListener('click', async () => {
    const cid = pendingConflict?.charId || state.currentCampaignCharId;
    closeConflictModal();
    if (cid) await openServerCharacter(cid);
  });
  $('btnConflictOverwrite')?.addEventListener('click', async () => {
    const ver = pendingConflict?.currentVersion;
    closeConflictModal();
    if (ver) await saveCurrentCharacterToCampaign({ forceVersion: ver });
  });
  $('btnConflictDownload')?.addEventListener('click', () => {
    downloadJsonCopy();
    closeConflictModal();
    showNotice('Downloaded a local backup copy of your current edits.', 'info');
  });
}

export {
  initCampaignUI, hydrateCampaignSession, maybeHandleServerInviteHash,
  openCampaignModal, closeCampaignModal, openPartyView, closePartyView,
  saveCurrentCharacterToCampaign, notifyLocalBinderCharacterUpdated,
  renderPartySwitcherBar, renderReadOnlyBanner, closeConflictModal
};
