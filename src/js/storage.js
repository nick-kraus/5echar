import { FORMAT_ID, HANDLE_DB_NAME, HANDLE_STORE } from './constants.js';
import { isPlainObject, deepClone } from './utils.js';
import { serializeEnvelope } from './model.js';

function createHistoryManager(maxSteps = 50) {
  let past = [];
  let current = null;
  let future = [];
  let savedSnapshot = null;

  const serialize = value => (value === null || value === undefined ? null : JSON.stringify(value));

  return {
    reset(snapshot, markSaved = true) {
      current = serialize(snapshot);
      past = [];
      future = [];
      savedSnapshot = markSaved ? current : null;
    },
    clear() {
      current = null;
      past = [];
      future = [];
      savedSnapshot = null;
    },
    markSaved(snapshot) {
      savedSnapshot = snapshot !== undefined ? serialize(snapshot) : current;
    },
    isAtSaved() {
      return current !== null && savedSnapshot !== null && current === savedSnapshot;
    },
    commit(snapshot) {
      const next = serialize(snapshot);
      if (next === null) return false;
      if (current === null) {
        current = next;
        return false;
      }
      if (next === current) return false;
      past.push(current);
      if (past.length > maxSteps) past.shift();
      current = next;
      future = [];
      return true;
    },
    undo() {
      if (past.length === 0 || current === null) return null;
      future.push(current);
      current = past.pop();
      return JSON.parse(current);
    },
    redo() {
      if (future.length === 0 || current === null) return null;
      past.push(current);
      if (past.length > maxSteps) past.shift();
      current = future.pop();
      return JSON.parse(current);
    },
    canUndo() {
      return past.length > 0;
    },
    canRedo() {
      return future.length > 0;
    },
    depth() {
      return { past: past.length, future: future.length };
    }
  };
}

/* -----------------------------------------------------------------------
   4c. DICE ROLLER ENGINE (PURE FORMULA PARSER + IN-MEMORY SESSION LOG)
   ----------------------------------------------------------------------- */

function buildSessionSnapshot(state) {
  if (!state || !state.character) return null;
  const envelope = serializeEnvelope(state.character, state.preservedEnvelope);
  const campaignCharId = String(state.campaignCharId || '');
  const campaignId = campaignCharId ? String(state.campaignId || '') : '';
  const campaignVersion = campaignCharId ? (Number(state.campaignVersion) || 0) : 0;
  const readOnly = campaignCharId ? Boolean(state.readOnly) : false;
  const dropboxPath = campaignCharId ? '' : String(state.dropboxPath || '');
  const gdriveFileId = campaignCharId || dropboxPath ? '' : String(state.gdriveFileId || '');
  const hasHandle = campaignCharId || dropboxPath || gdriveFileId ? false : Boolean(state.hasHandle);
  return {
    tabId: String(state.tabId || ''),
    rawEnvelope: JSON.stringify(envelope),
    isDirty: Boolean(state.isDirty),
    activePage: [1, 2, 3, 4, 5, 6].includes(state.activePage) ? state.activePage : 1,
    fileName: String(state.fileName || ''),
    hasHandle,
    fileLastModified: Number(state.fileLastModified) || 0,
    dropboxPath,
    gdriveFileId,
    campaignCharId,
    campaignId,
    campaignVersion,
    readOnly
  };
}

function parseSessionSnapshot(raw) {
  try {
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (!isPlainObject(obj) || typeof obj.rawEnvelope !== 'string' || !obj.rawEnvelope) return null;
    return {
      tabId: String(obj.tabId || ''),
      rawEnvelope: obj.rawEnvelope,
      isDirty: Boolean(obj.isDirty),
      activePage: [1, 2, 3, 4, 5, 6].includes(obj.activePage) ? obj.activePage : 1,
      fileName: String(obj.fileName || ''),
      hasHandle: Boolean(obj.hasHandle),
      fileLastModified: Number(obj.fileLastModified) || 0,
      dropboxPath: String(obj.dropboxPath || ''),
      gdriveFileId: String(obj.gdriveFileId || ''),
      campaignCharId: String(obj.campaignCharId || ''),
      campaignId: String(obj.campaignId || ''),
      campaignVersion: Number(obj.campaignVersion) || 0,
      readOnly: Boolean(obj.readOnly)
    };
  } catch {
    return null;
  }
}


function idbOpenHandleDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(HANDLE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(HANDLE_STORE)) {
        db.createObjectStore(HANDLE_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

async function idbPutHandle(tabId, handle) {
  if (!tabId || !handle) return;
  try {
    const db = await idbOpenHandleDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(HANDLE_STORE, 'readwrite');
      tx.objectStore(HANDLE_STORE).put(handle, tabId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch { /* ignore */ }
}

async function idbGetHandle(tabId) {
  if (!tabId) return null;
  try {
    const db = await idbOpenHandleDb();
    const handle = await new Promise((resolve, reject) => {
      const tx = db.transaction(HANDLE_STORE, 'readonly');
      const req = tx.objectStore(HANDLE_STORE).get(tabId);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return handle;
  } catch {
    return null;
  }
}

async function idbDeleteHandle(tabId) {
  if (!tabId) return;
  try {
    const db = await idbOpenHandleDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(HANDLE_STORE, 'readwrite');
      tx.objectStore(HANDLE_STORE).delete(tabId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch { /* ignore */ }
}


function isValidOfflineHtml(htmlText) {
  return typeof htmlText === 'string'
    && htmlText.length >= 1000
    && htmlText.slice(0, 200).trimStart().toLowerCase().startsWith('<!doctype html>')
    && htmlText.includes(FORMAT_ID)
    && htmlText.includes('</html>')
    && !/<script\b[^>]*\bsrc\s*=/i.test(htmlText)
    && !/<link\b[^>]*rel\s*=\s*["']stylesheet["']/i.test(htmlText);
}

const RETRYABLE_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

async function fetchTextWithRetry(url, {
  fetchFn = typeof window !== 'undefined' && typeof window.fetch === 'function'
    ? window.fetch.bind(window)
    : (typeof fetch === 'function' ? fetch : null),
  fetchOptions,
  retryDelaysMs = [250, 750]
} = {}) {
  if (typeof fetchFn !== 'function') throw new Error('Fetch unavailable');
  const delays = Array.isArray(retryDelaysMs) ? retryDelaysMs : [];
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      const res = await fetchFn(url, fetchOptions);
      if (!res) throw new Error('Empty response');
      if (res.ok) return await res.text();
      const hasStatus = typeof res.status === 'number';
      const err = new Error(hasStatus ? `HTTP ${res.status}` : 'HTTP error');
      if (!hasStatus || !RETRYABLE_HTTP_STATUSES.has(res.status)) {
        err._nonRetryable = true;
      }
      throw err;
    } catch (err) {
      if (err?._nonRetryable || err?.name === 'AbortError' || attempt >= delays.length) {
        throw err;
      }
      const delay = delays[attempt];
      if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
  throw new Error('Fetch failed');
}

async function resolveOfflineAppHtml({
  locationObj = typeof window !== 'undefined' ? window.location : null,
  fetchFn = typeof window !== 'undefined' && typeof window.fetch === 'function'
    ? window.fetch.bind(window)
    : (typeof fetch === 'function' ? fetch : null),
  fallbackHtml = '',
  isOfflineBundle = typeof document !== 'undefined' && document.documentElement?.dataset?.offlineBundle === '1',
  retryDelaysMs = [250, 750]
} = {}) {
  if (
    !isOfflineBundle
    && locationObj
    && (locationObj.protocol === 'http:' || locationObj.protocol === 'https:')
    && typeof locationObj.href === 'string'
    && typeof fetchFn === 'function'
  ) {
    const cleanUrl = locationObj.href.split('#')[0];
    let targetUrl = cleanUrl;
    try {
      targetUrl = new URL('./5echar.html', cleanUrl).href;
    } catch (_) {
      targetUrl = cleanUrl;
    }
    try {
      const text = await fetchTextWithRetry(targetUrl, {
        fetchFn,
        fetchOptions: { cache: 'no-cache' },
        retryDelaysMs
      });
      if (isValidOfflineHtml(text)) return { html: text, source: 'network' };
    } catch (_) {
      // Fall back to the initial boot snapshot when offline or blocked.
    }
  }
  if (isValidOfflineHtml(fallbackHtml)) return { html: fallbackHtml, source: 'snapshot' };
  return null;
}

async function ensureReadWritePermission(handle) {
  if (!handle || typeof handle.queryPermission !== 'function') return true;
  const opts = { mode: 'readwrite' };
  if ((await handle.queryPermission(opts)) === 'granted') return true;
  if (typeof handle.requestPermission === 'function') {
    return (await handle.requestPermission(opts)) === 'granted';
  }
  return false;
}

async function writeToHandle(handle, jsonText) {
  const writable = await handle.createWritable();
  await writable.write(jsonText);
  await writable.close();
}


export {
  createHistoryManager, buildSessionSnapshot, parseSessionSnapshot,
  idbOpenHandleDb, idbPutHandle, idbGetHandle, idbDeleteHandle,
  isValidOfflineHtml, fetchTextWithRetry, resolveOfflineAppHtml, ensureReadWritePermission, writeToHandle
};
