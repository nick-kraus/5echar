import {
  DROPBOX_APP_KEY, DROPBOX_TOKEN_KEY, DROPBOX_OAUTH_KEY,
  DROPBOX_AUTH_DB_NAME, DROPBOX_AUTH_STORE, DROPBOX_AUTH_RECORD_KEY,
  GDRIVE_CLIENT_ID, GDRIVE_SCOPE, GDRIVE_FOLDER_NAME, GDRIVE_TOKEN_KEY,
  GDRIVE_AUTH_DB_NAME, GDRIVE_AUTH_STORE, GDRIVE_AUTH_RECORD_KEY
} from '../constants.js';
import { $, escHtml, slugify } from '../utils.js';
import {
  encodeDropboxApiArg, normalizeDropboxPath, isDropboxSupportedOrigin,
  getDropboxRedirectUri, buildDropboxAuthorizeUrl, parseDropboxAuthStorage,
  generatePkceVerifier, computePkceChallenge,
  normalizeGDriveFileName, buildGDriveMultipartBody, parseGDriveAuthStorage, isGDriveTokenValid
} from '../cloud-helpers.js';
import { idbDeleteHandle } from '../storage.js';
import { state, history } from '../state.js';
import {
  setDirty, showNotice, hideNotice, updateFileBadge, persistSessionNow, flushHistoryCommit,
  rememberAndFocusModal, restoreModalFocus, ensureSessionTabId
} from './core.js';
import { buildSerializedJson, applyLoadedJson, maybeRestoreSession } from './file-io.js';

function getDropboxAuth() {
  if (state.dropboxAuthCache) return state.dropboxAuthCache;
  try {
    if (typeof sessionStorage !== 'undefined') {
      state.dropboxAuthCache = parseDropboxAuthStorage(sessionStorage.getItem(DROPBOX_TOKEN_KEY));
    }
  } catch { /* ignore */ }
  return state.dropboxAuthCache;
}

function idbOpenDropboxAuthDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DROPBOX_AUTH_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(DROPBOX_AUTH_STORE)) {
        db.createObjectStore(DROPBOX_AUTH_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

async function idbPutDropboxAuth(auth) {
  if (!auth) return;
  try {
    const db = await idbOpenDropboxAuthDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(DROPBOX_AUTH_STORE, 'readwrite');
      tx.objectStore(DROPBOX_AUTH_STORE).put(auth, DROPBOX_AUTH_RECORD_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Restricted/private mode fallback: sessionStorage/memory only
  }
}

async function idbGetDropboxAuth() {
  try {
    const db = await idbOpenDropboxAuthDb();
    const val = await new Promise((resolve, reject) => {
      const tx = db.transaction(DROPBOX_AUTH_STORE, 'readonly');
      const req = tx.objectStore(DROPBOX_AUTH_STORE).get(DROPBOX_AUTH_RECORD_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return val;
  } catch {
    return null;
  }
}

async function idbDeleteDropboxAuth() {
  try {
    const db = await idbOpenDropboxAuthDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(DROPBOX_AUTH_STORE, 'readwrite');
      tx.objectStore(DROPBOX_AUTH_STORE).delete(DROPBOX_AUTH_RECORD_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch { /* ignore */ }
}

async function hydrateDropboxAuth() {
  if (!isDropboxSupportedOrigin()) {
    state.dropboxAuthHydrated = true;
    return null;
  }
  const existing = getDropboxAuth();
  if (existing) {
    state.dropboxAuthHydrated = true;
    idbPutDropboxAuth(existing);
    return existing;
  }
  const fromDb = await idbGetDropboxAuth();
  const parsed = fromDb ? parseDropboxAuthStorage(JSON.stringify(fromDb)) : null;
  state.dropboxAuthHydrated = true;
  if (parsed) {
    state.dropboxAuthCache = parsed;
    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem(DROPBOX_TOKEN_KEY, JSON.stringify(parsed));
      }
    } catch { /* ignore */ }
  }
  return parsed;
}

function saveDropboxAuth(auth) {
  state.dropboxAuthHydrated = true;
  state.dropboxAuthCache = auth ? { ...auth } : null;
  try {
    if (typeof sessionStorage !== 'undefined') {
      if (state.dropboxAuthCache) sessionStorage.setItem(DROPBOX_TOKEN_KEY, JSON.stringify(state.dropboxAuthCache));
      else sessionStorage.removeItem(DROPBOX_TOKEN_KEY);
    }
  } catch { /* ignore */ }
  if (state.dropboxAuthCache) idbPutDropboxAuth(state.dropboxAuthCache);
  else idbDeleteDropboxAuth();
}

function clearDropboxAuth() {
  saveDropboxAuth(null);
  state.dropboxFilesCache = [];
}

async function exchangeDropboxCode({ code, codeVerifier, redirectUri }) {
  const body = new URLSearchParams({
    code,
    grant_type: 'authorization_code',
    client_id: DROPBOX_APP_KEY,
    redirect_uri: redirectUri,
    code_verifier: codeVerifier
  });
  const res = await fetch('https://api.dropboxapi.com/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Dropbox sign-in failed (${res.status}): ${text}`);
  }
  const data = await res.json();
  return {
    accessToken: String(data.access_token || ''),
    refreshToken: String(data.refresh_token || ''),
    expiresAt: Date.now() + Math.max(0, Number(data.expires_in) || 14400) * 1000,
    accountName: '',
    accountEmail: ''
  };
}

async function refreshDropboxToken(refreshToken) {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: DROPBOX_APP_KEY
  });
  const res = await fetch('https://api.dropboxapi.com/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });
  if (!res.ok) {
    throw new Error('Dropbox session expired. Please connect again.');
  }
  const data = await res.json();
  const prev = getDropboxAuth() || {};
  const next = {
    accessToken: String(data.access_token || ''),
    refreshToken: String(data.refresh_token || refreshToken),
    expiresAt: Date.now() + Math.max(0, Number(data.expires_in) || 14400) * 1000,
    accountName: prev.accountName || '',
    accountEmail: prev.accountEmail || ''
  };
  saveDropboxAuth(next);
  return next.accessToken;
}

async function ensureDropboxAccessToken() {
  if (!state.dropboxAuthHydrated) await hydrateDropboxAuth();
  const auth = getDropboxAuth();
  if (!auth) throw new Error('Not connected to Dropbox.');
  if (auth.accessToken && (!auth.expiresAt || Date.now() < auth.expiresAt - 60000)) {
    return auth.accessToken;
  }
  if (auth.refreshToken) {
    return refreshDropboxToken(auth.refreshToken);
  }
  clearDropboxAuth();
  throw new Error('Dropbox session expired. Please connect again.');
}

async function dropboxFetchAccount(token) {
  const res = await fetch('https://api.dropboxapi.com/2/users/get_current_account', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!res.ok) return null;
  const data = await res.json();
  return {
    accountName: String(data?.name?.display_name || ''),
    accountEmail: String(data?.email || '')
  };
}

async function runDropboxWithRetry(fn) {
  const token = await ensureDropboxAccessToken();
  try {
    return await fn(token);
  } catch (err) {
    const auth = getDropboxAuth();
    if (err && err.status === 401 && auth && auth.refreshToken) {
      const newToken = await refreshDropboxToken(auth.refreshToken);
      return await fn(newToken);
    }
    throw err;
  }
}

async function dropboxListCharacters(token) {
  const entries = [];
  let res = await fetch('https://api.dropboxapi.com/2/files/list_folder', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ path: '' })
  });
  if (!res.ok) {
    const text = await res.text();
    const err = new Error(`Could not list Dropbox files (${res.status}): ${text}`);
    err.status = res.status;
    throw err;
  }
  let data = await res.json();
  if (Array.isArray(data.entries)) entries.push(...data.entries);
  while (data.has_more && data.cursor) {
    res = await fetch('https://api.dropboxapi.com/2/files/list_folder/continue', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ cursor: data.cursor })
    });
    if (!res.ok) break;
    data = await res.json();
    if (Array.isArray(data.entries)) entries.push(...data.entries);
  }
  return entries
    .filter(e => e && e['.tag'] === 'file' && /\.(?:5echar|json)$/i.test(String(e.name || '')))
    .sort((a, b) => String(b.server_modified || '').localeCompare(String(a.server_modified || '')));
}

