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
import { createIdbKvStore } from '../storage.js';
import { state } from '../state.js';
import {
  showNotice, updateFileBadge, persistSessionNow, completeSaveRevision,
  rememberAndFocusModal, restoreModalFocus, setLinkedSource
} from './core.js';
import { buildSerializedJson, applyLoadedJson, maybeRestoreSession } from './file-io.js';
import { renderPartySwitcherBar, renderReadOnlyBanner } from './campaign.js';

const dropboxAuthStore = createIdbKvStore(DROPBOX_AUTH_DB_NAME, DROPBOX_AUTH_STORE);
const gdriveAuthStore = createIdbKvStore(GDRIVE_AUTH_DB_NAME, GDRIVE_AUTH_STORE);

async function cloudFetchOrThrow(url, options, errorPrefix, timeoutMs = 20000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    if (!res.ok) {
      const text = await res.text();
      const err = new Error(`${errorPrefix} (${res.status}): ${text}`);
      err.status = res.status;
      throw err;
    }
    return res;
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error(`${errorPrefix}: request timed out.`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function isAuthExpiredError(err, pattern) {
  return err?.status === 401 || pattern.test(err?.message || '');
}

function createCloudProvider(cfg) {
  const getAuth = () => {
    if (state[cfg.cacheKey]) return state[cfg.cacheKey];
    try {
      if (typeof sessionStorage !== 'undefined') {
        state[cfg.cacheKey] = cfg.parseAuth(sessionStorage.getItem(cfg.tokenKey));
      }
    } catch { /* ignore */ }
    return state[cfg.cacheKey];
  };

  const saveAuth = auth => {
    state[cfg.hydratedKey] = true;
    state[cfg.cacheKey] = auth ? { ...auth } : null;
    try {
      if (typeof sessionStorage !== 'undefined') {
        if (state[cfg.cacheKey]) sessionStorage.setItem(cfg.tokenKey, JSON.stringify(state[cfg.cacheKey]));
        else sessionStorage.removeItem(cfg.tokenKey);
      }
    } catch { /* ignore */ }
    if (state[cfg.cacheKey]) cfg.idbStore.put(cfg.recordKey, state[cfg.cacheKey]);
    else cfg.idbStore.del(cfg.recordKey);
  };

  const clearAuth = () => {
    saveAuth(null);
    state[cfg.filesKey] = [];
  };

  const hydrateAuth = async () => {
    if (!isDropboxSupportedOrigin()) {
      state[cfg.hydratedKey] = true;
      return null;
    }
    const existing = getAuth();
    if (existing) {
      state[cfg.hydratedKey] = true;
      cfg.idbStore.put(cfg.recordKey, existing);
      return existing;
    }
    const fromDb = await cfg.idbStore.get(cfg.recordKey);
    const parsed = fromDb ? cfg.parseAuth(JSON.stringify(fromDb)) : null;
    state[cfg.hydratedKey] = true;
    if (parsed) {
      state[cfg.cacheKey] = parsed;
      try {
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.setItem(cfg.tokenKey, JSON.stringify(parsed));
        }
      } catch { /* ignore */ }
    }
    return parsed;
  };

  const setStatus = (message, type = 'info') => {
    const el = cfg.els().status;
    if (!el) return;
    if (!message) {
      el.textContent = '';
      el.className = 'dropbox-status-msg hidden';
      return;
    }
    el.textContent = message;
    el.className = `dropbox-status-msg${type === 'error' ? ' error' : type === 'warning' ? ' warning' : ''}`;
  };

  const renderFilesList = () => {
    const listEl = cfg.els().filesList;
    if (!listEl) return;
    const files = state[cfg.filesKey];
    if (!files.length) {
      listEl.innerHTML = cfg.emptyHtml;
      return;
    }
    listEl.innerHTML = files.map((f, idx) => {
      const { displayName, isActive, size, modified } = cfg.fileMeta(f);
      const sizeKb = size ? `${Math.max(1, Math.round(Number(size) / 1024))} KB` : '';
      let dateStr = '';
      if (modified) {
        const dt = new Date(modified);
        if (!Number.isNaN(dt.getTime())) {
          dateStr = dt.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
        }
      }
      const metaParts = [dateStr, sizeKb].filter(Boolean);
      if (isActive) metaParts.unshift('Currently linked');
      return `
        <div class="dropbox-file-row${isActive ? ' is-active' : ''}">
          <div class="dropbox-file-info">
            <span class="dropbox-file-name">${escHtml(displayName)}</span>
            <span class="dropbox-file-meta">${escHtml(metaParts.join(' · '))}</span>
          </div>
          <button type="button" class="btn btn-xs btn-primary" data-${cfg.openAttr}="${idx}">${isActive ? 'Reload' : 'Open'}</button>
        </div>
      `;
    }).join('');
  };

  const renderModal = () => {
    const els = cfg.els();
    const supported = isDropboxSupportedOrigin();
    const auth = supported ? getAuth() : null;
    const connected = Boolean(auth) && (!cfg.isConnected || cfg.isConnected(auth));
    els.unsupported.classList.toggle('hidden', supported);
    els.disconnected.classList.toggle('hidden', !supported || connected);
    els.connected.classList.toggle('hidden', !supported || !connected);
    if (!supported || !connected) return;

    els.accountText.textContent = auth.accountName && auth.accountEmail
      ? `${auth.accountName} (${auth.accountEmail})`
      : auth.accountName || auth.accountEmail || `Connected to ${cfg.label}`;
    els.saveSection.classList.toggle('hidden', !state.character);
    if (state.character) {
      if (document.activeElement !== els.saveInput) {
        els.saveInput.value = cfg.defaultSaveName();
      }
      els.linkedHint.textContent = cfg.linkedHint();
    }
    renderFilesList();
  };

  const expireAuth = () => (cfg.onAuthExpired ? cfg.onAuthExpired(getAuth, saveAuth, clearAuth) : clearAuth());

  const refreshFiles = async ({ quiet = false } = {}) => {
    if (state[cfg.busyKey]) return;
    state[cfg.busyKey] = true;
    const refreshBtn = cfg.els().refreshBtn;
    if (refreshBtn) refreshBtn.disabled = true;
    if (!quiet) setStatus(`Loading files from ${cfg.label}…`, 'info');
    try {
      state[cfg.filesKey] = await cfg.listFiles();
      renderFilesList();
      if (!quiet) setStatus('', 'info');
    } catch (err) {
      if (isAuthExpiredError(err, cfg.authErrRe)) {
        expireAuth();
        renderModal();
      }
      setStatus(err.message || `Could not load ${cfg.label} files.`, 'error');
    } finally {
      state[cfg.busyKey] = false;
      if (refreshBtn) refreshBtn.disabled = false;
    }
  };

  const openModal = async ({ statusMessage = '', statusType = 'info' } = {}) => {
    const els = cfg.els();
    if (!els.backdrop) return;
    els.backdrop.classList.remove('hidden');
    setStatus(statusMessage, statusType);
    renderModal();
    rememberAndFocusModal(els.backdrop, els.closeBtn);
    if (isDropboxSupportedOrigin() && !state[cfg.hydratedKey]) {
      await hydrateAuth();
      if (els.backdrop.classList.contains('hidden')) return;
      renderModal();
    }
    const auth = getAuth();
    if (isDropboxSupportedOrigin() && auth && (!cfg.isConnected || cfg.isConnected(auth))) {
      refreshFiles({ quiet: Boolean(statusMessage) });
    }
  };

  const closeModal = () => restoreModalFocus(cfg.els().backdrop);

  const openEntry = async entry => {
    if (!entry || (cfg.canOpen && !cfg.canOpen(entry))) return;
    if (state.character && state.isDirty && !confirm(`You have unsaved changes. Replace the current character with this ${cfg.label} file?`)) {
      return;
    }
    try {
      setStatus(`Opening "${entry.name}"…`, 'info');
      const { text, finalName, modMs, loadOpts } = await cfg.downloadEntry(entry);
      closeModal();
      applyLoadedJson(text, null, finalName, modMs, loadOpts);
      if (state.character) {
        showNotice(`Opened "${finalName}" from ${cfg.label}. Save (Ctrl+S) updates it directly.`, 'info');
      }
    } catch (err) {
      if (isAuthExpiredError(err, cfg.authErrRe)) {
        expireAuth();
        renderModal();
      }
      setStatus(err.message || `Could not open file from ${cfg.label}.`, 'error');
    }
  };

  const saveCurrent = async (rawName, opts = {}) => {
    const { fromModal = false } = opts;
    if (!state.character || state.saveInFlight) return false;
    state.saveInFlight = true;
    const saveRev = state.editRevision;
    const { envelope, jsonText } = buildSerializedJson();
    const ctx = cfg.prepareSave ? cfg.prepareSave(rawName, opts) : { target: rawName };
    try {
      if (fromModal) setStatus(`Saving "${ctx.displayName}" to ${cfg.label}…`, 'info');
      const saved = await cfg.upload(ctx, jsonText);
      setLinkedSource({
        dropboxPath: saved.dropboxPath || '',
        gdriveFileId: saved.gdriveFileId || '',
        fileName: saved.fileName,
        lastModified: saved.modMs
      });
      renderPartySwitcherBar();
      renderReadOnlyBanner();
      state.preservedEnvelope = envelope;
      updateFileBadge();
      completeSaveRevision(
        saveRev,
        t => `✓ Saved to ${cfg.label} ${t}`,
        `Saved earlier version to ${cfg.label}, but newer edits are still unsaved. Save again when ready.`
      );
      if (fromModal) {
        setStatus(cfg.savedMsg(state.currentFileName), 'info');
        await refreshFiles({ quiet: true });
        renderModal();
      }
      return true;
    } catch (err) {
      if (isAuthExpiredError(err, cfg.authErrRe)) {
        expireAuth();
        openModal({ statusMessage: cfg.expiredMsg(err), statusType: 'warning' });
      } else if (cfg.handleSaveError && cfg.handleSaveError(err, ctx, fromModal, setStatus)) {
        return false;
      } else if (fromModal) {
        setStatus(err.message || `${cfg.label} save failed.`, 'error');
      } else {
        showNotice(`Could not save to ${cfg.label}: ${err.message}`, 'error');
      }
      return false;
    } finally {
      state.saveInFlight = false;
    }
  };

  const disconnect = async () => {
    const auth = getAuth();
    if (auth && auth.accessToken) {
      try { await cfg.revokeToken(auth.accessToken); } catch { /* best effort */ }
    }
    clearAuth();
    if (cfg.clearLinked()) {
      updateFileBadge();
      if (state.character) persistSessionNow();
    }
    setStatus(`Disconnected from ${cfg.label}.`, 'info');
    renderModal();
  };

  return { getAuth, saveAuth, clearAuth, hydrateAuth, setStatus, renderModal, refreshFiles, openModal, closeModal, openEntry, saveCurrent, disconnect };
}

/* -----------------------------------------------------------------------
   DROPBOX APP FOLDER SYNC (OAuth 2.0 PKCE, zero external SDK)
   ----------------------------------------------------------------------- */

async function exchangeDropboxCode({ code, codeVerifier, redirectUri }) {
  const res = await cloudFetchOrThrow('https://api.dropboxapi.com/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code, grant_type: 'authorization_code', client_id: DROPBOX_APP_KEY,
      redirect_uri: redirectUri, code_verifier: codeVerifier
    }).toString()
  }, 'Dropbox sign-in failed');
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
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  let res;
  try {
    res = await fetch('https://api.dropboxapi.com/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token', refresh_token: refreshToken, client_id: DROPBOX_APP_KEY
      }).toString(),
      signal: controller.signal
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error('Dropbox token refresh timed out. Please try again.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    if (res.status === 400 || res.status === 401) {
      throw new Error('Dropbox session expired. Please connect again.');
    }
    const err = new Error(`Dropbox temporarily unavailable (HTTP ${res.status}). Please try again.`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  const prev = dropbox.getAuth() || {};
  const next = {
    accessToken: String(data.access_token || ''),
    refreshToken: String(data.refresh_token || refreshToken),
    expiresAt: Date.now() + Math.max(0, Number(data.expires_in) || 14400) * 1000,
    accountName: prev.accountName || '',
    accountEmail: prev.accountEmail || ''
  };
  dropbox.saveAuth(next);
  return next.accessToken;
}

