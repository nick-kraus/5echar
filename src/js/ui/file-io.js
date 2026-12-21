import {
  SCHEMA_VERSION, SESSION_KEY, OFFLINE_APP_FILENAME
} from '../constants.js';
import { $, slugify } from '../utils.js';
import { parseAndLoadJsonText, serializeEnvelope } from '../model.js';
import {
  parseSessionSnapshot, idbPutHandle, idbGetHandle, idbDeleteHandle,
  resolveOfflineAppHtml, ensureReadWritePermission, writeToHandle
} from '../storage.js';
import { decodeShareFragment, canShareCharacterFile } from '../share.js';
import {
  state, history, INITIAL_DOCUMENT_HTML, SUPPORTS_FS_OPEN, SUPPORTS_FS_SAVE
} from '../state.js';
import {
  setDirty, showNotice, hideNotice, showStartError, updateFileBadge, setActivePage,
  persistSessionNow, clearSessionState, cancelHistoryTimer, flushHistoryCommit,
  ensureSessionTabId
} from './core.js';
import { showSheetView, showStartScreen, resetSpellUiState } from './sheet.js';
import { resetInventoryUiState } from './inventory-ui.js';
import { saveCurrentCharacterToDropbox, saveCurrentCharacterToGDrive } from './cloud.js';
import {
  saveCurrentCharacterToCampaign, notifyLocalBinderCharacterUpdated,
  renderPartySwitcherBar, renderReadOnlyBanner, restoreCampaignContextAfterSession
} from './campaign.js';

async function checkHandleForUpdates(handle, savedLastMod, wasDirty, allowPrompt = false) {
  if (!handle) return;
  try {
    const opts = { mode: 'read' };
    let perm = typeof handle.queryPermission === 'function'
      ? await handle.queryPermission(opts)
      : 'granted';
    if (perm !== 'granted' && allowPrompt && typeof handle.requestPermission === 'function') {
      perm = await handle.requestPermission(opts);
    }
    if (perm !== 'granted') {
      showNotice(
        `Restored "${state.character?.name || 'Unnamed'}". Reconnect "${state.currentFileName || 'your file'}" to check for updates and enable in-place Save.`,
        'info',
        {
          label: 'Reconnect file',
          onClick: () => checkHandleForUpdates(handle, savedLastMod, state.isDirty, true)
        }
      );
      return;
    }

    const file = await handle.getFile();
    const diskMod = Number(file.lastModified) || 0;
    if (savedLastMod > 0 && diskMod > savedLastMod) {
      if (!wasDirty) {
        const text = await file.text();
        applyLoadedJson(text, handle, file.name || handle.name, diskMod, { preserveActivePage: true });
        showNotice(`Reloaded updated "${file.name || handle.name}" from disk.`, 'info');
      } else {
        showNotice(
          `"${file.name || handle.name}" changed on disk while you had unsaved edits.`,
          'warning',
          {
            label: 'Reload from disk',
            onClick: async () => {
              const fresh = await handle.getFile();
              const text = await fresh.text();
              applyLoadedJson(text, handle, fresh.name || handle.name, Number(fresh.lastModified) || 0, { preserveActivePage: true });
              showNotice(`Reloaded "${fresh.name || handle.name}" from disk.`, 'info');
            }
          }
        );
      }
    } else {
      state.currentFileLastModified = diskMod || state.currentFileLastModified;
      state.currentFileHandle = handle;
      updateFileBadge();
      persistSessionNow();
      if (allowPrompt) {
        showNotice(`Reconnected "${file.name || handle.name}" for in-place Save (Ctrl+S).`, 'info');
      }
    }
  } catch (err) {
    console.warn('Could not read linked file handle on restore:', err);
  }
}