async function dropboxDownloadFile(token, pathLowerOrDisplay) {
  const res = await fetch('https://content.dropboxapi.com/2/files/download', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Dropbox-API-Arg': encodeDropboxApiArg({ path: pathLowerOrDisplay })
    }
  });
  if (!res.ok) {
    const text = await res.text();
    const err = new Error(`Dropbox download failed (${res.status}): ${text}`);
    err.status = res.status;
    throw err;
  }
  const metaHeader = res.headers.get('Dropbox-API-Result');
  let metadata = {};
  if (metaHeader) {
    try { metadata = JSON.parse(metaHeader); } catch { /* ignore */ }
  }
  const text = await res.text();
  return { text, metadata };
}

async function dropboxUploadFile(token, dropboxPath, jsonText) {
  const res = await fetch('https://content.dropboxapi.com/2/files/upload', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/octet-stream',
      'Dropbox-API-Arg': encodeDropboxApiArg({
        path: dropboxPath,
        mode: 'overwrite',
        autorename: false,
        mute: true
      })
    },
    body: new Blob([jsonText], { type: 'application/octet-stream' })
  });
  if (!res.ok) {
    const text = await res.text();
    const err = new Error(`Dropbox save failed (${res.status}): ${text}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

function setDropboxModalStatus(message, type = 'info') {
  const el = $('dropboxModalStatus');
  if (!el) return;
  if (!message) {
    el.textContent = '';
    el.className = 'dropbox-status-msg hidden';
    return;
  }
  el.textContent = message;
  el.className = `dropbox-status-msg${type === 'error' ? ' error' : type === 'warning' ? ' warning' : ''}`;
}

function renderDropboxFilesList() {
  const listEl = $('dropboxFilesList');
  if (!listEl) return;
  if (!state.dropboxFilesCache.length) {
    listEl.innerHTML = '<div class="status-effects-empty">No saved character files in <code>/Apps/5echar/</code> yet.</div>';
    return;
  }
  listEl.innerHTML = state.dropboxFilesCache.map((f, idx) => {
    const fPath = String(f.path_display || `/${f.name}`);
    const isActive = Boolean(state.currentDropboxPath && state.currentDropboxPath.toLowerCase() === fPath.toLowerCase());
    const sizeKb = f.size ? `${Math.max(1, Math.round(Number(f.size) / 1024))} KB` : '';
    let dateStr = '';
    if (f.server_modified) {
      const dt = new Date(f.server_modified);
      if (!Number.isNaN(dt.getTime())) {
        dateStr = dt.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      }
    }
    const metaParts = [dateStr, sizeKb].filter(Boolean);
    if (isActive) metaParts.unshift('Currently linked');
    return `
      <div class="dropbox-file-row${isActive ? ' is-active' : ''}">
        <div class="dropbox-file-info">
          <span class="dropbox-file-name">${escHtml(f.name || fPath)}</span>
          <span class="dropbox-file-meta">${escHtml(metaParts.join(' · '))}</span>
        </div>
        <button type="button" class="btn btn-xs btn-primary" data-dropbox-open-idx="${idx}">${isActive ? 'Reload' : 'Open'}</button>
      </div>
    `;
  }).join('');
}

function renderDropboxModal() {
  const supported = isDropboxSupportedOrigin();
  const auth = supported ? getDropboxAuth() : null;
  $('dropboxUnsupportedView').classList.toggle('hidden', supported);
  $('dropboxDisconnectedView').classList.toggle('hidden', !supported || Boolean(auth));
  $('dropboxConnectedView').classList.toggle('hidden', !supported || !auth);
  if (!supported || !auth) return;

  const who = auth.accountName && auth.accountEmail
    ? `${auth.accountName} (${auth.accountEmail})`
    : auth.accountName || auth.accountEmail || 'Connected to Dropbox';
  $('dropboxAccountText').textContent = who;

  const saveSection = $('dropboxSaveSection');
  saveSection.classList.toggle('hidden', !state.character);
  if (state.character) {
    const inp = $('dropboxSaveNameInput');
    if (document.activeElement !== inp) {
      const defaultName = state.currentDropboxPath
        ? state.currentDropboxPath.replace(/^\//, '')
        : (state.currentFileName || `${slugify(state.character.name)}.5echar`);
      inp.value = defaultName;
    }
    $('dropboxLinkedHint').textContent = state.currentDropboxPath
      ? `Linked to "${state.currentDropboxPath}". Save (Ctrl+S) overwrites it directly.`
      : 'Saves a .5echar file into your Dropbox App folder and links it to Ctrl+S.';
  }
  renderDropboxFilesList();
}

async function refreshDropboxFilesList({ quiet = false } = {}) {
  if (state.dropboxBusy) return;
  state.dropboxBusy = true;
  const refreshBtn = $('btnDropboxRefresh');
  if (refreshBtn) refreshBtn.disabled = true;
  if (!quiet) setDropboxModalStatus('Loading files from Dropbox…', 'info');
  try {
    state.dropboxFilesCache = await runDropboxWithRetry(token => dropboxListCharacters(token));
    renderDropboxFilesList();
    if (!quiet) setDropboxModalStatus('', 'info');
  } catch (err) {
    if (err.status === 401 || /expired|not connected|invalid_access_token|401/i.test(err.message || '')) {
      clearDropboxAuth();
      renderDropboxModal();
    }
    setDropboxModalStatus(err.message || 'Could not load Dropbox files.', 'error');
  } finally {
    state.dropboxBusy = false;
    if (refreshBtn) refreshBtn.disabled = false;
  }
}

async function saveCurrentCharacterToDropbox(rawPathOrName, { fromModal = false } = {}) {
  if (!state.character || state.saveInFlight) return false;
  state.saveInFlight = true;
  const saveRev = state.editRevision;
  const targetPath = normalizeDropboxPath(rawPathOrName, state.character.name);
  const { envelope, jsonText } = buildSerializedJson();
  try {
    if (fromModal) setDropboxModalStatus(`Saving "${targetPath.slice(1)}" to Dropbox…`, 'info');
    const meta = await runDropboxWithRetry(token => dropboxUploadFile(token, targetPath, jsonText));
    state.currentFileHandle = null;
    if (state.sessionTabId) idbDeleteHandle(state.sessionTabId);
    state.currentDropboxPath = String(meta.path_display || targetPath);
    state.currentGDriveFileId = '';
    state.currentFileName = String(meta.name || targetPath.slice(1));
    state.currentFileLastModified = meta.server_modified ? Date.parse(meta.server_modified) || Date.now() : Date.now();
    state.preservedEnvelope = envelope;
    updateFileBadge();
    if (state.editRevision === saveRev) {
      flushHistoryCommit();
      history.markSaved(state.character);
      const t = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setDirty(false, `✓ Saved to Dropbox ${t}`);
      hideNotice();
    } else {
      showNotice('Saved earlier version to Dropbox, but newer edits are still unsaved. Save again when ready.', 'warning');
    }
    if (fromModal) {
      setDropboxModalStatus(`Saved "${state.currentFileName}" to your Dropbox App folder.`, 'info');
      await refreshDropboxFilesList({ quiet: true });
      renderDropboxModal();
    }
    return true;
  } catch (err) {
    if (err.status === 401 || /expired|not connected|invalid_access_token|401/i.test(err.message || '')) {
      clearDropboxAuth();
      openDropboxModal({ statusMessage: err.message || 'Dropbox session expired. Reconnect to save.', statusType: 'warning' });
    } else if (fromModal) {
      setDropboxModalStatus(err.message || 'Dropbox save failed.', 'error');
    } else {
      showNotice(`Could not save to Dropbox: ${err.message}`, 'error');
    }
    return false;
  } finally {
    state.saveInFlight = false;
  }
}

async function openDropboxFileByEntry(entry) {
  if (!entry) return;
  if (state.character && state.isDirty && !confirm('You have unsaved changes. Replace the current character with this Dropbox file?')) {
    return;
  }
  const targetPath = String(entry.path_display || `/${entry.name}`);
  try {
    setDropboxModalStatus(`Opening "${entry.name}"…`, 'info');
    const { text, metadata } = await runDropboxWithRetry(token => dropboxDownloadFile(token, targetPath));
    const finalPath = String(metadata.path_display || targetPath);
    const finalName = String(metadata.name || entry.name);
    const modMs = metadata.server_modified ? Date.parse(metadata.server_modified) || 0 : 0;
    closeDropboxModal();
    applyLoadedJson(text, null, finalName, modMs, { dropboxPath: finalPath });
    if (state.character) {
      showNotice(`Opened "${finalName}" from Dropbox. Save (Ctrl+S) updates it directly.`, 'info');
    }
  } catch (err) {
    if (err.status === 401 || /expired|not connected|invalid_access_token|401/i.test(err.message || '')) {
      clearDropboxAuth();
      renderDropboxModal();
    }
    setDropboxModalStatus(err.message || 'Could not open file from Dropbox.', 'error');
  }
}

async function startDropboxOAuth() {
  if (!isDropboxSupportedOrigin()) {
    setDropboxModalStatus('Dropbox sign-in requires HTTPS or http://localhost:8000/.', 'warning');
    return;
  }
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    setDropboxModalStatus('Your browser does not support secure PKCE sign-in.', 'error');
    return;
  }
  try {
    if (state.character) persistSessionNow();
    const codeVerifier = generatePkceVerifier();
    const codeChallenge = await computePkceChallenge(codeVerifier);
    const state = generatePkceVerifier().slice(0, 24);
    const redirectUri = getDropboxRedirectUri();
    sessionStorage.setItem(DROPBOX_OAUTH_KEY, JSON.stringify({ codeVerifier, state, redirectUri }));
    window.location.assign(buildDropboxAuthorizeUrl({ redirectUri, codeChallenge, state }));
  } catch (err) {
    setDropboxModalStatus(`Could not start Dropbox sign-in: ${err.message}`, 'error');
  }
}

async function disconnectDropbox() {
  const auth = getDropboxAuth();
  if (auth && auth.accessToken) {
    try {
      await fetch('https://api.dropboxapi.com/2/auth/token/revoke', {
        method: 'POST',
        headers: { Authorization: `Bearer ${auth.accessToken}` }
      });
    } catch { /* ignore best-effort revoke */ }
  }
  clearDropboxAuth();
  if (state.currentDropboxPath) {
    state.currentDropboxPath = '';
    updateFileBadge();
    if (state.character) persistSessionNow();
  }
  setDropboxModalStatus('Disconnected from Dropbox.', 'info');
  renderDropboxModal();
}

async function openDropboxModal({ statusMessage = '', statusType = 'info' } = {}) {
  const backdrop = $('dropboxModalBackdrop');
  if (!backdrop) return;
  backdrop.classList.remove('hidden');
  setDropboxModalStatus(statusMessage, statusType);
  renderDropboxModal();
  rememberAndFocusModal(backdrop, $('btnCloseDropboxModal'));
  if (isDropboxSupportedOrigin() && !state.dropboxAuthHydrated) {
    await hydrateDropboxAuth();
    if (backdrop.classList.contains('hidden')) return;
    renderDropboxModal();
  }
  if (isDropboxSupportedOrigin() && getDropboxAuth()) {
    refreshDropboxFilesList({ quiet: Boolean(statusMessage) });
  }
}

function closeDropboxModal() {
  restoreModalFocus($('dropboxModalBackdrop'));
}

async function maybeHandleDropboxCallback() {
  if (typeof window === 'undefined' || !window.location || !window.location.search) return false;
  const params = new URLSearchParams(window.location.search);
  const code = params.get('code');
  const oauthErr = params.get('error');
  if (!code && !oauthErr) return false;

  try {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.hash}`);
  } catch { /* ignore */ }

  let stored = null;
  try {
    const raw = sessionStorage.getItem(DROPBOX_OAUTH_KEY);
    sessionStorage.removeItem(DROPBOX_OAUTH_KEY);
    if (raw) stored = JSON.parse(raw);
  } catch { /* ignore */ }

  await maybeRestoreSession();

  if (oauthErr) {
    showNotice('Dropbox sign-in was canceled.', 'info');
    return true;
  }
  const returnedState = params.get('state') || '';
  if (!stored || !stored.codeVerifier || !stored.redirectUri || returnedState !== stored.state) {
    showNotice('Dropbox sign-in could not be verified. Please try connecting again.', 'warning');
    return true;
  }

  try {
    const auth = await exchangeDropboxCode({
      code,
      codeVerifier: stored.codeVerifier,
      redirectUri: stored.redirectUri
    });
    if (auth.accessToken) {
      const acct = await dropboxFetchAccount(auth.accessToken);
      if (acct) {
        auth.accountName = acct.accountName;
        auth.accountEmail = acct.accountEmail;
      }
    }
    saveDropboxAuth(auth);
    openDropboxModal({
      statusMessage: auth.accountName ? `Connected as ${auth.accountName}.` : 'Connected to Dropbox.',
      statusType: 'info'
    });
  } catch (err) {
    openDropboxModal({
      statusMessage: err.message || 'Dropbox sign-in failed.',
      statusType: 'error'
    });
  }
  return true;
}