async function ensureDropboxAccessToken() {
  if (!state.dropboxAuthHydrated) await hydrateDropboxAuth();
  const auth = dropbox.getAuth();
  if (!auth) throw new Error('Not connected to Dropbox.');
  if (auth.accessToken && (!auth.expiresAt || Date.now() < auth.expiresAt - 60000)) return auth.accessToken;
  if (auth.refreshToken) return refreshDropboxToken(auth.refreshToken);
  dropbox.clearAuth();
  throw new Error('Dropbox session expired. Please connect again.');
}

async function runDropboxWithRetry(fn) {
  const token = await ensureDropboxAccessToken();
  try {
    return await fn(token);
  } catch (err) {
    const auth = dropbox.getAuth();
    if (err?.status === 401 && auth?.refreshToken) {
      return fn(await refreshDropboxToken(auth.refreshToken));
    }
    throw err;
  }
}

async function dropboxFetchAccount(token) {
  const res = await fetch('https://api.dropboxapi.com/2/users/get_current_account', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!res.ok) return null;
  const data = await res.json();
  return { accountName: String(data?.name?.display_name || ''), accountEmail: String(data?.email || '') };
}

async function dropboxListCharacters(token) {
  const entries = [];
  const res = await cloudFetchOrThrow('https://api.dropboxapi.com/2/files/list_folder', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: '' })
  }, 'Could not list Dropbox files');
  let data = await res.json();
  if (Array.isArray(data.entries)) entries.push(...data.entries);
  while (data.has_more && data.cursor) {
    const nextRes = await fetch('https://api.dropboxapi.com/2/files/list_folder/continue', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ cursor: data.cursor })
    });
    if (!nextRes.ok) break;
    data = await nextRes.json();
    if (Array.isArray(data.entries)) entries.push(...data.entries);
  }
  return entries
    .filter(e => e && e['.tag'] === 'file' && /\.(?:5echar|json)$/i.test(String(e.name || '')))
    .sort((a, b) => String(b.server_modified || '').localeCompare(String(a.server_modified || '')));
}

