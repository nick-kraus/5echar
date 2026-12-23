import {
  ABILITIES, HISTORY_DEBOUNCE_MS, SESSION_KEY, LAYOUT_MAP
} from '../constants.js';
import { $, toNum, sanitizeImageDataUrl } from '../utils.js';
import { buildSessionSnapshot, idbPutHandle, idbDeleteHandle } from '../storage.js';
import {
  state, history, closeLiveEditors, pageLeavePruners, expandedSpells, editingCompanionTraits
} from '../state.js';
import { populateSheetInputs, closeAllInlineOverrides } from './sheet.js';
import { resetSpellUiState } from './spellbook.js';
import { resetNotesUiState } from './notes-ui.js';
import { resetInventoryUiState } from './inventory-ui.js';

function syncDocumentTitle(name) {
  document.title = name ? `${name} — D&D 5e Character Sheet` : 'D&D 5e Character Sheet';
  const h = $('sheetMainHeading');
  if (h) h.textContent = name ? `${name} — Character Sheet` : 'Character Sheet';
}

function showUndoableNotice(msg) {
  showNotice(msg, 'info', { label: 'Undo', onClick: performUndo });
}

function completeSaveRevision(saveRev, makeSavedLabel, staleWarning) {
  if (state.editRevision === saveRev) {
    flushHistoryCommit();
    history.markSaved(state.character);
    const t = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    setDirty(false, makeSavedLabel(t));
    hideNotice();
    return true;
  }
  showNotice(staleWarning, 'warning');
  return false;
}

function toggleModal(open, backdropEl, focusEl, onOpen = null) {
  if (!backdropEl) return;
  if (open) {
    backdropEl.classList.remove('hidden');
    if (onOpen) onOpen();
    rememberAndFocusModal(backdropEl, focusEl);
  } else {
    restoreModalFocus(backdropEl);
  }
}

async function copyToClipboard(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    await navigator.clipboard.writeText(text);
    return;
  }
  const tmp = document.createElement('textarea');
  tmp.value = text;
  tmp.style.position = 'fixed';
  tmp.style.opacity = '0';
  document.body.appendChild(tmp);
  tmp.select();
  document.execCommand('copy');
  tmp.remove();
}

function resetTransientUiState() {
  cancelHistoryTimer();
  resetSpellUiState();
  resetNotesUiState();
  resetInventoryUiState();
  editingCompanionTraits.clear();
}

function updateUndoRedoButtons() {
  const undoBtn = $('btnUndo');
  const redoBtn = $('btnRedo');
  if (!undoBtn || !redoBtn) return;
  undoBtn.disabled = !state.character || !history.canUndo();
  redoBtn.disabled = !state.character || !history.canRedo();
}

function cancelHistoryTimer() {
  if (state.historyTimer !== null) {
    clearTimeout(state.historyTimer);
    state.historyTimer = null;
  }
}

function flushHistoryCommit() {
  cancelHistoryTimer();
  if (!state.character || state.isApplyingHistory) return;
  history.commit(state.character);
  updateUndoRedoButtons();
}

function scheduleHistoryCommit() {
  if (!state.character || state.isApplyingHistory) return;
  cancelHistoryTimer();
  state.historyTimer = setTimeout(flushHistoryCommit, HISTORY_DEBOUNCE_MS);
}

function pruneExpandedSpells() {
  if (!state.character) {
    expandedSpells.clear();
    return;
  }
  for (const key of [...expandedSpells]) {
    const [lvlStr, idxStr] = key.split(':');
    const lvl = Number(lvlStr);
    const idx = Number(idxStr);
    const list = lvl === 0
      ? state.character.spellcasting.cantrips
      : state.character.spellcasting.levels[String(lvl)]?.spells;
    if (!Array.isArray(list) || idx < 0 || idx >= list.length) {
      expandedSpells.delete(key);
    }
  }
}

function applyHistorySnapshot(nextChar) {
  if (!nextChar) return;
  state.isApplyingHistory = true;
  state.editRevision++;
  try {
    state.character = nextChar;
    pruneExpandedSpells();
    populateSheetInputs();
    syncDocumentTitle(state.character.name);
    setDirty(!history.isAtSaved(), '✓ Saved', { skipHistory: true });
    updateUndoRedoButtons();
  } finally {
    state.isApplyingHistory = false;
  }
}

function stepHistory(dir) {
  if (!state.character) return;
  closeLiveEditors.forEach(fn => fn());
  flushHistoryCommit();
  const snap = dir < 0 ? history.undo() : history.redo();
  if (snap) {
    applyHistorySnapshot(snap);
    showNotice(dir < 0 ? 'Undid last change.' : 'Redid change.', 'info');
  }
  updateUndoRedoButtons();
}

