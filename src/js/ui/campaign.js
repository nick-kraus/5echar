import {
  decodeServerInviteFragment, decodePartyTabFragment, buildSameOriginPartyTabUrl,
  buildCharacterPartySummary, formatRelativeTime
} from '../campaign-helpers.js';
import {
  getStoredCampaignAuth, saveStoredCampaignAuth, clearStoredCampaignAuth,
  idbTakeLocalTabHandoff, campaignFetch,
  authenticateCampaignToken, confirmServerInviteConnect
} from '../campaign-api.js';
import { $ } from '../utils.js';
import { computeDerived } from '../derived.js';
import { state } from '../state.js';
import {
  showNotice, showStartError, updateFileBadge, completeSaveRevision,
  rememberAndFocusModal, restoreModalFocus
} from './core.js';
import { buildSerializedJson, applyLoadedJson, downloadJsonCopy } from './file-io.js';

let campaignAuthCache = null;
let campaignAuthHydrated = false;
let serverPartyList = [];
let pendingConflict = null;

function getCampaignAuth() {
  return campaignAuthCache;
}

async function setCampaignAuth(auth) {
  if (auth) {
    campaignAuthCache = await saveStoredCampaignAuth(auth);
  } else {
    campaignAuthCache = null;
    await clearStoredCampaignAuth();
  }
  campaignAuthHydrated = true;
  updateCampaignHeaderUI();
}

async function clearCampaignAuthIfMatching(failedToken) {
  const stored = await getStoredCampaignAuth();
  if (!stored || !failedToken || stored.token === failedToken) {
    await clearStoredCampaignAuth();
    campaignAuthCache = null;
  } else {
    campaignAuthCache = stored;
  }
  campaignAuthHydrated = true;
  updateCampaignHeaderUI();
}

function updateCampaignHeaderUI() {
  const link = $('btnPartyView');
  if (!link) return;
  const auth = getCampaignAuth();
  const cid = state.currentCampaignId || auth?.campaignId || '';
  link.href = auth
    ? `./party.html?mode=server${cid ? `&c=${encodeURIComponent(cid)}` : ''}`
    : './party.html';
  link.textContent = auth ? 'Party ●' : 'Party';
  link.title = auth
    ? `Open Party Dashboard (${auth.role.toUpperCase()} on ${auth.serverUrl})`
    : 'Open DM Party View (drop local .5echar files or connect a Campaign Server)';
}

function renderReadOnlyBanner() {
  const banner = $('readOnlySheetBanner');
  if (!banner) return;
  const show = Boolean(state.character && state.currentSheetReadOnly);
  banner.classList.toggle('hidden', !show);
}

function renderPartySwitcherBar() {
  updateCampaignHeaderUI();
  const bar = $('partySwitcherBar');
  if (!bar) return;
  const auth = getCampaignAuth();
  const hasServerParty = Boolean(state.character && auth && state.currentCampaignCharId && serverPartyList.length > 0);
  if (!hasServerParty) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
    return;
  }
  bar.classList.remove('hidden');
  bar.innerHTML = '';

  const backLink = document.createElement('a');
  backLink.className = 'party-pill';
  backLink.style.textDecoration = 'none';
  backLink.href = state.currentCampaignId
    ? `./party.html?mode=server&c=${encodeURIComponent(state.currentCampaignId)}`
    : './party.html?mode=server';
  backLink.textContent = '← Party';
  bar.appendChild(backLink);

  const sep = document.createElement('span');
  sep.className = 'party-switcher-sep';
  bar.appendChild(sep);

  serverPartyList.forEach(entry => {
    const isCurrent = entry.id === state.currentCampaignCharId;
    const viewable = entry.canViewSheet !== false;
    if (!viewable && !isCurrent) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `party-pill${isCurrent ? ' active' : ''}`;
    btn.title = isCurrent
      ? 'Current character (Ctrl+click or middle-click to duplicate in a new tab)'
      : 'Switch to this character (Ctrl+click or middle-click for a new tab)';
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
    const openInNewTab = () => {
      const url = buildSameOriginPartyTabUrl({
        mode: 'server',
        campaignId: entry.campaignId || state.currentCampaignId,
        charId: entry.id
      }, window.location.href);
      const win = window.open(url, '_blank', 'noopener');
      if (!win) showNotice('Popup blocked. Allow popups for this site to open characters in new tabs.', 'warning');
    };
    btn.addEventListener('click', e => {
      if (e.ctrlKey || e.metaKey || e.shiftKey) {
        e.preventDefault();
        openInNewTab();
        return;
      }
      if (isCurrent) return;
      openServerCharacter(entry.id);
    });
    btn.addEventListener('auxclick', e => {
      if (e.button !== 1) return;
      e.preventDefault();
      openInNewTab();
    });
    bar.appendChild(btn);
  });
}

