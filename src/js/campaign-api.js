import {
  CAMPAIGN_AUTH_DB_NAME, CAMPAIGN_AUTH_STORE, CAMPAIGN_HANDOFF_STORE, CAMPAIGN_DB_VERSION,
  CAMPAIGN_AUTH_RECORD_KEY, normalizeServerUrl, parseCampaignAuthStorage, buildCampaignSheetsZip
} from './campaign-helpers.js';

const LOCAL_HANDOFF_TTL_MS = 5 * 60 * 1000;

function idbOpenCampaignDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(CAMPAIGN_AUTH_DB_NAME, CAMPAIGN_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(CAMPAIGN_AUTH_STORE)) {
        db.createObjectStore(CAMPAIGN_AUTH_STORE);
      }
      if (!db.objectStoreNames.contains(CAMPAIGN_HANDOFF_STORE)) {
        db.createObjectStore(CAMPAIGN_HANDOFF_STORE);
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

async function getStoredCampaignAuth() {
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

async function saveStoredCampaignAuth(auth) {
  const parsed = parseCampaignAuthStorage(auth);
  if (!parsed) return null;
  try {
    const db = await idbOpenCampaignDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(CAMPAIGN_AUTH_STORE, 'readwrite');
      tx.objectStore(CAMPAIGN_AUTH_STORE).put(parsed, CAMPAIGN_AUTH_RECORD_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch { /* private mode fallback: memory only */ }
  return parsed;
}

async function clearStoredCampaignAuth() {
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
    const db = await idbOpenCampaignDb();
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
    const db = await idbOpenCampaignDb();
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

async function copyTextToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    if (typeof prompt === 'function') prompt('Copy this link:', text);
    return false;
  }
}

function triggerBlobDownload(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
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

export {
  getStoredCampaignAuth,
  saveStoredCampaignAuth,
  clearStoredCampaignAuth,
  idbPutLocalTabHandoff,
  idbTakeLocalTabHandoff,
  campaignFetch,
  formatBytes,
  copyTextToClipboard,
  downloadCampaignSheetsZip
};