async function maybeRestoreSession() {
  try {
    if (typeof sessionStorage === 'undefined') return false;
    const saved = parseSessionSnapshot(sessionStorage.getItem(SESSION_KEY));
    if (!saved) return false;

    state.sessionTabId = saved.tabId || ensureSessionTabId();
    applyLoadedJson(saved.rawEnvelope, null, saved.fileName, saved.fileLastModified, {
      preserveStoredHandle: true,
      dropboxPath: saved.dropboxPath || '',
      gdriveFileId: saved.gdriveFileId || '',
      campaignCharId: saved.campaignCharId || '',
      campaignId: saved.campaignId || '',
      campaignVersion: saved.campaignVersion || 0,
      readOnly: Boolean(saved.readOnly)
    });
    if (!state.character) return false;

    setActivePage(saved.activePage);
    if (saved.isDirty) {
      history.reset(state.character, false);
      setDirty(true, undefined, { skipHistory: true });
    } else {
      history.reset(state.character, true);
      setDirty(false, '✓ Restored');
    }
    persistSessionNow();

    if (saved.campaignCharId) {
      void restoreCampaignContextAfterSession(saved.campaignId);
    }

    if (saved.hasHandle) {
      const handle = await idbGetHandle(state.sessionTabId);
      if (handle) {
        state.currentFileHandle = handle;
        updateFileBadge();
        await checkHandleForUpdates(handle, saved.fileLastModified, saved.isDirty, false);
      }
    }
    return true;
  } catch {
    return false;
  }
}


function buildSerializedJson() {
  const envelope = serializeEnvelope(state.character, state.preservedEnvelope);
  return {
    envelope,
    jsonText: JSON.stringify(envelope, null, 2),
    suggestedName: state.currentFileName || `${slugify(state.character.name)}.5echar`
  };
}

function downloadJsonCopy() {
  if (!state.character) return;
  const { envelope, jsonText, suggestedName } = buildSerializedJson();
  state.preservedEnvelope = envelope;

  const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = suggestedName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  // If no local or cloud file is linked, treat Download as satisfying the save state
  if (!state.currentFileHandle && !state.currentDropboxPath && !state.currentGDriveFileId) {
    flushHistoryCommit();
    history.markSaved(state.character);
    const t = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    setDirty(false, `✓ Downloaded ${t}`);
  }
}