async function hydrateCampaignSession() {
  if (campaignAuthHydrated) return campaignAuthCache;
  campaignAuthCache = await getStoredCampaignAuth();
  campaignAuthHydrated = true;
  updateCampaignHeaderUI();
  return campaignAuthCache;
}

async function refreshServerPartyList(campaignId = '') {
  const auth = getCampaignAuth();
  const targetCmp = campaignId || state.currentCampaignId || auth?.campaignId || '';
  if (!auth || !targetCmp) {
    serverPartyList = [];
    renderPartySwitcherBar();
    return;
  }
  try {
    const res = await campaignFetch(auth.serverUrl, `/api/campaigns/${encodeURIComponent(targetCmp)}/characters`, {
      token: auth.token
    });
    serverPartyList = Array.isArray(res?.characters) ? res.characters : [];
    renderPartySwitcherBar();
  } catch (err) {
    if (err.status === 401) {
      await clearCampaignAuthIfMatching(auth.token);
      serverPartyList = [];
      renderPartySwitcherBar();
      showNotice('Campaign session expired or revoked. Sign in on Campaign Server.', 'warning');
    }
  }
}

async function openServerCharacter(charId) {
  const auth = getCampaignAuth();
  if (!auth || !charId) return false;
  if (state.character && state.isDirty && !confirm('You have unsaved changes. Replace the current sheet with this campaign character?')) {
    return false;
  }
  try {
    const res = await campaignFetch(auth.serverUrl, `/api/characters/${encodeURIComponent(charId)}`, {
      token: auth.token
    });
    const rawText = JSON.stringify(res.payload);
    applyLoadedJson(rawText, null, `${res.name || 'character'}.5echar`, Date.parse(res.updatedAt || '') || 0, {
      campaignCharId: res.id,
      campaignId: res.campaignId,
      campaignVersion: Number(res.version) || 1,
      readOnly: !res.canEdit
    });
    showNotice(
      res.canEdit
        ? `Opened "${res.name}" from Campaign Server (v${res.version}). Save (Ctrl+S) syncs updates.`
        : `Opened "${res.name}" in read-only mode. Use Download Copy to keep your own local file.`,
      'info'
    );
    return true;
  } catch (err) {
    if (err.status === 401) {
      await clearCampaignAuthIfMatching(auth.token);
      showNotice('Campaign session expired or revoked. Sign in on Campaign Server.', 'warning');
      return false;
    }
    showNotice(`Could not open character: ${err.message}`, 'error');
    return false;
  }
}