/* -----------------------------------------------------------------------
   GOOGLE DRIVE SYNC (GIS Token Model + Drive API v3, lazy-loaded)
   ----------------------------------------------------------------------- */

function idbOpenGDriveAuthDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(GDRIVE_AUTH_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(GDRIVE_AUTH_STORE)) {
        db.createObjectStore(GDRIVE_AUTH_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

async function idbPutGDriveAuth(auth) {
  if (!auth) return;
  try {
    const db = await idbOpenGDriveAuthDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(GDRIVE_AUTH_STORE, 'readwrite');
      tx.objectStore(GDRIVE_AUTH_STORE).put(auth, GDRIVE_AUTH_RECORD_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch { /* ignore */ }
}

async function idbGetGDriveAuth() {
  try {
    const db = await idbOpenGDriveAuthDb();
    const val = await new Promise((resolve, reject) => {
      const tx = db.transaction(GDRIVE_AUTH_STORE, 'readonly');
      const req = tx.objectStore(GDRIVE_AUTH_STORE).get(GDRIVE_AUTH_RECORD_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return val;
  } catch {
    return null;
  }
}

async function idbDeleteGDriveAuth() {
  try {
    const db = await idbOpenGDriveAuthDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(GDRIVE_AUTH_STORE, 'readwrite');
      tx.objectStore(GDRIVE_AUTH_STORE).delete(GDRIVE_AUTH_RECORD_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch { /* ignore */ }
}

function getGDriveAuth() {
  if (state.gdriveAuthCache) return state.gdriveAuthCache;
  try {
    if (typeof sessionStorage !== 'undefined') {
      state.gdriveAuthCache = parseGDriveAuthStorage(sessionStorage.getItem(GDRIVE_TOKEN_KEY));
    }
  } catch { /* ignore */ }
  return state.gdriveAuthCache;
}

function saveGDriveAuth(auth) {
  state.gdriveAuthHydrated = true;
  state.gdriveAuthCache = auth ? { ...auth } : null;
  try {
    if (typeof sessionStorage !== 'undefined') {
      if (state.gdriveAuthCache) sessionStorage.setItem(GDRIVE_TOKEN_KEY, JSON.stringify(state.gdriveAuthCache));
      else sessionStorage.removeItem(GDRIVE_TOKEN_KEY);
    }
  } catch { /* ignore */ }
  if (state.gdriveAuthCache) idbPutGDriveAuth(state.gdriveAuthCache);
  else idbDeleteGDriveAuth();
}

function clearGDriveAuth() {
  saveGDriveAuth(null);
  state.gdriveFilesCache = [];
}

async function hydrateGDriveAuth() {
  if (!isDropboxSupportedOrigin()) {
    state.gdriveAuthHydrated = true;
    return null;
  }
  const existing = getGDriveAuth();
  if (existing) {
    state.gdriveAuthHydrated = true;
    idbPutGDriveAuth(existing);
    return existing;
  }
  const fromDb = await idbGetGDriveAuth();
  const parsed = fromDb ? parseGDriveAuthStorage(JSON.stringify(fromDb)) : null;
  state.gdriveAuthHydrated = true;
  if (parsed) {
    state.gdriveAuthCache = parsed;
    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem(GDRIVE_TOKEN_KEY, JSON.stringify(parsed));
      }
    } catch { /* ignore */ }
  }
  return parsed;
}

function loadGoogleIdentityScript() {
  if (typeof window !== 'undefined' && window.google?.accounts?.oauth2?.initTokenClient) {
    return Promise.resolve();
  }
  if (state.gdriveGisLoadPromise) return state.gdriveGisLoadPromise;
  state.gdriveGisLoadPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.defer = true;
    s.onload = () => {
      if (window.google?.accounts?.oauth2?.initTokenClient) resolve();
      else {
        state.gdriveGisLoadPromise = null;
        reject(new Error('Google sign-in library did not initialize properly.'));
      }
    };
    s.onerror = () => {
      state.gdriveGisLoadPromise = null;
      reject(new Error('Could not load Google sign-in. Check your internet connection.'));
    };
    document.head.appendChild(s);
  });
  return state.gdriveGisLoadPromise;
}

async function requestGDriveToken({ prompt = '', hint = '' } = {}) {
  await loadGoogleIdentityScript();
  return new Promise((resolve, reject) => {
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: GDRIVE_CLIENT_ID,
      scope: GDRIVE_SCOPE,
      callback: resp => {
        if (!resp || resp.error) {
          reject(new Error(resp?.error_description || resp?.error || 'Google sign-in was canceled.'));
          return;
        }
        resolve({
          accessToken: String(resp.access_token || ''),
          expiresAt: Date.now() + Math.max(0, Number(resp.expires_in) || 3600) * 1000
        });
      },
      error_callback: err => {
        reject(new Error(err?.message || err?.type || 'Google sign-in popup was closed.'));
      }
    });
    client.requestAccessToken({ prompt, hint });
  });
}

async function ensureGDriveAccessToken() {
  if (!state.gdriveAuthHydrated) await hydrateGDriveAuth();
  const auth = getGDriveAuth();
  if (isGDriveTokenValid(auth)) return auth.accessToken;
  throw new Error('Google Drive session expired. Please reconnect.');
}

async function gdriveFetchAccount(token) {
  const res = await fetch('https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress)', {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!res.ok) return null;
  const data = await res.json();
  return {
    accountName: String(data?.user?.displayName || ''),
    accountEmail: String(data?.user?.emailAddress || '')
  };
}

function expireGDriveTokenOnly() {
  const prev = getGDriveAuth();
  if (prev && (prev.accountName || prev.accountEmail || prev.folderId)) {
    saveGDriveAuth({
      accessToken: '',
      expiresAt: 0,
      accountName: prev.accountName || '',
      accountEmail: prev.accountEmail || '',
      folderId: prev.folderId || ''
    });
  } else {
    clearGDriveAuth();
  }
}

async function gdriveEnsureFolder(token) {
  const auth = getGDriveAuth();
  if (auth && auth.folderId) {
    const chk = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(auth.folderId)}?fields=id,trashed`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (chk.ok) {
      const meta = await chk.json();
      if (meta && meta.id && !meta.trashed) return meta.id;
    } else if (chk.status === 401) {
      const err = new Error('Google Drive session expired. Please reconnect.');
      err.status = 401;
      throw err;
    }
  }
  const safeFolderName = String(GDRIVE_FOLDER_NAME).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const q = encodeURIComponent(`mimeType='application/vnd.google-apps.folder' and name='${safeFolderName}' and trashed=false`);
  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&pageSize=5`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (searchRes.ok) {
    const sData = await searchRes.json();
    if (Array.isArray(sData.files) && sData.files.length > 0) {
      const fid = String(sData.files[0].id);
      if (auth) saveGDriveAuth({ ...auth, folderId: fid });
      return fid;
    }
  } else if (searchRes.status === 401) {
    const err = new Error('Google Drive session expired. Please reconnect.');
    err.status = 401;
    throw err;
  }
  const createRes = await fetch('https://www.googleapis.com/drive/v3/files?fields=id,name', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=UTF-8'
    },
    body: JSON.stringify({
      name: GDRIVE_FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder'
    })
  });
  if (!createRes.ok) {
    const txt = await createRes.text();
    const err = new Error(`Could not create "${GDRIVE_FOLDER_NAME}" folder in Google Drive (${createRes.status}): ${txt}`);
    err.status = createRes.status;
    throw err;
  }
  const created = await createRes.json();
  const folderId = String(created.id || '');
  if (auth && folderId) saveGDriveAuth({ ...auth, folderId });
  return folderId;
}

async function gdriveListCharacters(token) {
  const q = encodeURIComponent(`mimeType!='application/vnd.google-apps.folder' and trashed=false`);
  const allFiles = [];
  let pageToken = '';
  for (let page = 0; page < 10; page++) {
    const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&orderBy=modifiedTime%20desc&fields=nextPageToken,files(id,name,size,modifiedTime)&pageSize=100${tokenParam}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!res.ok) {
      const txt = await res.text();
      const err = new Error(`Could not list Google Drive files (${res.status}): ${txt}`);
      err.status = res.status;
      throw err;
    }
    const data = await res.json();
    if (Array.isArray(data.files)) allFiles.push(...data.files);
    if (!data.nextPageToken) break;
    pageToken = String(data.nextPageToken);
  }
  return allFiles.filter(f => f && /\.(?:5echar|json)$/i.test(String(f.name || '')));
}

async function gdriveDownloadFile(token, fileId) {
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!res.ok) {
    const txt = await res.text();
    const err = new Error(`Google Drive download failed (${res.status}): ${txt}`);
    err.status = res.status;
    throw err;
  }
  return res.text();
}