const dropbox = createCloudProvider({
  label: 'Dropbox',
  cacheKey: 'dropboxAuthCache',
  hydratedKey: 'dropboxAuthHydrated',
  filesKey: 'dropboxFilesCache',
  busyKey: 'dropboxBusy',
  tokenKey: DROPBOX_TOKEN_KEY,
  recordKey: DROPBOX_AUTH_RECORD_KEY,
  idbStore: dropboxAuthStore,
  parseAuth: parseDropboxAuthStorage,
  authErrRe: /expired|not connected|invalid_access_token|401/i,
  openAttr: 'dropbox-open-idx',
  emptyHtml: '<div class="status-effects-empty">No saved character files in <code>/Apps/5echar/</code> yet.</div>',
  els: () => ({
    backdrop: $('dropboxModalBackdrop'),
    closeBtn: $('btnCloseDropboxModal'),
    status: $('dropboxModalStatus'),
    unsupported: $('dropboxUnsupportedView'),
    disconnected: $('dropboxDisconnectedView'),
    connected: $('dropboxConnectedView'),
    accountText: $('dropboxAccountText'),
    saveSection: $('dropboxSaveSection'),
    saveInput: $('dropboxSaveNameInput'),
    linkedHint: $('dropboxLinkedHint'),
    filesList: $('dropboxFilesList'),
    refreshBtn: $('btnDropboxRefresh')
  }),
  fileMeta: f => {
    const fPath = String(f.path_display || `/${f.name}`);
    return {
      displayName: f.name || fPath,
      isActive: Boolean(state.currentDropboxPath && state.currentDropboxPath.toLowerCase() === fPath.toLowerCase()),
      size: f.size,
      modified: f.server_modified
    };
  },
  defaultSaveName: () => (state.currentDropboxPath
    ? state.currentDropboxPath.replace(/^\//, '')
    : (state.currentFileName || `${slugify(state.character.name)}.5echar`)),
  linkedHint: () => (state.currentDropboxPath
    ? `Linked to "${state.currentDropboxPath}". Save (Ctrl+S) overwrites it directly.`
    : 'Saves a .5echar file into your Dropbox App folder and links it to Ctrl+S.'),
  listFiles: () => runDropboxWithRetry(token => dropboxListCharacters(token)),
  downloadEntry: async entry => {
    const targetPath = String(entry.path_display || `/${entry.name}`);
    const { text, metadata } = await runDropboxWithRetry(async token => {
      const res = await cloudFetchOrThrow('https://content.dropboxapi.com/2/files/download', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Dropbox-API-Arg': encodeDropboxApiArg({ path: targetPath }) }
      }, 'Dropbox download failed');
      let metaObj = {};
      const metaHeader = res.headers.get('Dropbox-API-Result');
      if (metaHeader) {
        try { metaObj = JSON.parse(metaHeader); } catch { /* ignore */ }
      }
      return { text: await res.text(), metadata: metaObj };
    });
    return {
      text,
      finalName: String(metadata.name || entry.name),
      modMs: metadata.server_modified ? Date.parse(metadata.server_modified) || 0 : 0,
      loadOpts: { dropboxPath: String(metadata.path_display || targetPath) }
    };
  },
  prepareSave: rawPathOrName => {
    const targetPath = normalizeDropboxPath(rawPathOrName, state.character.name);
    return { targetPath, displayName: targetPath.slice(1) };
  },
  upload: async (ctx, jsonText) => {
    const meta = await runDropboxWithRetry(async token => {
      const res = await cloudFetchOrThrow('https://content.dropboxapi.com/2/files/upload', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/octet-stream',
          'Dropbox-API-Arg': encodeDropboxApiArg({ path: ctx.targetPath, mode: 'overwrite', autorename: false, mute: true })
        },
        body: new Blob([jsonText], { type: 'application/octet-stream' })
      }, 'Dropbox save failed');
      return res.json();
    });
    return {
      dropboxPath: String(meta.path_display || ctx.targetPath),
      fileName: String(meta.name || ctx.displayName),
      modMs: meta.server_modified ? Date.parse(meta.server_modified) || Date.now() : Date.now()
    };
  },
  applySavedLink: saved => {
    state.currentDropboxPath = saved.dropboxPath;
    state.currentGDriveFileId = '';
  },
  savedMsg: name => `Saved "${name}" to your Dropbox App folder.`,
  expiredMsg: err => err.message || 'Dropbox session expired. Reconnect to save.',
  revokeToken: token => fetch('https://api.dropboxapi.com/2/auth/token/revoke', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` }
  }),
  clearLinked: () => {
    if (!state.currentDropboxPath) return false;
    state.currentDropboxPath = '';
    return true;
  }
});

async function hydrateDropboxAuth() {
  return dropbox.hydrateAuth();
}

async function startDropboxOAuth() {
  if (!isDropboxSupportedOrigin()) {
    dropbox.setStatus('Dropbox sign-in requires HTTPS or http://localhost:8000/.', 'warning');
    return;
  }
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    dropbox.setStatus('Your browser does not support secure PKCE sign-in.', 'error');
    return;
  }
  try {
    if (state.character) persistSessionNow();
    const codeVerifier = generatePkceVerifier();
    const codeChallenge = await computePkceChallenge(codeVerifier);
    const oauthState = generatePkceVerifier().slice(0, 24);
    const redirectUri = getDropboxRedirectUri();
    sessionStorage.setItem(DROPBOX_OAUTH_KEY, JSON.stringify({ codeVerifier, state: oauthState, redirectUri }));
    window.location.assign(buildDropboxAuthorizeUrl({ redirectUri, codeChallenge, state: oauthState }));
  } catch (err) {
    dropbox.setStatus(`Could not start Dropbox sign-in: ${err.message}`, 'error');
  }
}

async function maybeHandleDropboxCallback() {
  if (typeof window === 'undefined' || !window.location?.search) return false;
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
  if (!stored?.codeVerifier || !stored.redirectUri || (params.get('state') || '') !== stored.state) {
    showNotice('Dropbox sign-in could not be verified. Please try connecting again.', 'warning');
    return true;
  }
  try {
    const auth = await exchangeDropboxCode({ code, codeVerifier: stored.codeVerifier, redirectUri: stored.redirectUri });
    if (auth.accessToken) {
      const acct = await dropboxFetchAccount(auth.accessToken);
      if (acct) Object.assign(auth, acct);
    }
    dropbox.saveAuth(auth);
    dropbox.openModal({
      statusMessage: auth.accountName ? `Connected as ${auth.accountName}.` : 'Connected to Dropbox.',
      statusType: 'info'
    });
  } catch (err) {
    dropbox.openModal({ statusMessage: err.message || 'Dropbox sign-in failed.', statusType: 'error' });
  }
  return true;
}

/* -----------------------------------------------------------------------
   GOOGLE DRIVE SYNC (GIS Token Model + Drive API v3, lazy-loaded)
   ----------------------------------------------------------------------- */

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
      error_callback: err => reject(new Error(err?.message || err?.type || 'Google sign-in popup was closed.'))
    });
    client.requestAccessToken({ prompt, hint });
  });
}

async function ensureGDriveAccessToken() {
  if (!state.gdriveAuthHydrated) await hydrateGDriveAuth();
  const auth = gdrive.getAuth();
  if (isGDriveTokenValid(auth)) return auth.accessToken;
  const fromDb = await gdriveAuthStore.get(GDRIVE_AUTH_RECORD_KEY);
  const fresh = fromDb ? parseGDriveAuthStorage(JSON.stringify(fromDb)) : null;
  if (isGDriveTokenValid(fresh)) {
    gdrive.saveAuth(fresh);
    return fresh.accessToken;
  }
  throw new Error('Google Drive session expired. Please reconnect.');
}

async function gdriveFetchAccount(token) {
  const res = await fetch('https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress)', {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!res.ok) return null;
  const data = await res.json();
  return { accountName: String(data?.user?.displayName || ''), accountEmail: String(data?.user?.emailAddress || '') };
}

async function gdriveEnsureFolder(token) {
  const auth = gdrive.getAuth();
  const throwIf401 = res => {
    if (res.status === 401) {
      const err = new Error('Google Drive session expired. Please reconnect.');
      err.status = 401;
      throw err;
    }
  };
  if (auth?.folderId) {
    const chk = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(auth.folderId)}?fields=id,trashed`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (chk.ok) {
      const meta = await chk.json();
      if (meta?.id && !meta.trashed) return meta.id;
    } else throwIf401(chk);
  }
  const safeName = String(GDRIVE_FOLDER_NAME).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const q = encodeURIComponent(`mimeType='application/vnd.google-apps.folder' and name='${safeName}' and trashed=false`);
  const searchRes = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&pageSize=5`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (searchRes.ok) {
    const sData = await searchRes.json();
    if (Array.isArray(sData.files) && sData.files.length > 0) {
      const fid = String(sData.files[0].id);
      if (auth) gdrive.saveAuth({ ...auth, folderId: fid });
      return fid;
    }
  } else throwIf401(searchRes);
  const createRes = await cloudFetchOrThrow('https://www.googleapis.com/drive/v3/files?fields=id,name', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=UTF-8' },
    body: JSON.stringify({ name: GDRIVE_FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' })
  }, `Could not create "${GDRIVE_FOLDER_NAME}" folder in Google Drive`);
  const folderId = String((await createRes.json()).id || '');
  if (auth && folderId) gdrive.saveAuth({ ...auth, folderId });
  return folderId;
}

async function gdriveListCharacters(token) {
  const q = encodeURIComponent(`mimeType!='application/vnd.google-apps.folder' and trashed=false`);
  const allFiles = [];
  let pageToken = '';
  for (let page = 0; page < 10; page++) {
    const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
    const res = await cloudFetchOrThrow(
      `https://www.googleapis.com/drive/v3/files?q=${q}&orderBy=modifiedTime%20desc&fields=nextPageToken,files(id,name,size,modifiedTime)&pageSize=100${tokenParam}`,
      { headers: { Authorization: `Bearer ${token}` } },
      'Could not list Google Drive files'
    );
    const data = await res.json();
    if (Array.isArray(data.files)) allFiles.push(...data.files);
    if (!data.nextPageToken) break;
    pageToken = String(data.nextPageToken);
  }
  return allFiles.filter(f => f && /\.(?:5echar|json)$/i.test(String(f.name || '')));
}