async function maybeHandleServerInviteHash() {
  const hash = typeof window !== 'undefined' ? window.location.hash : '';
  if (!hash) return false;

  // Forward signup and password reset links to the dedicated server management page.
  if (hash.startsWith('#signup=') || hash.startsWith('#reset=')) {
    window.location.replace(`./server.html${hash}`);
    return true;
  }

  const invite = decodeServerInviteFragment(hash);
  if (!invite) return false;

  try {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  } catch { /* ignore */ }

  const confirmed = await confirmServerInviteConnect(invite.url);
  if (!confirmed) return false;

  try {
    const { auth } = await authenticateCampaignToken(invite.url, invite.token, {
      preferredCampaignId: invite.campaignId,
      persist: async rec => {
        await setCampaignAuth(rec);
        return getCampaignAuth();
      }
    });
    const openCharId = invite.charId || (auth.role === 'player' ? auth.characterId : '');
    if (openCharId) {
      await openServerCharacter(openCharId);
      await refreshServerPartyList(auth.campaignId);
      return true;
    }
    const cParam = auth.campaignId ? `&c=${encodeURIComponent(auth.campaignId)}` : '';
    window.location.replace(`./party.html?mode=server${cParam}`);
    return true;
  } catch (err) {
    showStartError(`Could not accept invite link: ${err.message}`);
    return true;
  }
}

async function maybeHandlePartyTabHash() {
  const hash = typeof window !== 'undefined' ? window.location.hash : '';
  const req = decodePartyTabFragment(hash);
  if (!req) return false;

  try {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  } catch { /* ignore */ }

  if (req.mode === 'local') {
    const rec = await idbTakeLocalTabHandoff(req.handoffId);
    if (!rec || !rec.rawText) {
      showStartError('That local character tab link was already used or expired. Open it again from Party View.');
      return true;
    }
    applyLoadedJson(rec.rawText, rec.handle || null, rec.fileName || '', rec.lastModified || 0);
    if (state.character) {
      showNotice(`Opened "${state.character.name || 'Unnamed'}" from Local Party Binder.`, 'info');
    }
    return true;
  }

  const auth = await hydrateCampaignSession();
  if (!auth) {
    window.location.replace('./server.html');
    return true;
  }
  const opened = await openServerCharacter(req.charId);
  await refreshServerPartyList(req.campaignId || auth.campaignId);
  if (!opened && getCampaignAuth()) {
    const cParam = req.campaignId ? `&c=${encodeURIComponent(req.campaignId)}` : '';
    window.location.replace(`./party.html?mode=server${cParam}`);
  }
  return true;
}

async function restoreCampaignContextAfterSession(campaignId = '') {
  const auth = await hydrateCampaignSession();
  if (!auth) return;
  await refreshServerPartyList(campaignId || auth.campaignId);
}

async function saveCurrentCharacterToCampaign({ forceVersion = null } = {}) {
  let auth = getCampaignAuth();
  if (!auth) {
    const fresh = await getStoredCampaignAuth();
    if (fresh) {
      campaignAuthCache = fresh;
      campaignAuthHydrated = true;
      updateCampaignHeaderUI();
      auth = fresh;
    }
  }
  if (!state.character || !state.currentCampaignCharId) return false;
  if (!auth) {
    showNotice('Not signed in to Campaign Server. Sign in on Campaign Server or use Menu → Download Copy.', 'warning');
    return false;
  }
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
    completeSaveRevision(
      saveRev,
      t => `✓ Synced ${t} (v${state.currentCampaignVersion})`,
      'Synced earlier edits, but newer changes are still unsaved. Save again when ready.'
    );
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
      await clearCampaignAuthIfMatching(auth.token);
      showNotice('Campaign session expired or revoked. Use Download Copy or sign in on Campaign Server.', 'error');
      return false;
    }
    showNotice(`Could not sync to campaign server: ${err.message}`, 'error');
    return false;
  } finally {
    state.saveInFlight = false;
  }
}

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

function initCampaignUI() {
  $('btnReadOnlyDownload')?.addEventListener('click', () => {
    downloadJsonCopy();
    showNotice('Downloaded a local copy of this character.', 'info');
  });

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
  maybeHandlePartyTabHash, restoreCampaignContextAfterSession,
  saveCurrentCharacterToCampaign,
  renderPartySwitcherBar, renderReadOnlyBanner, closeConflictModal
};