async function downloadOfflineAppHtml() {
  const result = await resolveOfflineAppHtml({ fallbackHtml: INITIAL_DOCUMENT_HTML });
  if (!result) {
    showNotice('Unable to package an offline copy from this page.', 'error');
    return;
  }
  const blob = new Blob([result.html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = OFFLINE_APP_FILENAME;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showNotice(`Downloaded offline copy as "${OFFLINE_APP_FILENAME}". Open it directly in any browser without internet.`, 'info');
}

async function saveInPlace() {
  if (!state.character || state.saveInFlight) return;
  const { envelope, jsonText, suggestedName } = buildSerializedJson();

  // 0. Overwrite linked cloud / campaign file directly (works in every browser on HTTPS / localhost)
  if (state.currentCampaignCharId) {
    await saveCurrentCharacterToCampaign();
    return;
  }
  if (state.currentDropboxPath) {
    await saveCurrentCharacterToDropbox(state.currentDropboxPath);
    return;
  }
  if (state.currentGDriveFileId) {
    await saveCurrentCharacterToGDrive(state.currentFileName, { existingFileId: state.currentGDriveFileId });
    return;
  }

  // 1. Overwrite existing opened file handle directly (like draw.io in Chromium)
  if (state.currentFileHandle) {
    state.saveInFlight = true;
    const saveRev = state.editRevision;
    try {
      const ok = await ensureReadWritePermission(state.currentFileHandle);
      if (!ok) {
        showNotice(
          `Write permission was declined for "${state.currentFileName}". Click Download to save a copy instead.`,
          'warning'
        );
        return;
      }
      await writeToHandle(state.currentFileHandle, jsonText);
      try {
        const updatedFile = await state.currentFileHandle.getFile();
        state.currentFileLastModified = Number(updatedFile.lastModified) || Date.now();
      } catch {
        state.currentFileLastModified = Date.now();
      }
      idbPutHandle(ensureSessionTabId(), state.currentFileHandle);
      state.preservedEnvelope = envelope;
      if (state.editRevision === saveRev) {
        flushHistoryCommit();
        history.markSaved(state.character);
        const t = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        setDirty(false, `✓ Saved ${t}`);
        hideNotice();
      } else {
        showNotice('Saved earlier version, but newer edits are still unsaved. Save again when ready.', 'warning');
      }
      notifyLocalBinderCharacterUpdated();
      return;
    } catch (err) {
      console.warn('In-place write failed:', err);
      showNotice(
        `Could not overwrite "${state.currentFileName}" (${err.message}). Use Download to save a backup copy.`,
        'error'
      );
      return;
    } finally {
      state.saveInFlight = false;
    }
  }

  // 2. First save on a new/unlinked character: ask where to save once and keep handle
  if (SUPPORTS_FS_SAVE) {
    state.saveInFlight = true;
    const saveRev = state.editRevision;
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName,
        types: [{ description: 'D&D 5e Character File', accept: { 'application/json': ['.5echar', '.json'] } }],
        excludeAcceptAllOption: false
      });
      await writeToHandle(handle, jsonText);
      state.currentFileHandle = handle;
      state.currentFileName = handle.name || suggestedName;
      try {
        const updatedFile = await handle.getFile();
        state.currentFileLastModified = Number(updatedFile.lastModified) || Date.now();
      } catch {
        state.currentFileLastModified = Date.now();
      }
      idbPutHandle(ensureSessionTabId(), handle);
      state.preservedEnvelope = envelope;
      updateFileBadge();
      if (state.editRevision === saveRev) {
        flushHistoryCommit();
        history.markSaved(state.character);
        const t = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        setDirty(false, `✓ Saved ${t}`);
        hideNotice();
      } else {
        showNotice('Saved earlier version, but newer edits are still unsaved. Save again when ready.', 'warning');
      }
      notifyLocalBinderCharacterUpdated();
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      console.warn('showSaveFilePicker unavailable, falling back to download:', err);
    } finally {
      state.saveInFlight = false;
    }
  }

  // 3. Fallback download when direct file saving is unavailable
  downloadJsonCopy();
  showNotice('Downloaded a saved copy of your character.', 'info');
}

function applyLoadedJson(rawText, handle, fileName, lastModified = 0, opts = {}) {
  try {
    const result = parseAndLoadJsonText(rawText);
    state.character = result.character;
    state.preservedEnvelope = result.preservedEnvelope;
    state.currentFileHandle = handle || null;
    state.currentFileName = fileName || '';
    state.currentDropboxPath = opts.dropboxPath ? String(opts.dropboxPath) : '';
    state.currentGDriveFileId = opts.gdriveFileId ? String(opts.gdriveFileId) : '';
    state.currentCampaignCharId = opts.campaignCharId ? String(opts.campaignCharId) : '';
    state.currentCampaignId = opts.campaignId ? String(opts.campaignId) : '';
    state.currentCampaignVersion = Number(opts.campaignVersion) || 0;
    state.currentSheetReadOnly = Boolean(opts.readOnly);
    if (!opts.preserveStoredHandle && !opts.campaignCharId) {
      state.currentLocalBinderId = '';
    }
    state.currentFileLastModified = Number(lastModified) || 0;
    if (state.currentFileHandle) {
      idbPutHandle(ensureSessionTabId(), state.currentFileHandle);
    } else if (state.sessionTabId && !opts.preserveStoredHandle) {
      idbDeleteHandle(state.sessionTabId);
    }
    cancelHistoryTimer();
    resetSpellUiState();
    resetInventoryUiState();
    history.reset(state.character, result.migratedFrom === null);
    setDirty(false, '✓ Saved', { skipSession: true });
    showSheetView(Boolean(opts.preserveActivePage));
    renderPartySwitcherBar();
    renderReadOnlyBanner();
    persistSessionNow();

    if (result.isFutureVersion) {
      showNotice(
        `Loaded "${state.character.name || 'Unnamed'}" from newer schema v${result.originalSchemaVersion} (this page supports v${SCHEMA_VERSION}). Unknown fields and version v${result.originalSchemaVersion} will be preserved when you save.`,
        'warning'
      );
    } else if (result.migratedFrom !== null) {
      showNotice(
        `Migrated "${state.character.name || 'Unnamed'}" from schema v${result.migratedFrom} to v${SCHEMA_VERSION}. Click Save to persist the updated format.`,
        'info'
      );
      setDirty(true, undefined, { skipHistory: true });
    } else {
      hideNotice();
    }
  } catch (err) {
    if (!state.character) {
      showStartError(err.message);
    } else {
      showNotice(`Load failed: ${err.message} (your current character was kept intact).`, 'error');
    }
  }
}