const gdrive = createCloudProvider({
  label: 'Google Drive',
  cacheKey: 'gdriveAuthCache',
  hydratedKey: 'gdriveAuthHydrated',
  filesKey: 'gdriveFilesCache',
  busyKey: 'gdriveBusy',
  tokenKey: GDRIVE_TOKEN_KEY,
  recordKey: GDRIVE_AUTH_RECORD_KEY,
  idbStore: gdriveAuthStore,
  parseAuth: parseGDriveAuthStorage,
  isConnected: isGDriveTokenValid,
  onAuthExpired: (getAuth, saveAuth, clearAuth) => {
    const prev = getAuth();
    if (prev && (prev.accountName || prev.accountEmail || prev.folderId)) {
      saveAuth({ accessToken: '', expiresAt: 0, accountName: prev.accountName || '', accountEmail: prev.accountEmail || '', folderId: prev.folderId || '' });
    } else {
      clearAuth();
    }
  },
  authErrRe: /expired|not connected|401/i,
  openAttr: 'gdrive-open-idx',
  emptyHtml: '<div class="status-effects-empty">No saved character files in your Google Drive <code>5echar</code> folder yet.</div>',
  els: () => ({
    backdrop: $('gdriveModalBackdrop'),
    closeBtn: $('btnCloseGDriveModal'),
    status: $('gdriveModalStatus'),
    unsupported: $('gdriveUnsupportedView'),
    disconnected: $('gdriveDisconnectedView'),
    connected: $('gdriveConnectedView'),
    accountText: $('gdriveAccountText'),
    saveSection: $('gdriveSaveSection'),
    saveInput: $('gdriveSaveNameInput'),
    linkedHint: $('gdriveLinkedHint'),
    filesList: $('gdriveFilesList'),
    refreshBtn: $('btnGDriveRefresh')
  }),
  fileMeta: f => ({
    displayName: f.name || f.id,
    isActive: Boolean(state.currentGDriveFileId && state.currentGDriveFileId === f.id),
    size: f.size,
    modified: f.modifiedTime
  }),
  defaultSaveName: () => (state.currentGDriveFileId && state.currentFileName
    ? state.currentFileName
    : (state.currentFileName || normalizeGDriveFileName('', state.character.name))),
  linkedHint: () => (state.currentGDriveFileId
    ? `Linked to "${state.currentFileName}" in Google Drive. Save (Ctrl+S) overwrites it directly.`
    : 'Saves a .5echar file into your Google Drive 5echar folder and links it to Ctrl+S.'),
  listFiles: async () => gdriveListCharacters(await ensureGDriveAccessToken()),
  canOpen: entry => Boolean(entry.id),
  downloadEntry: async entry => {
    const token = await ensureGDriveAccessToken();
    const res = await cloudFetchOrThrow(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(entry.id)}?alt=media`,
      { headers: { Authorization: `Bearer ${token}` } },
      'Google Drive download failed'
    );
    return {
      text: await res.text(),
      finalName: String(entry.name || 'character.5echar'),
      modMs: entry.modifiedTime ? Date.parse(entry.modifiedTime) || 0 : 0,
      loadOpts: { gdriveFileId: entry.id }
    };
  },
  prepareSave: (rawName, { existingFileId = '' }) => {
    const fileName = normalizeGDriveFileName(rawName, state.character.name);
    let targetId = existingFileId || '';
    if (!targetId) {
      const match = state.gdriveFilesCache.find(f => String(f.name || '').toLowerCase() === fileName.toLowerCase());
      if (match?.id) targetId = String(match.id);
    }
    return { fileName, targetId, displayName: fileName };
  },
  upload: async (ctx, jsonText) => {
    const token = await ensureGDriveAccessToken();
    let res;
    if (ctx.targetId) {
      res = await cloudFetchOrThrow(
        `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(ctx.targetId)}?uploadType=media&fields=id,name,modifiedTime,size`,
        {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=UTF-8' },
          body: jsonText
        },
        'Google Drive save failed'
      );
    } else {
      const metadata = { name: ctx.fileName, mimeType: 'application/json' };
      const folderId = await gdriveEnsureFolder(token);
      if (folderId) metadata.parents = [folderId];
      const { contentType, body } = buildGDriveMultipartBody(metadata, jsonText);
      res = await cloudFetchOrThrow(
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime,size',
        { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': contentType }, body },
        'Google Drive save failed'
      );
    }
    const meta = await res.json();
    return {
      gdriveFileId: String(meta.id || ctx.targetId),
      fileName: String(meta.name || ctx.fileName),
      modMs: meta.modifiedTime ? Date.parse(meta.modifiedTime) || Date.now() : Date.now()
    };
  },
  applySavedLink: saved => {
    state.currentDropboxPath = '';
    state.currentGDriveFileId = saved.gdriveFileId;
  },
  savedMsg: name => `Saved "${name}" to your Google Drive.`,
  expiredMsg: () => 'Google Drive session expired. Click Connect Google Drive to continue saving.',
  handleSaveError: (err, ctx, fromModal, setStatus) => {
    if (err.status !== 404 || !ctx.targetId) return false;
    state.currentGDriveFileId = '';
    updateFileBadge();
    persistSessionNow();
    const msg = 'The linked Google Drive file was deleted or moved. Open Menu → Google Drive to save a new copy.';
    if (fromModal) setStatus(msg, 'warning');
    else showNotice(msg, 'warning');
    return true;
  },
  revokeToken: token => fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, { method: 'POST' }),
  clearLinked: () => {
    if (!state.currentGDriveFileId) return false;
    state.currentGDriveFileId = '';
    return true;
  }
});

async function hydrateGDriveAuth() {
  return gdrive.hydrateAuth();
}

async function connectGDrive() {
  if (!isDropboxSupportedOrigin()) {
    gdrive.setStatus('Google Drive sign-in requires HTTPS or http://localhost:8000/.', 'warning');
    return;
  }
  const prev = gdrive.getAuth();
  try {
    gdrive.setStatus('Opening Google sign-in…', 'info');
    const tok = await requestGDriveToken({ prompt: '', hint: prev?.accountEmail || '' });
    const acct = await gdriveFetchAccount(tok.accessToken);
    gdrive.saveAuth({
      accessToken: tok.accessToken,
      expiresAt: tok.expiresAt,
      accountName: acct?.accountName || prev?.accountName || '',
      accountEmail: acct?.accountEmail || prev?.accountEmail || '',
      folderId: prev?.folderId || ''
    });
    gdrive.setStatus(acct?.accountName ? `Connected as ${acct.accountName}.` : 'Connected to Google Drive.', 'info');
    gdrive.renderModal();
    await gdrive.refreshFiles({ quiet: true });
  } catch (err) {
    gdrive.setStatus(err.message || 'Google Drive sign-in failed.', 'error');
  }
}

const refreshDropboxFilesList = opts => dropbox.refreshFiles(opts);
const saveCurrentCharacterToDropbox = (path, opts) => dropbox.saveCurrent(path, opts);
const openDropboxFileByEntry = entry => dropbox.openEntry(entry);
const disconnectDropbox = () => dropbox.disconnect();
const openDropboxModal = opts => dropbox.openModal(opts);
const closeDropboxModal = () => dropbox.closeModal();

const refreshGDriveFilesList = opts => gdrive.refreshFiles(opts);
const disconnectGDrive = () => gdrive.disconnect();
const saveCurrentCharacterToGDrive = (name, opts = {}) => {
  if (opts?.matchCurrentFile && !opts.existingFileId) {
    const normName = normalizeGDriveFileName(name, state.character?.name || 'character');
    const existingFileId = state.currentGDriveFileId && normName.toLowerCase() === state.currentFileName.toLowerCase()
      ? state.currentGDriveFileId
      : '';
    return gdrive.saveCurrent(name, { ...opts, existingFileId });
  }
  return gdrive.saveCurrent(name, opts);
};
const openGDriveFileByEntry = entry => gdrive.openEntry(entry);
const openGDriveModal = opts => gdrive.openModal(opts);
const closeGDriveModal = () => gdrive.closeModal();

export {
  hydrateDropboxAuth,
  refreshDropboxFilesList, saveCurrentCharacterToDropbox, openDropboxFileByEntry,
  startDropboxOAuth, disconnectDropbox, openDropboxModal, closeDropboxModal,
  maybeHandleDropboxCallback,
  hydrateGDriveAuth,
  refreshGDriveFilesList, connectGDrive, disconnectGDrive,
  saveCurrentCharacterToGDrive, openGDriveFileByEntry, openGDriveModal, closeGDriveModal
};