async function gdriveUploadFile(token, { fileId = '', fileName, folderId = '', jsonText }) {
  if (fileId) {
    const res = await fetch(
      `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=media&fields=id,name,modifiedTime,size`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json; charset=UTF-8'
        },
        body: jsonText
      }
    );
    if (!res.ok) {
      const txt = await res.text();
      const err = new Error(`Google Drive save failed (${res.status}): ${txt}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  }
  const metadata = { name: fileName, mimeType: 'application/json' };
  if (folderId) metadata.parents = [folderId];
  const { contentType, body } = buildGDriveMultipartBody(metadata, jsonText);
  const res = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime,size',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': contentType
      },
      body
    }
  );
  if (!res.ok) {
    const txt = await res.text();
    const err = new Error(`Google Drive save failed (${res.status}): ${txt}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

function setGDriveModalStatus(message, type = 'info') {
  const el = $('gdriveModalStatus');
  if (!el) return;
  if (!message) {
    el.textContent = '';
    el.className = 'dropbox-status-msg hidden';
    return;
  }
  el.textContent = message;
  el.className = `dropbox-status-msg${type === 'error' ? ' error' : type === 'warning' ? ' warning' : ''}`;
}

function renderGDriveFilesList() {
  const listEl = $('gdriveFilesList');
  if (!listEl) return;
  if (!state.gdriveFilesCache.length) {
    listEl.innerHTML = '<div class="status-effects-empty">No saved character files in your Google Drive <code>5echar</code> folder yet.</div>';
    return;
  }
  listEl.innerHTML = state.gdriveFilesCache.map((f, idx) => {
    const isActive = Boolean(state.currentGDriveFileId && state.currentGDriveFileId === f.id);
    const sizeKb = f.size ? `${Math.max(1, Math.round(Number(f.size) / 1024))} KB` : '';
    let dateStr = '';
    if (f.modifiedTime) {
      const dt = new Date(f.modifiedTime);
      if (!Number.isNaN(dt.getTime())) {
        dateStr = dt.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      }
    }
    const metaParts = [dateStr, sizeKb].filter(Boolean);
    if (isActive) metaParts.unshift('Currently linked');
    return `
      <div class="dropbox-file-row${isActive ? ' is-active' : ''}">
        <div class="dropbox-file-info">
          <span class="dropbox-file-name">${escHtml(f.name || f.id)}</span>
          <span class="dropbox-file-meta">${escHtml(metaParts.join(' · '))}</span>
        </div>
        <button type="button" class="btn btn-xs btn-primary" data-gdrive-open-idx="${idx}">${isActive ? 'Reload' : 'Open'}</button>
      </div>
    `;
  }).join('');
}

function renderGDriveModal() {
  const supported = isDropboxSupportedOrigin();
  const auth = supported ? getGDriveAuth() : null;
  const connected = isGDriveTokenValid(auth);
  $('gdriveUnsupportedView').classList.toggle('hidden', supported);
  $('gdriveDisconnectedView').classList.toggle('hidden', !supported || connected);
  $('gdriveConnectedView').classList.toggle('hidden', !supported || !connected);
  if (!supported || !connected) return;

  const who = auth.accountName && auth.accountEmail
    ? `${auth.accountName} (${auth.accountEmail})`
    : auth.accountName || auth.accountEmail || 'Connected to Google Drive';
  $('gdriveAccountText').textContent = who;

  const saveSection = $('gdriveSaveSection');
  saveSection.classList.toggle('hidden', !state.character);
  if (state.character) {
    const inp = $('gdriveSaveNameInput');
    if (document.activeElement !== inp) {
      inp.value = state.currentGDriveFileId && state.currentFileName
        ? state.currentFileName
        : (state.currentFileName || normalizeGDriveFileName('', state.character.name));
    }
    $('gdriveLinkedHint').textContent = state.currentGDriveFileId
      ? `Linked to "${state.currentFileName}" in Google Drive. Save (Ctrl+S) overwrites it directly.`
      : 'Saves a .5echar file into your Google Drive 5echar folder and links it to Ctrl+S.';
  }
  renderGDriveFilesList();
}

async function refreshGDriveFilesList({ quiet = false } = {}) {
  if (state.gdriveBusy) return;
  state.gdriveBusy = true;
  const refreshBtn = $('btnGDriveRefresh');
  if (refreshBtn) refreshBtn.disabled = true;
  if (!quiet) setGDriveModalStatus('Loading files from Google Drive…', 'info');
  try {
    const token = await ensureGDriveAccessToken();
    state.gdriveFilesCache = await gdriveListCharacters(token);
    renderGDriveFilesList();
    if (!quiet) setGDriveModalStatus('', 'info');
  } catch (err) {
    if (err.status === 401 || /expired|not connected|401/i.test(err.message || '')) {
      expireGDriveTokenOnly();
      renderGDriveModal();
    }
    setGDriveModalStatus(err.message || 'Could not load Google Drive files.', 'error');
  } finally {
    state.gdriveBusy = false;
    if (refreshBtn) refreshBtn.disabled = false;
  }
}

async function connectGDrive() {
  if (!isDropboxSupportedOrigin()) {
    setGDriveModalStatus('Google Drive sign-in requires HTTPS or http://localhost:8000/.', 'warning');
    return;
  }
  const prev = getGDriveAuth();
  try {
    setGDriveModalStatus('Opening Google sign-in…', 'info');
    const tok = await requestGDriveToken({ prompt: '', hint: prev?.accountEmail || '' });
    const acct = await gdriveFetchAccount(tok.accessToken);
    saveGDriveAuth({
      accessToken: tok.accessToken,
      expiresAt: tok.expiresAt,
      accountName: acct?.accountName || prev?.accountName || '',
      accountEmail: acct?.accountEmail || prev?.accountEmail || '',
      folderId: prev?.folderId || ''
    });
    setGDriveModalStatus(acct?.accountName ? `Connected as ${acct.accountName}.` : 'Connected to Google Drive.', 'info');
    renderGDriveModal();
    await refreshGDriveFilesList({ quiet: true });
  } catch (err) {
    setGDriveModalStatus(err.message || 'Google Drive sign-in failed.', 'error');
  }
}

async function disconnectGDrive() {
  const auth = getGDriveAuth();
  if (auth && auth.accessToken) {
    try {
      await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(auth.accessToken)}`, {
        method: 'POST'
      });
    } catch { /* ignore best-effort revoke */ }
  }
  clearGDriveAuth();
  if (state.currentGDriveFileId) {
    state.currentGDriveFileId = '';
    updateFileBadge();
    if (state.character) persistSessionNow();
  }
  setGDriveModalStatus('Disconnected from Google Drive.', 'info');
  renderGDriveModal();
}

async function saveCurrentCharacterToGDrive(rawName, { existingFileId = '', fromModal = false } = {}) {
  if (!state.character || state.saveInFlight) return false;
  state.saveInFlight = true;
  const saveRev = state.editRevision;
  const fileName = normalizeGDriveFileName(rawName, state.character.name);
  let targetId = existingFileId || '';
  if (!targetId) {
    const match = state.gdriveFilesCache.find(f => String(f.name || '').toLowerCase() === fileName.toLowerCase());
    if (match && match.id) targetId = String(match.id);
  }
  const { envelope, jsonText } = buildSerializedJson();
  try {
    if (fromModal) setGDriveModalStatus(`Saving "${fileName}" to Google Drive…`, 'info');
    const token = await ensureGDriveAccessToken();
    const folderId = targetId ? '' : await gdriveEnsureFolder(token);
    const meta = await gdriveUploadFile(token, { fileId: targetId, fileName, folderId, jsonText });
    state.currentFileHandle = null;
    state.currentDropboxPath = '';
    if (state.sessionTabId) idbDeleteHandle(state.sessionTabId);
    state.currentGDriveFileId = String(meta.id || targetId);
    state.currentFileName = String(meta.name || fileName);
    state.currentFileLastModified = meta.modifiedTime ? Date.parse(meta.modifiedTime) || Date.now() : Date.now();
    state.preservedEnvelope = envelope;
    updateFileBadge();
    if (state.editRevision === saveRev) {
      flushHistoryCommit();
      history.markSaved(state.character);
      const t = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setDirty(false, `✓ Saved to Google Drive ${t}`);
      hideNotice();
    } else {
      showNotice('Saved earlier version to Google Drive, but newer edits are still unsaved. Save again when ready.', 'warning');
    }
    if (fromModal) {
      setGDriveModalStatus(`Saved "${state.currentFileName}" to your Google Drive.`, 'info');
      await refreshGDriveFilesList({ quiet: true });
      renderGDriveModal();
    }
    return true;
  } catch (err) {
    if (err.status === 401 || /expired|not connected|401/i.test(err.message || '')) {
      expireGDriveTokenOnly();
      openGDriveModal({
        statusMessage: 'Google Drive session expired. Click Connect Google Drive to continue saving.',
        statusType: 'warning'
      });
    } else if (err.status === 404 && targetId) {
      state.currentGDriveFileId = '';
      updateFileBadge();
      persistSessionNow();
      const msg = 'The linked Google Drive file was deleted or moved. Open Menu → Google Drive to save a new copy.';
      if (fromModal) setGDriveModalStatus(msg, 'warning');
      else showNotice(msg, 'warning');
    } else if (fromModal) {
      setGDriveModalStatus(err.message || 'Google Drive save failed.', 'error');
    } else {
      showNotice(`Could not save to Google Drive: ${err.message}`, 'error');
    }
    return false;
  } finally {
    state.saveInFlight = false;
  }
}

async function openGDriveFileByEntry(entry) {
  if (!entry || !entry.id) return;
  if (state.character && state.isDirty && !confirm('You have unsaved changes. Replace the current character with this Google Drive file?')) {
    return;
  }
  try {
    setGDriveModalStatus(`Opening "${entry.name}"…`, 'info');
    const token = await ensureGDriveAccessToken();
    const text = await gdriveDownloadFile(token, entry.id);
    const finalName = String(entry.name || 'character.5echar');
    const modMs = entry.modifiedTime ? Date.parse(entry.modifiedTime) || 0 : 0;
    closeGDriveModal();
    applyLoadedJson(text, null, finalName, modMs, { gdriveFileId: entry.id });
    if (state.character) {
      showNotice(`Opened "${finalName}" from Google Drive. Save (Ctrl+S) updates it directly.`, 'info');
    }
  } catch (err) {
    if (err.status === 401 || /expired|not connected|401/i.test(err.message || '')) {
      expireGDriveTokenOnly();
      renderGDriveModal();
    }
    setGDriveModalStatus(err.message || 'Could not open file from Google Drive.', 'error');
  }
}

async function openGDriveModal({ statusMessage = '', statusType = 'info' } = {}) {
  const backdrop = $('gdriveModalBackdrop');
  if (!backdrop) return;
  backdrop.classList.remove('hidden');
  setGDriveModalStatus(statusMessage, statusType);
  renderGDriveModal();
  rememberAndFocusModal(backdrop, $('btnCloseGDriveModal'));
  if (isDropboxSupportedOrigin() && !state.gdriveAuthHydrated) {
    await hydrateGDriveAuth();
    if (backdrop.classList.contains('hidden')) return;
    renderGDriveModal();
  }
  if (isDropboxSupportedOrigin() && isGDriveTokenValid(getGDriveAuth())) {
    refreshGDriveFilesList({ quiet: Boolean(statusMessage) });
  }
}

function closeGDriveModal() {
  restoreModalFocus($('gdriveModalBackdrop'));
}


export {
  getDropboxAuth, hydrateDropboxAuth, saveDropboxAuth, clearDropboxAuth,
  refreshDropboxFilesList, saveCurrentCharacterToDropbox, openDropboxFileByEntry,
  startDropboxOAuth, disconnectDropbox, openDropboxModal, closeDropboxModal,
  maybeHandleDropboxCallback,
  getGDriveAuth, hydrateGDriveAuth, saveGDriveAuth, clearGDriveAuth,
  refreshGDriveFilesList, connectGDrive, disconnectGDrive,
  saveCurrentCharacterToGDrive, openGDriveFileByEntry, openGDriveModal, closeGDriveModal
};