function openLegacyFileInput() {
  const input = $('jsonFileInput');
  input.value = '';
  input.click();
}

async function openJsonFile() {
  if (SUPPORTS_FS_OPEN) {
    try {
      const [handle] = await window.showOpenFilePicker({
        multiple: false,
        types: [{ description: 'D&D 5e Character File', accept: { 'application/json': ['.5echar', '.json'] } }],
        excludeAcceptAllOption: false
      });
      if (!handle) return;
      if (state.character && state.isDirty && !confirm('You have unsaved changes. Replace the current character with this file?')) {
        return;
      }
      const file = await handle.getFile();
      const text = await file.text();
      applyLoadedJson(text, handle, file.name || handle.name, Number(file.lastModified) || 0);
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      console.warn('showOpenFilePicker failed, falling back to file input:', err);
    }
  }
  openLegacyFileInput();
}

/* -----------------------------------------------------------------------
   7b. SHAREABLE #hash LINKS (NATIVE COMPRESSIONSTREAM) & OS FILE SHARE
   ----------------------------------------------------------------------- */


async function shareCharacterFileNative() {
  if (!state.character || !canShareCharacterFile()) return;
  const { jsonText, suggestedName } = buildSerializedJson();
  const file = new File([jsonText], suggestedName, { type: 'application/json' });
  try {
    await navigator.share({
      title: state.character.name ? `${state.character.name} — D&D 5e Character` : 'D&D 5e Character',
      files: [file]
    });
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    showNotice(`Could not share file: ${err.message}`, 'error');
  }
}

async function maybeLoadFromHash() {
  const hash = typeof window !== 'undefined' ? window.location.hash : '';
  if (!hash || (!hash.startsWith('#s=') && !hash.startsWith('#u='))) return false;
  try {
    const text = await decodeShareFragment(hash);
    if (!text) return false;
    // Validate BEFORE clearing the hash or overwriting an existing session
    parseAndLoadJsonText(text);
    let prevSnap = null;
    try {
      if (typeof sessionStorage !== 'undefined') {
        prevSnap = parseSessionSnapshot(sessionStorage.getItem(SESSION_KEY));
      }
    } catch { /* ignore */ }
    if (prevSnap && prevSnap.isDirty) {
      if (!confirm('You have unsaved changes in this tab. Replace them with this shared character?')) {
        if (window.history && typeof window.history.replaceState === 'function') {
          window.history.replaceState(null, '', window.location.pathname + window.location.search);
        }
        return false;
      }
    }
    if (window.history && typeof window.history.replaceState === 'function') {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    applyLoadedJson(text, null, '');
    if (state.character) {
      showNotice(
        `Loaded shared snapshot of "${state.character.name || 'Unnamed'}". Use Menu → Save to keep your own .5echar file.`,
        'info'
      );
      return true;
    }
    return false;
  } catch (err) {
    showStartError(`Could not open this share link (${err.message}).`);
    return false;
  }
}

/* -----------------------------------------------------------------------
   8. EVENT WIRING
   ----------------------------------------------------------------------- */

export {
  checkHandleForUpdates, maybeRestoreSession,
  buildSerializedJson, downloadJsonCopy, downloadOfflineAppHtml,
  saveInPlace, applyLoadedJson, openLegacyFileInput, openJsonFile,
  shareCharacterFileNative, maybeLoadFromHash
};