function performUndo() {
  stepHistory(-1);
}

function performRedo() {
  stepHistory(1);
}



function ensureSessionTabId() {
  if (!state.sessionTabId) {
    state.sessionTabId = `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }
  return state.sessionTabId;
}

function cancelSessionPersistTimer() {
  if (state.sessionPersistTimer !== null) {
    clearTimeout(state.sessionPersistTimer);
    state.sessionPersistTimer = null;
  }
}

function persistSessionNow() {
  cancelSessionPersistTimer();
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (!state.character) {
      sessionStorage.removeItem(SESSION_KEY);
      return;
    }
    const snap = buildSessionSnapshot({
      tabId: ensureSessionTabId(), character: state.character, preservedEnvelope: state.preservedEnvelope, isDirty: state.isDirty, activePage: state.activePage,
      fileName: state.currentFileName,
      hasHandle: Boolean(state.currentFileHandle),
      fileLastModified: state.currentFileLastModified,
      dropboxPath: state.currentDropboxPath,
      gdriveFileId: state.currentGDriveFileId,
      campaignCharId: state.currentCampaignCharId,
      campaignId: state.currentCampaignId,
      campaignVersion: state.currentCampaignVersion,
      readOnly: state.currentSheetReadOnly
    });
    if (snap) {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(snap));
      state.sessionQuotaWarned = false;
    }
  } catch {
    try {
      if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(SESSION_KEY);
    } catch { /* ignore */ }
    if (!state.sessionQuotaWarned) {
      state.sessionQuotaWarned = true;
      showNotice('Character is too large for browser tab-refresh recovery. Save your .5echar file before reloading.', 'warning');
    }
  }
}

function scheduleSessionPersist() {
  if (!state.character) return;
  cancelSessionPersistTimer();
  state.sessionPersistTimer = setTimeout(() => {
    state.sessionPersistTimer = null;
    persistSessionNow();
  }, 250);
}

function clearLinkedSource({ preserveStoredHandle = false } = {}) {
  state.currentFileHandle = null;
  state.currentFileName = '';
  state.currentFileLastModified = 0;
  state.currentDropboxPath = '';
  state.currentGDriveFileId = '';
  state.currentCampaignCharId = '';
  state.currentCampaignId = '';
  state.currentCampaignVersion = 0;
  state.currentSheetReadOnly = false;
  if (state.sessionTabId && !preserveStoredHandle) {
    idbDeleteHandle(state.sessionTabId);
  }
}

function setLinkedSource(link = {}) {
  clearLinkedSource({ preserveStoredHandle: Boolean(link.preserveStoredHandle) });
  state.currentFileName = link.fileName ? String(link.fileName) : '';
  state.currentFileLastModified = Number(link.lastModified) || 0;
  if (link.campaign && link.campaign.charId) {
    state.currentCampaignCharId = String(link.campaign.charId);
    state.currentCampaignId = link.campaign.campaignId ? String(link.campaign.campaignId) : '';
    state.currentCampaignVersion = Number(link.campaign.version) || 0;
    state.currentSheetReadOnly = Boolean(link.campaign.readOnly);
  } else if (link.dropboxPath) {
    state.currentDropboxPath = String(link.dropboxPath);
  } else if (link.gdriveFileId) {
    state.currentGDriveFileId = String(link.gdriveFileId);
  } else if (link.handle) {
    state.currentFileHandle = link.handle;
    idbPutHandle(ensureSessionTabId(), link.handle);
  }
}

function clearSessionState() {
  cancelSessionPersistTimer();
  state.sessionQuotaWarned = false;
  const prevTabId = state.sessionTabId;
  state.sessionTabId = '';
  clearLinkedSource({ preserveStoredHandle: true });
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(SESSION_KEY);
  } catch { /* ignore */ }
  if (prevTabId) idbDeleteHandle(prevTabId);
}


function openGuideView() {
  if (state.guideOpen) {
    const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
    return;
  }
  closeLiveEditors.forEach(fn => fn());
  closeAllInlineOverrides();
  if (state.character) pageLeavePruners.forEach(fn => fn(state.activePage));
  state.guideOpen = true;
  state.guidePrevTitle = document.title;
  document.body.classList.remove('is-sheet-view');
  $('startScreen').classList.add('hidden');
  $('sheetContainer').classList.add('hidden');
  $('guideView').classList.remove('hidden');
  const backLabel = state.character ? '← Back to Character' : '← Back to Start';
  $('btnCloseGuideTop').textContent = backLabel;
  $('btnCloseGuideBottom').textContent = backLabel;
  document.title = 'Guide — D&D 5e Character Sheet';
  window.scrollTo({ top: 0 });
  $('btnCloseGuideTop').focus();
}

function closeGuideView({ restoreFocus = true } = {}) {
  if (!state.guideOpen) return;
  state.guideOpen = false;
  $('guideView').classList.add('hidden');
  if (state.character) {
    $('sheetContainer').classList.remove('hidden');
    document.body.classList.add('is-sheet-view');
  } else {
    $('startScreen').classList.remove('hidden');
    document.body.classList.remove('is-sheet-view');
  }
  document.title = state.guidePrevTitle || 'D&D 5e Character Sheet';
  if (restoreFocus) $('btnFileMenu').focus();
}

function setActivePage(pageNum) {
  const prevPage = state.activePage;
  const nextPage = [1, 2, 3, 4, 5, 6].includes(pageNum) ? pageNum : 1;
  if (state.character && prevPage !== nextPage) {
    pageLeavePruners.forEach(fn => fn(prevPage));
  }
  if (state.guideOpen) closeGuideView({ restoreFocus: false });
  state.activePage = nextPage;
  $('page1View').classList.toggle('hidden', state.activePage !== 1);
  $('page2View').classList.toggle('hidden', state.activePage !== 2);
  $('page3View').classList.toggle('hidden', state.activePage !== 3);
  $('page4View').classList.toggle('hidden', state.activePage !== 4);
  $('page5View').classList.toggle('hidden', state.activePage !== 5);
  $('page6View').classList.toggle('hidden', state.activePage !== 6);
  document.querySelectorAll('.page-tab-btn').forEach(btn => {
    const isMatch = Number(btn.dataset.page) === state.activePage;
    btn.classList.toggle('active', isMatch);
    btn.setAttribute('aria-selected', isMatch ? 'true' : 'false');
  });
  if (state.character) scheduleSessionPersist();
}

function renderDetailImages() {
  const portrait = sanitizeImageDataUrl(state.character.details.portrait);
  const pImg = $('portraitImg');
  if (portrait) pImg.src = portrait;
  else pImg.removeAttribute('src');
  pImg.classList.toggle('hidden', !portrait);
  $('btnRemovePortrait').classList.toggle('hidden', !portrait);

  const symbol = sanitizeImageDataUrl(state.character.details.organizationSymbol);
  const sImg = $('symbolImg');
  if (symbol) sImg.src = symbol;
  else sImg.removeAttribute('src');
  sImg.classList.toggle('hidden', !symbol);
  $('symbolPlaceholder').classList.toggle('hidden', Boolean(symbol));
  $('btnRemoveSymbol').classList.toggle('hidden', !symbol);
}

function compressImageFile(file, maxDim, preferPng = false, callback, onError = null) {
  const reader = new FileReader();
  reader.onerror = () => {
    if (typeof onError === 'function') onError('Could not read that image file.');
  };
  reader.onload = ev => {
    const img = new Image();
    img.onerror = () => {
      if (typeof onError === 'function') onError('Could not load that image file. Try a PNG, JPG, or WebP image.');
    };
    img.onload = () => {
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const dataUrl = preferPng
        ? canvas.toDataURL('image/png')
        : canvas.toDataURL('image/jpeg', 0.82);
      callback(dataUrl);
    };
    img.src = String(ev.target.result || '');
  };
  reader.readAsDataURL(file);
}



function updateFileBadge() {
  const badge = $('fileBadge');
  if (!state.character) {
    badge.classList.add('hidden');
    return;
  }
  badge.classList.remove('hidden');
  if (state.currentCampaignCharId && state.currentFileName) {
    badge.textContent = state.currentSheetReadOnly
      ? `Campaign (Read-only): ${state.currentFileName}`
      : `Campaign: ${state.currentFileName}`;
    badge.title = state.currentSheetReadOnly
      ? 'Read-only campaign sheet — use Menu → Download Copy to keep your own file'
      : `Save (Ctrl+S) syncs "${state.currentFileName}" to your campaign server (v${state.currentCampaignVersion || 1})`;
  } else if (state.currentDropboxPath && state.currentFileName) {
    badge.textContent = `Dropbox: ${state.currentFileName}`;
    badge.title = `Save (Ctrl+S) will overwrite "${state.currentDropboxPath}" in your Dropbox App folder`;
  } else if (state.currentGDriveFileId && state.currentFileName) {
    badge.textContent = `Google Drive: ${state.currentFileName}`;
    badge.title = `Save (Ctrl+S) will overwrite "${state.currentFileName}" in your Google Drive`;
  } else if (state.currentFileHandle && state.currentFileName) {
    badge.textContent = state.currentFileName;
    badge.title = `Save (Ctrl+S) will overwrite "${state.currentFileName}" in place`;
  } else if (state.currentFileName) {
    badge.textContent = `${state.currentFileName} (copy)`;
    badge.title = 'Unlinked copy — Save will choose a file or download';
  } else {
    badge.textContent = 'Not linked';
    badge.title = 'Click Save (Ctrl+S) to choose a file to save to';
  }
}

function setDirty(dirty, savedLabel = '✓ Saved', opts = {}) {
  state.isDirty = Boolean(dirty);
  if (state.isDirty && !opts.skipRev) state.editRevision++;
  if (state.isDirty && state.character && !opts.skipHistory && !state.isApplyingHistory) {
    if (opts.immediate) {
      flushHistoryCommit();
    } else {
      scheduleHistoryCommit();
    }
  }
  if (state.character && !opts.skipSession) {
    if (opts.immediate || !state.isDirty) persistSessionNow();
    else scheduleSessionPersist();
  }
  const status = $('saveStatus');
  if (!state.character) {
    status.classList.add('hidden');
    return;
  }
  status.classList.remove('hidden');
  status.textContent = state.isDirty ? '● Unsaved changes' : savedLabel;
  status.classList.toggle('dirty', state.isDirty);
}

function showNotice(message, type = 'info', action = null) {
  const bar = $('noticeBar');
  const box = $('noticeBox');
  const textEl = $('noticeText');
  textEl.textContent = message;
  if (action && action.label && typeof action.onClick === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-xs btn-primary';
    btn.style.marginLeft = '10px';
    btn.textContent = action.label;
    btn.addEventListener('click', () => action.onClick());
    textEl.appendChild(btn);
  }
  box.className = `notice-box ${type === 'error' ? 'error' : type === 'info' ? 'info' : ''}`;
  bar.classList.remove('hidden');
}

function hideNotice() {
  $('noticeBar').classList.add('hidden');
}

function showStartError(message) {
  const el = $('startError');
  if (!message) {
    el.textContent = '';
    el.classList.add('hidden');
    return;
  }
  el.textContent = message;
  el.classList.remove('hidden');
}

/* -----------------------------------------------------------------------
   5. RESPONSIVE EQUAL-HEIGHT LAYOUT ENGINE (WIDE / CLASSIC / PORTRAIT / MOBILE)
   ----------------------------------------------------------------------- */

const LAYOUT_MEDIA_QUERIES = [
  '(max-width: 639px)',
  '(max-width: 899px)',
  '(min-width: 1200px) and (min-aspect-ratio: 6/5)',
  '(orientation: portrait)'
];

function detectLayoutMode() {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    if (window.matchMedia('(max-width: 639px)').matches) return 'mobile';
    if (window.matchMedia('(min-width: 1200px) and (min-aspect-ratio: 6/5)').matches) return 'wide';
    if (window.matchMedia('(max-width: 899px)').matches || window.innerHeight > window.innerWidth) return 'portrait';
    return 'classic';
  }
  const w = window.innerWidth;
  const h = window.innerHeight;
  if (w < 640) return 'mobile';
  // Wide landscape monitors get the 4-column no-scroll layout
  if (w >= 1200 && w / Math.max(1, h) >= 1.2) return 'wide';
  // Portrait tablets / tall windows horizontally condense to 2 columns
  if (h > w || w < 900) return 'portrait';
  // Classic 3-column 5e sheet proportions
  return 'classic';
}

function applyLayoutMode(forceMode = null) {
  const mode = forceMode || detectLayoutMode();
  if (mode === state.activeLayoutMode) return;
  state.activeLayoutMode = mode;

  const grid = $('mainGrid');
  grid.className = `main-grid mode-${mode}`;

  const slots = [$('colSlot0'), $('colSlot1'), $('colSlot2'), $('colSlot3')];
  const plan = LAYOUT_MAP[mode] || LAYOUT_MAP.classic;
  plan.forEach((secIds, i) => {
    const slot = slots[i];
    secIds.forEach(id => {
      const el = $(id);
      if (el && el.parentElement !== slot) slot.appendChild(el);
    });
  });
}

/* -----------------------------------------------------------------------
   6. DOM BUILDERS, RENDERING & PRINT MIRRORS
   ----------------------------------------------------------------------- */
function buildCreateAbilitiesGrid() {
  $('createAbilitiesGrid').innerHTML = ABILITIES.map(a => `
    <div class="create-ab-cell">
      <label for="newAb_${a.key}">${a.abbr}</label>
      <input type="number" id="newAb_${a.key}" min="1" max="30" value="10" data-new-ab="${a.key}" />
      <span class="create-ab-mod" id="newAbMod_${a.key}">+0</span>
    </div>
  `).join('');
}


let activeModalBackdrop = null;
const openModalBackdrops = new Set();
let modalTrapBound = false;
const FOCUSABLE_SELECTOR = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function syncModalScrollLock() {
  if (typeof document === 'undefined' || !document.body) return;
  for (const el of [...openModalBackdrops]) {
    if (!el || !el.isConnected || el.classList.contains('hidden')) openModalBackdrops.delete(el);
  }
  const hasOpen = openModalBackdrops.size > 0;
  const locked = document.body.classList.contains('modal-open');
  if (hasOpen && !locked) {
    const scrollbarW = typeof window !== 'undefined'
      ? Math.max(0, window.innerWidth - document.documentElement.clientWidth)
      : 0;
    document.body.style.paddingRight = scrollbarW > 0 ? `${scrollbarW}px` : '';
  } else if (!hasOpen && locked) {
    document.body.style.paddingRight = '';
  }
  document.documentElement.classList.toggle('modal-open', hasOpen);
  document.body.classList.toggle('modal-open', hasOpen);
}

function handleModalFocusTrap(e) {
  if (e.key !== 'Tab' || !activeModalBackdrop || activeModalBackdrop.classList.contains('hidden')) return;
  const focusable = Array.from(activeModalBackdrop.querySelectorAll(FOCUSABLE_SELECTOR))
    .filter(el => el.offsetParent !== null);
  if (focusable.length === 0) {
    e.preventDefault();
    return;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (e.shiftKey) {
    if (document.activeElement === first || !activeModalBackdrop.contains(document.activeElement)) {
      e.preventDefault();
      last.focus();
    }
  } else if (document.activeElement === last || !activeModalBackdrop.contains(document.activeElement)) {
    e.preventDefault();
    first.focus();
  }
}

function rememberAndFocusModal(backdrop, focusEl) {
  if (!modalTrapBound && typeof document !== 'undefined') {
    document.addEventListener('keydown', handleModalFocusTrap);
    modalTrapBound = true;
  }
  activeModalBackdrop = backdrop;
  openModalBackdrops.add(backdrop);
  syncModalScrollLock();
  if (document.activeElement && document.activeElement !== document.body && !backdrop.contains(document.activeElement)) {
    state.lastModalTrigger = document.activeElement;
  }
  requestAnimationFrame(() => {
    if (focusEl && !backdrop.classList.contains('hidden')) focusEl.focus();
  });
}

function restoreModalFocus(backdrop) {
  if (!backdrop || backdrop.classList.contains('hidden')) return;
  backdrop.classList.add('hidden');
  openModalBackdrops.delete(backdrop);
  if (activeModalBackdrop === backdrop) {
    const remaining = [...openModalBackdrops].filter(el => el && el.isConnected && !el.classList.contains('hidden'));
    activeModalBackdrop = remaining.length ? remaining[remaining.length - 1] : null;
  }
  syncModalScrollLock();
  const target = state.lastModalTrigger;
  state.lastModalTrigger = null;
  if (target && target.isConnected && typeof target.focus === 'function') {
    try { target.focus(); } catch { /* ignore */ }
  }
}


function syncDirtyAfterPrune() {
  flushHistoryCommit();
  setDirty(!history.isAtSaved(), '✓ Saved', { skipHistory: true, immediate: true });
}

export {
  updateUndoRedoButtons, cancelHistoryTimer, flushHistoryCommit, syncDirtyAfterPrune,
  performUndo, performRedo,
  ensureSessionTabId, persistSessionNow, scheduleSessionPersist, clearSessionState,
  clearLinkedSource, setLinkedSource,
  openGuideView, closeGuideView, setActivePage, renderDetailImages, compressImageFile,
  updateFileBadge, setDirty, showNotice, showUndoableNotice, hideNotice, showStartError,
  LAYOUT_MEDIA_QUERIES, applyLayoutMode, buildCreateAbilitiesGrid,
  rememberAndFocusModal, restoreModalFocus,
  syncDocumentTitle, completeSaveRevision, toggleModal, copyToClipboard,
  resetTransientUiState
};
