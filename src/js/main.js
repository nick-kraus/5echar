import {
  FORMAT_ID, SCHEMA_VERSION, APP_VERSION, PUBLIC_SHARE_URL, OFFLINE_APP_FILENAME,
  DROPBOX_APP_KEY, DROPBOX_TOKEN_KEY, DROPBOX_OAUTH_KEY, DROPBOX_AUTH_DB_NAME, DROPBOX_AUTH_STORE, DROPBOX_AUTH_RECORD_KEY,
  GDRIVE_CLIENT_ID, GDRIVE_SCOPE, GDRIVE_FOLDER_NAME, GDRIVE_TOKEN_KEY, GDRIVE_AUTH_DB_NAME, GDRIVE_AUTH_STORE, GDRIVE_AUTH_RECORD_KEY,
  ABILITIES, SKILLS, FORBIDDEN_KEYS,
  EXHAUSTION_EFFECTS, CONDITIONS, RESOURCE_RESET_LABELS, RESOURCE_PRESETS,
  MODIFIER_TARGET_GROUPS, MODIFIER_TARGETS,
  XP_THRESHOLDS, COMPANION_KINDS,
  DICE_LOG_MAX, ROLL_TOAST_MS, HISTORY_DEBOUNCE_MS,
  SESSION_KEY, HANDLE_DB_NAME, HANDLE_STORE,
  LAYOUT_MAP, MAX_SHARE_DECOMPRESSED_BYTES
} from './constants.js';
import {
  fmtMod, escHtml, deepClone, isPlainObject, toNum, toNullableNum, slugify, isTextEditingElement, $
} from './utils.js';
import {
  formatMarkdownInline, renderMarkdownLine, renderMarkdown, toggleMarkdownTaskLine, getNoteExcerpt
} from './markdown.js';
import {
  getModifierTargetLabel, normalizeModifierEntry, makeUniqueModId,
  formatModPartValue, applyModList, applySpeedModifiers,
  normalizeResourceEntry, makeUniqueResourceId, resetResourcesForRest,
  parseHitDicePool, formatHitDicePool, computeLongRestHitDiceRecovery,
  getXpProgress, computeTotalGp, applyDamageToHp, computeEffectiveHpMax,
  applyHealingToHp, applyDeathSaveRoll, doubleDamageDice, getRollStatusHints,
  normalizeCompanionEntry, makeUniqueCompanionId,
  createDefaultStatus, computeStatusEffects,
  parseBonusString, extractDamageFormula, rollDiceFormula
} from './rules.js';
import {
  normalizeNoteEntry, makeUniqueNoteId, editDistanceBounded,
  fuzzyFieldTokenScore, scoreNoteMatch, matchesNoteFilter,
  findNoteByWikilink, crc32Bytes, buildZipBytes, buildNotesZip,
  serializeNoteToMarkdown, makeNoteSlug
} from './notes.js';
import {
  MIGRATIONS, createDefaultSpellcasting, createDefaultCharacter,
  normalizeCharacter, migrateEnvelope, parseAndLoadJsonText, serializeEnvelope,
  computePreparedSummary, matchesSpellFilter, getAvailableCastSlots
} from './model.js';
import { computeDerived, getBreakdownEntry } from './derived.js';
import {
  createHistoryManager, buildSessionSnapshot, parseSessionSnapshot,
  idbOpenHandleDb, idbPutHandle, idbGetHandle, idbDeleteHandle,
  isValidOfflineHtml, resolveOfflineAppHtml, ensureReadWritePermission, writeToHandle
} from './storage.js';
import {
  stripImagesForShare, bytesToBase64Url, base64UrlToBytes,
  encodeShareFragment, decodeShareFragment, canShareCharacterFile,
  buildShareLinkPayloads, getShareBaseUrl
} from './share.js';
import {
  encodeDropboxApiArg, normalizeDropboxPath, isDropboxSupportedOrigin,
  getDropboxRedirectUri, buildDropboxAuthorizeUrl, parseDropboxAuthStorage,
  generatePkceVerifier, computePkceChallenge,
  normalizeGDriveFileName, buildGDriveMultipartBody, parseGDriveAuthStorage, isGDriveTokenValid
} from './cloud-helpers.js';

let activeSharePayloads = null;

const INITIAL_DOCUMENT_HTML =
  typeof document !== 'undefined' && document.documentElement && typeof document.documentElement.outerHTML === 'string'
    ? '<!DOCTYPE html>\n' + document.documentElement.outerHTML
    : '';

/* -----------------------------------------------------------------------
   1. SCHEMA CONSTANTS & 5E REFERENCE DATA
   ----------------------------------------------------------------------- */
/* -----------------------------------------------------------------------
   2. VERSIONED JSON ENGINE (BACKWARD MIGRATIONS + FORWARD PRESERVATION)
   ----------------------------------------------------------------------- */
// Sequential schema migrations:
// v1 -> v2: converts className + level to classes[]
// v2 -> v3: adds details object for Page 2 fields
// v3 -> v4: adds spellcasting object for Page 3 fields


const SUPPORTS_FS_OPEN = typeof window !== 'undefined' && typeof window.showOpenFilePicker === 'function';
const SUPPORTS_FS_SAVE = typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function';

let character = null;
let preservedEnvelope = null;
let currentFileHandle = null;
let currentFileName = '';
let currentDropboxPath = '';
let currentGDriveFileId = '';
let currentFileLastModified = 0;
let sessionTabId = '';
let isDirty = false;
let activeLayoutMode = null;
let activePage = 1;
let guideOpen = false;
let guidePrevTitle = 'D&D 5e Character Sheet';

/* -----------------------------------------------------------------------
   4b. UNDO / REDO HISTORY ENGINE (IN-MEMORY, DEBOUNCED TYPING)
   ----------------------------------------------------------------------- */
let diceMode = 'normal';
let diceLog = [];
let rollToastTimer = null;

function clearRollToast() {
  if (rollToastTimer !== null) {
    clearTimeout(rollToastTimer);
    rollToastTimer = null;
  }
  const stack = $('rollToastStack');
  if (stack) stack.innerHTML = '';
}

function scheduleToastDismiss(el) {
  if (rollToastTimer !== null) clearTimeout(rollToastTimer);
  rollToastTimer = setTimeout(() => {
    rollToastTimer = null;
    el.classList.add('fade-out');
    setTimeout(() => { if (el.parentNode) el.remove(); }, 230);
  }, ROLL_TOAST_MS);
}

function showRollToast(entries, errorMsg = null, opts = {}) {
  const stack = $('rollToastStack');
  if (!stack) return;
  clearRollToast();

  const toast = document.createElement('div');
  toast.className = `roll-toast${errorMsg ? ' error' : ''}`;
  toast.setAttribute('role', 'status');
  toast.title = 'Click to open Dice Roller & full log';

  if (errorMsg) {
    toast.innerHTML = `
      <div class="roll-toast-label">Dice Roll Error</div>
      <div class="roll-toast-detail">${escHtml(errorMsg)}</div>
    `;
  } else {
    const rowsHtml = entries.map(entry => {
      const badge = entry.crit === 'nat20'
        ? '<span class="dice-badge nat20">Nat 20</span>'
        : entry.crit === 'nat1'
          ? '<span class="dice-badge nat1">Nat 1</span>'
          : '';
      const hintHtml = Array.isArray(entry.hints) && entry.hints.length
        ? `<div class="roll-hint-note">⚠ ${escHtml(entry.hints.join(' · '))}</div>`
        : '';
      const outcomeHtml = entry.outcome
        ? `<div class="roll-hint-note" style="color:${entry.crit === 'nat20' ? '#6ee7a0' : '#f4c76b'};">${escHtml(entry.outcome)}</div>`
        : '';
      return `
        <div class="roll-toast-row">
          <div class="roll-toast-meta">
            <div class="roll-toast-label">${escHtml(entry.label)}${badge}</div>
            <div class="roll-toast-detail">${formatRollDetailHtml(entry)}</div>
            ${outcomeHtml}${hintHtml}
          </div>
          <div class="roll-toast-total${entry.crit ? ` ${entry.crit}` : ''}">${entry.total}</div>
        </div>
      `;
    }).join('');
    toast.innerHTML = `${rowsHtml}<div class="roll-toast-hint">Click for history</div>`;

    if (opts.critAction) {
      const critBtn = document.createElement('button');
      critBtn.type = 'button';
      critBtn.className = 'roll-crit-btn';
      critBtn.textContent = `Roll Crit Damage (${opts.critAction.formula})`;
      critBtn.addEventListener('click', ev => {
        ev.stopPropagation();
        executeRoll(opts.critAction.formula, `${opts.critAction.name} — Crit Damage`, { ignoreMode: true, openDrawer: false });
      });
      toast.insertBefore(critBtn, toast.lastElementChild);
    }
  }

  toast.addEventListener('click', () => {
    clearRollToast();
    setDiceDrawerOpen(true);
  });
  toast.addEventListener('mouseenter', () => {
    if (rollToastTimer !== null) {
      clearTimeout(rollToastTimer);
      rollToastTimer = null;
    }
  });
  toast.addEventListener('mouseleave', () => scheduleToastDismiss(toast));

  stack.appendChild(toast);
  scheduleToastDismiss(toast);
}

function formatRollDetailHtml(entry) {
  const parts = [];
  entry.terms.forEach((t, idx) => {
    if (t.kind === 'mod') {
      if (t.value === 0 && entry.terms.length > 1) return;
      const signStr = t.value >= 0 ? (idx > 0 ? ' + ' : '') : (idx > 0 ? ' − ' : '−');
      parts.push(`${signStr}${Math.abs(t.value)}`);
    } else {
      const prefix = idx > 0 ? (t.sign < 0 ? ' − ' : ' + ') : (t.sign < 0 ? '−' : '');
      const vals = [];
      t.kept.forEach(v => vals.push(`<strong>${v}</strong>`));
      t.dropped.forEach(v => vals.push(`<span class="dice-dropped">${v}</span>`));
      parts.push(`${prefix}[${vals.join(', ')}]`);
    }
  });
  const modeTag = entry.appliedMode === 'adv' ? ' (Adv)' : entry.appliedMode === 'dis' ? ' (Dis)' : '';
  return `${escHtml(entry.formula)}${modeTag}: ${parts.join('')}`;
}

function setDiceDrawerOpen(open) {
  const drawer = $('diceDrawer');
  const btn = $('btnDiceDrawer');
  if (!drawer || !btn) return;
  drawer.classList.toggle('hidden', !open);
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) clearRollToast();
}

function setDiceMode(mode) {
  diceMode = mode === 'adv' || mode === 'dis' ? mode : 'normal';
  document.querySelectorAll('.dice-mode-btn').forEach(btn => {
    const active = btn.dataset.diceMode === diceMode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}

function renderDiceLog() {
  const latestEl = $('diceLatest');
  const logEl = $('diceLog');
  if (!latestEl || !logEl) return;

  if (diceLog.length === 0) {
    latestEl.classList.add('hidden');
    logEl.innerHTML = '<div class="dice-log-empty">Click a die, enter a formula, or click any ability, save, skill, attack, or spell attack on the sheet.</div>';
    return;
  }

  const latest = diceLog[0];
  latestEl.classList.remove('hidden');
  const badge = latest.crit === 'nat20'
    ? '<span class="dice-badge nat20">Nat 20</span>'
    : latest.crit === 'nat1'
      ? '<span class="dice-badge nat1">Nat 1</span>'
      : '';
  $('diceLatestLabel').innerHTML = `${escHtml(latest.label)}${badge}`;
  const totalEl = $('diceLatestTotal');
  totalEl.textContent = String(latest.total);
  totalEl.className = `dice-latest-total${latest.crit ? ` ${latest.crit}` : ''}`;
  $('diceLatestDetail').innerHTML =
    formatRollDetailHtml(latest) +
    (latest.outcome ? `<div class="roll-hint-note">${escHtml(latest.outcome)}</div>` : '') +
    (Array.isArray(latest.hints) && latest.hints.length
      ? `<div class="roll-hint-note">⚠ ${escHtml(latest.hints.join(' · '))}</div>`
      : '');

  // Optional 1-click Crit Damage button right inside the Dice Drawer spotlight
  const oldCrit = document.getElementById('diceLatestCritBtn');
  if (oldCrit) oldCrit.remove();
  if (latest.critAction) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'diceLatestCritBtn';
    btn.className = 'roll-crit-btn';
    btn.textContent = `Roll Crit Damage (${latest.critAction.formula})`;
    btn.addEventListener('click', () => {
      executeRoll(latest.critAction.formula, `${latest.critAction.name} — Crit Damage`, { ignoreMode: true, openDrawer: true });
    });
    $('diceLatest').appendChild(btn);
  }

  logEl.innerHTML = diceLog.map(entry => {
    const b = entry.crit === 'nat20'
      ? '<span class="dice-badge nat20">20</span>'
      : entry.crit === 'nat1'
        ? '<span class="dice-badge nat1">1</span>'
        : '';
    const h = Array.isArray(entry.hints) && entry.hints.length
      ? `<div class="roll-hint-note">⚠ ${escHtml(entry.hints.join(' · '))}</div>`
      : '';
    const o = entry.outcome
      ? `<div class="roll-hint-note">${escHtml(entry.outcome)}</div>`
      : '';
    return `
      <div class="dice-log-item">
        <div class="dice-log-meta">
          <div class="dice-log-title">${escHtml(entry.label)}${b}</div>
          <div class="dice-log-sub">${formatRollDetailHtml(entry)}</div>
          ${o}${h}
        </div>
        <div class="dice-log-total${entry.crit ? ` ${entry.crit}` : ''}">${entry.total}</div>
      </div>
    `;
  }).join('');
}

function showDiceError(msg) {
  const el = $('diceError');
  if (!el) return;
  if (!msg) {
    el.textContent = '';
    el.classList.add('hidden');
    return;
  }
  el.textContent = msg;
  el.classList.remove('hidden');
}

function executeRoll(formula, label = '', opts = {}) {
  const openDrawer = opts.openDrawer !== false;
  const notify = opts.notify !== false;
  try {
    showDiceError('');
    const entry = rollDiceFormula(formula, {
      mode: opts.ignoreMode ? 'normal' : diceMode,
      label
    });
    if (Array.isArray(opts.hints) && opts.hints.length) entry.hints = opts.hints;
    if (opts.outcome) entry.outcome = opts.outcome;
    if (opts.critAction) entry.critAction = opts.critAction;
    diceLog.unshift(entry);
    if (diceLog.length > DICE_LOG_MAX) diceLog.length = DICE_LOG_MAX;
    renderDiceLog();
    const drawerOpen = !$('diceDrawer').classList.contains('hidden');
    if (openDrawer) {
      setDiceDrawerOpen(true);
    } else if (notify && !drawerOpen) {
      showRollToast([entry], null, { critAction: opts.critAction });
    }
    return entry;
  } catch (err) {
    const drawerOpen = !$('diceDrawer').classList.contains('hidden');
    if (openDrawer || drawerOpen) {
      setDiceDrawerOpen(true);
      showDiceError(err.message);
    } else if (notify) {
      showRollToast([], err.message);
    }
    return null;
  }
}

function rollD20Check(label, bonus, opts = {}) {
  const mod = Math.round(toNum(bonus, 0));
  const formula = mod === 0 ? '1d20' : `1d20${mod > 0 ? '+' : ''}${mod}`;
  const hints = opts.rollKind && character
    ? getRollStatusHints(character.status, opts.rollKind, opts.abilityKey || null)
    : [];
  return executeRoll(formula, label, { openDrawer: false, hints });
}

function rollAttackRow(atk) {
  if (!atk) return;
  const name = (atk.name || 'Attack').trim();
  const atkBonus = parseBonusString(atk.atkBonus);
  const dmgFormula = extractDamageFormula(atk.damageType);
  const drawerOpen = !$('diceDrawer').classList.contains('hidden');
  if (atkBonus === null && !dmgFormula) {
    const msg = `No rollable bonus or damage dice found for "${name}".`;
    if (drawerOpen) {
      showDiceError(msg);
    } else {
      showRollToast([], msg);
    }
    return;
  }
  // Roll damage first so attack appears above it in both Session Log and toast
  const rolled = [];
  let critAction = null;
  if (dmgFormula) {
    const dmgEntry = executeRoll(dmgFormula, `${name} — Damage`, { ignoreMode: true, openDrawer: false, notify: false });
    if (dmgEntry) rolled.unshift(dmgEntry);
  }
  if (atkBonus !== null) {
    const mod = Math.round(toNum(atkBonus, 0));
    const formula = mod === 0 ? '1d20' : `1d20${mod > 0 ? '+' : ''}${mod}`;
    const hints = character ? getRollStatusHints(character.status, 'attack') : [];
    const atkEntry = executeRoll(formula, `${name} — Attack`, { openDrawer: false, notify: false, hints });
    if (atkEntry) {
      if (atkEntry.crit === 'nat20' && dmgFormula) {
        const doubled = doubleDamageDice(dmgFormula);
        if (doubled) {
          critAction = { name, formula: doubled };
          atkEntry.critAction = critAction;
          renderDiceLog();
        }
      }
      rolled.unshift(atkEntry);
    }
  }
  if (rolled.length && !drawerOpen) {
    showRollToast(rolled, null, { critAction });
  }
}

const history = createHistoryManager(50);
let historyTimer = null;
let isApplyingHistory = false;
let saveInFlight = false;
let editRevision = 0;

function updateUndoRedoButtons() {
  const undoBtn = $('btnUndo');
  const redoBtn = $('btnRedo');
  if (!undoBtn || !redoBtn) return;
  undoBtn.disabled = !character || !history.canUndo();
  redoBtn.disabled = !character || !history.canRedo();
}

function cancelHistoryTimer() {
  if (historyTimer !== null) {
    clearTimeout(historyTimer);
    historyTimer = null;
  }
}

function flushHistoryCommit() {
  cancelHistoryTimer();
  if (!character || isApplyingHistory) return;
  history.commit(character);
  updateUndoRedoButtons();
}

function scheduleHistoryCommit() {
  if (!character || isApplyingHistory) return;
  cancelHistoryTimer();
  historyTimer = setTimeout(() => {
    historyTimer = null;
    if (!character || isApplyingHistory) return;
    history.commit(character);
    updateUndoRedoButtons();
  }, HISTORY_DEBOUNCE_MS);
}

function pruneExpandedSpells() {
  if (!character) {
    expandedSpells.clear();
    return;
  }
  for (const key of [...expandedSpells]) {
    const [lvlStr, idxStr] = key.split(':');
    const lvl = Number(lvlStr);
    const idx = Number(idxStr);
    const list = lvl === 0
      ? character.spellcasting.cantrips
      : character.spellcasting.levels[String(lvl)]?.spells;
    if (!Array.isArray(list) || idx < 0 || idx >= list.length) {
      expandedSpells.delete(key);
    }
  }
}

function applyHistorySnapshot(nextChar) {
  if (!nextChar) return;
  isApplyingHistory = true;
  editRevision++;
  try {
    character = nextChar;
    pruneExpandedSpells();
    populateSheetInputs();
    document.title = character.name
      ? `${character.name} — D&D 5e Character Sheet`
      : 'D&D 5e Character Sheet';
    if (history.isAtSaved()) {
      setDirty(false, '✓ Saved', { skipHistory: true });
    } else {
      setDirty(true, undefined, { skipHistory: true });
    }
    updateUndoRedoButtons();
  } finally {
    isApplyingHistory = false;
  }
}

function performUndo() {
  if (!character) return;
  closeLiveEditors.forEach(fn => fn());
  flushHistoryCommit();
  const prev = history.undo();
  if (prev) {
    applyHistorySnapshot(prev);
    showNotice('Undid last change.', 'info');
  }
  updateUndoRedoButtons();
}

function performRedo() {
  if (!character) return;
  closeLiveEditors.forEach(fn => fn());
  flushHistoryCommit();
  const next = history.redo();
  if (next) {
    applyHistorySnapshot(next);
    showNotice('Redid change.', 'info');
  }
  updateUndoRedoButtons();
}


/* -----------------------------------------------------------------------
   4d. REFRESH SURVIVAL (TAB-SCOPED sessionStorage + IndexedDB HANDLE ONLY)
   ----------------------------------------------------------------------- */
let sessionPersistTimer = null;
let sessionQuotaWarned = false;

function ensureSessionTabId() {
  if (!sessionTabId) {
    sessionTabId = `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }
  return sessionTabId;
}

function cancelSessionPersistTimer() {
  if (sessionPersistTimer !== null) {
    clearTimeout(sessionPersistTimer);
    sessionPersistTimer = null;
  }
}

function persistSessionNow() {
  cancelSessionPersistTimer();
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (!character) {
      sessionStorage.removeItem(SESSION_KEY);
      return;
    }
    const snap = buildSessionSnapshot({
      tabId: ensureSessionTabId(),
      character,
      preservedEnvelope,
      isDirty,
      activePage,
      fileName: currentFileName,
      hasHandle: Boolean(currentFileHandle),
      fileLastModified: currentFileLastModified,
      dropboxPath: currentDropboxPath,
      gdriveFileId: currentGDriveFileId
    });
    if (snap) {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(snap));
      sessionQuotaWarned = false;
    }
  } catch {
    try {
      if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(SESSION_KEY);
    } catch { /* ignore */ }
    if (!sessionQuotaWarned) {
      sessionQuotaWarned = true;
      showNotice('Character is too large for browser tab-refresh recovery. Save your .5echar file before reloading.', 'warning');
    }
  }
}

function scheduleSessionPersist() {
  if (!character) return;
  cancelSessionPersistTimer();
  sessionPersistTimer = setTimeout(() => {
    sessionPersistTimer = null;
    persistSessionNow();
  }, 250);
}

function clearSessionState() {
  cancelSessionPersistTimer();
  sessionQuotaWarned = false;
  const prevTabId = sessionTabId;
  sessionTabId = '';
  currentFileLastModified = 0;
  currentDropboxPath = '';
  currentGDriveFileId = '';
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(SESSION_KEY);
  } catch { /* ignore */ }
  if (prevTabId) idbDeleteHandle(prevTabId);
}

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
        `Restored "${character?.name || 'Unnamed'}". Reconnect "${currentFileName || 'your file'}" to check for updates and enable in-place Save.`,
        'info',
        {
          label: 'Reconnect file',
          onClick: () => checkHandleForUpdates(handle, savedLastMod, isDirty, true)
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
      currentFileLastModified = diskMod || currentFileLastModified;
      currentFileHandle = handle;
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

    sessionTabId = saved.tabId || ensureSessionTabId();
    applyLoadedJson(saved.rawEnvelope, null, saved.fileName, saved.fileLastModified, {
      preserveStoredHandle: true,
      dropboxPath: saved.dropboxPath || '',
      gdriveFileId: saved.gdriveFileId || ''
    });
    if (!character) return false;

    setActivePage(saved.activePage);
    if (saved.isDirty) {
      history.reset(character, false);
      setDirty(true, undefined, { skipHistory: true });
    } else {
      history.reset(character, true);
      setDirty(false, '✓ Restored');
    }
    persistSessionNow();

    if (saved.hasHandle) {
      const handle = await idbGetHandle(sessionTabId);
      if (handle) {
        currentFileHandle = handle;
        updateFileBadge();
        await checkHandleForUpdates(handle, saved.fileLastModified, saved.isDirty, false);
      }
    }
    return true;
  } catch {
    return false;
  }
}

function openGuideView() {
  if (guideOpen) {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }
  closeLiveEditors.forEach(fn => fn());
  closeAllInlineOverrides();
  guideOpen = true;
  guidePrevTitle = document.title;
  $('startScreen').classList.add('hidden');
  $('sheetContainer').classList.add('hidden');
  $('guideView').classList.remove('hidden');
  const backLabel = character ? '← Back to Character' : '← Back to Start';
  $('btnCloseGuideTop').textContent = backLabel;
  $('btnCloseGuideBottom').textContent = backLabel;
  document.title = 'Guide — D&D 5e Character Sheet';
  window.scrollTo({ top: 0 });
  $('btnCloseGuideTop').focus();
}

function closeGuideView({ restoreFocus = true } = {}) {
  if (!guideOpen) return;
  guideOpen = false;
  $('guideView').classList.add('hidden');
  if (character) {
    $('sheetContainer').classList.remove('hidden');
  } else {
    $('startScreen').classList.remove('hidden');
  }
  document.title = guidePrevTitle || 'D&D 5e Character Sheet';
  if (restoreFocus) $('btnFileMenu').focus();
}

function setActivePage(pageNum) {
  if (guideOpen) closeGuideView({ restoreFocus: false });
  activePage = [1, 2, 3, 4, 5].includes(pageNum) ? pageNum : 1;
  $('page1View').classList.toggle('hidden', activePage !== 1);
  $('page2View').classList.toggle('hidden', activePage !== 2);
  $('page3View').classList.toggle('hidden', activePage !== 3);
  $('page4View').classList.toggle('hidden', activePage !== 4);
  $('page5View').classList.toggle('hidden', activePage !== 5);
  document.querySelectorAll('.page-tab-btn').forEach(btn => {
    const isMatch = Number(btn.dataset.page) === activePage;
    btn.classList.toggle('active', isMatch);
    btn.setAttribute('aria-selected', isMatch ? 'true' : 'false');
  });
  if (character) scheduleSessionPersist();
}

function renderDetailImages() {
  const portrait = character.details.portrait || '';
  const pImg = $('portraitImg');
  if (portrait) pImg.src = portrait;
  else pImg.removeAttribute('src');
  pImg.classList.toggle('hidden', !portrait);
  $('btnRemovePortrait').classList.toggle('hidden', !portrait);

  const symbol = character.details.organizationSymbol || '';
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
  if (!character) {
    badge.classList.add('hidden');
    return;
  }
  badge.classList.remove('hidden');
  if (currentDropboxPath && currentFileName) {
    badge.textContent = `Dropbox: ${currentFileName}`;
    badge.title = `Save (Ctrl+S) will overwrite "${currentDropboxPath}" in your Dropbox App folder`;
  } else if (currentGDriveFileId && currentFileName) {
    badge.textContent = `Google Drive: ${currentFileName}`;
    badge.title = `Save (Ctrl+S) will overwrite "${currentFileName}" in your Google Drive`;
  } else if (currentFileHandle && currentFileName) {
    badge.textContent = currentFileName;
    badge.title = `Save (Ctrl+S) will overwrite "${currentFileName}" in place`;
  } else if (currentFileName) {
    badge.textContent = `${currentFileName} (copy)`;
    badge.title = 'Unlinked copy — Save will choose a file or download';
  } else {
    badge.textContent = 'Not linked';
    badge.title = 'Click Save (Ctrl+S) to choose a file to save to';
  }
}

function setDirty(dirty, savedLabel = '✓ Saved', opts = {}) {
  isDirty = Boolean(dirty);
  if (isDirty && !opts.skipRev) editRevision++;
  if (isDirty && character && !opts.skipHistory && !isApplyingHistory) {
    if (opts.immediate) {
      flushHistoryCommit();
    } else {
      scheduleHistoryCommit();
    }
  }
  if (character && !opts.skipSession) {
    if (opts.immediate || !isDirty) persistSessionNow();
    else scheduleSessionPersist();
  }
  const status = $('saveStatus');
  if (!character) {
    status.classList.add('hidden');
    return;
  }
  status.classList.remove('hidden');
  status.textContent = isDirty ? '● Unsaved changes' : savedLabel;
  status.classList.toggle('dirty', isDirty);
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

function detectLayoutMode() {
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
  if (mode === activeLayoutMode) return;
  activeLayoutMode = mode;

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

function buildStaticSheetLists() {
  const d20Hint = '<svg class="ico-d20 roll-hint-ico no-print" aria-hidden="true"><use href="#ico-d20"/></svg>';
  $('abilitiesStrip').innerHTML = ABILITIES.map(a => `
    <div class="ability-card">
      <span class="ability-name">${a.name}</span>
      <button type="button" class="ability-mod roll-trigger" id="mod_${a.key}" data-roll-ability="${a.key}" title="Click to roll ${a.name} check"><span id="modVal_${a.key}">+0</span>${d20Hint}</button>
      <div class="ability-score-oval">
        <input type="number" id="score_${a.key}" min="1" max="30" value="10" data-ability="${a.key}" aria-label="${a.name} score" />
        <button type="button" class="ability-score-eff mod-eff-display hidden" id="scoreEffective_${a.key}" data-ability-eff="${a.key}" aria-label="Effective ${a.name} score"></button>
      </div>
    </div>
  `).join('');

  $('savingThrowsList').innerHTML = ABILITIES.map(a => `
    <div class="prof-row">
      <button type="button" class="prof-dot" id="saveDot_${a.key}" data-save-toggle="${a.key}" data-level="0" aria-label="Toggle ${a.name} saving throw proficiency"></button>
      <button type="button" class="prof-total prof-total-btn" id="saveTotal_${a.key}" data-save-override-toggle="${a.key}" title="Click to manually override ${a.name} saving throw">+0</button>
      <span class="inline-override prof-override hidden no-print" id="saveOverrideWrap_${a.key}">
        <input type="number" id="fieldSaveOverride_${a.key}" data-save-override-input="${a.key}" placeholder="Auto" aria-label="${a.name} saving throw override" />
        <button type="button" class="btn btn-xs btn-ghost" data-save-reset="${a.key}" title="Reset ${a.name} saving throw to auto">↺</button>
      </span>
      <span class="prof-name">${a.name}</span>
      <button type="button" class="prof-d20-btn no-print" data-roll-save="${a.key}" title="Roll ${a.name} saving throw" aria-label="Roll ${a.name} saving throw">${d20Hint}</button>
    </div>
  `).join('');

  $('skillsList').innerHTML = SKILLS.map(s => {
    const abLabel = s.ability.charAt(0).toUpperCase() + s.ability.slice(1);
    return `
      <div class="prof-row">
        <button type="button" class="prof-dot" id="skillDot_${s.key}" data-skill-cycle="${s.key}" data-level="0" aria-label="Cycle ${s.name} proficiency" title="Click to cycle: None → Proficient → Expertise"></button>
        <button type="button" class="prof-total prof-total-btn" id="skillTotal_${s.key}" data-skill-override-toggle="${s.key}" title="Click to manually override ${s.name}">+0</button>
        <span class="inline-override prof-override hidden no-print" id="skillOverrideWrap_${s.key}">
          <input type="number" id="fieldSkillOverride_${s.key}" data-skill-override-input="${s.key}" placeholder="Auto" aria-label="${s.name} override" />
          <button type="button" class="btn btn-xs btn-ghost" data-skill-reset="${s.key}" title="Reset ${s.name} to auto">↺</button>
        </span>
        <span class="prof-name">${s.name} <span class="prof-ability">(${abLabel})</span></span>
        <button type="button" class="prof-d20-btn no-print" data-roll-skill="${s.key}" title="Roll ${s.name}" aria-label="Roll ${s.name}">${d20Hint}</button>
      </div>
    `;
  }).join('');

  $('deathSuccessPips').innerHTML = [1, 2, 3].map(n =>
    `<button type="button" class="death-pip success" data-death-succ="${n}" aria-label="Death save success ${n}"></button>`
  ).join('');
  $('deathFailurePips').innerHTML = [1, 2, 3].map(n =>
    `<button type="button" class="death-pip failure" data-death-fail="${n}" aria-label="Death save failure ${n}"></button>`
  ).join('');
}

const closeLiveEditors = [];

function renderMirrorDiv(div) {
  const src = $(div.dataset.mirrorFor);
  if (!src) return;
  const val = src.value || '';
  if (!val.trim()) {
    const ph = src.getAttribute('placeholder') || 'Click to edit (Markdown supported)';
    div.innerHTML = `<span class="md-placeholder">${escHtml(ph)}</span>`;
  } else {
    div.innerHTML = renderMarkdown(val, true);
  }
}

function syncPrintMirrors() {
  closeLiveEditors.forEach(fn => fn());
  document.querySelectorAll('.print-mirror[data-mirror-for]').forEach(renderMirrorDiv);
  renderNotesPrintList();
}

function autoSizeLineInput(inp) {
  inp.style.height = 'auto';
  inp.style.height = `${Math.max(inp.scrollHeight, 18)}px`;
}

function initMarkdownFields() {
  document.querySelectorAll('.print-mirror[data-mirror-for]').forEach(div => {
    const id = div.dataset.mirrorFor;
    const ta = $(id);
    if (!ta) return;

    const isCompact = ['fieldTraits', 'fieldIdeals', 'fieldBonds', 'fieldFlaws'].includes(id);
    if (isCompact) div.classList.add('md-compact');
    div.setAttribute('tabindex', '0');
    div.setAttribute('role', 'textbox');
    div.setAttribute('aria-multiline', 'true');
    div.title = 'Click any line to edit (Live Preview: only the active line shows raw Markdown)';
    ta.classList.add('md-source-hidden');

    // Per-field Obsidian-style live editor container
    const editor = document.createElement('div');
    editor.className = `md-live-editor hidden no-print${isCompact ? ' md-compact' : ''}`;
    div.parentNode.insertBefore(editor, div);

    let isOpen = false;
    let lines = [''];
    let activeIdx = 0;
    let switching = false;

    const syncToSource = () => {
      const joined = lines.join('\n');
      if (ta.value !== joined) {
        ta.value = joined;
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      }
    };

    const closeEditor = () => {
      if (!isOpen) return;
      isOpen = false;
      switching = false;
      editor.classList.add('hidden');
      editor.innerHTML = '';
      div.classList.remove('hidden');
      renderMirrorDiv(div);
    };
    closeLiveEditors.push(closeEditor);

    const renderLive = (focusLineIdx, cursorPos = null) => {
      activeIdx = Math.max(0, Math.min(lines.length - 1, focusLineIdx));
      editor.innerHTML = '';

      lines.forEach((lineText, idx) => {
        if (idx === activeIdx) {
          const inp = document.createElement('textarea');
          inp.className = 'md-live-input';
          inp.rows = 1;
          inp.value = lineText;
          inp.setAttribute('aria-label', `${id} line ${idx + 1}`);
          inp.spellcheck = true;

          inp.addEventListener('input', () => {
            lines[idx] = inp.value;
            autoSizeLineInput(inp);
            syncToSource();
          });

          inp.addEventListener('paste', e => {
            const text = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
            if (!text || !/[\r\n]/.test(text)) return;
            e.preventDefault();
            const start = inp.selectionStart;
            const end = inp.selectionEnd;
            const before = lines[idx].slice(0, start);
            const after = lines[idx].slice(end);
            const pasted = text.replace(/\r\n?/g, '\n').split('\n');
            pasted[0] = before + pasted[0];
            const lastCursor = pasted[pasted.length - 1].length;
            pasted[pasted.length - 1] += after;
            lines.splice(idx, 1, ...pasted);
            syncToSource();
            renderLive(idx + pasted.length - 1, lastCursor);
          });

          inp.addEventListener('keydown', e => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              closeEditor();
              return;
            }
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              const pos = inp.selectionStart;
              const end = inp.selectionEnd;
              const before = lines[idx].slice(0, pos);
              const after = lines[idx].slice(end);

              // Auto-continue task, list, or quote prefixes like Obsidian
              const taskPrefix = before.match(/^(\s*[-*•]\s+\[)[ xX](\]\s+)(.*)$/);
              const ulPrefix = before.match(/^(\s*[-*•]\s+)(.*)$/);
              const olPrefix = before.match(/^(\s*)(\d+)([.)]\s+)(.*)$/);
              const qtPrefix = before.match(/^(\s*>\s+)(.*)$/);

              if (taskPrefix && !taskPrefix[3].trim() && !after.trim()) {
                lines[idx] = '';
                syncToSource();
                renderLive(idx, 0);
                return;
              }
              if (ulPrefix && !ulPrefix[2].trim() && !after.trim()) {
                lines[idx] = '';
                syncToSource();
                renderLive(idx, 0);
                return;
              }
              if (olPrefix && !olPrefix[4].trim() && !after.trim()) {
                lines[idx] = '';
                syncToSource();
                renderLive(idx, 0);
                return;
              }
              if (qtPrefix && !qtPrefix[2].trim() && !after.trim()) {
                lines[idx] = '';
                syncToSource();
                renderLive(idx, 0);
                return;
              }

              let nextPrefix = '';
              if (taskPrefix) nextPrefix = `${taskPrefix[1]} ${taskPrefix[2]}`;
              else if (ulPrefix) nextPrefix = ulPrefix[1];
              else if (olPrefix) nextPrefix = `${olPrefix[1]}${Number(olPrefix[2]) + 1}${olPrefix[3]}`;
              else if (qtPrefix) nextPrefix = qtPrefix[1];

              lines[idx] = before;
              lines.splice(idx + 1, 0, nextPrefix + after);
              syncToSource();
              renderLive(idx + 1, nextPrefix.length);
              return;
            }
            if (e.key === 'Backspace' && inp.selectionStart === 0 && inp.selectionEnd === 0 && idx > 0) {
              e.preventDefault();
              const joinPos = lines[idx - 1].length;
              lines[idx - 1] += lines[idx];
              lines.splice(idx, 1);
              syncToSource();
              renderLive(idx - 1, joinPos);
              return;
            }
            if (e.key === 'Delete' && inp.selectionStart === inp.value.length && inp.selectionEnd === inp.value.length && idx < lines.length - 1) {
              e.preventDefault();
              const joinPos = lines[idx].length;
              lines[idx] += lines[idx + 1];
              lines.splice(idx + 1, 1);
              syncToSource();
              renderLive(idx, joinPos);
              return;
            }
            if (e.key === 'ArrowUp' && idx > 0) {
              const beforePos = inp.selectionStart;
              if (beforePos === 0) {
                e.preventDefault();
                renderLive(idx - 1, Math.min(lines[idx - 1].length, 0));
              } else {
                setTimeout(() => {
                  if (document.activeElement === inp && inp.selectionStart === beforePos) {
                    renderLive(idx - 1, Math.min(lines[idx - 1].length, beforePos));
                  }
                }, 0);
              }
              return;
            }
            if (e.key === 'ArrowDown' && idx < lines.length - 1) {
              const beforePos = inp.selectionStart;
              if (beforePos === inp.value.length) {
                e.preventDefault();
                renderLive(idx + 1, Math.min(lines[idx + 1].length, lines[idx + 1].length));
              } else {
                setTimeout(() => {
                  if (document.activeElement === inp && inp.selectionStart === beforePos) {
                    renderLive(idx + 1, Math.min(lines[idx + 1].length, beforePos));
                  }
                }, 0);
              }
            }
          });

          inp.addEventListener('blur', () => {
            setTimeout(() => {
              if (switching) {
                switching = false;
                return;
              }
              if (!editor.contains(document.activeElement)) {
                closeEditor();
              }
            }, 0);
          });

          editor.appendChild(inp);
          requestAnimationFrame(() => {
            autoSizeLineInput(inp);
            inp.focus();
            const pos = cursorPos !== null ? Math.min(cursorPos, inp.value.length) : inp.value.length;
            inp.setSelectionRange(pos, pos);
          });
        } else {
          const row = document.createElement('div');
          row.className = 'md-live-line';
          row.innerHTML = renderMarkdownLine(lineText);
          row.addEventListener('mousedown', e => {
            if (e.target && e.target.closest) {
              if (e.target.closest('a')) return;
              const wikiBtn = e.target.closest('.md-wikilink');
              if (wikiBtn) {
                e.preventDefault();
                e.stopPropagation();
                openNoteByWikilink(wikiBtn.dataset.wikilink || '');
                return;
              }
              const checkEl = e.target.closest('.md-l-check');
              if (checkEl) {
                e.preventDefault();
                e.stopPropagation();
                lines[idx] = toggleMarkdownTaskLine(lines[idx], 0);
                syncToSource();
                setDirty(true, undefined, { immediate: true });
                const curInp = editor.querySelector('.md-live-input');
                const curPos = curInp ? curInp.selectionStart : null;
                switching = true;
                renderLive(activeIdx, curPos);
                switching = false;
                return;
              }
            }
            e.preventDefault();
            switching = true;
            renderLive(idx, lines[idx].length);
            switching = false;
          });
          editor.appendChild(row);
        }
      });
    };

    const openEditor = lineIdx => {
      if (isOpen) return;
      closeLiveEditors.forEach(fn => fn());
      isOpen = true;
      const raw = (ta.value || '').replace(/\r\n?/g, '\n');
      lines = raw.length ? raw.split('\n') : [''];
      const target = Math.max(0, Math.min(lines.length - 1, lineIdx));
      div.classList.add('hidden');
      editor.classList.remove('hidden');
      renderLive(target, lines[target].length);
    };

    div.addEventListener('click', e => {
      if (e.target && e.target.closest) {
        if (e.target.closest('a')) return;
        const wikiBtn = e.target.closest('.md-wikilink');
        if (wikiBtn) {
          e.preventDefault();
          e.stopPropagation();
          openNoteByWikilink(wikiBtn.dataset.wikilink || '');
          return;
        }
        const cb = e.target.closest('.md-task-cb');
        if (cb) {
          e.stopPropagation();
          const lineIdx = Number(cb.dataset.taskLine);
          if (Number.isInteger(lineIdx)) {
            ta.value = toggleMarkdownTaskLine(ta.value, lineIdx);
            ta.dispatchEvent(new Event('input', { bubbles: true }));
            renderMirrorDiv(div);
            setDirty(true, undefined, { immediate: true });
          }
          return;
        }
      }
      const clickedBlock = e.target && e.target.closest ? e.target.closest('[data-src-line]') : null;
      const rawLines = (ta.value || '').replace(/\r\n?/g, '\n').split('\n');
      const targetLine = clickedBlock
        ? Number(clickedBlock.dataset.srcLine)
        : Math.max(0, rawLines.length - 1);
      openEditor(targetLine);
    });
    div.addEventListener('focus', () => openEditor(0));
  });
}

function renderAttacks() {
  const container = $('attacksList');
  container.innerHTML = '';
  character.attacks.forEach((atk, idx) => {
    const row = document.createElement('div');
    row.className = 'attack-row';

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.value = atk.name;
    nameInput.placeholder = 'Weapon / Spell';
    nameInput.setAttribute('aria-label', `Attack ${idx + 1} name`);
    nameInput.addEventListener('input', () => {
      character.attacks[idx].name = nameInput.value;
      setDirty(true);
    });

    const bonusInput = document.createElement('input');
    bonusInput.type = 'text';
    bonusInput.value = atk.atkBonus;
    bonusInput.placeholder = '+5';
    bonusInput.setAttribute('aria-label', `Attack ${idx + 1} bonus`);
    bonusInput.addEventListener('input', () => {
      character.attacks[idx].atkBonus = bonusInput.value;
      setDirty(true);
    });

    const dmgInput = document.createElement('input');
    dmgInput.type = 'text';
    dmgInput.value = atk.damageType;
    dmgInput.placeholder = '1d8+3 slashing';
    dmgInput.setAttribute('aria-label', `Attack ${idx + 1} damage and type`);
    dmgInput.addEventListener('input', () => {
      character.attacks[idx].damageType = dmgInput.value;
      setDirty(true);
    });

    const actions = document.createElement('div');
    actions.className = 'attack-actions no-print';

    const rollBtn = document.createElement('button');
    rollBtn.type = 'button';
    rollBtn.className = 'attack-roll-btn';
    rollBtn.innerHTML = '<svg class="ico-d20" aria-hidden="true"><use href="#ico-d20"/></svg>';
    rollBtn.title = 'Roll attack and damage';
    rollBtn.setAttribute('aria-label', `Roll ${atk.name || `attack ${idx + 1}`}`);
    rollBtn.addEventListener('click', () => {
      rollAttackRow(character.attacks[idx]);
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'attack-del no-print';
    delBtn.textContent = '×';
    delBtn.title = 'Remove row';
    delBtn.addEventListener('click', () => {
      const removed = (character.attacks[idx]?.name || '').trim() || 'attack row';
      character.attacks.splice(idx, 1);
      renderAttacks();
      setDirty(true, undefined, { immediate: true });
      showNotice(`Deleted "${removed}". (Undo available)`, 'info');
    });

    actions.append(rollBtn, delBtn);
    row.append(nameInput, bonusInput, dmgInput, actions);
    container.appendChild(row);
  });
}

function renderClassRows() {
  const container = $('classRows');
  container.innerHTML = '';
  character.classes.forEach((cl, idx) => {
    const row = document.createElement('div');
    row.className = 'class-row';

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.value = cl.name;
    nameInput.placeholder = 'e.g. Fighter';
    nameInput.setAttribute('aria-label', `Class ${idx + 1} name`);
    nameInput.addEventListener('input', () => {
      character.classes[idx].name = nameInput.value;
      updateDerivedDOM();
      setDirty(true);
    });

    const lvlInput = document.createElement('input');
    lvlInput.type = 'number';
    lvlInput.min = '1';
    lvlInput.max = '20';
    lvlInput.value = cl.level;
    lvlInput.setAttribute('aria-label', `Class ${idx + 1} level`);
    lvlInput.addEventListener('input', () => {
      character.classes[idx].level = Math.min(20, Math.max(1, Math.round(toNum(lvlInput.value, 1))));
      updateDerivedDOM();
      setDirty(true);
    });
    lvlInput.addEventListener('change', () => {
      lvlInput.value = character.classes[idx].level;
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'attack-del';
    delBtn.textContent = '×';
    delBtn.title = 'Remove class';
    delBtn.disabled = character.classes.length <= 1;
    delBtn.style.opacity = character.classes.length <= 1 ? '0.35' : '1';
    delBtn.addEventListener('click', e => {
      e.stopPropagation();
      if (character.classes.length <= 1) return;
      character.classes.splice(idx, 1);
      renderClassRows();
      updateDerivedDOM();
      setDirty(true, undefined, { immediate: true });
    });

    row.append(nameInput, lvlInput, delBtn);
    container.appendChild(row);
  });
}

/* Page 3: Classic 3-column Spellbook (0-2 | 3-5 | 6-9) */
function buildStatusModal() {
  const exBar = $('exhaustionBar');
  if (exBar) {
    exBar.innerHTML = [0, 1, 2, 3, 4, 5, 6].map(lvl => {
      const title = lvl === 0
        ? 'No exhaustion'
        : `Level ${lvl}: ${EXHAUSTION_EFFECTS[lvl - 1]} (cumulative)`;
      return `<button type="button" class="ex-btn${lvl === 0 ? ' zero' : ''}" data-ex-level="${lvl}" title="${escHtml(title)}">${lvl}</button>`;
    }).join('');
  }
  const grid = $('conditionsGrid');
  if (grid) {
    grid.innerHTML = CONDITIONS.map(c =>
      `<button type="button" class="cond-chip" data-cond-id="${c.id}" title="${escHtml(c.summary)}">${escHtml(c.name)}</button>`
    ).join('');
  }
}

function renderStatusUI() {
  if (!character) return;
  const st = character.status || createDefaultStatus();
  const fx = computeStatusEffects(st);

  // Topbar Concentration badge (visible across all tabs)
  const concTop = $('concHeaderBadge');
  if (concTop) {
    if (fx.concentration) {
      concTop.textContent = `Conc: ${fx.concentration}`;
      concTop.classList.remove('hidden');
    } else {
      concTop.classList.add('hidden');
    }
  }

  // Non-destructive speed / HP max reminder pills
  const spdBadge = $('speedStatusBadge');
  if (spdBadge) {
    if (fx.speedHint === 'zero') {
      spdBadge.textContent = '0';
      spdBadge.title = 'Effective speed is 0 due to active exhaustion or condition (base value preserved).';
      spdBadge.classList.remove('hidden');
    } else if (fx.speedHint === 'half') {
      spdBadge.textContent = '½';
      spdBadge.title = 'Effective speed is halved due to Exhaustion level 2+ (base value preserved).';
      spdBadge.classList.remove('hidden');
    } else {
      spdBadge.classList.add('hidden');
    }
  }
  const hpBadge = $('hpMaxStatusBadge');
  if (hpBadge) {
    if (fx.hpMaxHint === 'half') {
      hpBadge.textContent = '½';
      hpBadge.title = 'Effective HP maximum is halved due to Exhaustion level 4+ (base value preserved).';
      hpBadge.classList.remove('hidden');
    } else {
      hpBadge.classList.add('hidden');
    }
  }

  // Compact Status Strip in Combat Vitals (omitted in print when empty!)
  const strip = $('statusStrip');
  const pills = $('statusPills');
  if (strip && pills) {
    strip.classList.toggle('is-empty', !fx.isActive);
    if (!fx.isActive) {
      pills.innerHTML = '<span class="status-clear-text">Clear</span>';
    } else {
      const parts = [];
      if (fx.exhaustion > 0) {
        parts.push(`<span class="status-pill exhaustion">Exh ${fx.exhaustion}</span>`);
      }
      if (fx.concentration) {
        parts.push(`<span class="status-pill concentration">Conc: ${escHtml(fx.concentration)}</span>`);
      }
      fx.conditionItems.forEach(c => {
        parts.push(`<span class="status-pill condition">${escHtml(c.name)}</span>`);
      });
      pills.innerHTML = parts.join('');
    }
  }

  // Sync Modal Controls
  const concInput = $('fieldConcentration');
  if (concInput && document.activeElement !== concInput) {
    concInput.value = st.concentration || '';
  }
  const exLabel = $('exhaustionLevelLabel');
  if (exLabel) exLabel.textContent = `Level ${fx.exhaustion}`;
  document.querySelectorAll('[data-ex-level]').forEach(btn => {
    const active = Number(btn.dataset.exLevel) === fx.exhaustion;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
  const activeIds = new Set(st.conditions || []);
  document.querySelectorAll('[data-cond-id]').forEach(btn => {
    const active = activeIds.has(btn.dataset.condId);
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });

  const fxBox = $('statusEffectsBox');
  if (fxBox) {
    if (!fx.isActive) {
      fxBox.innerHTML = '<div class="status-effects-empty">No active exhaustion, conditions, or concentration.</div>';
    } else {
      const lines = [];
      if (fx.concentration) {
        lines.push(`<li><strong>Concentrating on:</strong> ${escHtml(fx.concentration)} <em>(CON save on damage: DC 10 or half damage, whichever is higher)</em></li>`);
      }
      fx.exhaustionLines.forEach((txt, i) => {
        lines.push(`<li><strong>Exhaustion ${i + 1}:</strong> ${escHtml(txt)}</li>`);
      });
      fx.conditionItems.forEach(c => {
        lines.push(`<li><strong>${escHtml(c.name)}:</strong> ${escHtml(c.summary)}</li>`);
      });
      fxBox.innerHTML = `<strong>Active Effects</strong><ul>${lines.join('')}</ul>`;
    }
  }
}

const noteFilterState = { query: '', tag: 'all' };
let selectedNoteId = null;

function resetNotesUiState() {
  noteFilterState.query = '';
  noteFilterState.tag = 'all';
  selectedNoteId = null;
  const inp = $('notesSearchInput');
  if (inp) inp.value = '';
}

function openNoteByWikilink(target) {
  if (!character || !Array.isArray(character.notes)) return;
  const match = findNoteByWikilink(character.notes, target);
  if (!match) {
    showNotice(`No note found matching "[[${target}]]".`, 'warning');
    return;
  }
  noteFilterState.query = '';
  noteFilterState.tag = 'all';
  const inp = $('notesSearchInput');
  if (inp) inp.value = '';
  selectedNoteId = match.id;
  setActivePage(5);
  renderNotes({ forceCloseLive: true });
}

function renderNotesPrintList() {
  const container = $('notesPrintList');
  if (!container || !character) return;
  const notes = Array.isArray(character.notes) ? character.notes : [];
  if (notes.length === 0) {
    container.innerHTML = '';
    return;
  }
  container.innerHTML = notes.map(n => {
    const title = escHtml(n.title.trim() || 'Untitled Note');
    const metaParts = [];
    if (n.tag) metaParts.push(escHtml(n.tag));
    if (n.date) metaParts.push(escHtml(n.date));
    const bodyHtml = n.body && n.body.trim()
      ? renderMarkdown(n.body)
      : '<p style="color:#666;font-style:italic;">No content.</p>';
    return `
      <article class="note-print-card">
        <div class="note-print-head">
          <div class="note-print-title">${title}</div>
          ${metaParts.length ? `<div class="note-print-meta">${metaParts.join(' · ')}</div>` : ''}
        </div>
        <div class="note-print-body">${bodyHtml}</div>
      </article>
    `;
  }).join('');
}

function syncSelectedNoteEditor(notes, { forceCloseLive = false } = {}) {
  const fields = $('noteEditorFields');
  const placeholder = $('noteEditorPlaceholder');
  if (!fields || !placeholder) return;

  const idx = notes.findIndex(n => n.id === selectedNoteId);
  if (idx < 0) {
    fields.classList.add('hidden');
    placeholder.classList.remove('hidden');
    return;
  }
  const note = notes[idx];
  placeholder.classList.add('hidden');
  fields.classList.remove('hidden');

  if (forceCloseLive) {
    closeLiveEditors.forEach(fn => fn());
  }

  const titleInp = $('fieldNoteTitle');
  const tagInp = $('fieldNoteTag');
  const dateInp = $('fieldNoteDate');
  const bodyTa = $('fieldNoteBody');

  if (titleInp && document.activeElement !== titleInp) titleInp.value = note.title;
  if (tagInp && document.activeElement !== tagInp) tagInp.value = note.tag;
  if (dateInp && document.activeElement !== dateInp) dateInp.value = note.date;
  if (bodyTa && bodyTa.value !== note.body) {
    bodyTa.value = note.body;
  }
  const bodyMirror = document.querySelector('.print-mirror[data-mirror-for="fieldNoteBody"]');
  if (bodyMirror && (forceCloseLive || !bodyMirror.classList.contains('hidden'))) {
    renderMirrorDiv(bodyMirror);
  }

  const isFiltered = Boolean(noteFilterState.query.trim()) || noteFilterState.tag !== 'all';
  const upBtn = $('btnMoveNoteUp');
  const downBtn = $('btnMoveNoteDown');
  upBtn.disabled = isFiltered || idx === 0;
  downBtn.disabled = isFiltered || idx === notes.length - 1;
  upBtn.title = isFiltered ? 'Clear search/tag filter to reorder notes' : 'Move note up';
  downBtn.title = isFiltered ? 'Clear search/tag filter to reorder notes' : 'Move note down';
}

function renderNotes({ forceCloseLive = false } = {}) {
  if (!character) return;
  const page5 = $('page5View');
  const empty = $('notesEmpty');
  const workspace = $('notesWorkspace');
  const listEl = $('notesList');
  const tagBar = $('notesTagBar');
  if (!page5 || !empty || !workspace || !listEl || !tagBar) return;

  const notes = Array.isArray(character.notes) ? character.notes : [];
  const zipBtn = $('btnExportNotesZip');
  if (zipBtn) zipBtn.disabled = notes.length === 0;
  page5.classList.toggle('is-empty', notes.length === 0);
  empty.classList.toggle('hidden', notes.length > 0);
  workspace.classList.toggle('hidden', notes.length === 0);
  renderNotesPrintList();

  if (notes.length === 0) {
    selectedNoteId = null;
    listEl.innerHTML = '';
    tagBar.innerHTML = '';
    tagBar.classList.add('hidden');
    syncSelectedNoteEditor(notes, { forceCloseLive: true });
    return;
  }

  if (!notes.some(n => n.id === selectedNoteId)) {
    selectedNoteId = notes[0].id;
    forceCloseLive = true;
  }

  const uniqueTags = [];
  const seenTags = new Set();
  notes.forEach(n => {
    const t = String(n.tag || '').trim();
    const low = t.toLowerCase();
    if (t && !seenTags.has(low)) {
      seenTags.add(low);
      uniqueTags.push(t);
    }
  });
  uniqueTags.sort((a, b) => a.localeCompare(b));
  if (noteFilterState.tag !== 'all' && !seenTags.has(noteFilterState.tag.toLowerCase())) {
    noteFilterState.tag = 'all';
  }

  if (uniqueTags.length > 0) {
    tagBar.classList.remove('hidden');
    tagBar.innerHTML = '';
    const allChip = document.createElement('button');
    allChip.type = 'button';
    allChip.className = `spell-chip${noteFilterState.tag === 'all' ? ' active' : ''}`;
    allChip.textContent = 'All';
    allChip.addEventListener('click', () => {
      noteFilterState.tag = 'all';
      renderNotes();
    });
    tagBar.appendChild(allChip);
    uniqueTags.forEach(t => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `spell-chip${noteFilterState.tag.toLowerCase() === t.toLowerCase() ? ' active' : ''}`;
      chip.textContent = t;
      chip.addEventListener('click', () => {
        noteFilterState.tag = t;
        renderNotes();
      });
      tagBar.appendChild(chip);
    });
  } else {
    tagBar.classList.add('hidden');
    tagBar.innerHTML = '';
  }

  const clearBtn = $('btnClearNotesSearch');
  if (clearBtn) clearBtn.classList.toggle('hidden', !noteFilterState.query.trim());

  const hasQuery = Boolean(noteFilterState.query.trim());
  const isFiltered = hasQuery || noteFilterState.tag !== 'all';
  const filtered = notes
    .map((n, idx) => ({ note: n, idx, score: scoreNoteMatch(n, noteFilterState) }))
    .filter(item => item.score !== null)
    .sort((a, b) => (hasQuery && b.score !== a.score ? b.score - a.score : a.idx - b.idx))
    .map(item => item.note);

  const countEl = $('notesCount');
  if (countEl) {
    countEl.textContent = isFiltered
      ? `${filtered.length} / ${notes.length} shown`
      : `${notes.length} note${notes.length === 1 ? '' : 's'}`;
  }
  listEl.innerHTML = '';
  if (filtered.length === 0) {
    const emptyMsg = document.createElement('div');
    emptyMsg.className = 'notes-list-empty';
    emptyMsg.textContent = 'No matching notes.';
    listEl.appendChild(emptyMsg);
  } else {
    filtered.forEach(note => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `note-list-item${note.id === selectedNoteId ? ' active' : ''}`;
      btn.dataset.noteId = note.id;

      const title = document.createElement('div');
      title.className = `note-item-title${note.title.trim() ? '' : ' empty'}`;
      title.textContent = note.title.trim() || 'Untitled Note';
      btn.appendChild(title);

      const tagTrim = String(note.tag || '').trim();
      const dateTrim = String(note.date || '').trim();
      if (tagTrim || dateTrim) {
        const meta = document.createElement('div');
        meta.className = 'note-item-meta';
        if (tagTrim) {
          const pill = document.createElement('span');
          pill.className = 'note-tag-pill';
          pill.textContent = tagTrim;
          meta.appendChild(pill);
        }
        if (dateTrim) {
          const dSpan = document.createElement('span');
          dSpan.textContent = dateTrim;
          meta.appendChild(dSpan);
        }
        btn.appendChild(meta);
      }

      const excerpt = document.createElement('div');
      excerpt.className = 'note-item-excerpt';
      excerpt.textContent = getNoteExcerpt(note.body);
      btn.appendChild(excerpt);

      btn.addEventListener('click', () => {
        if (selectedNoteId === note.id) return;
        selectedNoteId = note.id;
        renderNotes({ forceCloseLive: true });
      });
      listEl.appendChild(btn);
    });
  }

  syncSelectedNoteEditor(notes, { forceCloseLive });
}

const editingCompanionTraits = new Set();

function renderCompanions() {
  if (!character) return;
  const page4 = $('page4View');
  const grid = $('companionsGrid');
  const empty = $('companionsEmpty');
  if (!page4 || !grid || !empty) return;

  const items = Array.isArray(character.companions) ? character.companions : [];
  page4.classList.toggle('is-empty', items.length === 0);
  empty.classList.toggle('hidden', items.length > 0);
  grid.innerHTML = '';

  items.forEach((comp, idx) => {
    const card = document.createElement('div');
    card.className = 'comp-card';

    // Header
    const head = document.createElement('div');
    head.className = 'comp-head';
    const nameInp = document.createElement('input');
    nameInp.type = 'text';
    nameInp.className = 'comp-name-input';
    nameInp.value = comp.name;
    nameInp.placeholder = 'Companion name';
    nameInp.setAttribute('aria-label', `Companion ${idx + 1} name`);
    nameInp.addEventListener('input', () => {
      comp.name = nameInp.value;
      setDirty(true);
    });

    const kindSel = document.createElement('select');
    kindSel.className = 'comp-kind-select';
    kindSel.setAttribute('aria-label', `${comp.name || 'Companion'} role`);
    kindSel.innerHTML = COMPANION_KINDS.map(k =>
      `<option value="${k}"${comp.kind === k ? ' selected' : ''}>${k}</option>`
    ).join('');
    kindSel.addEventListener('change', () => {
      comp.kind = kindSel.value;
      setDirty(true, undefined, { immediate: true });
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'attack-del comp-del-btn no-print';
    delBtn.textContent = '×';
    delBtn.title = 'Remove companion';
    delBtn.addEventListener('click', () => {
      const removed = (comp.name || '').trim() || 'Companion';
      editingCompanionTraits.delete(comp.id);
      items.splice(idx, 1);
      renderCompanions();
      setDirty(true, undefined, { immediate: true });
      showNotice(`Deleted "${removed}". (Undo available)`, 'info');
    });
    head.append(nameInp, kindSel, delBtn);

    const typeInp = document.createElement('input');
    typeInp.type = 'text';
    typeInp.className = 'comp-type-input';
    typeInp.value = comp.creatureType;
    typeInp.placeholder = 'Size, type (CR)';
    typeInp.setAttribute('aria-label', `${comp.name || 'Companion'} type and CR`);
    typeInp.addEventListener('input', () => {
      comp.creatureType = typeInp.value;
      setDirty(true);
    });

    // Vitals (AC, HP cur/max with steppers, Speed)
    const vitals = document.createElement('div');
    vitals.className = 'comp-vitals';

    const acWrap = document.createElement('div');
    acWrap.className = 'comp-vital';
    acWrap.innerHTML = '<span class="comp-vital-label">AC</span>';
    const acInp = document.createElement('input');
    acInp.type = 'number';
    acInp.min = '0';
    acInp.value = String(comp.ac);
    acInp.setAttribute('aria-label', `${comp.name || 'Companion'} AC`);
    acInp.addEventListener('input', () => {
      comp.ac = Math.max(0, Math.round(toNum(acInp.value, 10)));
      setDirty(true);
    });
    acWrap.appendChild(acInp);

    const hpWrap = document.createElement('div');
    hpWrap.className = 'comp-vital';
    hpWrap.innerHTML = '<span class="comp-vital-label">HP (Current / Max)</span>';
    const hpRow = document.createElement('div');
    hpRow.className = 'comp-hp-row';
    const minusBtn = document.createElement('button');
    minusBtn.type = 'button';
    minusBtn.className = 'comp-hp-step no-print';
    minusBtn.textContent = '−';
    minusBtn.setAttribute('aria-label', `Damage ${comp.name || 'companion'} 1 HP`);
    const hpCurInp = document.createElement('input');
    hpCurInp.type = 'number';
    hpCurInp.min = '0';
    hpCurInp.value = String(comp.hpCurrent);
    hpCurInp.setAttribute('aria-label', `${comp.name || 'Companion'} current HP`);
    const slash = document.createElement('span');
    slash.textContent = '/';
    slash.style.fontSize = '11px';
    slash.style.color = 'var(--text-muted)';
    const hpMaxInp = document.createElement('input');
    hpMaxInp.type = 'number';
    hpMaxInp.min = '0';
    hpMaxInp.value = String(comp.hpMax);
    hpMaxInp.setAttribute('aria-label', `${comp.name || 'Companion'} max HP`);
    const plusBtn = document.createElement('button');
    plusBtn.type = 'button';
    plusBtn.className = 'comp-hp-step no-print';
    plusBtn.textContent = '+';
    plusBtn.setAttribute('aria-label', `Heal ${comp.name || 'companion'} 1 HP`);

    minusBtn.addEventListener('click', () => {
      comp.hpCurrent = Math.max(0, comp.hpCurrent - 1);
      hpCurInp.value = String(comp.hpCurrent);
      setDirty(true, undefined, { immediate: true });
    });
    plusBtn.addEventListener('click', () => {
      comp.hpCurrent = comp.hpMax > 0 ? Math.min(comp.hpMax, comp.hpCurrent + 1) : comp.hpCurrent + 1;
      hpCurInp.value = String(comp.hpCurrent);
      setDirty(true, undefined, { immediate: true });
    });
    hpCurInp.addEventListener('input', () => {
      comp.hpCurrent = Math.max(0, Math.round(toNum(hpCurInp.value, 0)));
      setDirty(true);
    });
    hpMaxInp.addEventListener('input', () => {
      comp.hpMax = Math.max(0, Math.round(toNum(hpMaxInp.value, 0)));
      setDirty(true);
    });
    hpRow.append(minusBtn, hpCurInp, slash, hpMaxInp, plusBtn);
    hpWrap.appendChild(hpRow);

    const spdWrap = document.createElement('div');
    spdWrap.className = 'comp-vital';
    spdWrap.innerHTML = '<span class="comp-vital-label">Speed</span>';
    const spdInp = document.createElement('input');
    spdInp.type = 'text';
    spdInp.value = comp.speed;
    spdInp.setAttribute('aria-label', `${comp.name || 'Companion'} speed`);
    spdInp.addEventListener('input', () => {
      comp.speed = spdInp.value;
      setDirty(true);
    });
    spdWrap.appendChild(spdInp);

    vitals.append(acWrap, hpWrap, spdWrap);

    // 6 Ability scores + auto mods + d20 check buttons
    const abGrid = document.createElement('div');
    abGrid.className = 'comp-abilities';
    ABILITIES.forEach(a => {
      const cell = document.createElement('div');
      cell.className = 'comp-ab';
      const lbl = document.createElement('span');
      lbl.className = 'comp-ab-name';
      lbl.textContent = a.key.toUpperCase();
      const modBtn = document.createElement('button');
      modBtn.type = 'button';
      modBtn.className = 'comp-ab-mod-btn';
      const updateModLabel = () => {
        const mod = Math.floor((comp.abilities[a.key] - 10) / 2);
        modBtn.innerHTML = `<span>${fmtMod(mod)}</span><svg class="ico-d20 no-print" aria-hidden="true"><use href="#ico-d20"/></svg>`;
        modBtn.title = `Roll ${comp.name || 'Companion'} ${a.name} check (${fmtMod(mod)})`;
      };
      updateModLabel();
      modBtn.addEventListener('click', () => {
        const mod = Math.floor((comp.abilities[a.key] - 10) / 2);
        rollD20Check(`${comp.name || 'Companion'} — ${a.name}`, mod);
      });
      const scoreInp = document.createElement('input');
      scoreInp.type = 'number';
      scoreInp.min = '1';
      scoreInp.max = '30';
      scoreInp.value = String(comp.abilities[a.key]);
      scoreInp.setAttribute('aria-label', `${comp.name || 'Companion'} ${a.name} score`);
      scoreInp.addEventListener('input', () => {
        comp.abilities[a.key] = Math.min(30, Math.max(1, Math.round(toNum(scoreInp.value, 10))));
        updateModLabel();
        setDirty(true);
      });
      cell.append(lbl, modBtn, scoreInp);
      abGrid.appendChild(cell);
    });

    // Senses & Skills metadata
    const meta = document.createElement('div');
    meta.className = 'comp-meta-grid';
    [['Senses', 'senses', 'Darkvision 60 ft, Passive Perception 10'], ['Skills', 'skills', 'Perception +3, Stealth +4']].forEach(([label, key, ph]) => {
      const mrow = document.createElement('div');
      mrow.className = 'comp-meta-row';
      const ml = document.createElement('label');
      ml.textContent = label;
      const mi = document.createElement('input');
      mi.type = 'text';
      mi.value = comp[key] || '';
      mi.placeholder = ph;
      mi.addEventListener('input', () => {
        comp[key] = mi.value;
        setDirty(true);
      });
      mrow.append(ml, mi);
      meta.appendChild(mrow);
    });

    // Traits & Actions (Markdown click-to-edit / blur-to-render)
    const traitsBox = document.createElement('div');
    traitsBox.className = 'comp-traits-box';
    const traitsHead = document.createElement('div');
    traitsHead.className = 'comp-edit-hint';
    traitsHead.innerHTML = '<span><strong>TRAITS &amp; ACTIONS</strong></span><span>Click to edit (Markdown)</span>';

    const traitsDiv = document.createElement('div');
    traitsDiv.className = 'comp-traits-rendered';
    const renderTraitsHtml = () => {
      traitsDiv.innerHTML = comp.traits && comp.traits.trim()
        ? renderMarkdown(comp.traits)
        : '<span class="md-placeholder">Click to add traits, attacks, or notes (Markdown supported)</span>';
    };
    renderTraitsHtml();

    const traitsTa = document.createElement('textarea');
    traitsTa.className = 'comp-traits-ta hidden no-print';
    traitsTa.value = comp.traits || '';
    traitsTa.placeholder = '- **Bite:** Melee +4 to hit, **2d4+2 piercing**';

    const isEditing = editingCompanionTraits.has(comp.id);
    traitsDiv.classList.toggle('hidden', isEditing);
    traitsTa.classList.toggle('hidden', !isEditing);

    traitsDiv.addEventListener('click', e => {
      if (e.target && e.target.closest) {
        if (e.target.closest('a')) return;
        const wikiBtn = e.target.closest('.md-wikilink');
        if (wikiBtn) {
          e.preventDefault();
          e.stopPropagation();
          openNoteByWikilink(wikiBtn.dataset.wikilink || '');
          return;
        }
        const cb = e.target.closest('.md-task-cb');
        if (cb) {
          e.stopPropagation();
          const lineIdx = Number(cb.dataset.taskLine);
          if (Number.isInteger(lineIdx)) {
            comp.traits = toggleMarkdownTaskLine(comp.traits, lineIdx);
            traitsTa.value = comp.traits;
            renderTraitsHtml();
            setDirty(true, undefined, { immediate: true });
          }
          return;
        }
      }
      editingCompanionTraits.add(comp.id);
      traitsDiv.classList.add('hidden');
      traitsTa.classList.remove('hidden');
      traitsTa.focus();
    });
    traitsTa.addEventListener('input', () => {
      comp.traits = traitsTa.value;
      setDirty(true);
    });
    traitsTa.addEventListener('blur', () => {
      editingCompanionTraits.delete(comp.id);
      renderTraitsHtml();
      traitsTa.classList.add('hidden');
      traitsDiv.classList.remove('hidden');
    });

    traitsBox.append(traitsHead, traitsDiv, traitsTa);

    card.append(head, typeInp, vitals, abGrid, meta, traitsBox);
    grid.appendChild(card);
  });
}

function buildResourcePresets() {
  const sel = $('resourcePresetSelect');
  if (!sel) return;
  sel.innerHTML = RESOURCE_PRESETS.map((p, idx) =>
    `<option value="${idx}">${escHtml(p.name)} (${p.max}, ${RESOURCE_RESET_LABELS[p.resetOn]})</option>`
  ).join('');
}

function renderResources() {
  if (!character) return;
  const box = $('resourcesBox');
  const listEl = $('resourcesList');
  if (!box || !listEl) return;
  const items = Array.isArray(character.resources) ? character.resources : [];
  box.classList.toggle('is-empty', items.length === 0);

  if (items.length === 0) {
    listEl.innerHTML = '<span class="resources-empty-note no-print">No tracked counters yet</span>';
    return;
  }

  listEl.innerHTML = '';
  items.forEach((res, idx) => {
    const row = document.createElement('div');
    row.className = 'res-row';

    const nameWrap = document.createElement('div');
    nameWrap.className = 'res-name-wrap';
    const nameEl = document.createElement('span');
    nameEl.className = 'res-name';
    nameEl.textContent = res.name || 'Unnamed resource';
    nameEl.title = `${res.name || 'Unnamed resource'} (${res.current}/${res.max})`;
    const tag = document.createElement('span');
    tag.className = 'res-reset-tag';
    tag.textContent = RESOURCE_RESET_LABELS[res.resetOn] || 'LR';
    tag.title = res.resetOn === 'short'
      ? 'Resets on Short Rest'
      : res.resetOn === 'long'
        ? 'Resets on Long Rest'
        : res.resetOn === 'dawn'
          ? 'Resets at Dawn'
          : 'Manual reset';
    nameWrap.append(nameEl, tag);

    const controls = document.createElement('div');
    controls.className = 'res-controls';

    if (res.display === 'pips' && res.max <= 10) {
      const pips = document.createElement('div');
      pips.className = 'res-pips';
      for (let i = 1; i <= res.max; i++) {
        const pip = document.createElement('button');
        pip.type = 'button';
        const filled = i <= res.current;
        pip.className = `res-pip${filled ? ' filled' : ''}`;
        pip.title = `${res.name}: ${res.current} / ${res.max} (click to toggle)`;
        pip.setAttribute('aria-label', `${res.name} charge ${i} of ${res.max}`);
        pip.addEventListener('click', () => {
          // Toggle filled charge down/up cleanly
          res.current = res.current === i ? i - 1 : i;
          renderResources();
          setDirty(true, undefined, { immediate: true });
        });
        pips.appendChild(pip);
      }
      controls.appendChild(pips);
    } else {
      const counter = document.createElement('div');
      counter.className = 'res-counter';
      const minus = document.createElement('button');
      minus.type = 'button';
      minus.className = 'res-step-btn no-print';
      minus.textContent = '−';
      minus.disabled = res.current <= 0;
      minus.setAttribute('aria-label', `Spend 1 ${res.name}`);
      minus.addEventListener('click', () => {
        res.current = Math.max(0, res.current - 1);
        renderResources();
        setDirty(true, undefined, { immediate: true });
      });
      const val = document.createElement('span');
      val.textContent = `${res.current} / ${res.max}`;
      const plus = document.createElement('button');
      plus.type = 'button';
      plus.className = 'res-step-btn no-print';
      plus.textContent = '+';
      plus.disabled = res.current >= res.max;
      plus.setAttribute('aria-label', `Regain 1 ${res.name}`);
      plus.addEventListener('click', () => {
        res.current = Math.min(res.max, res.current + 1);
        renderResources();
        setDirty(true, undefined, { immediate: true });
      });
      counter.append(minus, val, plus);
      controls.appendChild(counter);
    }

    row.append(nameWrap, controls);
    listEl.appendChild(row);
  });
}

function renderResourcesEditor() {
  const container = $('resourcesEditList');
  if (!container || !character) return;
  const items = character.resources;
  container.innerHTML = '';

  if (items.length === 0) {
    container.innerHTML = '<div class="status-effects-empty" style="padding:8px 4px;">No counters yet. Add a custom resource or choose an SRD preset below.</div>';
    return;
  }

  items.forEach((res, idx) => {
    const row = document.createElement('div');
    row.className = 'res-edit-row';

    const nameInp = document.createElement('input');
    nameInp.type = 'text';
    nameInp.value = res.name;
    nameInp.placeholder = 'Resource name';
    nameInp.setAttribute('aria-label', `Resource ${idx + 1} name`);
    nameInp.addEventListener('input', () => {
      res.name = nameInp.value;
      renderResources();
      setDirty(true);
    });

    const curInp = document.createElement('input');
    curInp.type = 'number';
    curInp.min = '0';
    curInp.max = String(res.max);
    curInp.value = String(res.current);
    curInp.setAttribute('aria-label', `${res.name || 'Resource'} current`);
    curInp.addEventListener('input', () => {
      res.current = Math.min(res.max, Math.max(0, Math.round(toNum(curInp.value, 0))));
      renderResources();
      setDirty(true);
    });

    const maxInp = document.createElement('input');
    maxInp.type = 'number';
    maxInp.min = '1';
    maxInp.max = '999';
    maxInp.value = String(res.max);
    maxInp.setAttribute('aria-label', `${res.name || 'Resource'} max`);
    maxInp.addEventListener('input', () => {
      res.max = Math.min(999, Math.max(1, Math.round(toNum(maxInp.value, 1))));
      if (res.current > res.max) res.current = res.max;
      curInp.max = String(res.max);
      curInp.value = String(res.current);
      renderResources();
      setDirty(true);
    });

    const resetSel = document.createElement('select');
    resetSel.setAttribute('aria-label', `${res.name || 'Resource'} reset timing`);
    resetSel.innerHTML = [
      ['short', 'Short Rest'],
      ['long', 'Long Rest'],
      ['dawn', 'Dawn'],
      ['manual', 'Manual']
    ].map(([v, label]) => `<option value="${v}"${res.resetOn === v ? ' selected' : ''}>${label}</option>`).join('');
    resetSel.addEventListener('change', () => {
      res.resetOn = resetSel.value;
      renderResources();
      setDirty(true, undefined, { immediate: true });
    });

    const dispSel = document.createElement('select');
    dispSel.setAttribute('aria-label', `${res.name || 'Resource'} display mode`);
    dispSel.innerHTML = [
      ['pips', 'Pips'],
      ['counter', 'Counter']
    ].map(([v, label]) => `<option value="${v}"${res.display === v ? ' selected' : ''}>${label}</option>`).join('');
    dispSel.addEventListener('change', () => {
      res.display = dispSel.value;
      renderResources();
      setDirty(true, undefined, { immediate: true });
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'attack-del';
    delBtn.textContent = '×';
    delBtn.title = 'Remove resource';
    delBtn.addEventListener('click', () => {
      const removed = (res.name || '').trim() || 'resource';
      items.splice(idx, 1);
      renderResources();
      renderResourcesEditor();
      setDirty(true, undefined, { immediate: true });
      showNotice(`Deleted "${removed}". (Undo available)`, 'info');
    });

    const makeCell = (labelText, child, extraCls = '') => {
      const cell = document.createElement('div');
      cell.className = extraCls ? `res-cell ${extraCls}` : 'res-cell';
      if (labelText) {
        const lbl = document.createElement('span');
        lbl.className = 'res-mob-lbl';
        lbl.textContent = labelText;
        cell.appendChild(lbl);
      }
      cell.appendChild(child);
      return cell;
    };

    row.append(
      makeCell('Name', nameInp, 'res-cell-name'),
      makeCell('Current', curInp),
      makeCell('Max', maxInp),
      makeCell('Resets', resetSel),
      makeCell('Display', dispSel),
      makeCell('', delBtn, 'res-cell-del')
    );
    container.appendChild(row);
  });
}

let lastModalTrigger = null;

function rememberAndFocusModal(backdrop, focusEl) {
  if (document.activeElement && document.activeElement !== document.body && !backdrop.contains(document.activeElement)) {
    lastModalTrigger = document.activeElement;
  }
  requestAnimationFrame(() => {
    if (focusEl && !backdrop.classList.contains('hidden')) focusEl.focus();
  });
}

function restoreModalFocus(backdrop) {
  if (!backdrop || backdrop.classList.contains('hidden')) return;
  backdrop.classList.add('hidden');
  const target = lastModalTrigger;
  lastModalTrigger = null;
  if (target && target.isConnected && typeof target.focus === 'function') {
    try { target.focus(); } catch { /* ignore */ }
  }
}

function setResourcesModalOpen(open) {
  const backdrop = $('resourcesModalBackdrop');
  if (!backdrop) return;
  if (open) {
    backdrop.classList.remove('hidden');
    renderResourcesEditor();
    rememberAndFocusModal(backdrop, $('btnCloseResourcesModal'));
  } else {
    restoreModalFocus(backdrop);
  }
}

/* -----------------------------------------------------------------------
   GLOBAL MODIFIERS & STAT BREAKDOWN POPOVER
   ----------------------------------------------------------------------- */
let activeBreakdownKey = null;
let activeBreakdownAnchor = null;

function getBreakdownBaseConfig(statKey) {
  if (!character || !statKey) return null;
  if (statKey === 'ac') return { label: 'Base AC', type: 'number', value: character.combat.ac, fieldId: 'fieldAc' };
  if (statKey === 'hpMax') return { label: 'Base HP Max', type: 'number', value: character.combat.hpMax, fieldId: 'fieldHpMax' };
  if (statKey === 'speed') return { label: 'Base Speed', type: 'text', value: character.combat.speed, fieldId: 'fieldSpeed' };
  if (statKey.startsWith('ability:')) {
    const abKey = statKey.slice(8);
    const ab = ABILITIES.find(a => a.key === abKey);
    if (ab) return { label: `Base ${ab.abbr}`, type: 'number', value: character.abilities[abKey], fieldId: `score_${abKey}` };
  }
  return null;
}

function positionBreakdownPopover(anchorEl) {
  const pop = $('statBreakdownPopover');
  if (!pop || !anchorEl || typeof anchorEl.getBoundingClientRect !== 'function') return;
  const rect = anchorEl.getBoundingClientRect();
  const popW = pop.offsetWidth || 272;
  const popH = pop.offsetHeight || 160;
  const margin = 10;
  let left = rect.left + rect.width / 2 - popW / 2;
  left = Math.max(margin, Math.min(window.innerWidth - popW - margin, left));
  let top = rect.bottom + 8;
  if (top + popH > window.innerHeight - margin) {
    top = Math.max(margin, rect.top - popH - 8);
  }
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
}

function renderStatBreakdown() {
  const pop = $('statBreakdownPopover');
  if (!pop || pop.classList.contains('hidden') || !character || !activeBreakdownKey) return;
  const d = computeDerived(character);
  const entry = getBreakdownEntry(d, activeBreakdownKey);
  if (!entry) {
    closeStatBreakdown();
    return;
  }
  $('breakdownTitle').textContent = entry.label;
  $('breakdownTotal').textContent = entry.displayTotal;
  const listEl = $('breakdownList');
  listEl.innerHTML = entry.parts.map((p, idx) => {
    const cls = p.kind === 'override' ? 'breakdown-part is-override' : 'breakdown-part';
    const prefix = idx > 0 && p.kind !== 'override' && p.value >= 0 ? '+ ' : (idx > 0 && p.kind !== 'override' ? '− ' : '');
    const valStr = idx === 0 || p.kind === 'override'
      ? p.display
      : `${prefix}${Math.abs(p.value)}`;
    const extra = p.baseNote ? ` <span style="color:var(--text-muted);font-size:10.5px;">(${escHtml(p.baseNote)})</span>` : '';
    return `<div class="${cls}"><span>${escHtml(p.label)}${extra}</span><span class="breakdown-part-val">${escHtml(valStr)}</span></div>`;
  }).join('');

  const noteEl = $('breakdownNote');
  if (entry.overridden) {
    noteEl.textContent = `Manual override active. Auto value: ${entry.autoDisplay}. Clear override to return to automatic calculation.`;
    noteEl.classList.remove('hidden');
  } else if (activeBreakdownKey === 'speed' && character.modifiers?.some(m => m.enabled && m.target === 'speed') && !entry.modified) {
    noteEl.textContent = 'Speed has no leading number to adjust. Add a number like "30 ft" or use Set mode.';
    noteEl.classList.remove('hidden');
  } else {
    noteEl.textContent = '';
    noteEl.classList.add('hidden');
  }

  const baseCfg = getBreakdownBaseConfig(activeBreakdownKey);
  const baseRow = $('breakdownBaseRow');
  const baseInp = $('breakdownBaseInput');
  if (baseCfg) {
    baseRow.classList.remove('hidden');
    $('breakdownBaseLabel').textContent = baseCfg.label;
    baseInp.type = baseCfg.type;
    if (baseCfg.type === 'number') {
      baseInp.min = activeBreakdownKey.startsWith('ability:') ? '1' : '0';
      if (activeBreakdownKey.startsWith('ability:')) baseInp.max = '30';
      else baseInp.removeAttribute('max');
    } else {
      baseInp.removeAttribute('min');
      baseInp.removeAttribute('max');
    }
    if (document.activeElement !== baseInp) {
      baseInp.value = String(baseCfg.value ?? '');
    }
  } else {
    baseRow.classList.add('hidden');
  }

  if (activeBreakdownAnchor && document.body.contains(activeBreakdownAnchor)) {
    positionBreakdownPopover(activeBreakdownAnchor);
  }
}

function openStatBreakdown(statKey, anchorEl) {
  if (!character || !statKey) return;
  const pop = $('statBreakdownPopover');
  if (!pop) return;
  activeBreakdownKey = statKey;
  activeBreakdownAnchor = anchorEl || null;
  pop.classList.remove('hidden');
  renderStatBreakdown();
}

function closeStatBreakdown() {
  const pop = $('statBreakdownPopover');
  if (pop) pop.classList.add('hidden');
  activeBreakdownKey = null;
  activeBreakdownAnchor = null;
}

function buildModifierTargetOptions(selectedTarget) {
  const known = MODIFIER_TARGETS.some(t => t.value === selectedTarget);
  const groupsHtml = MODIFIER_TARGET_GROUPS.map(g =>
    `<optgroup label="${escHtml(g.label)}">${g.items.map(it =>
      `<option value="${escHtml(it.value)}"${it.value === selectedTarget ? ' selected' : ''}>${escHtml(it.label)}</option>`
    ).join('')}</optgroup>`
  ).join('');
  if (!known && selectedTarget) {
    return `<option value="${escHtml(selectedTarget)}" selected>${escHtml(selectedTarget)} (custom)</option>${groupsHtml}`;
  }
  return groupsHtml;
}

function renderModifiersStrip() {
  if (!character) return;
  const pillsEl = $('modifiersPills');
  if (!pillsEl) return;
  const mods = Array.isArray(character.modifiers) ? character.modifiers : [];
  const active = mods.filter(m => m && m.enabled !== false);
  if (mods.length === 0) {
    pillsEl.innerHTML = '<span class="status-clear-text">None</span>';
    return;
  }
  if (active.length === 0) {
    pillsEl.innerHTML = `<span class="status-clear-text">${mods.length} disabled</span>`;
    return;
  }
  const uniqueLabels = [];
  const seen = new Set();
  active.forEach(m => {
    const name = String(m.label || '').trim() || getModifierTargetLabel(m.target);
    if (!seen.has(name)) {
      seen.add(name);
      uniqueLabels.push(name);
    }
  });
  const maxShown = 3;
  const shown = uniqueLabels.slice(0, maxShown);
  const extraCount = uniqueLabels.length - shown.length;
  const parts = shown.map(lbl => `<span class="mod-pill">${escHtml(lbl)}</span>`);
  if (extraCount > 0) parts.push(`<span class="mod-pill is-more">+${extraCount}</span>`);
  pillsEl.innerHTML = parts.join('');
}

function renderModifiersEditor() {
  if (!character) return;
  const listEl = $('modifiersEditList');
  if (!listEl) return;
  const mods = Array.isArray(character.modifiers) ? character.modifiers : [];
  if (mods.length === 0) {
    listEl.innerHTML = '<div class="status-effects-empty">No modifiers yet. Click <strong>+ Add Modifier</strong> below to track magic items, feats, or buffs.</div>';
    return;
  }
  listEl.innerHTML = mods.map((m, idx) => `
    <div class="mod-edit-row${m.enabled === false ? ' is-disabled' : ''}" data-mod-idx="${idx}">
      <input type="checkbox" data-mod-field="enabled" aria-label="Enable modifier ${idx + 1}"${m.enabled !== false ? ' checked' : ''} />
      <input type="text" class="mod-col-label" data-mod-field="label" value="${escHtml(m.label)}" placeholder="e.g. Ring of Protection" aria-label="Modifier label" />
      <select class="mod-col-target" data-mod-field="target" aria-label="Modifier target">${buildModifierTargetOptions(m.target)}</select>
      <select class="mod-col-mode" data-mod-field="mode" aria-label="Modifier mode">
        <option value="add"${m.mode !== 'set' ? ' selected' : ''}>Add</option>
        <option value="set"${m.mode === 'set' ? ' selected' : ''}>Set</option>
      </select>
      <input type="number" class="mod-col-val" data-mod-field="value" value="${Number(m.value) || 0}" aria-label="Modifier value" />
      <button type="button" class="btn btn-xs btn-ghost" data-mod-delete="${idx}" title="Delete modifier" aria-label="Delete modifier" style="color:var(--accent);">×</button>
    </div>
  `).join('');
}

function setModifiersModalOpen(open) {
  const backdrop = $('modifiersModalBackdrop');
  if (!backdrop) return;
  if (open) {
    closeStatBreakdown();
    backdrop.classList.remove('hidden');
    renderModifiersEditor();
    rememberAndFocusModal(backdrop, $('btnCloseModifiersModal'));
  } else {
    restoreModalFocus(backdrop);
  }
}

/* -----------------------------------------------------------------------
   SHORT REST & LONG REST MODAL STATE
   ----------------------------------------------------------------------- */
let restModalTab = 'short';
let restPendingSpend = new Map(); // sides -> count spent
let restPendingHealed = 0;
let restRollLog = [];
let restOpts = {
  clearTempHp: true,
  reduceExhaustion: true,
  clearConcentration: true
};

function getEffectiveHdCurrentPool() {
  const base = parseHitDicePool(character.combat.hitDiceCurrent);
  const out = base.map(d => {
    const spent = restPendingSpend.get(d.sides) || 0;
    return { sides: d.sides, count: Math.max(0, d.count - spent) };
  });
  return out;
}

function openRestModal(tab = 'short') {
  if (!character) return;
  restModalTab = tab === 'long' ? 'long' : 'short';
  restPendingSpend = new Map();
  restPendingHealed = 0;
  restRollLog = [];
  restOpts = {
    clearTempHp: true,
    reduceExhaustion: (character.status?.exhaustion || 0) > 0,
    clearConcentration: Boolean((character.status?.concentration || '').trim())
  };
  $('restModalBackdrop').classList.remove('hidden');
  renderRestModal();
  rememberAndFocusModal($('restModalBackdrop'), $('btnCloseRestModal'));
}

function closeRestModal() {
  restoreModalFocus($('restModalBackdrop'));
}

function renderRestModal() {
  if (!character) return;
  const body = $('restModalBody');
  const applyBtn = $('btnApplyRest');
  document.querySelectorAll('[data-rest-tab]').forEach(btn => {
    const active = btn.dataset.restTab === restModalTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });

  const d = computeDerived(character);
  const conMod = d.abilityMods.con;
  const hpCur = character.combat.hpCurrent;
  const hpMax = d.hpMax;
  const fx = computeStatusEffects(character.status);

  if (restModalTab === 'short') {
    applyBtn.textContent = 'Apply Short Rest';
    const remainingPool = getEffectiveHdCurrentPool();
    const basePool = parseHitDicePool(character.combat.hitDiceCurrent);
    const totalSpent = [...restPendingSpend.values()].reduce((a, b) => a + b, 0);
    const effectiveMax = computeEffectiveHpMax(hpMax, fx.exhaustion);
    const nextHp = effectiveMax > 0 ? Math.max(hpCur, Math.min(effectiveMax, hpCur + restPendingHealed)) : hpCur + restPendingHealed;
    const shortRes = (character.resources || []).filter(r => r.resetOn === 'short' && r.current < r.max);
    const pact = character.spellcasting.pactMagic || { slotLevel: 1, slotsTotal: 0, slotsExpended: 0 };
    const hasPactToRestore = pact.slotsTotal > 0 && pact.slotsExpended > 0;
    const hasWizard = character.classes.some(cl => /wizard/i.test(cl.name || ''));
    const hasWarlock = character.classes.some(cl => /warlock/i.test(cl.name || ''));

    const hdRowsHtml = basePool.length === 0
      ? '<div class="status-effects-empty">No remaining Hit Dice parsed. Enter dice like <code>3d10 + 2d6</code> in the Hit Dice box to spend them here.</div>'
      : basePool.map(entry => {
          const rem = remainingPool.find(x => x.sides === entry.sides)?.count ?? 0;
          const spent = restPendingSpend.get(entry.sides) || 0;
          return `
            <div class="rest-hd-row">
              <div>
                <span class="rest-hd-label">d${entry.sides}</span>
                <span style="color:var(--text-muted);font-size:11px;margin-left:5px;">${rem} remaining${spent ? ` (${spent} queued)` : ''}</span>
              </div>
              <div class="rest-hd-actions">
                <button type="button" class="btn btn-xs btn-primary" data-spend-roll="${entry.sides}" ${rem <= 0 ? 'disabled' : ''}>Roll ${fmtMod(conMod)}</button>
                <input type="number" min="1" max="${entry.sides}" placeholder="Roll" id="manualHdRoll_${entry.sides}" aria-label="Manual d${entry.sides} roll" ${rem <= 0 ? 'disabled' : ''} />
                <button type="button" class="btn btn-xs" data-spend-manual="${entry.sides}" ${rem <= 0 ? 'disabled' : ''}>Add</button>
              </div>
            </div>
          `;
        }).join('');

    const summaryLines = [];
    if (totalSpent > 0 || restPendingHealed > 0) {
      const maxLabel = effectiveMax > 0
        ? ` / ${effectiveMax}${fx.hpMaxHint === 'half' ? ' (½ max, Exh 4+)' : ''}`
        : '';
      summaryLines.push(`<li><strong>Hit Points:</strong> ${hpCur} → <strong>${nextHp}</strong>${maxLabel} (+${restPendingHealed} rolled)</li>`);
      summaryLines.push(`<li><strong>Hit Dice:</strong> spend ${totalSpent} (${escHtml(formatHitDicePool(remainingPool) || '0')} left)</li>`);
    } else {
      const maxLabel = effectiveMax > 0
        ? ` / ${effectiveMax}${fx.hpMaxHint === 'half' ? ' (½ max, Exh 4+)' : ''}`
        : '';
      summaryLines.push(`<li><strong>Hit Points:</strong> ${hpCur}${maxLabel} <em>(spend Hit Dice above to heal)</em></li>`);
    }
    if (hasPactToRestore) {
      summaryLines.push(`<li><strong>Pact Magic (Lv ${pact.slotLevel}):</strong> restore <strong>${pact.slotsExpended}</strong> expended slot${pact.slotsExpended === 1 ? '' : 's'}</li>`);
    }
    if (shortRes.length > 0) {
      shortRes.forEach(r => {
        summaryLines.push(`<li><strong>${escHtml(r.name)}:</strong> ${r.current}/${r.max} → <strong>${r.max}/${r.max}</strong></li>`);
      });
    } else if (!hasPactToRestore) {
      summaryLines.push('<li><strong>Short-Rest Resources:</strong> All already full (or none tracked).</li>');
    }

    const notes = [];
    if (hasWizard) notes.push('Wizard reminder: You may use <strong>Arcane Recovery</strong> once per day to recover expended spell slots.');
    if (hasWarlock && pact.slotsTotal === 0) notes.push('Warlock reminder: Restore your <strong>Pact Magic</strong> spell slots on a Short Rest.');
    if (fx.hpMaxHint === 'half') notes.push('Exhaustion level 4+: Effective HP maximum is halved until Exhaustion drops below 4.');

    body.innerHTML = `
      <div>
        <div class="status-section-title">
          <span>Spend Hit Dice (CON ${fmtMod(conMod)}, min 0/die)</span>
          <span style="color:var(--text-main);">HP ${hpCur} / ${effectiveMax > 0 ? effectiveMax : hpMax}${effectiveMax > 0 && fx.hpMaxHint === 'half' ? ` (½ of ${hpMax})` : ''}</span>
        </div>
        <div class="rest-hd-list">${hdRowsHtml}</div>
        ${restRollLog.length ? `<div style="margin-top:6px;font-size:11px;color:var(--text-muted);">Queued: ${restRollLog.map(escHtml).join(' · ')}</div>` : ''}
      </div>
      <div class="rest-summary-box">
        <strong>Changes on Apply</strong>
        <ul>${summaryLines.join('')}</ul>
      </div>
      ${notes.map(n => `<div class="rest-note">${n}</div>`).join('')}
    `;
  } else {
    applyBtn.textContent = 'Apply Long Rest';
    const hdRec = computeLongRestHitDiceRecovery(character.combat.hitDiceTotal, character.combat.hitDiceCurrent);
    let expendedSlots = 0;
    for (let lvl = 1; lvl <= 9; lvl++) {
      expendedSlots += character.spellcasting.levels[String(lvl)]?.slotsExpended || 0;
    }
    const pactLong = character.spellcasting.pactMagic || { slotLevel: 1, slotsTotal: 0, slotsExpended: 0 };
    if (pactLong.slotsTotal > 0) expendedSlots += pactLong.slotsExpended || 0;
    const longRes = (character.resources || []).filter(
      r => (r.resetOn === 'short' || r.resetOn === 'long') && r.current < r.max
    );
    const hasDeathSaves = character.combat.deathSaves.successes > 0 || character.combat.deathSaves.failures > 0;

    const lines = [];
    const postExh = restOpts.reduceExhaustion && fx.exhaustion > 0 ? fx.exhaustion - 1 : fx.exhaustion;
    const targetHp = computeEffectiveHpMax(hpMax, postExh);
    const exhHpNote = postExh >= 4 && hpMax > 0 ? ' <em>(½ max, Exh 4+)</em>' : '';
    lines.push(`<li><strong>Hit Points:</strong> ${hpCur} → <strong>${targetHp}</strong>${exhHpNote}</li>`);
    if (character.combat.hpTemp > 0) {
      lines.push(`<li><strong>Temp HP:</strong> ${restOpts.clearTempHp ? `${character.combat.hpTemp} → <strong>0</strong>` : `keep ${character.combat.hpTemp}`}</li>`);
    }
    if (hdRec.totalCount > 0) {
      lines.push(`<li><strong>Hit Dice:</strong> regain up to ${hdRec.cap} (${escHtml(character.combat.hitDiceCurrent || '0')} → <strong>${escHtml(hdRec.nextStr || '0')}</strong>)</li>`);
    }
    lines.push(`<li><strong>Spell Slots:</strong> ${expendedSlots > 0 ? `restore <strong>${expendedSlots}</strong> expended slot${expendedSlots === 1 ? '' : 's'}` : 'all already full'}</li>`);
    if (hasDeathSaves) {
      lines.push('<li><strong>Death Saves:</strong> reset to 0 / 0</li>');
    }
    if (longRes.length > 0) {
      longRes.forEach(r => {
        lines.push(`<li><strong>${escHtml(r.name)}:</strong> ${r.current}/${r.max} → <strong>${r.max}/${r.max}</strong></li>`);
      });
    } else {
      lines.push('<li><strong>Resources (SR/LR):</strong> all already full (Dawn/Manual unchanged).</li>');
    }
    if (fx.exhaustion > 0 && restOpts.reduceExhaustion) {
      lines.push(`<li><strong>Exhaustion:</strong> ${fx.exhaustion} → <strong>${fx.exhaustion - 1}</strong></li>`);
    }
    if (fx.concentration && restOpts.clearConcentration) {
      lines.push(`<li><strong>Concentration:</strong> end <em>${escHtml(fx.concentration)}</em></li>`);
    }

    const checks = [];
    if (character.combat.hpTemp > 0) {
      checks.push(`<label class="rest-option-row"><input type="checkbox" id="optClearTempHp"${restOpts.clearTempHp ? ' checked' : ''} /> Clear Temporary HP (${character.combat.hpTemp} → 0)</label>`);
    }
    if (fx.exhaustion > 0) {
      checks.push(`<label class="rest-option-row"><input type="checkbox" id="optReduceExhaustion"${restOpts.reduceExhaustion ? ' checked' : ''} /> Had food &amp; water (reduce Exhaustion ${fx.exhaustion} → ${fx.exhaustion - 1})</label>`);
    }
    if (fx.concentration) {
      checks.push(`<label class="rest-option-row"><input type="checkbox" id="optClearConcentration"${restOpts.clearConcentration ? ' checked' : ''} /> End active Concentration (${escHtml(fx.concentration)})</label>`);
    }

    body.innerHTML = `
      <div class="rest-summary-box">
        <strong>Long Rest Preview (8 hours)</strong>
        <ul>${lines.join('')}</ul>
      </div>
      ${checks.length ? `<div style="display:flex;flex-direction:column;gap:6px;">${checks.join('')}</div>` : ''}
      ${postExh >= 4 && hpMax > 0 ? '<div class="rest-note">Exhaustion level 4+: Effective HP maximum remains halved until Exhaustion drops below 4.</div>' : ''}
    `;
  }
}

function applyShortRest() {
  if (!character) return;
  const remainingPool = getEffectiveHdCurrentPool();
  const totalSpent = [...restPendingSpend.values()].reduce((a, b) => a + b, 0);
  const beforeHp = character.combat.hpCurrent;
  if (totalSpent > 0 || restPendingHealed > 0) {
    const effectiveMax = computeEffectiveHpMax(computeDerived(character).hpMax, character.status?.exhaustion || 0);
    character.combat.hpCurrent = effectiveMax > 0
      ? Math.max(beforeHp, Math.min(effectiveMax, beforeHp + restPendingHealed))
      : beforeHp + restPendingHealed;
    if (totalSpent > 0) {
      character.combat.hitDiceCurrent = formatHitDicePool(remainingPool) || '0';
    }
  }
  let pactRestored = 0;
  const pact = character.spellcasting.pactMagic;
  if (pact && pact.slotsTotal > 0 && pact.slotsExpended > 0) {
    pactRestored = pact.slotsExpended;
    pact.slotsExpended = 0;
  }
  const resCount = resetResourcesForRest(character, 'short');
  closeRestModal();
  populateSheetInputs();
  setDirty(true, undefined, { immediate: true });
  showNotice(
    `Short Rest applied: HP ${beforeHp} → ${character.combat.hpCurrent}` +
    (totalSpent ? `, spent ${totalSpent} Hit Die/Dice` : '') +
    (pactRestored ? `, restored ${pactRestored} Pact slot${pactRestored === 1 ? '' : 's'}` : '') +
    (resCount ? `, restored ${resCount} resource${resCount === 1 ? '' : 's'}` : '') +
    '. (Undo available)',
    'info'
  );
}

function applyLongRest() {
  if (!character) return;
  const beforeHp = character.combat.hpCurrent;
  const postExh = restOpts.reduceExhaustion && character.status.exhaustion > 0
    ? character.status.exhaustion - 1
    : character.status.exhaustion;
  character.combat.hpCurrent = computeEffectiveHpMax(computeDerived(character).hpMax, postExh);
  if (restOpts.clearTempHp) character.combat.hpTemp = 0;

  const hdRec = computeLongRestHitDiceRecovery(character.combat.hitDiceTotal, character.combat.hitDiceCurrent);
  if (hdRec.totalCount > 0 && hdRec.regainedCount > 0) {
    character.combat.hitDiceCurrent = hdRec.nextStr;
  }

  let slotsRestored = 0;
  for (let lvl = 1; lvl <= 9; lvl++) {
    const entry = character.spellcasting.levels[String(lvl)];
    if (entry && entry.slotsExpended > 0) {
      slotsRestored += entry.slotsExpended;
      entry.slotsExpended = 0;
    }
  }
  const pactLong = character.spellcasting.pactMagic;
  if (pactLong && pactLong.slotsTotal > 0 && pactLong.slotsExpended > 0) {
    slotsRestored += pactLong.slotsExpended;
    pactLong.slotsExpended = 0;
  }
  character.combat.deathSaves.successes = 0;
  character.combat.deathSaves.failures = 0;

  const resCount = resetResourcesForRest(character, 'long');
  if (restOpts.reduceExhaustion && character.status.exhaustion > 0) {
    character.status.exhaustion -= 1;
  }
  if (restOpts.clearConcentration) {
    character.status.concentration = '';
  }

  closeRestModal();
  populateSheetInputs();
  setDirty(true, undefined, { immediate: true });
  showNotice(
    `Long Rest applied: HP ${beforeHp} → ${character.combat.hpCurrent}` +
    (hdRec.regainedCount ? `, +${hdRec.regainedCount} Hit Die/Dice` : '') +
    (slotsRestored ? `, restored ${slotsRestored} spell slot${slotsRestored === 1 ? '' : 's'}` : '') +
    (resCount ? `, restored ${resCount} resource${resCount === 1 ? '' : 's'}` : '') +
    '. (Undo available)',
    'info'
  );
}

function setStatusModalOpen(open) {
  const backdrop = $('statusModalBackdrop');
  if (!backdrop) return;
  if (open) {
    backdrop.classList.remove('hidden');
    renderStatusUI();
    rememberAndFocusModal(backdrop, $('btnCloseStatusModal'));
  } else {
    restoreModalFocus(backdrop);
  }
}

function buildSpellbookShell() {
  const colGroups = [[0, 1, 2], [3, 4, 5], [6, 7, 8, 9]];
  $('spellbookGrid').innerHTML = colGroups.map(lvls => `
    <div class="spell-col">
      ${lvls.map(lvl => `
        <div class="spell-block" data-lvl="${lvl}">
          <div class="spell-block-head">
            <div class="spell-lvl-badge">${lvl}</div>
            ${lvl === 0
              ? `<div class="spell-head-title">Cantrips</div>`
              : `<div class="spell-slots-bar">
                   <label class="spell-slots-total">
                     <span>Slots</span>
                     <input type="number" min="0" max="9" value="0" id="slotsTotal_${lvl}" data-slots-total="${lvl}" aria-label="Level ${lvl} total spell slots" />
                   </label>
                   <div class="spell-slot-pips" id="slotPips_${lvl}" aria-label="Level ${lvl} expended spell slots"></div>
                 </div>`
            }
          </div>
          <div class="spell-block-body">
            <div class="spell-rows" id="spellRows_${lvl}"></div>
            <div class="spell-ruled-fill"></div>
            <div class="spell-add-wrap no-print">
              <span class="micro-label" style="margin:0;opacity:0.7;">${lvl === 0 ? 'At Will' : '○ Prep'}</span>
              <button type="button" class="btn btn-xs" data-add-spell="${lvl}">+ Add</button>
            </div>
          </div>
        </div>
      `).join('')}
    </div>
  `).join('');
}

function renderSpellSlotPips(lvl) {
  if (lvl === 0) return;
  const entry = character.spellcasting.levels[String(lvl)];
  const container = $(`slotPips_${lvl}`);
  if (!container || !entry) return;
  container.innerHTML = '';
  for (let i = 1; i <= entry.slotsTotal; i++) {
    const pip = document.createElement('button');
    pip.type = 'button';
    pip.className = `slot-pip${i <= entry.slotsExpended ? ' expended' : ''}`;
    pip.textContent = i <= entry.slotsExpended ? '×' : '';
    pip.title = `Slot ${i} (${i <= entry.slotsExpended ? 'expended' : 'available'})`;
    pip.setAttribute('aria-label', `Level ${lvl} slot ${i}`);
    pip.addEventListener('click', () => {
      entry.slotsExpended = entry.slotsExpended === i ? i - 1 : i;
      renderSpellSlotPips(lvl);
      refreshOpenSpellCastBars();
      setDirty(true, undefined, { immediate: true });
    });
    container.appendChild(pip);
  }
}

const expandedSpells = new Set();
const openSpellCastUpdaters = new Map();
const spellFilterState = { query: '', mode: 'all' };
let showPactBarEmpty = false;

function refreshOpenSpellCastBars() {
  for (const fn of openSpellCastUpdaters.values()) fn();
}

function updatePreparedSummaryUI() {
  if (!character) return;
  const sum = computePreparedSummary(character);
  const btn = $('spellPrepSummary');
  if (!btn) return;
  btn.textContent = sum.limit !== null
    ? `Prepared: ${sum.count} / ${sum.limit}`
    : `Prepared: ${sum.count}`;
  btn.classList.toggle('overridden', sum.override !== null);
  btn.classList.toggle('over-limit', sum.isOverLimit);
  btn.title = sum.override !== null
    ? `Manual limit (auto: ${sum.autoMax !== null ? sum.autoMax : 'none'}) — click to edit or reset`
    : sum.autoMax !== null
      ? `Auto-calculated prepared limit (${sum.autoMax}) — click to override`
      : 'Click to set a prepared spell limit';
  const inp = $('fieldPrepMaxOverride');
  if (inp && document.activeElement !== inp) {
    inp.value = sum.override !== null ? sum.override : '';
  }
}

function updateSpellFilterUI() {
  if (!character) return;
  const q = spellFilterState.query.trim();
  const isFiltering = q.length > 0 || spellFilterState.mode !== 'all';
  const clearBtn = $('btnClearSpellSearch');
  if (clearBtn) clearBtn.classList.toggle('hidden', q.length === 0);
  document.querySelectorAll('[data-spell-filter]').forEach(chip => {
    chip.classList.toggle('active', chip.dataset.spellFilter === spellFilterState.mode);
  });
  const countEl = $('spellFilterCount');
  if (!countEl) return;
  if (!isFiltering) {
    countEl.classList.add('hidden');
    countEl.textContent = '';
    return;
  }
  let total = character.spellcasting.cantrips.length;
  let shown = character.spellcasting.cantrips.filter(sp => matchesSpellFilter(sp, 0, spellFilterState)).length;
  for (let lvl = 1; lvl <= 9; lvl++) {
    const list = character.spellcasting.levels[String(lvl)]?.spells || [];
    total += list.length;
    shown += list.filter(sp => matchesSpellFilter(sp, lvl, spellFilterState)).length;
  }
  countEl.textContent = `${shown} / ${total} shown`;
  countEl.classList.remove('hidden');
}

function renderPactMagicBar() {
  if (!character) return;
  if (!isPlainObject(character.spellcasting.pactMagic)) {
    character.spellcasting.pactMagic = { slotLevel: 1, slotsTotal: 0, slotsExpended: 0 };
  }
  const pact = character.spellcasting.pactMagic;
  const hasSlots = pact.slotsTotal > 0;
  const bar = $('pactMagicBar');
  const addBtn = $('btnShowPactMagic');
  if (!bar || !addBtn) return;

  const visible = hasSlots || showPactBarEmpty;
  bar.classList.toggle('hidden', !visible);
  bar.classList.toggle('is-empty', !hasSlots);
  addBtn.classList.toggle('hidden', visible);

  const lvlInp = $('fieldPactSlotLevel');
  const totInp = $('fieldPactSlotsTotal');
  if (lvlInp && document.activeElement !== lvlInp) lvlInp.value = pact.slotLevel;
  if (totInp && document.activeElement !== totInp) totInp.value = pact.slotsTotal;

  const printSum = $('pactPrintSummary');
  if (printSum) {
    printSum.textContent = hasSlots
      ? `Lv ${pact.slotLevel} Slots (${pact.slotsTotal - pact.slotsExpended}/${pact.slotsTotal} available)`
      : '';
  }

  const pips = $('pactSlotPips');
  if (pips) {
    pips.innerHTML = '';
    for (let i = 1; i <= pact.slotsTotal; i++) {
      const pip = document.createElement('button');
      pip.type = 'button';
      pip.className = `slot-pip${i <= pact.slotsExpended ? ' expended' : ''}`;
      pip.textContent = i <= pact.slotsExpended ? '×' : '';
      pip.title = `Pact slot ${i} (${i <= pact.slotsExpended ? 'expended' : 'available'})`;
      pip.setAttribute('aria-label', `Pact Magic slot ${i}`);
      pip.addEventListener('click', () => {
        pact.slotsExpended = pact.slotsExpended === i ? i - 1 : i;
        renderPactMagicBar();
        refreshOpenSpellCastBars();
        setDirty(true, undefined, { immediate: true });
      });
      pips.appendChild(pip);
    }
  }
}

function castSpellAction(sp, lvl, choice) {
  if (!character || !sp) return;
  const spellName = String(sp.name || '').trim() || (lvl === 0 ? 'Cantrip' : `Level ${lvl} spell`);
  const notes = [];
  let spentLabel = '';

  if (choice && choice.kind === 'ritual') {
    spentLabel = 'as Ritual (no slot spent)';
  } else if (choice && choice.kind === 'pact') {
    const pact = character.spellcasting.pactMagic;
    if (!pact || pact.slotsExpended >= pact.slotsTotal) {
      showNotice(`No Pact Magic slots left to cast ${spellName}.`, 'error');
      return;
    }
    pact.slotsExpended += 1;
    spentLabel = `using Pact Lv ${pact.slotLevel} slot`;
  } else if (choice && choice.kind === 'standard') {
    const entry = character.spellcasting.levels[String(choice.level)];
    if (!entry || entry.slotsExpended >= entry.slotsTotal) {
      showNotice(`No Level ${choice.level} slots left to cast ${spellName}.`, 'error');
      return;
    }
    entry.slotsExpended += 1;
    spentLabel = `using Lv ${choice.level} slot`;
  } else if (lvl === 0) {
    spentLabel = 'at will';
  }

  if (sp.concentration) {
    const prev = String(character.status?.concentration || '').trim();
    if (prev && prev.toLowerCase() !== spellName.toLowerCase()) {
      character.status.concentration = spellName;
      notes.push(`Concentration: ${prev} → ${spellName}`);
    } else if (!prev) {
      character.status.concentration = spellName;
      notes.push(`Concentrating on ${spellName}`);
    } else {
      notes.push(`Still concentrating on ${spellName}`);
    }
  }

  if (choice && choice.kind === 'standard') renderSpellLevel(choice.level);
  if (choice && choice.kind === 'pact') renderPactMagicBar();
  if (choice && (choice.kind === 'standard' || choice.kind === 'pact') && lvl !== choice.level) {
    renderSpellLevel(lvl);
  }
  renderStatusUI();
  setDirty(true, undefined, { immediate: true });
  showNotice(
    `Cast ${spellName}${spentLabel ? ` ${spentLabel}` : ''}.` +
    (notes.length ? ` ${notes.join('. ')}.` : '') +
    ' (Undo available)',
    'info'
  );
}

function renderSpellLevel(lvl, focusNewIdx = null) {
  const list = lvl === 0
    ? character.spellcasting.cantrips
    : character.spellcasting.levels[String(lvl)].spells;
  const container = $(`spellRows_${lvl}`);
  if (!container) return;
  container.innerHTML = '';
  for (const k of [...openSpellCastUpdaters.keys()]) {
    if (k.startsWith(`${lvl}:`)) openSpellCastUpdaters.delete(k);
  }

  if (lvl > 0) {
    $(`slotsTotal_${lvl}`).value = character.spellcasting.levels[String(lvl)].slotsTotal;
    renderSpellSlotPips(lvl);
  }

  list.forEach((sp, idx) => {
    const rowKey = `${lvl}:${idx}`;
    const isExpanded = expandedSpells.has(rowKey);
    const isMatch = matchesSpellFilter(sp, lvl, spellFilterState);

    const row = document.createElement('div');
    row.className = `spell-row${isMatch ? '' : ' is-filtered-out'}`;

    if (lvl > 0) {
      const prep = document.createElement('button');
      prep.type = 'button';
      prep.className = `spell-prep-btn${sp.prepared ? ' prepared' : ''}`;
      prep.textContent = sp.prepared ? '●' : '';
      prep.title = sp.prepared ? 'Prepared (click to unprepare)' : 'Not prepared (click to prepare)';
      prep.setAttribute('aria-label', `Toggle prepared for ${sp.name || `level ${lvl} spell ${idx + 1}`}`);
      prep.addEventListener('click', () => {
        sp.prepared = !sp.prepared;
        prep.classList.toggle('prepared', sp.prepared);
        prep.textContent = sp.prepared ? '●' : '';
        updatePreparedSummaryUI();
        if (spellFilterState.mode === 'prepared') {
          const nowMatch = matchesSpellFilter(sp, lvl, spellFilterState);
          row.classList.toggle('is-filtered-out', !nowMatch);
          updateSpellFilterUI();
        }
        setDirty(true, undefined, { immediate: true });
      });
      row.appendChild(prep);
    }

    const toggleExpand = () => {
      if (expandedSpells.has(rowKey)) expandedSpells.delete(rowKey);
      else expandedSpells.add(rowKey);
      renderSpellLevel(lvl);
    };

    const nameBtn = document.createElement('button');
    nameBtn.type = 'button';
    nameBtn.className = `spell-name-btn${sp.name ? '' : ' empty'}`;
    nameBtn.textContent = sp.name || (lvl === 0 ? 'Unnamed cantrip' : 'Unnamed spell');
    nameBtn.title = 'Click to view or edit spell description';
    nameBtn.addEventListener('click', toggleExpand);
    row.appendChild(nameBtn);

    const badgesWrap = document.createElement('span');
    badgesWrap.className = 'spell-badges';
    const syncBadges = () => {
      badgesWrap.innerHTML = '';
      if (sp.ritual) {
        const b = document.createElement('span');
        b.className = 'spell-badge badge-r';
        b.textContent = 'R';
        b.title = 'Ritual';
        badgesWrap.appendChild(b);
      }
      if (sp.concentration) {
        const b = document.createElement('span');
        b.className = 'spell-badge badge-c';
        b.textContent = 'C';
        b.title = 'Concentration';
        badgesWrap.appendChild(b);
      }
      const mCost = String(sp.materialCost || '').trim();
      if (mCost) {
        const b = document.createElement('span');
        b.className = 'spell-badge badge-m no-print';
        b.textContent = '$';
        b.title = `Material cost: ${mCost}`;
        badgesWrap.appendChild(b);
      }
    };
    syncBadges();
    row.appendChild(badgesWrap);

    const chev = document.createElement('button');
    chev.type = 'button';
    chev.className = 'spell-chevron no-print';
    chev.textContent = isExpanded ? '▾' : '▸';
    chev.title = isExpanded ? 'Hide spell details' : 'Show spell details';
    chev.addEventListener('click', toggleExpand);
    row.appendChild(chev);

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'attack-del no-print';
    del.textContent = '×';
    del.title = 'Remove spell';
    del.addEventListener('click', () => {
      const removed = (sp.name || '').trim() || (lvl === 0 ? 'cantrip' : 'spell');
      expandedSpells.delete(rowKey);
      for (const k of [...expandedSpells]) {
        if (k.startsWith(`${lvl}:`)) expandedSpells.delete(k);
      }
      list.splice(idx, 1);
      renderSpellLevel(lvl);
      updatePreparedSummaryUI();
      updateSpellFilterUI();
      setDirty(true, undefined, { immediate: true });
      showNotice(`Deleted "${removed}". (Undo available)`, 'info');
    });
    row.appendChild(del);

    container.appendChild(row);

    if (isExpanded) {
      const drawer = document.createElement('div');
      drawer.className = 'spell-detail-drawer no-print';

      // 1-click Cast bar
      const castBar = document.createElement('div');
      castBar.className = 'spell-cast-bar';
      const rebuildCastBar = () => {
        castBar.innerHTML = '';
        if (lvl === 0) {
          const info = document.createElement('span');
          info.className = 'spell-cast-empty';
          info.textContent = sp.concentration ? 'Cantrip · Concentration' : 'Cantrip · At will';
          const castBtn = document.createElement('button');
          castBtn.type = 'button';
          castBtn.className = 'btn btn-xs btn-primary';
          castBtn.textContent = 'Cast';
          castBtn.addEventListener('click', () => castSpellAction(sp, 0, null));
          castBar.append(info, castBtn);
          return;
        }

        const slotOpts = getAvailableCastSlots(character.spellcasting, lvl);
        const firstAvailIdx = slotOpts.findIndex(o => o.remaining > 0);
        if (slotOpts.length > 0) {
          const sel = document.createElement('select');
          sel.setAttribute('aria-label', 'Choose slot to cast with');
          slotOpts.forEach((opt, oi) => {
            const o = document.createElement('option');
            o.value = String(oi);
            o.textContent = opt.label;
            if (opt.remaining <= 0) o.disabled = true;
            sel.appendChild(o);
          });
          if (firstAvailIdx >= 0) sel.value = String(firstAvailIdx);

          const castBtn = document.createElement('button');
          castBtn.type = 'button';
          castBtn.className = 'btn btn-xs btn-primary';
          castBtn.textContent = 'Cast';
          castBtn.disabled = firstAvailIdx < 0;
          castBtn.addEventListener('click', () => {
            const picked = slotOpts[Number(sel.value)];
            if (picked) castSpellAction(sp, lvl, picked);
          });
          castBar.append(sel, castBtn);
        } else {
          const noneMsg = document.createElement('span');
          noneMsg.className = 'spell-cast-empty';
          noneMsg.textContent = `No Lv ${lvl}+ slots set`;
          castBar.appendChild(noneMsg);
        }

        if (sp.ritual) {
          const ritBtn = document.createElement('button');
          ritBtn.type = 'button';
          ritBtn.className = 'btn btn-xs';
          ritBtn.textContent = 'Cast as Ritual';
          ritBtn.title = 'Cast without expending a spell slot';
          ritBtn.addEventListener('click', () => castSpellAction(sp, lvl, { kind: 'ritual' }));
          castBar.appendChild(ritBtn);
        }
      };
      rebuildCastBar();
      openSpellCastUpdaters.set(rowKey, rebuildCastBar);

      const grid = document.createElement('div');
      grid.className = 'spell-detail-grid';

      const makeField = (labelText, key, placeholder, span2 = false) => {
        const wrap = document.createElement('div');
        wrap.className = `spell-detail-field${span2 ? ' span-2' : ''}`;
        const lbl = document.createElement('label');
        lbl.textContent = labelText;
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.value = sp[key] || '';
        inp.placeholder = placeholder;
        inp.addEventListener('input', () => {
          sp[key] = inp.value;
          if (key === 'name') {
            nameBtn.textContent = sp.name || (lvl === 0 ? 'Unnamed cantrip' : 'Unnamed spell');
            nameBtn.classList.toggle('empty', !sp.name);
          }
          if (key === 'materialCost') {
            syncBadges();
          }
          setDirty(true);
        });
        wrap.append(lbl, inp);
        return { wrap, inp };
      };

      const nameField = makeField('Spell Name', 'name', 'e.g. Shield', true);
      const schoolField = makeField('School', 'school', 'Abjuration');
      const timeField = makeField('Casting Time', 'castingTime', '1 reaction');
      const rangeField = makeField('Range', 'range', 'Self');
      const compField = makeField('Components', 'components', 'V, S');
      const durField = makeField('Duration', 'duration', '1 round', true);
      const costField = makeField('Material Cost', 'materialCost', 'e.g. 10 gp charcoal, incense', true);
      grid.append(nameField.wrap, schoolField.wrap, timeField.wrap, rangeField.wrap, compField.wrap, durField.wrap, costField.wrap);

      const flagsRow = document.createElement('div');
      flagsRow.className = 'spell-drawer-flags';
      const makeFlag = (labelText, key) => {
        const lbl = document.createElement('label');
        lbl.className = 'spell-flag-check';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = Boolean(sp[key]);
        cb.addEventListener('change', () => {
          sp[key] = cb.checked;
          syncBadges();
          rebuildCastBar();
          updateSpellFilterUI();
          setDirty(true, undefined, { immediate: true });
        });
        const span = document.createElement('span');
        span.textContent = labelText;
        lbl.append(cb, span);
        return lbl;
      };
      flagsRow.append(makeFlag('Ritual (R)', 'ritual'), makeFlag('Concentration (C)', 'concentration'));

      const descWrap = document.createElement('div');
      descWrap.className = 'spell-detail-field';
      const descLbl = document.createElement('label');
      descLbl.textContent = 'Description (Markdown)';

      const descView = document.createElement('div');
      descView.className = 'spell-desc-view';
      descView.tabIndex = 0;
      const descTa = document.createElement('textarea');
      descTa.rows = 4;
      descTa.value = sp.description || '';
      descTa.placeholder = 'Full spell description (supports **bold**, *italic*, - lists)...';
      descTa.classList.add('hidden');

      const renderDescView = () => {
        if (!descTa.value.trim()) {
          descView.innerHTML = '<span class="md-placeholder">Click to add a description...</span>';
        } else {
          descView.innerHTML = renderMarkdown(descTa.value);
        }
      };
      renderDescView();

      const openDescEdit = () => {
        descView.classList.add('hidden');
        descTa.classList.remove('hidden');
        descTa.focus();
      };
      const closeDescEdit = () => {
        descTa.classList.add('hidden');
        descView.classList.remove('hidden');
        renderDescView();
      };

      descView.addEventListener('click', e => {
        if (e.target && e.target.closest) {
          if (e.target.closest('a')) return;
          const wikiBtn = e.target.closest('.md-wikilink');
          if (wikiBtn) {
            e.preventDefault();
            e.stopPropagation();
            openNoteByWikilink(wikiBtn.dataset.wikilink || '');
            return;
          }
          const cb = e.target.closest('.md-task-cb');
          if (cb) {
            e.stopPropagation();
            const lineIdx = Number(cb.dataset.taskLine);
            if (Number.isInteger(lineIdx)) {
              sp.description = toggleMarkdownTaskLine(sp.description, lineIdx);
              descTa.value = sp.description;
              renderDescView();
              setDirty(true, undefined, { immediate: true });
            }
            return;
          }
        }
        openDescEdit();
      });
      descView.addEventListener('focus', openDescEdit);
      descTa.addEventListener('input', () => {
        sp.description = descTa.value;
        setDirty(true);
      });
      descTa.addEventListener('blur', closeDescEdit);
      descTa.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          descTa.blur();
        }
      });

      descWrap.append(descLbl, descView, descTa);

      const foot = document.createElement('div');
      foot.style.display = 'flex';
      foot.style.justifyContent = 'flex-end';
      const doneBtn = document.createElement('button');
      doneBtn.type = 'button';
      doneBtn.className = 'btn btn-xs btn-primary';
      doneBtn.textContent = 'Close';
      doneBtn.addEventListener('click', toggleExpand);
      foot.appendChild(doneBtn);

      drawer.append(castBar, grid, flagsRow, descWrap, foot);
      container.appendChild(drawer);

      if (focusNewIdx === idx) {
        requestAnimationFrame(() => nameField.inp.focus());
      }
    }
  });
}

function resetSpellUiState() {
  expandedSpells.clear();
  openSpellCastUpdaters.clear();
  spellFilterState.query = '';
  spellFilterState.mode = 'all';
  showPactBarEmpty = false;
  const searchInp = $('spellSearchInput');
  if (searchInp) searchInp.value = '';
  resetNotesUiState();
}

function renderAllSpellLevels() {
  for (let lvl = 0; lvl <= 9; lvl++) renderSpellLevel(lvl);
  updatePreparedSummaryUI();
  updateSpellFilterUI();
  renderPactMagicBar();
}

function updateDerivedDOM() {
  if (!character) return;
  const d = computeDerived(character);

  const hasNamedClass = character.classes.some(cl => String(cl.name || '').trim().length > 0);
  const classBtn = $('classDisplay');
  classBtn.textContent = hasNamedClass ? d.classSummary : `Add class (${d.classSummary})`;
  classBtn.classList.toggle('empty', !hasNamedClass);
  $('classTotalLevel').textContent = d.totalLevel;

  ABILITIES.forEach(a => {
    $(`modVal_${a.key}`).textContent = fmtMod(d.abilityMods[a.key]);
    const abEffBtn = $(`scoreEffective_${a.key}`);
    const abInp = $(`score_${a.key}`);
    const abModded = Boolean(d.abilityModified[a.key]);
    if (abEffBtn && abInp) {
      abInp.classList.toggle('mod-base-hidden', abModded);
      abEffBtn.classList.toggle('hidden', !abModded);
      if (abModded) {
        abEffBtn.textContent = String(d.effectiveAbilities[a.key]);
        abEffBtn.title = `${d.breakdowns.abilities[a.key].text} — click to inspect or edit base score`;
      }
    }
    const modTrigger = $(`mod_${a.key}`);
    if (modTrigger) {
      modTrigger.title = abModded
        ? `${a.name} check (${d.breakdowns.abilities[a.key].text}) — click to roll`
        : `Click to roll ${a.name} check`;
    }
    const saveDot = $(`saveDot_${a.key}`);
    const isSaveProf = Boolean(character.savingThrows[a.key]);
    saveDot.dataset.level = isSaveProf ? '1' : '0';
    saveDot.textContent = isSaveProf ? '●' : '';
    const saveOv = toNullableNum(character.savingThrowOverrides?.[a.key]);
    const saveEl = $(`saveTotal_${a.key}`);
    saveEl.textContent = fmtMod(d.savingThrows[a.key]);
    saveEl.classList.toggle('overridden', saveOv !== null);
    saveEl.classList.toggle('mod-active', Boolean(d.saveModified[a.key]));
    saveEl.title = `${d.breakdowns.savingThrows[a.key].text} — click to inspect or override`;
    const saveInp = $(`fieldSaveOverride_${a.key}`);
    if (saveInp && document.activeElement !== saveInp) {
      saveInp.value = saveOv !== null ? saveOv : '';
    }
  });

  SKILLS.forEach(s => {
    const rank = character.skills[s.key] || 0;
    const dot = $(`skillDot_${s.key}`);
    dot.dataset.level = String(rank);
    dot.textContent = rank === 2 ? '★' : rank === 1 ? '●' : '';
    const skillOv = toNullableNum(character.skillOverrides?.[s.key]);
    const skillEl = $(`skillTotal_${s.key}`);
    skillEl.textContent = fmtMod(d.skills[s.key]);
    skillEl.classList.toggle('overridden', skillOv !== null);
    skillEl.classList.toggle('mod-active', Boolean(d.skillModified[s.key]));
    skillEl.title = `${d.breakdowns.skills[s.key].text} — click to inspect or override`;
    const skillInp = $(`fieldSkillOverride_${s.key}`);
    if (skillInp && document.activeElement !== skillInp) {
      skillInp.value = skillOv !== null ? skillOv : '';
    }
  });

  const pbEl = $('pbDisplay');
  pbEl.textContent = fmtMod(d.pb);
  pbEl.classList.toggle('overridden', character.proficiencyBonusOverride !== null);
  pbEl.classList.toggle('mod-active', Boolean(d.pbModified));
  pbEl.title = `${d.breakdowns.pb.text} — click to inspect or override`;

  const passiveEl = $('passivePerceptionDisplay');
  passiveEl.textContent = d.passivePerception;
  passiveEl.classList.toggle('mod-active', Boolean(d.breakdowns.passivePerception.modified));
  passiveEl.title = `${d.breakdowns.passivePerception.text} — click for breakdown`;

  const initEl = $('initDisplay');
  initEl.textContent = fmtMod(d.initiative);
  initEl.classList.toggle('overridden', character.combat.initiativeOverride !== null);
  initEl.classList.toggle('mod-active', Boolean(d.initModified));
  initEl.title = `${d.breakdowns.initiative.text} — click to inspect or override`;

  // Effective AC, Speed, and HP Max display swap when modifiers target them
  const acInp = $('fieldAc');
  const acEff = $('acEffectiveDisplay');
  if (acInp && acEff) {
    acInp.classList.toggle('mod-base-hidden', Boolean(d.acModified));
    acEff.classList.toggle('hidden', !d.acModified);
    if (d.acModified) {
      acEff.textContent = String(d.ac);
      acEff.title = `${d.breakdowns.ac.text} — click to inspect or edit base AC`;
    }
  }
  const spdInp = $('fieldSpeed');
  const spdEff = $('speedEffectiveDisplay');
  if (spdInp && spdEff) {
    spdInp.classList.toggle('mod-base-hidden', Boolean(d.speedModified));
    spdEff.classList.toggle('hidden', !d.speedModified);
    if (d.speedModified) {
      spdEff.textContent = d.speed;
      spdEff.title = `${d.breakdowns.speed.text} — click to inspect or edit base Speed`;
    }
  }
  const hpMaxInp = $('fieldHpMax');
  const hpMaxEff = $('hpMaxEffectiveDisplay');
  if (hpMaxInp && hpMaxEff) {
    hpMaxInp.classList.toggle('mod-base-hidden', Boolean(d.hpMaxModified));
    hpMaxEff.classList.toggle('hidden', !d.hpMaxModified);
    if (d.hpMaxModified) {
      hpMaxEff.textContent = String(d.hpMax);
      hpMaxEff.title = `${d.breakdowns.hpMax.text} — click to inspect or edit base HP Max`;
    }
  }

  const inspBtn = $('btnInspiration');
  inspBtn.setAttribute('aria-pressed', character.inspiration ? 'true' : 'false');
  inspBtn.textContent = character.inspiration ? '★' : '';

  document.querySelectorAll('[data-death-succ]').forEach(btn => {
    const n = Number(btn.dataset.deathSucc);
    btn.classList.toggle('active', character.combat.deathSaves.successes >= n);
  });
  document.querySelectorAll('[data-death-fail]').forEach(btn => {
    const n = Number(btn.dataset.deathFail);
    btn.classList.toggle('active', character.combat.deathSaves.failures >= n);
  });

  const spDcEl = $('spellSaveDcDisplay');
  spDcEl.textContent = d.spellSaveDc;
  spDcEl.classList.toggle('overridden', character.spellcasting.saveDcOverride !== null);
  spDcEl.classList.toggle('mod-active', Boolean(d.spellDcModified));
  spDcEl.title = `${d.breakdowns.spellSaveDc.text} — click to inspect or override`;

  const spAtkEl = $('spellAttackDisplay');
  spAtkEl.textContent = fmtMod(d.spellAttackBonus);
  spAtkEl.classList.toggle('overridden', character.spellcasting.attackBonusOverride !== null);
  spAtkEl.classList.toggle('mod-active', Boolean(d.spellAtkModified));
  spAtkEl.title = `${d.breakdowns.spellAttackBonus.text} — click to inspect or override`;

  updatePreparedSummaryUI();
  renderModifiersStrip();
  renderStatBreakdown();

  // XP next-level progress tooltip & ready-to-level badge
  const xpInfo = getXpProgress(character.xp, d.totalLevel);
  const xpInput = $('fieldXp');
  if (xpInput) {
    xpInput.title = xpInfo.nextThreshold !== null
      ? `Level ${d.totalLevel} → ${d.totalLevel + 1}: ${xpInfo.xp.toLocaleString()} / ${xpInfo.nextThreshold.toLocaleString()} XP` +
        (xpInfo.readyToLevel ? ' (ready to level up!)' : ` (${xpInfo.remaining.toLocaleString()} remaining)`)
      : `Level 20 (max level) · ${xpInfo.xp.toLocaleString()} XP`;
  }
  const xpBadge = $('xpReadyBadge');
  if (xpBadge) xpBadge.classList.toggle('hidden', !xpInfo.readyToLevel);

  // Total coin wealth in GP
  const coinTotalEl = $('coinTotalGp');
  if (coinTotalEl) {
    const gpTotal = computeTotalGp(character.currency);
    coinTotalEl.textContent = `${gpTotal % 1 === 0 ? gpTotal : gpTotal.toFixed(2)} gp`;
  }
}

function closeAllProfOverrides() {
  ABILITIES.forEach(a => {
    $(`saveOverrideWrap_${a.key}`)?.classList.add('hidden');
    $(`saveTotal_${a.key}`)?.classList.remove('hidden');
  });
  SKILLS.forEach(s => {
    $(`skillOverrideWrap_${s.key}`)?.classList.add('hidden');
    $(`skillTotal_${s.key}`)?.classList.remove('hidden');
  });
}

function closeHpHelper() {
  $('hpHelperPopover')?.classList.add('hidden');
  $('btnToggleHpHelper')?.setAttribute('aria-expanded', 'false');
}

function closeAllInlineOverrides() {
  $('pbOverrideWrap')?.classList.add('hidden');
  $('initOverrideWrap')?.classList.add('hidden');
  $('spellDcOverrideWrap')?.classList.add('hidden');
  $('spellAtkOverrideWrap')?.classList.add('hidden');
  $('spellPrepOverrideWrap')?.classList.add('hidden');
  $('classPopover')?.classList.add('hidden');
  closeAllProfOverrides();
  closeHpHelper();
  closeStatBreakdown();
}

function populateSheetInputs() {
  $('fieldName').value = character.name;
  $('fieldBackground').value = character.background;
  $('fieldPlayerName').value = character.playerName;
  $('fieldRace').value = character.race;
  $('fieldAlignment').value = character.alignment;
  $('fieldXp').value = character.xp;

  $('fieldPbOverride').value = character.proficiencyBonusOverride ?? '';
  ABILITIES.forEach(a => {
    $(`score_${a.key}`).value = character.abilities[a.key];
  });
  $('fieldOtherProficiencies').value = character.otherProficiencies;

  $('fieldAc').value = character.combat.ac;
  $('fieldInitOverride').value = character.combat.initiativeOverride ?? '';
  $('fieldSpeed').value = character.combat.speed;
  $('fieldHpMax').value = character.combat.hpMax;
  $('fieldHpCurrent').value = character.combat.hpCurrent;
  $('fieldHpTemp').value = character.combat.hpTemp;
  $('fieldHitDiceTotal').value = character.combat.hitDiceTotal;
  $('fieldHitDiceCurrent').value = character.combat.hitDiceCurrent;

  $('fieldAttacksNotes').value = character.attacksNotes;
  $('fieldCp').value = character.currency.cp;
  $('fieldSp').value = character.currency.sp;
  $('fieldEp').value = character.currency.ep;
  $('fieldGp').value = character.currency.gp;
  $('fieldPp').value = character.currency.pp;
  $('fieldEquipment').value = character.equipment;

  $('fieldTraits').value = character.personality.traits;
  $('fieldIdeals').value = character.personality.ideals;
  $('fieldBonds').value = character.personality.bonds;
  $('fieldFlaws').value = character.personality.flaws;
  $('fieldFeaturesAndTraits').value = character.featuresAndTraits;

  // Page 2 fields
  $('fieldNameP2').value = character.name;
  $('fieldAge').value = character.details.age;
  $('fieldHeight').value = character.details.height;
  $('fieldWeight').value = character.details.weight;
  $('fieldEyes').value = character.details.eyes;
  $('fieldSkin').value = character.details.skin;
  $('fieldHair').value = character.details.hair;
  $('fieldAppearance').value = character.details.appearance;
  $('fieldBackstory').value = character.details.backstory;
  $('fieldAllies').value = character.details.allies;
  $('fieldOrgName').value = character.details.organizationName;
  $('fieldAdditionalFeatures').value = character.details.additionalFeatures;
  $('fieldTreasure').value = character.details.treasure;
  renderDetailImages();

  closeAllInlineOverrides();

  // Page 3 fields
  $('fieldSpellClass').value = character.spellcasting.className;
  $('fieldSpellAbility').value = character.spellcasting.ability;
  $('fieldSpellDcOverride').value = character.spellcasting.saveDcOverride ?? '';
  $('fieldSpellAtkOverride').value = character.spellcasting.attackBonusOverride ?? '';

  renderClassRows();
  renderAttacks();
  renderAllSpellLevels();
  renderStatusUI();
  renderResources();
  renderCompanions();
  renderNotes({ forceCloseLive: true });
  renderModifiersStrip();
  if (!$('resourcesModalBackdrop').classList.contains('hidden')) renderResourcesEditor();
  if (!$('modifiersModalBackdrop').classList.contains('hidden')) renderModifiersEditor();
  updateDerivedDOM();
  syncPrintMirrors();
}

function showSheetView(preservePage = false) {
  guideOpen = false;
  $('guideView').classList.add('hidden');
  applyLayoutMode();
  $('startScreen').classList.add('hidden');
  $('sheetContainer').classList.remove('hidden');
  $('pageTabs').classList.remove('hidden');
  $('btnUndo').classList.remove('hidden');
  $('btnRedo').classList.remove('hidden');
  $('btnDiceDrawer').classList.remove('hidden');
  $('btnRestModal').classList.remove('hidden');
  $('btnStartTopLoad').classList.add('hidden');
  $('fileMenuWrap').classList.remove('hidden');
  $('fileMenu').classList.add('hidden');
  $('btnFileMenu').setAttribute('aria-expanded', 'false');
  showStartError('');
  if (!preservePage) setActivePage(1);
  populateSheetInputs();
  updateFileBadge();
  updateUndoRedoButtons();
  document.title = character.name
    ? `${character.name} — D&D 5e Character Sheet`
    : 'D&D 5e Character Sheet';
}

function showStartScreen(openCreateForm = false) {
  guideOpen = false;
  $('guideView').classList.add('hidden');
  $('sheetContainer').classList.add('hidden');
  $('startScreen').classList.remove('hidden');
  $('pageTabs').classList.add('hidden');
  $('btnUndo').classList.add('hidden');
  $('btnRedo').classList.add('hidden');
  $('btnDiceDrawer').classList.add('hidden');
  $('btnRestModal').classList.add('hidden');
  setDiceDrawerOpen(false);
  $('btnStartTopLoad').classList.remove('hidden');
  $('fileMenu').classList.add('hidden');
  $('btnFileMenu').setAttribute('aria-expanded', 'false');
  $('saveStatus').classList.add('hidden');
  $('fileBadge').classList.add('hidden');
  $('concHeaderBadge').classList.add('hidden');
  setStatusModalOpen(false);
  setResourcesModalOpen(false);
  setModifiersModalOpen(false);
  closeStatBreakdown();
  closeRestModal();
  closeShareModal();
  closeDropboxModal();
  closeGDriveModal();
  updateUndoRedoButtons();
  $('startChoiceView').classList.toggle('hidden', openCreateForm);
  $('createCharacterForm').classList.toggle('hidden', !openCreateForm);
  showStartError('');
  document.title = 'D&D 5e Character Sheet';
}

/* -----------------------------------------------------------------------
   7. FILE I/O: IN-PLACE SAVE (draw.io pattern) + DOWNLOAD COPY
   ----------------------------------------------------------------------- */
function buildSerializedJson() {
  const envelope = serializeEnvelope(character, preservedEnvelope);
  return {
    envelope,
    jsonText: JSON.stringify(envelope, null, 2),
    suggestedName: currentFileName || `${slugify(character.name)}.5echar`
  };
}

function downloadJsonCopy() {
  if (!character) return;
  const { envelope, jsonText, suggestedName } = buildSerializedJson();
  preservedEnvelope = envelope;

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
  if (!currentFileHandle && !currentDropboxPath && !currentGDriveFileId) {
    flushHistoryCommit();
    history.markSaved(character);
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
  if (!character || saveInFlight) return;
  const { envelope, jsonText, suggestedName } = buildSerializedJson();

  // 0. Overwrite linked cloud file directly (works in every browser on HTTPS / localhost)
  if (currentDropboxPath) {
    await saveCurrentCharacterToDropbox(currentDropboxPath);
    return;
  }
  if (currentGDriveFileId) {
    await saveCurrentCharacterToGDrive(currentFileName, { existingFileId: currentGDriveFileId });
    return;
  }

  // 1. Overwrite existing opened file handle directly (like draw.io in Chromium)
  if (currentFileHandle) {
    saveInFlight = true;
    const saveRev = editRevision;
    try {
      const ok = await ensureReadWritePermission(currentFileHandle);
      if (!ok) {
        showNotice(
          `Write permission was declined for "${currentFileName}". Click Download to save a copy instead.`,
          'warning'
        );
        return;
      }
      await writeToHandle(currentFileHandle, jsonText);
      try {
        const updatedFile = await currentFileHandle.getFile();
        currentFileLastModified = Number(updatedFile.lastModified) || Date.now();
      } catch {
        currentFileLastModified = Date.now();
      }
      idbPutHandle(ensureSessionTabId(), currentFileHandle);
      preservedEnvelope = envelope;
      if (editRevision === saveRev) {
        flushHistoryCommit();
        history.markSaved(character);
        const t = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        setDirty(false, `✓ Saved ${t}`);
        hideNotice();
      } else {
        showNotice('Saved earlier version, but newer edits are still unsaved. Save again when ready.', 'warning');
      }
      return;
    } catch (err) {
      console.warn('In-place write failed:', err);
      showNotice(
        `Could not overwrite "${currentFileName}" (${err.message}). Use Download to save a backup copy.`,
        'error'
      );
      return;
    } finally {
      saveInFlight = false;
    }
  }

  // 2. First save on a new/unlinked character: ask where to save once and keep handle
  if (SUPPORTS_FS_SAVE) {
    saveInFlight = true;
    const saveRev = editRevision;
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName,
        types: [{ description: 'D&D 5e Character File', accept: { 'application/json': ['.5echar', '.json'] } }],
        excludeAcceptAllOption: false
      });
      await writeToHandle(handle, jsonText);
      currentFileHandle = handle;
      currentFileName = handle.name || suggestedName;
      try {
        const updatedFile = await handle.getFile();
        currentFileLastModified = Number(updatedFile.lastModified) || Date.now();
      } catch {
        currentFileLastModified = Date.now();
      }
      idbPutHandle(ensureSessionTabId(), handle);
      preservedEnvelope = envelope;
      updateFileBadge();
      if (editRevision === saveRev) {
        flushHistoryCommit();
        history.markSaved(character);
        const t = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        setDirty(false, `✓ Saved ${t}`);
        hideNotice();
      } else {
        showNotice('Saved earlier version, but newer edits are still unsaved. Save again when ready.', 'warning');
      }
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      console.warn('showSaveFilePicker unavailable, falling back to download:', err);
    } finally {
      saveInFlight = false;
    }
  }

  // 3. Fallback download when direct file saving is unavailable
  downloadJsonCopy();
  showNotice('Downloaded a saved copy of your character.', 'info');
}

function applyLoadedJson(rawText, handle, fileName, lastModified = 0, opts = {}) {
  try {
    const result = parseAndLoadJsonText(rawText);
    character = result.character;
    preservedEnvelope = result.preservedEnvelope;
    currentFileHandle = handle || null;
    currentFileName = fileName || '';
    currentDropboxPath = opts.dropboxPath ? String(opts.dropboxPath) : '';
    currentGDriveFileId = opts.gdriveFileId ? String(opts.gdriveFileId) : '';
    currentFileLastModified = Number(lastModified) || 0;
    if (currentFileHandle) {
      idbPutHandle(ensureSessionTabId(), currentFileHandle);
    } else if (sessionTabId && !opts.preserveStoredHandle) {
      idbDeleteHandle(sessionTabId);
    }
    cancelHistoryTimer();
    resetSpellUiState();
    history.reset(character, result.migratedFrom === null);
    setDirty(false, '✓ Saved', { skipSession: true });
    showSheetView(Boolean(opts.preserveActivePage));
    persistSessionNow();

    if (result.isFutureVersion) {
      showNotice(
        `Loaded "${character.name || 'Unnamed'}" from newer schema v${result.originalSchemaVersion} (this page supports v${SCHEMA_VERSION}). Unknown fields and version v${result.originalSchemaVersion} will be preserved when you save.`,
        'warning'
      );
    } else if (result.migratedFrom !== null) {
      showNotice(
        `Migrated "${character.name || 'Unnamed'}" from schema v${result.migratedFrom} to v${SCHEMA_VERSION}. Click Save to persist the updated format.`,
        'info'
      );
      setDirty(true, undefined, { skipHistory: true });
    } else {
      hideNotice();
    }
  } catch (err) {
    if (!character) {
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
      if (character && isDirty && !confirm('You have unsaved changes. Replace the current character with this file?')) {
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

async function openShareModal() {
  if (!character) return;
  const backdrop = $('shareModalBackdrop');
  const input = $('shareLinkInput');
  const sizeEl = $('shareLinkSize');
  const warnEl = $('shareLinkWarn');
  const copyBtn = $('btnCopyShareLink');
  const nativeBtn = $('btnNativeShareFile');
  const fileHint = $('shareFileHint');

  copyBtn.textContent = 'Copy Link';
  $('btnCopyShareMarkdown').textContent = 'Copy Markdown';
  $('btnCopyShareRaw').textContent = 'Copy Raw URL';
  activeSharePayloads = null;
  input.value = 'Generating link…';
  sizeEl.textContent = '';
  warnEl.classList.add('hidden');
  warnEl.textContent = '';

  const supportsShareFile = canShareCharacterFile();
  nativeBtn.classList.toggle('hidden', !supportsShareFile);
  fileHint.textContent = supportsShareFile
    ? 'Send your full .5echar file using your device share menu.'
    : 'Use Download .5echar Copy to save or send the full file.';

  backdrop.classList.remove('hidden');
  rememberAndFocusModal(backdrop, $('btnCloseShareModal'));

  try {
    const { envelope } = buildSerializedJson();
    const { envelope: linkEnv, removedImages } = stripImagesForShare(envelope);
    const { fragment, compressed } = await encodeShareFragment(JSON.stringify(linkEnv));
    const isLocalFile = window.location.protocol === 'file:' || window.location.origin === 'null';
    const baseUrl = getShareBaseUrl(window.location, PUBLIC_SHARE_URL);
    const fullUrl = `${baseUrl}${fragment}`;
    const derivedSummary = computeDerived(character).classSummary;
    activeSharePayloads = buildShareLinkPayloads(character, derivedSummary, fullUrl);
    input.value = fullUrl;
    sizeEl.textContent = `${fullUrl.length.toLocaleString()} chars${compressed ? '' : ' (uncompressed)'}`;

    const warnings = [];
    if (removedImages) {
      warnings.push('Portrait / organization symbol images were omitted from the link. Use Share File or Download to include images.');
    }
    $('shareLinkMeta').textContent = isLocalFile
      ? 'Snapshot of your character right now. Uses your hosted 5echar link.'
      : 'Snapshot of your character right now — future edits do not update this link.';
    if (warnings.length) {
      warnEl.textContent = warnings.join(' ');
      warnEl.classList.remove('hidden');
    }
  } catch (err) {
    input.value = '';
    warnEl.textContent = `Could not create share link: ${err.message}`;
    warnEl.classList.remove('hidden');
  }
}

function closeShareModal() {
  restoreModalFocus($('shareModalBackdrop'));
}

/* -----------------------------------------------------------------------
   DROPBOX APP FOLDER SYNC (OAuth 2.0 PKCE, zero external SDK)
   ----------------------------------------------------------------------- */
let dropboxAuthCache = null;
let dropboxAuthHydrated = false;
let dropboxFilesCache = [];
let dropboxBusy = false;

function getDropboxAuth() {
  if (dropboxAuthCache) return dropboxAuthCache;
  try {
    if (typeof sessionStorage !== 'undefined') {
      dropboxAuthCache = parseDropboxAuthStorage(sessionStorage.getItem(DROPBOX_TOKEN_KEY));
    }
  } catch { /* ignore */ }
  return dropboxAuthCache;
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
    dropboxAuthHydrated = true;
    return null;
  }
  const existing = getDropboxAuth();
  if (existing) {
    dropboxAuthHydrated = true;
    idbPutDropboxAuth(existing);
    return existing;
  }
  const fromDb = await idbGetDropboxAuth();
  const parsed = fromDb ? parseDropboxAuthStorage(JSON.stringify(fromDb)) : null;
  dropboxAuthHydrated = true;
  if (parsed) {
    dropboxAuthCache = parsed;
    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem(DROPBOX_TOKEN_KEY, JSON.stringify(parsed));
      }
    } catch { /* ignore */ }
  }
  return parsed;
}

function saveDropboxAuth(auth) {
  dropboxAuthHydrated = true;
  dropboxAuthCache = auth ? { ...auth } : null;
  try {
    if (typeof sessionStorage !== 'undefined') {
      if (dropboxAuthCache) sessionStorage.setItem(DROPBOX_TOKEN_KEY, JSON.stringify(dropboxAuthCache));
      else sessionStorage.removeItem(DROPBOX_TOKEN_KEY);
    }
  } catch { /* ignore */ }
  if (dropboxAuthCache) idbPutDropboxAuth(dropboxAuthCache);
  else idbDeleteDropboxAuth();
}

function clearDropboxAuth() {
  saveDropboxAuth(null);
  dropboxFilesCache = [];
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
  if (!dropboxAuthHydrated) await hydrateDropboxAuth();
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
  if (!dropboxFilesCache.length) {
    listEl.innerHTML = '<div class="status-effects-empty">No saved character files in <code>/Apps/5echar/</code> yet.</div>';
    return;
  }
  listEl.innerHTML = dropboxFilesCache.map((f, idx) => {
    const fPath = String(f.path_display || `/${f.name}`);
    const isActive = Boolean(currentDropboxPath && currentDropboxPath.toLowerCase() === fPath.toLowerCase());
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
  saveSection.classList.toggle('hidden', !character);
  if (character) {
    const inp = $('dropboxSaveNameInput');
    if (document.activeElement !== inp) {
      const defaultName = currentDropboxPath
        ? currentDropboxPath.replace(/^\//, '')
        : (currentFileName || `${slugify(character.name)}.5echar`);
      inp.value = defaultName;
    }
    $('dropboxLinkedHint').textContent = currentDropboxPath
      ? `Linked to "${currentDropboxPath}". Save (Ctrl+S) overwrites it directly.`
      : 'Saves a .5echar file into your Dropbox App folder and links it to Ctrl+S.';
  }
  renderDropboxFilesList();
}

async function refreshDropboxFilesList({ quiet = false } = {}) {
  if (dropboxBusy) return;
  dropboxBusy = true;
  const refreshBtn = $('btnDropboxRefresh');
  if (refreshBtn) refreshBtn.disabled = true;
  if (!quiet) setDropboxModalStatus('Loading files from Dropbox…', 'info');
  try {
    dropboxFilesCache = await runDropboxWithRetry(token => dropboxListCharacters(token));
    renderDropboxFilesList();
    if (!quiet) setDropboxModalStatus('', 'info');
  } catch (err) {
    if (err.status === 401 || /expired|not connected|invalid_access_token|401/i.test(err.message || '')) {
      clearDropboxAuth();
      renderDropboxModal();
    }
    setDropboxModalStatus(err.message || 'Could not load Dropbox files.', 'error');
  } finally {
    dropboxBusy = false;
    if (refreshBtn) refreshBtn.disabled = false;
  }
}

async function saveCurrentCharacterToDropbox(rawPathOrName, { fromModal = false } = {}) {
  if (!character || saveInFlight) return false;
  saveInFlight = true;
  const saveRev = editRevision;
  const targetPath = normalizeDropboxPath(rawPathOrName, character.name);
  const { envelope, jsonText } = buildSerializedJson();
  try {
    if (fromModal) setDropboxModalStatus(`Saving "${targetPath.slice(1)}" to Dropbox…`, 'info');
    const meta = await runDropboxWithRetry(token => dropboxUploadFile(token, targetPath, jsonText));
    currentFileHandle = null;
    if (sessionTabId) idbDeleteHandle(sessionTabId);
    currentDropboxPath = String(meta.path_display || targetPath);
    currentGDriveFileId = '';
    currentFileName = String(meta.name || targetPath.slice(1));
    currentFileLastModified = meta.server_modified ? Date.parse(meta.server_modified) || Date.now() : Date.now();
    preservedEnvelope = envelope;
    updateFileBadge();
    if (editRevision === saveRev) {
      flushHistoryCommit();
      history.markSaved(character);
      const t = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setDirty(false, `✓ Saved to Dropbox ${t}`);
      hideNotice();
    } else {
      showNotice('Saved earlier version to Dropbox, but newer edits are still unsaved. Save again when ready.', 'warning');
    }
    if (fromModal) {
      setDropboxModalStatus(`Saved "${currentFileName}" to your Dropbox App folder.`, 'info');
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
    saveInFlight = false;
  }
}

async function openDropboxFileByEntry(entry) {
  if (!entry) return;
  if (character && isDirty && !confirm('You have unsaved changes. Replace the current character with this Dropbox file?')) {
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
    if (character) {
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
    if (character) persistSessionNow();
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
  if (currentDropboxPath) {
    currentDropboxPath = '';
    updateFileBadge();
    if (character) persistSessionNow();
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
  if (isDropboxSupportedOrigin() && !dropboxAuthHydrated) {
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
let gdriveAuthCache = null;
let gdriveAuthHydrated = false;
let gdriveFilesCache = [];
let gdriveBusy = false;
let gdriveGisLoadPromise = null;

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
  if (gdriveAuthCache) return gdriveAuthCache;
  try {
    if (typeof sessionStorage !== 'undefined') {
      gdriveAuthCache = parseGDriveAuthStorage(sessionStorage.getItem(GDRIVE_TOKEN_KEY));
    }
  } catch { /* ignore */ }
  return gdriveAuthCache;
}

function saveGDriveAuth(auth) {
  gdriveAuthHydrated = true;
  gdriveAuthCache = auth ? { ...auth } : null;
  try {
    if (typeof sessionStorage !== 'undefined') {
      if (gdriveAuthCache) sessionStorage.setItem(GDRIVE_TOKEN_KEY, JSON.stringify(gdriveAuthCache));
      else sessionStorage.removeItem(GDRIVE_TOKEN_KEY);
    }
  } catch { /* ignore */ }
  if (gdriveAuthCache) idbPutGDriveAuth(gdriveAuthCache);
  else idbDeleteGDriveAuth();
}

function clearGDriveAuth() {
  saveGDriveAuth(null);
  gdriveFilesCache = [];
}

async function hydrateGDriveAuth() {
  if (!isDropboxSupportedOrigin()) {
    gdriveAuthHydrated = true;
    return null;
  }
  const existing = getGDriveAuth();
  if (existing) {
    gdriveAuthHydrated = true;
    idbPutGDriveAuth(existing);
    return existing;
  }
  const fromDb = await idbGetGDriveAuth();
  const parsed = fromDb ? parseGDriveAuthStorage(JSON.stringify(fromDb)) : null;
  gdriveAuthHydrated = true;
  if (parsed) {
    gdriveAuthCache = parsed;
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
  if (gdriveGisLoadPromise) return gdriveGisLoadPromise;
  gdriveGisLoadPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.defer = true;
    s.onload = () => {
      if (window.google?.accounts?.oauth2?.initTokenClient) resolve();
      else {
        gdriveGisLoadPromise = null;
        reject(new Error('Google sign-in library did not initialize properly.'));
      }
    };
    s.onerror = () => {
      gdriveGisLoadPromise = null;
      reject(new Error('Could not load Google sign-in. Check your internet connection.'));
    };
    document.head.appendChild(s);
  });
  return gdriveGisLoadPromise;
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
  if (!gdriveAuthHydrated) await hydrateGDriveAuth();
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
  if (!gdriveFilesCache.length) {
    listEl.innerHTML = '<div class="status-effects-empty">No saved character files in your Google Drive <code>5echar</code> folder yet.</div>';
    return;
  }
  listEl.innerHTML = gdriveFilesCache.map((f, idx) => {
    const isActive = Boolean(currentGDriveFileId && currentGDriveFileId === f.id);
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
  saveSection.classList.toggle('hidden', !character);
  if (character) {
    const inp = $('gdriveSaveNameInput');
    if (document.activeElement !== inp) {
      inp.value = currentGDriveFileId && currentFileName
        ? currentFileName
        : (currentFileName || normalizeGDriveFileName('', character.name));
    }
    $('gdriveLinkedHint').textContent = currentGDriveFileId
      ? `Linked to "${currentFileName}" in Google Drive. Save (Ctrl+S) overwrites it directly.`
      : 'Saves a .5echar file into your Google Drive 5echar folder and links it to Ctrl+S.';
  }
  renderGDriveFilesList();
}

async function refreshGDriveFilesList({ quiet = false } = {}) {
  if (gdriveBusy) return;
  gdriveBusy = true;
  const refreshBtn = $('btnGDriveRefresh');
  if (refreshBtn) refreshBtn.disabled = true;
  if (!quiet) setGDriveModalStatus('Loading files from Google Drive…', 'info');
  try {
    const token = await ensureGDriveAccessToken();
    gdriveFilesCache = await gdriveListCharacters(token);
    renderGDriveFilesList();
    if (!quiet) setGDriveModalStatus('', 'info');
  } catch (err) {
    if (err.status === 401 || /expired|not connected|401/i.test(err.message || '')) {
      expireGDriveTokenOnly();
      renderGDriveModal();
    }
    setGDriveModalStatus(err.message || 'Could not load Google Drive files.', 'error');
  } finally {
    gdriveBusy = false;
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
  if (currentGDriveFileId) {
    currentGDriveFileId = '';
    updateFileBadge();
    if (character) persistSessionNow();
  }
  setGDriveModalStatus('Disconnected from Google Drive.', 'info');
  renderGDriveModal();
}

async function saveCurrentCharacterToGDrive(rawName, { existingFileId = '', fromModal = false } = {}) {
  if (!character || saveInFlight) return false;
  saveInFlight = true;
  const saveRev = editRevision;
  const fileName = normalizeGDriveFileName(rawName, character.name);
  let targetId = existingFileId || '';
  if (!targetId) {
    const match = gdriveFilesCache.find(f => String(f.name || '').toLowerCase() === fileName.toLowerCase());
    if (match && match.id) targetId = String(match.id);
  }
  const { envelope, jsonText } = buildSerializedJson();
  try {
    if (fromModal) setGDriveModalStatus(`Saving "${fileName}" to Google Drive…`, 'info');
    const token = await ensureGDriveAccessToken();
    const folderId = targetId ? '' : await gdriveEnsureFolder(token);
    const meta = await gdriveUploadFile(token, { fileId: targetId, fileName, folderId, jsonText });
    currentFileHandle = null;
    currentDropboxPath = '';
    if (sessionTabId) idbDeleteHandle(sessionTabId);
    currentGDriveFileId = String(meta.id || targetId);
    currentFileName = String(meta.name || fileName);
    currentFileLastModified = meta.modifiedTime ? Date.parse(meta.modifiedTime) || Date.now() : Date.now();
    preservedEnvelope = envelope;
    updateFileBadge();
    if (editRevision === saveRev) {
      flushHistoryCommit();
      history.markSaved(character);
      const t = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setDirty(false, `✓ Saved to Google Drive ${t}`);
      hideNotice();
    } else {
      showNotice('Saved earlier version to Google Drive, but newer edits are still unsaved. Save again when ready.', 'warning');
    }
    if (fromModal) {
      setGDriveModalStatus(`Saved "${currentFileName}" to your Google Drive.`, 'info');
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
      currentGDriveFileId = '';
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
    saveInFlight = false;
  }
}

async function openGDriveFileByEntry(entry) {
  if (!entry || !entry.id) return;
  if (character && isDirty && !confirm('You have unsaved changes. Replace the current character with this Google Drive file?')) {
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
    if (character) {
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
  if (isDropboxSupportedOrigin() && !gdriveAuthHydrated) {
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

async function shareCharacterFileNative() {
  if (!character || !canShareCharacterFile()) return;
  const { jsonText, suggestedName } = buildSerializedJson();
  const file = new File([jsonText], suggestedName, { type: 'application/json' });
  try {
    await navigator.share({
      title: character.name ? `${character.name} — D&D 5e Character` : 'D&D 5e Character',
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
    if (character) {
      showNotice(
        `Loaded shared snapshot of "${character.name || 'Unnamed'}". Use Menu → Save to keep your own .5echar file.`,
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
function bindEvents() {
  $('btnUndo').addEventListener('click', performUndo);
  $('btnRedo').addEventListener('click', performRedo);
  $('btnDiceDrawer').addEventListener('click', () => {
    const isOpen = !$('diceDrawer').classList.contains('hidden');
    setDiceDrawerOpen(!isOpen);
  });
  $('btnCloseDiceDrawer').addEventListener('click', () => setDiceDrawerOpen(false));
  $('btnClearDiceLog').addEventListener('click', () => {
    diceLog = [];
    clearRollToast();
    showDiceError('');
    renderDiceLog();
  });
  document.querySelectorAll('.dice-mode-btn').forEach(btn => {
    btn.addEventListener('click', () => setDiceMode(btn.dataset.diceMode));
  });
  document.querySelectorAll('.dice-quick-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const f = btn.dataset.quickDie;
      executeRoll(f, f.replace(/^1/, ''));
    });
  });
  $('diceFormulaForm').addEventListener('submit', e => {
    e.preventDefault();
    const val = $('diceFormulaInput').value.trim();
    executeRoll(val, val);
  });
  $('btnRollInit').addEventListener('click', () => {
    if (!character) return;
    rollD20Check('Initiative', computeDerived(character).initiative, { rollKind: 'init' });
  });
  $('btnRollSpellAtk').addEventListener('click', () => {
    if (!character) return;
    rollD20Check('Spell Attack', computeDerived(character).spellAttackBonus, { rollKind: 'attack' });
  });
  $('btnRollDeathSave').addEventListener('click', () => {
    if (!character) return;
    const entry = rollDiceFormula('1d20', { mode: 'normal', label: 'Death Save' });
    const hints = getRollStatusHints(character.status, 'save', null);
    if (hints.length) entry.hints = hints;
    const res = applyDeathSaveRoll(character.combat.deathSaves, entry.total);
    character.combat.deathSaves.successes = res.successes;
    character.combat.deathSaves.failures = res.failures;
    if (res.regainedHp > 0) {
      character.combat.hpCurrent = Math.max(character.combat.hpCurrent, res.regainedHp);
      $('fieldHpCurrent').value = character.combat.hpCurrent;
      const uIdx = character.status.conditions.indexOf('unconscious');
      if (uIdx >= 0) character.status.conditions.splice(uIdx, 1);
    }
    entry.outcome = res.outcome;
    diceLog.unshift(entry);
    if (diceLog.length > DICE_LOG_MAX) diceLog.length = DICE_LOG_MAX;
    renderDiceLog();
    renderStatusUI();
    updateDerivedDOM();
    setDirty(true, undefined, { immediate: true });
    const drawerOpen = !$('diceDrawer').classList.contains('hidden');
    if (!drawerOpen) showRollToast([entry]);
  });

  // Quick HP Damage / Heal / Temp HP Popover
  const showHpFeedback = (msgHtml, buttons = []) => {
    const fb = $('hpHelperFeedback');
    if (!fb) return;
    fb.innerHTML = `<div>${msgHtml}</div>`;
    if (buttons.length) {
      const act = document.createElement('div');
      act.className = 'hp-helper-actions';
      buttons.forEach(b => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `btn btn-xs${b.primary ? ' btn-primary' : ''}`;
        btn.textContent = b.label;
        btn.addEventListener('click', () => b.onClick(fb));
        act.appendChild(btn);
      });
      fb.appendChild(act);
    }
    fb.classList.remove('hidden');
  };
  $('btnToggleHpHelper').addEventListener('click', e => {
    e.stopPropagation();
    const pop = $('hpHelperPopover');
    const willOpen = pop.classList.contains('hidden');
    pop.classList.toggle('hidden', !willOpen);
    $('btnToggleHpHelper').setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    if (willOpen) {
      $('hpHelperFeedback').classList.add('hidden');
      $('hpHelperAmount').value = '';
      $('hpHelperAmount').focus();
    }
  });
  $('btnHpDamage').addEventListener('click', () => {
    if (!character) return;
    const amt = Math.round(toNum($('hpHelperAmount').value, 0));
    if (amt <= 0) return;
    const res = applyDamageToHp(character.combat.hpCurrent, character.combat.hpTemp, amt);
    character.combat.hpTemp = res.nextTemp;
    character.combat.hpCurrent = res.nextCurrent;
    $('fieldHpTemp').value = res.nextTemp;
    $('fieldHpCurrent').value = res.nextCurrent;
    $('hpHelperAmount').value = '';
    setDirty(true, undefined, { immediate: true });

    const parts = [`Took <strong>${res.damage}</strong> damage`];
    if (res.absorbedByTemp > 0) parts.push(`(${res.absorbedByTemp} absorbed by Temp HP)`);
    parts.push(`→ HP <strong>${res.nextCurrent}</strong>`);
    const btns = [];
    const concName = (character.status?.concentration || '').trim();
    if (concName && res.concDc !== null) {
      btns.push({
        label: `Roll CON Save (DC ${res.concDc})`,
        primary: true,
        onClick: () => {
          const conSave = computeDerived(character).savingThrows.con;
          const roll = rollD20Check(`Concentration (${concName})`, conSave, { rollKind: 'save', abilityKey: 'con' });
          if (!roll) return;
          if (roll.total >= res.concDc) {
            showHpFeedback(`Concentration save <strong>${roll.total}</strong> vs DC ${res.concDc}: <strong>Success!</strong> Kept <em>${escHtml(concName)}</em>.`);
          } else {
            showHpFeedback(`Concentration save <strong>${roll.total}</strong> vs DC ${res.concDc}: <strong>Failed</strong> on <em>${escHtml(concName)}</em>.`, [
              {
                label: 'Drop Concentration',
                primary: true,
                onClick: () => {
                  character.status.concentration = '';
                  renderStatusUI();
                  setDirty(true, undefined, { immediate: true });
                  showHpFeedback(`Dropped concentration on <em>${escHtml(concName)}</em>.`);
                }
              }
            ]);
          }
        }
      });
    }
    if (res.droppedToZero && !character.status.conditions.includes('unconscious')) {
      btns.push({
        label: 'Mark Unconscious',
        onClick: () => {
          if (!character.status.conditions.includes('unconscious')) {
            character.status.conditions.push('unconscious');
            renderStatusUI();
            setDirty(true, undefined, { immediate: true });
          }
          showHpFeedback('Marked <strong>Unconscious</strong> at 0 HP.');
        }
      });
    }
    showHpFeedback(parts.join(' '), btns);
  });
  $('btnHpHeal').addEventListener('click', () => {
    if (!character) return;
    const amt = Math.round(toNum($('hpHelperAmount').value, 0));
    if (amt <= 0) return;
    const res = applyHealingToHp(character.combat.hpCurrent, computeDerived(character).hpMax, amt, character.status?.exhaustion || 0);
    character.combat.hpCurrent = res.nextCurrent;
    $('fieldHpCurrent').value = res.nextCurrent;
    $('hpHelperAmount').value = '';
    const extras = [];
    if (res.revivedFromZero) {
      character.combat.deathSaves.successes = 0;
      character.combat.deathSaves.failures = 0;
      extras.push('Death Saves reset');
      const uIdx = character.status.conditions.indexOf('unconscious');
      if (uIdx >= 0) {
        character.status.conditions.splice(uIdx, 1);
        extras.push('cleared Unconscious');
      }
      renderStatusUI();
      updateDerivedDOM();
    }
    setDirty(true, undefined, { immediate: true });
    let msg = `Healed <strong>+${res.healed}</strong> → HP <strong>${res.nextCurrent}</strong>`;
    if (res.cappedByExhaustion) msg += ` <em>(capped at ½ max ${res.effectiveMax} due to Exhaustion 4+)</em>`;
    if (extras.length) msg += ` · ${extras.join(', ')}`;
    showHpFeedback(msg);
  });
  $('btnHpTemp').addEventListener('click', () => {
    if (!character) return;
    const amt = Math.max(0, Math.round(toNum($('hpHelperAmount').value, 0)));
    const cur = Math.max(0, Math.round(toNum(character.combat.hpTemp, 0)));
    $('hpHelperAmount').value = '';
    if (amt >= cur) {
      character.combat.hpTemp = amt;
      $('fieldHpTemp').value = amt;
      setDirty(true, undefined, { immediate: true });
      showHpFeedback(`Temp HP set to <strong>${amt}</strong>${cur > 0 && amt > cur ? ` (replaced ${cur}; does not stack)` : ''}.`);
    } else {
      showHpFeedback(`Kept higher Temp HP <strong>${cur}</strong> (5e Temp HP does not stack).`, [
        {
          label: `Replace with ${amt}`,
          onClick: () => {
            character.combat.hpTemp = amt;
            $('fieldHpTemp').value = amt;
            setDirty(true, undefined, { immediate: true });
            showHpFeedback(`Temp HP set to <strong>${amt}</strong>.`);
          }
        }
      ]);
    }
  });
  const setFileMenuOpen = open => {
    const menu = $('fileMenu');
    if (open) {
      const hasChar = Boolean(character);
      const hasNotes = Boolean(hasChar && Array.isArray(character.notes) && character.notes.length > 0);
      $('btnSaveJson').disabled = !hasChar;
      $('btnDownloadJson').disabled = !hasChar;
      $('btnOpenShare').disabled = !hasChar;
      $('btnExportNotesZip').disabled = !hasNotes;
      $('btnPrint').disabled = !hasChar;
      menu.classList.remove('hidden');
      const btnRect = $('btnFileMenu').getBoundingClientRect();
      const menuW = Math.min(menu.offsetWidth || 232, window.innerWidth - 16);
      const margin = 8;
      const top = Math.min(window.innerHeight - 120, Math.round(btnRect.bottom + 6));
      let left = Math.round(btnRect.right - menuW);
      left = Math.max(margin, Math.min(window.innerWidth - menuW - margin, left));
      menu.style.top = `${Math.max(margin, top)}px`;
      menu.style.left = `${left}px`;
      menu.style.maxHeight = `${Math.max(140, window.innerHeight - Math.max(margin, top) - margin)}px`;
    } else {
      menu.classList.add('hidden');
    }
    $('btnFileMenu').setAttribute('aria-expanded', open ? 'true' : 'false');
  };
  $('btnFileMenu').addEventListener('click', e => {
    e.stopPropagation();
    const willOpen = $('fileMenu').classList.contains('hidden');
    setFileMenuOpen(willOpen);
  });
  $('btnStartTopLoad').addEventListener('click', openJsonFile);
  $('btnLoadJson').addEventListener('click', () => { setFileMenuOpen(false); openJsonFile(); });
  $('btnSaveJson').addEventListener('click', () => { setFileMenuOpen(false); saveInPlace(); });
  $('btnDownloadJson').addEventListener('click', () => { setFileMenuOpen(false); downloadJsonCopy(); });
  $('btnOpenShare').addEventListener('click', () => { setFileMenuOpen(false); openShareModal(); });
  $('btnOpenDropbox').addEventListener('click', () => { setFileMenuOpen(false); openDropboxModal(); });
  $('btnStartDropbox').addEventListener('click', () => openDropboxModal());
  $('btnCloseDropboxModal').addEventListener('click', closeDropboxModal);
  $('dropboxModalBackdrop').addEventListener('click', e => {
    if (e.target === $('dropboxModalBackdrop')) closeDropboxModal();
  });
  $('btnDropboxConnect').addEventListener('click', startDropboxOAuth);
  $('btnDropboxDisconnect').addEventListener('click', disconnectDropbox);
  $('btnDropboxRefresh').addEventListener('click', () => refreshDropboxFilesList());
  $('btnDropboxSaveCurrent').addEventListener('click', () => {
    const rawName = $('dropboxSaveNameInput').value;
    saveCurrentCharacterToDropbox(rawName, { fromModal: true });
  });
  $('dropboxFilesList').addEventListener('click', e => {
    const btn = e.target.closest('[data-dropbox-open-idx]');
    if (!btn) return;
    const idx = Number(btn.dataset.dropboxOpenIdx);
    if (idx >= 0 && idx < dropboxFilesCache.length) {
      openDropboxFileByEntry(dropboxFilesCache[idx]);
    }
  });
  $('btnOpenGDrive').addEventListener('click', () => { setFileMenuOpen(false); openGDriveModal(); });
  $('btnStartGDrive').addEventListener('click', () => openGDriveModal());
  $('btnCloseGDriveModal').addEventListener('click', closeGDriveModal);
  $('gdriveModalBackdrop').addEventListener('click', e => {
    if (e.target === $('gdriveModalBackdrop')) closeGDriveModal();
  });
  $('btnGDriveConnect').addEventListener('click', connectGDrive);
  $('btnGDriveDisconnect').addEventListener('click', disconnectGDrive);
  $('btnGDriveRefresh').addEventListener('click', () => refreshGDriveFilesList());
  $('btnGDriveSaveCurrent').addEventListener('click', () => {
    const rawName = $('gdriveSaveNameInput').value;
    const normName = normalizeGDriveFileName(rawName, character?.name || 'character');
    saveCurrentCharacterToGDrive(rawName, {
      existingFileId: currentGDriveFileId && normName.toLowerCase() === currentFileName.toLowerCase()
        ? currentGDriveFileId
        : '',
      fromModal: true
    });
  });
  $('gdriveFilesList').addEventListener('click', e => {
    const btn = e.target.closest('[data-gdrive-open-idx]');
    if (!btn) return;
    const idx = Number(btn.dataset.gdriveOpenIdx);
    if (idx >= 0 && idx < gdriveFilesCache.length) {
      openGDriveFileByEntry(gdriveFilesCache[idx]);
    }
  });
  $('btnExportNotesZip').addEventListener('click', () => {
    setFileMenuOpen(false);
    if (!character || !Array.isArray(character.notes) || character.notes.length === 0) {
      showNotice('No notes to export yet.', 'info');
      return;
    }
    const { fileName, fileNames, bytes } = buildNotesZip(character.name, character.notes);
    const blob = new Blob([bytes], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showNotice(`Exported ${fileNames.length} note${fileNames.length === 1 ? '' : 's'} to "${fileName}".`, 'info');
  });
  $('btnDownloadAppHtml').addEventListener('click', () => {
    setFileMenuOpen(false);
    downloadOfflineAppHtml();
  });
  $('btnOpenGuide').addEventListener('click', () => {
    setFileMenuOpen(false);
    openGuideView();
  });
  $('btnCloseGuideTop').addEventListener('click', () => closeGuideView());
  $('btnCloseGuideBottom').addEventListener('click', () => closeGuideView());
  $('guideView').addEventListener('click', e => {
    const btn = e.target.closest('[data-guide-jump]');
    if (!btn) return;
    const target = $(btn.dataset.guideJump);
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  $('btnCloseShareModal').addEventListener('click', closeShareModal);
  $('shareModalBackdrop').addEventListener('click', e => {
    if (e.target === $('shareModalBackdrop')) closeShareModal();
  });
  const copyPlainFallback = (text, btn, doneLabel, resetLabel) => {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(text).then(() => {
        btn.textContent = doneLabel;
        setTimeout(() => { btn.textContent = resetLabel; }, 1800);
      });
    }
    const tmp = document.createElement('textarea');
    tmp.value = text;
    tmp.style.position = 'fixed';
    tmp.style.opacity = '0';
    document.body.appendChild(tmp);
    tmp.select();
    document.execCommand('copy');
    tmp.remove();
    btn.textContent = doneLabel;
    setTimeout(() => { btn.textContent = resetLabel; }, 1800);
    return Promise.resolve();
  };
  $('btnCopyShareLink').addEventListener('click', async () => {
    const btn = $('btnCopyShareLink');
    const input = $('shareLinkInput');
    if (!activeSharePayloads) return;
    try {
      if (typeof ClipboardItem === 'function' && navigator.clipboard && typeof navigator.clipboard.write === 'function') {
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/html': new Blob([activeSharePayloads.html], { type: 'text/html' }),
            'text/plain': new Blob([activeSharePayloads.plain], { type: 'text/plain' })
          })
        ]);
        btn.textContent = '✓ Copied!';
        setTimeout(() => { btn.textContent = 'Copy Link'; }, 1800);
        return;
      }
      await copyPlainFallback(activeSharePayloads.plain, btn, '✓ Copied!', 'Copy Link');
    } catch {
      try {
        await copyPlainFallback(activeSharePayloads.plain, btn, '✓ Copied!', 'Copy Link');
      } catch {
        input.select();
        btn.textContent = 'Select & Ctrl+C';
      }
    }
  });
  $('btnCopyShareMarkdown').addEventListener('click', async () => {
    const btn = $('btnCopyShareMarkdown');
    if (!activeSharePayloads) return;
    try {
      await copyPlainFallback(activeSharePayloads.markdown, btn, '✓ Copied!', 'Copy Markdown');
    } catch {
      btn.textContent = 'Copy failed';
    }
  });
  $('btnCopyShareRaw').addEventListener('click', async () => {
    const btn = $('btnCopyShareRaw');
    const input = $('shareLinkInput');
    if (!activeSharePayloads) return;
    try {
      await copyPlainFallback(activeSharePayloads.plain, btn, '✓ Copied!', 'Copy Raw URL');
    } catch {
      input.select();
      btn.textContent = 'Select & Ctrl+C';
    }
  });
  $('btnNativeShareFile').addEventListener('click', shareCharacterFileNative);
  $('btnShareDownload').addEventListener('click', downloadJsonCopy);
  $('btnRestModal').addEventListener('click', () => openRestModal('short'));
  $('btnOpenRest').addEventListener('click', () => openRestModal('short'));
  $('btnCloseRestModal').addEventListener('click', closeRestModal);
  $('btnCancelRest').addEventListener('click', closeRestModal);
  $('restModalBackdrop').addEventListener('click', e => {
    if (e.target === $('restModalBackdrop')) closeRestModal();
  });
  document.querySelectorAll('[data-rest-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      restModalTab = btn.dataset.restTab;
      renderRestModal();
    });
  });
  $('restModalBody').addEventListener('click', e => {
    const rollBtn = e.target.closest('[data-spend-roll]');
    if (rollBtn && character) {
      const sides = Number(rollBtn.dataset.spendRoll);
      const conMod = computeDerived(character).abilityMods.con;
      const entry = executeRoll(`1d${sides}`, `Short Rest Hit Die (d${sides})`, { ignoreMode: true, openDrawer: false });
      const rolled = entry ? entry.total : 1;
      const gain = Math.max(0, rolled + conMod);
      restPendingSpend.set(sides, (restPendingSpend.get(sides) || 0) + 1);
      restPendingHealed += gain;
      restRollLog.push(`d${sides} (${rolled}${fmtMod(conMod)}) = +${gain}`);
      renderRestModal();
      return;
    }
    const manualBtn = e.target.closest('[data-spend-manual]');
    if (manualBtn && character) {
      const sides = Number(manualBtn.dataset.spendManual);
      const inp = $(`manualHdRoll_${sides}`);
      const val = toNullableNum(inp?.value);
      if (val === null) return;
      const rawRoll = Math.round(val);
      if (rawRoll < 1 || rawRoll > sides) {
        showNotice(`Enter a d${sides} roll between 1 and ${sides}.`, 'error');
        if (inp) inp.focus();
        return;
      }
      const conMod = computeDerived(character).abilityMods.con;
      const gain = Math.max(0, rawRoll + conMod);
      restPendingSpend.set(sides, (restPendingSpend.get(sides) || 0) + 1);
      restPendingHealed += gain;
      restRollLog.push(`d${sides} (${rawRoll}${fmtMod(conMod)}) = +${gain}`);
      renderRestModal();
    }
  });
  $('restModalBody').addEventListener('change', e => {
    if (e.target.id === 'optClearTempHp') {
      restOpts.clearTempHp = e.target.checked;
      renderRestModal();
    } else if (e.target.id === 'optReduceExhaustion') {
      restOpts.reduceExhaustion = e.target.checked;
      renderRestModal();
    } else if (e.target.id === 'optClearConcentration') {
      restOpts.clearConcentration = e.target.checked;
      renderRestModal();
    }
  });
  $('btnApplyRest').addEventListener('click', () => {
    if (restModalTab === 'short') applyShortRest();
    else applyLongRest();
  });
  $('btnPrint').addEventListener('click', () => {
    setFileMenuOpen(false);
    if (guideOpen) closeGuideView({ restoreFocus: false });
    window.print();
  });
  $('noticeClose').addEventListener('click', hideNotice);

  $('btnNewCharacter').addEventListener('click', () => {
    setFileMenuOpen(false);
    if (!character) {
      resetCreateCharacterForm();
      showStartScreen(true);
      return;
    }
    if (isDirty && !confirm('You have unsaved changes. Start a new character anyway?')) return;
    character = null;
    preservedEnvelope = null;
    currentFileHandle = null;
    currentFileName = '';
    currentDropboxPath = '';
    currentGDriveFileId = '';
    isDirty = false;
    clearSessionState();
    cancelHistoryTimer();
    resetSpellUiState();
    history.clear();
    diceLog = [];
    clearRollToast();
    showDiceError('');
    renderDiceLog();
    hideNotice();
    showStartScreen(false);
  });

  $('jsonFileInput').addEventListener('change', e => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (character && isDirty && !confirm('You have unsaved changes. Replace the current character with this file?')) {
      return;
    }
    const reader = new FileReader();
    reader.onload = ev => applyLoadedJson(String(ev.target.result || ''), null, file.name);
    reader.onerror = () => {
      const msg = 'Could not read the selected file.';
      if (!character) showStartError(msg);
      else showNotice(msg, 'error');
    };
    reader.readAsText(file);
  });

  const resetCreateCharacterForm = () => {
    const form = $('createCharacterForm');
    if (form) form.reset();
    ABILITIES.forEach(a => {
      const modEl = $(`newAbMod_${a.key}`);
      if (modEl) modEl.textContent = '+0';
    });
  };

  // Start screen
  $('btnStartCreate').addEventListener('click', () => {
    resetCreateCharacterForm();
    $('startChoiceView').classList.add('hidden');
    $('createCharacterForm').classList.remove('hidden');
    showStartError('');
    $('newName').focus();
  });
  $('btnStartLoad').addEventListener('click', openJsonFile);
  $('btnStartSample').addEventListener('click', async () => {
    let rawSample = '';
    const sampleEl = $('embeddedSampleData');
    if (sampleEl && sampleEl.textContent.trim()) {
      rawSample = sampleEl.textContent;
    } else {
      try {
        const res = await fetch('./samples/lyra-vance.5echar', { cache: 'no-cache' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        rawSample = await res.text();
      } catch (err) {
        showStartError(`Could not load sample character (${err.message}).`);
        return;
      }
    }
    // Load as an unlinked copy so saving never overwrites samples/lyra-vance.5echar
    applyLoadedJson(rawSample, null, '');
    if (character) {
      showNotice(
        'Loaded sample character "Lyra Vance" (SRD 5.1) as an unlinked copy. Click Save to save your own file.',
        'info'
      );
    }
  });
  $('btnCancelCreate').addEventListener('click', () => {
    $('createCharacterForm').classList.add('hidden');
    $('startChoiceView').classList.remove('hidden');
    showStartError('');
  });

  $('createAbilitiesGrid').addEventListener('input', e => {
    const key = e.target.dataset.newAb;
    if (!key) return;
    const score = Math.min(30, Math.max(1, Math.round(toNum(e.target.value, 10))));
    $(`newAbMod_${key}`).textContent = fmtMod(Math.floor((score - 10) / 2));
  });

  $('createCharacterForm').addEventListener('submit', e => {
    e.preventDefault();
    const c = createDefaultCharacter();
    c.name = $('newName').value.trim() || 'Unnamed Character';
    c.classes = [
      {
        name: $('newClass').value.trim(),
        level: Math.min(20, Math.max(1, Math.round(toNum($('newLevel').value, 1))))
      }
    ];
    c.race = $('newRace').value.trim();
    c.background = $('newBackground').value.trim();
    c.playerName = $('newPlayerName').value.trim();
    c.alignment = $('newAlignment').value.trim();
    c.combat.hpMax = Math.max(0, Math.round(toNum($('newHpMax').value, 10)));
    c.combat.hpCurrent = c.combat.hpMax;
    c.combat.speed = $('newSpeed').value.trim() || '30 ft';
    ABILITIES.forEach(a => {
      c.abilities[a.key] = Math.min(30, Math.max(1, Math.round(toNum($(`newAb_${a.key}`).value, 10))));
    });

    character = c;
    preservedEnvelope = null;
    currentFileHandle = null;
    currentFileName = '';
    currentFileLastModified = 0;
    currentDropboxPath = '';
    currentGDriveFileId = '';
    diceLog = [];
    renderDiceLog();
    if (sessionTabId) idbDeleteHandle(sessionTabId);
    ensureSessionTabId();
    cancelHistoryTimer();
    resetSpellUiState();
    history.reset(character, false);
    hideNotice();
    showSheetView();
    setDirty(true, undefined, { skipHistory: true });
  });

  // Direct text/number bindings (focus-safe)
  const bindInput = (id, setter, recalc = false) => {
    $(id).addEventListener('input', e => {
      if (!character) return;
      setter(character, e.target.value);
      if (recalc) updateDerivedDOM();
      const mirror = document.querySelector(`.print-mirror[data-mirror-for="${id}"]`);
      if (mirror && !mirror.classList.contains('hidden')) renderMirrorDiv(mirror);
      setDirty(true);
    });
  };

  bindInput('fieldName', (c, v) => {
    c.name = v;
    $('fieldNameP2').value = v;
    document.title = v ? `${v} — D&D 5e Character Sheet` : 'D&D 5e Character Sheet';
  });
  bindInput('fieldNameP2', (c, v) => {
    c.name = v;
    $('fieldName').value = v;
    document.title = v ? `${v} — D&D 5e Character Sheet` : 'D&D 5e Character Sheet';
  });
  bindInput('fieldAge', (c, v) => { c.details.age = v; });
  bindInput('fieldHeight', (c, v) => { c.details.height = v; });
  bindInput('fieldWeight', (c, v) => { c.details.weight = v; });
  bindInput('fieldEyes', (c, v) => { c.details.eyes = v; });
  bindInput('fieldSkin', (c, v) => { c.details.skin = v; });
  bindInput('fieldHair', (c, v) => { c.details.hair = v; });
  bindInput('fieldAppearance', (c, v) => { c.details.appearance = v; });
  bindInput('fieldBackstory', (c, v) => { c.details.backstory = v; });
  bindInput('fieldAllies', (c, v) => { c.details.allies = v; });
  bindInput('fieldOrgName', (c, v) => { c.details.organizationName = v; });
  bindInput('fieldAdditionalFeatures', (c, v) => { c.details.additionalFeatures = v; });
  bindInput('fieldTreasure', (c, v) => { c.details.treasure = v; });
  bindInput('fieldSpellClass', (c, v) => { c.spellcasting.className = v; });

  $('fieldSpellAbility').addEventListener('change', e => {
    if (!character) return;
    character.spellcasting.ability = ['int', 'wis', 'cha'].includes(e.target.value) ? e.target.value : 'int';
    updateDerivedDOM();
    setDirty(true, undefined, { immediate: true });
  });

  // Spell Save DC & Spell Attack Bonus overrides
  $('spellSaveDcDisplay').addEventListener('click', () => {
    $('spellDcOverrideWrap').classList.toggle('hidden');
    if (!$('spellDcOverrideWrap').classList.contains('hidden')) {
      $('fieldSpellDcOverride').focus();
      openStatBreakdown('spellSaveDc', $('spellDcOverrideWrap'));
    } else if (activeBreakdownKey === 'spellSaveDc') {
      closeStatBreakdown();
    }
  });
  $('fieldSpellDcOverride').addEventListener('input', e => {
    if (!character) return;
    character.spellcasting.saveDcOverride = toNullableNum(e.target.value);
    updateDerivedDOM();
    setDirty(true);
  });
  $('btnResetSpellDc').addEventListener('click', () => {
    if (!character) return;
    character.spellcasting.saveDcOverride = null;
    $('fieldSpellDcOverride').value = '';
    $('spellDcOverrideWrap').classList.add('hidden');
    if (activeBreakdownKey === 'spellSaveDc') closeStatBreakdown();
    updateDerivedDOM();
    setDirty(true, undefined, { immediate: true });
  });

  $('spellAttackDisplay').addEventListener('click', () => {
    $('spellAtkOverrideWrap').classList.toggle('hidden');
    if (!$('spellAtkOverrideWrap').classList.contains('hidden')) {
      $('fieldSpellAtkOverride').focus();
      openStatBreakdown('spellAttackBonus', $('spellAtkOverrideWrap'));
    } else if (activeBreakdownKey === 'spellAttackBonus') {
      closeStatBreakdown();
    }
  });
  $('fieldSpellAtkOverride').addEventListener('input', e => {
    if (!character) return;
    character.spellcasting.attackBonusOverride = toNullableNum(e.target.value);
    updateDerivedDOM();
    setDirty(true);
  });
  $('btnResetSpellAtk').addEventListener('click', () => {
    if (!character) return;
    character.spellcasting.attackBonusOverride = null;
    $('fieldSpellAtkOverride').value = '';
    $('spellAtkOverrideWrap').classList.add('hidden');
    if (activeBreakdownKey === 'spellAttackBonus') closeStatBreakdown();
    updateDerivedDOM();
    setDirty(true, undefined, { immediate: true });
  });

  // Delegated spellbook events (Add spell, Slots Total)
  $('spellbookGrid').addEventListener('click', e => {
    const addBtn = e.target.closest('[data-add-spell]');
    if (!addBtn || !character) return;
    const lvl = Number(addBtn.dataset.addSpell);
    const list = lvl === 0
      ? character.spellcasting.cantrips
      : character.spellcasting.levels[String(lvl)].spells;
    const blankDetails = {
      school: '',
      castingTime: '',
      range: '',
      components: '',
      duration: '',
      description: '',
      ritual: false,
      concentration: false,
      materialCost: ''
    };
    list.push(lvl === 0 ? { name: '', ...blankDetails } : { name: '', prepared: false, ...blankDetails });
    const newIdx = list.length - 1;
    expandedSpells.add(`${lvl}:${newIdx}`);
    renderSpellLevel(lvl, newIdx);
    updateSpellFilterUI();
    setDirty(true, undefined, { immediate: true });
  });
  $('spellbookGrid').addEventListener('input', e => {
    const totalLvl = e.target.dataset.slotsTotal;
    if (!totalLvl || !character) return;
    const total = Math.min(9, Math.max(0, Math.round(toNum(e.target.value, 0))));
    const entry = character.spellcasting.levels[totalLvl];
    entry.slotsTotal = total;
    if (entry.slotsExpended > total) entry.slotsExpended = total;
    renderSpellSlotPips(Number(totalLvl));
    refreshOpenSpellCastBars();
    setDirty(true);
  });
  $('spellbookGrid').addEventListener('change', e => {
    const totalLvl = e.target.dataset.slotsTotal;
    if (!totalLvl || !character) return;
    e.target.value = character.spellcasting.levels[totalLvl].slotsTotal;
  });

  // Feature F: Spell toolbar & Pact Magic listeners
  $('spellSearchInput').addEventListener('input', e => {
    spellFilterState.query = e.target.value;
    renderAllSpellLevels();
  });
  $('spellSearchInput').addEventListener('keydown', e => {
    if (e.key !== 'Enter' || !character) return;
    e.preventDefault();
    const firstRow = $('spellbookGrid').querySelector('.spell-row:not(.is-filtered-out) .spell-name-btn');
    if (firstRow) firstRow.click();
  });
  $('btnClearSpellSearch').addEventListener('click', () => {
    spellFilterState.query = '';
    $('spellSearchInput').value = '';
    renderAllSpellLevels();
    $('spellSearchInput').focus();
  });
  document.querySelectorAll('[data-spell-filter]').forEach(chip => {
    chip.addEventListener('click', () => {
      spellFilterState.mode = chip.dataset.spellFilter || 'all';
      renderAllSpellLevels();
    });
  });
  $('spellPrepSummary').addEventListener('click', () => {
    if (!character) return;
    const wrap = $('spellPrepOverrideWrap');
    wrap.classList.toggle('hidden');
    if (!wrap.classList.contains('hidden')) {
      $('fieldPrepMaxOverride').focus();
    }
  });
  $('fieldPrepMaxOverride').addEventListener('input', e => {
    if (!character) return;
    const raw = toNullableNum(e.target.value);
    character.spellcasting.preparedMaxOverride = raw !== null ? Math.max(0, Math.round(raw)) : null;
    updatePreparedSummaryUI();
    setDirty(true);
  });
  $('btnResetPrepMax').addEventListener('click', () => {
    if (!character) return;
    character.spellcasting.preparedMaxOverride = null;
    $('fieldPrepMaxOverride').value = '';
    $('spellPrepOverrideWrap').classList.add('hidden');
    updatePreparedSummaryUI();
    setDirty(true, undefined, { immediate: true });
  });
  $('btnShowPactMagic').addEventListener('click', () => {
    if (!character) return;
    showPactBarEmpty = true;
    renderPactMagicBar();
    $('fieldPactSlotsTotal').focus();
  });
  $('btnHidePactMagic').addEventListener('click', () => {
    if (!character) return;
    showPactBarEmpty = false;
    if (character.spellcasting.pactMagic.slotsTotal > 0) {
      character.spellcasting.pactMagic.slotsTotal = 0;
      character.spellcasting.pactMagic.slotsExpended = 0;
      setDirty(true, undefined, { immediate: true });
    }
    renderPactMagicBar();
    refreshOpenSpellCastBars();
  });
  $('fieldPactSlotLevel').addEventListener('input', e => {
    if (!character) return;
    character.spellcasting.pactMagic.slotLevel = Math.min(9, Math.max(1, Math.round(toNum(e.target.value, 1))));
    renderPactMagicBar();
    refreshOpenSpellCastBars();
    setDirty(true);
  });
  $('fieldPactSlotsTotal').addEventListener('input', e => {
    if (!character) return;
    const total = Math.min(9, Math.max(0, Math.round(toNum(e.target.value, 0))));
    const pact = character.spellcasting.pactMagic;
    pact.slotsTotal = total;
    if (pact.slotsExpended > total) pact.slotsExpended = total;
    showPactBarEmpty = true;
    renderPactMagicBar();
    refreshOpenSpellCastBars();
    setDirty(true);
  });

  const openStatus = () => { if (character) setStatusModalOpen(true); };
  $('statusStrip').addEventListener('click', openStatus);
  $('statusStrip').addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openStatus();
    }
  });
  $('concHeaderBadge').addEventListener('click', openStatus);
  $('btnCloseStatusModal').addEventListener('click', () => setStatusModalOpen(false));
  $('statusModalBackdrop').addEventListener('click', e => {
    if (e.target === $('statusModalBackdrop')) setStatusModalOpen(false);
  });
  $('fieldConcentration').addEventListener('input', e => {
    if (!character) return;
    character.status.concentration = e.target.value;
    renderStatusUI();
    setDirty(true);
  });
  $('btnClearConcentration').addEventListener('click', () => {
    if (!character) return;
    character.status.concentration = '';
    $('fieldConcentration').value = '';
    renderStatusUI();
    setDirty(true, undefined, { immediate: true });
  });
  $('btnClearAllStatus').addEventListener('click', () => {
    if (!character) return;
    character.status = createDefaultStatus();
    $('fieldConcentration').value = '';
    renderStatusUI();
    setDirty(true, undefined, { immediate: true });
  });
  $('exhaustionBar').addEventListener('click', e => {
    const btn = e.target.closest('[data-ex-level]');
    if (!btn || !character) return;
    character.status.exhaustion = Number(btn.dataset.exLevel);
    renderStatusUI();
    setDirty(true, undefined, { immediate: true });
  });
  $('conditionsGrid').addEventListener('click', e => {
    const btn = e.target.closest('[data-cond-id]');
    if (!btn || !character) return;
    const id = btn.dataset.condId;
    const list = character.status.conditions;
    const idx = list.indexOf(id);
    if (idx >= 0) list.splice(idx, 1);
    else list.push(id);
    renderStatusUI();
    setDirty(true, undefined, { immediate: true });
  });

  $('btnManageResources').addEventListener('click', () => {
    if (character) setResourcesModalOpen(true);
  });
  $('btnCloseResourcesModal').addEventListener('click', () => setResourcesModalOpen(false));
  $('resourcesModalBackdrop').addEventListener('click', e => {
    if (e.target === $('resourcesModalBackdrop')) setResourcesModalOpen(false);
  });

  // Global Modifiers strip, modal & stat breakdown popover
  $('modifiersStrip').addEventListener('click', () => {
    if (character) setModifiersModalOpen(true);
  });
  $('modifiersStrip').addEventListener('keydown', e => {
    if ((e.key === 'Enter' || e.key === ' ') && character) {
      e.preventDefault();
      setModifiersModalOpen(true);
    }
  });
  $('btnCloseModifiersModal').addEventListener('click', () => setModifiersModalOpen(false));
  $('modifiersModalBackdrop').addEventListener('click', e => {
    if (e.target === $('modifiersModalBackdrop')) setModifiersModalOpen(false);
  });
  $('btnAddModifier').addEventListener('click', () => {
    if (!character) return;
    if (!Array.isArray(character.modifiers)) character.modifiers = [];
    character.modifiers.push({
      id: makeUniqueModId(character.modifiers),
      label: '',
      enabled: true,
      target: 'ac',
      mode: 'add',
      value: 1
    });
    renderModifiersEditor();
    updateDerivedDOM();
    setDirty(true, undefined, { immediate: true });
    const inputs = $('modifiersEditList').querySelectorAll('input[data-mod-field="label"]');
    if (inputs.length) inputs[inputs.length - 1].focus();
  });
  $('modifiersEditList').addEventListener('input', e => {
    if (!character || !Array.isArray(character.modifiers)) return;
    const row = e.target.closest('[data-mod-idx]');
    const field = e.target.dataset.modField;
    if (!row || !field || field === 'enabled' || field === 'target' || field === 'mode') return;
    const idx = Number(row.dataset.modIdx);
    const entry = character.modifiers[idx];
    if (!entry) return;
    if (field === 'label') entry.label = e.target.value;
    else if (field === 'value') entry.value = Math.round(toNum(e.target.value, 0));
    updateDerivedDOM();
    setDirty(true);
  });
  $('modifiersEditList').addEventListener('change', e => {
    if (!character || !Array.isArray(character.modifiers)) return;
    const row = e.target.closest('[data-mod-idx]');
    const field = e.target.dataset.modField;
    if (!row || !field) return;
    const idx = Number(row.dataset.modIdx);
    const entry = character.modifiers[idx];
    if (!entry) return;
    if (field === 'enabled') {
      entry.enabled = Boolean(e.target.checked);
      row.classList.toggle('is-disabled', !entry.enabled);
    } else if (field === 'target') {
      entry.target = String(e.target.value || 'ac');
    } else if (field === 'mode') {
      entry.mode = e.target.value === 'set' ? 'set' : 'add';
    } else if (field === 'value') {
      entry.value = Math.round(toNum(e.target.value, 0));
    }
    updateDerivedDOM();
    setDirty(true, undefined, { immediate: true });
  });
  $('modifiersEditList').addEventListener('click', e => {
    const delBtn = e.target.closest('[data-mod-delete]');
    if (!delBtn || !character || !Array.isArray(character.modifiers)) return;
    const idx = Number(delBtn.dataset.modDelete);
    if (idx < 0 || idx >= character.modifiers.length) return;
    const removed = character.modifiers[idx];
    character.modifiers.splice(idx, 1);
    renderModifiersEditor();
    updateDerivedDOM();
    setDirty(true, undefined, { immediate: true });
    showNotice(`Deleted modifier "${removed.label || getModifierTargetLabel(removed.target)}".`, 'info', {
      label: 'Undo',
      onClick: performUndo
    });
  });

  $('acEffectiveDisplay').addEventListener('click', () => openStatBreakdown('ac', $('acEffectiveDisplay')));
  $('hpMaxEffectiveDisplay').addEventListener('click', () => openStatBreakdown('hpMax', $('hpMaxEffectiveDisplay')));
  $('speedEffectiveDisplay').addEventListener('click', () => openStatBreakdown('speed', $('speedEffectiveDisplay')));
  $('passivePerceptionDisplay').addEventListener('click', () => openStatBreakdown('passivePerception', $('passivePerceptionDisplay')));
  $('abilitiesStrip').addEventListener('click', e => {
    const btn = e.target.closest('[data-ability-eff]');
    if (!btn || !character) return;
    openStatBreakdown(`ability:${btn.dataset.abilityEff}`, btn);
  });
  $('btnCloseBreakdown').addEventListener('click', closeStatBreakdown);
  $('btnBreakdownOpenMods').addEventListener('click', () => {
    closeStatBreakdown();
    if (character) setModifiersModalOpen(true);
  });
  $('breakdownBaseInput').addEventListener('input', e => {
    if (!character || !activeBreakdownKey) return;
    const val = e.target.value;
    if (activeBreakdownKey === 'ac') {
      character.combat.ac = Math.round(toNum(val, 10));
      $('fieldAc').value = character.combat.ac;
    } else if (activeBreakdownKey === 'hpMax') {
      character.combat.hpMax = Math.max(0, Math.round(toNum(val, 0)));
      $('fieldHpMax').value = character.combat.hpMax;
    } else if (activeBreakdownKey === 'speed') {
      character.combat.speed = val;
      $('fieldSpeed').value = val;
    } else if (activeBreakdownKey.startsWith('ability:')) {
      const abKey = activeBreakdownKey.slice(8);
      const clamped = Math.min(30, Math.max(1, Math.round(toNum(val, 10))));
      character.abilities[abKey] = clamped;
      $(`score_${abKey}`).value = clamped;
    }
    updateDerivedDOM();
    setDirty(true);
  });
  $('btnAddCustomResource').addEventListener('click', () => {
    if (!character) return;
    character.resources.push({
      id: makeUniqueResourceId(character.resources),
      name: '',
      current: 1,
      max: 1,
      resetOn: 'long',
      display: 'pips'
    });
    renderResources();
    renderResourcesEditor();
    setDirty(true, undefined, { immediate: true });
    const inputs = $('resourcesEditList').querySelectorAll('input[type="text"]');
    if (inputs.length) inputs[inputs.length - 1].focus();
  });
  $('btnAddPresetResource').addEventListener('click', () => {
    if (!character) return;
    const idx = Number($('resourcePresetSelect').value);
    const preset = RESOURCE_PRESETS[idx];
    if (!preset) return;
    character.resources.push({
      id: makeUniqueResourceId(character.resources),
      ...deepClone(preset),
      current: preset.max
    });
    renderResources();
    renderResourcesEditor();
    setDirty(true, undefined, { immediate: true });
  });
  $('btnAddBlankCompanion').addEventListener('click', () => {
    if (!character) return;
    character.companions.push(normalizeCompanionEntry({
      id: makeUniqueCompanionId(character.companions),
      name: '',
      kind: 'Companion',
      hpCurrent: 10,
      hpMax: 10
    }));
    renderCompanions();
    setDirty(true, undefined, { immediate: true });
    const inputs = $('companionsGrid').querySelectorAll('.comp-name-input');
    if (inputs.length) inputs[inputs.length - 1].focus();
  });

  // Feature I: Campaign & Session Notes listeners
  $('btnAddNote').addEventListener('click', () => {
    if (!character) return;
    if (!Array.isArray(character.notes)) character.notes = [];
    const newNote = normalizeNoteEntry({
      id: makeUniqueNoteId(character.notes),
      title: '',
      tag: '',
      date: new Date().toISOString().slice(0, 10),
      body: ''
    }, character.notes.length);
    character.notes.unshift(newNote);
    selectedNoteId = newNote.id;
    noteFilterState.query = '';
    noteFilterState.tag = 'all';
    $('notesSearchInput').value = '';
    renderNotes({ forceCloseLive: true });
    $('fieldNoteTitle').focus();
    setDirty(true, undefined, { immediate: true });
  });
  $('notesSearchInput').addEventListener('input', e => {
    noteFilterState.query = e.target.value;
    renderNotes();
  });
  $('notesSearchInput').addEventListener('keydown', e => {
    if (e.key !== 'Enter' || !character || !Array.isArray(character.notes)) return;
    const firstBtn = $('notesList').querySelector('.note-list-item[data-note-id]');
    if (!firstBtn) return;
    e.preventDefault();
    selectedNoteId = firstBtn.dataset.noteId;
    renderNotes({ forceCloseLive: true });
  });
  $('btnCopyNoteMd').addEventListener('click', async () => {
    const note = getSelectedNote();
    if (!note) return;
    const md = serializeNoteToMarkdown(note, { frontmatter: false });
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(md);
      } else {
        const tmp = document.createElement('textarea');
        tmp.value = md;
        tmp.style.position = 'fixed';
        tmp.style.opacity = '0';
        document.body.appendChild(tmp);
        tmp.select();
        document.execCommand('copy');
        tmp.remove();
      }
      showNotice(`Copied "${note.title.trim() || 'Untitled Note'}" as Markdown.`, 'info');
    } catch {
      showNotice('Could not copy note to clipboard.', 'error');
    }
  });
  $('btnClearNotesSearch').addEventListener('click', () => {
    noteFilterState.query = '';
    $('notesSearchInput').value = '';
    renderNotes();
    $('notesSearchInput').focus();
  });

  const getSelectedNote = () => {
    if (!character || !Array.isArray(character.notes)) return null;
    return character.notes.find(n => n.id === selectedNoteId) || null;
  };
  const updateActiveNoteRowUI = note => {
    const safeId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(String(note.id))
      : String(note.id).replace(/["\\]/g, '\\$&');
    const btn = document.querySelector(`.note-list-item[data-note-id="${safeId}"]`);
    if (btn) {
      const titleEl = btn.querySelector('.note-item-title');
      if (titleEl) {
        titleEl.textContent = note.title.trim() || 'Untitled Note';
        titleEl.classList.toggle('empty', !note.title.trim());
      }
      const excerptEl = btn.querySelector('.note-item-excerpt');
      if (excerptEl) excerptEl.textContent = getNoteExcerpt(note.body);
    }
    renderNotesPrintList();
  };

  $('fieldNoteTitle').addEventListener('input', e => {
    const note = getSelectedNote();
    if (!note) return;
    note.title = e.target.value;
    updateActiveNoteRowUI(note);
    setDirty(true);
  });
  $('fieldNoteTag').addEventListener('input', e => {
    const note = getSelectedNote();
    if (!note) return;
    note.tag = e.target.value;
    renderNotes();
    setDirty(true);
  });
  $('fieldNoteTag').addEventListener('change', e => {
    const note = getSelectedNote();
    if (!note) return;
    note.tag = e.target.value.trim();
    e.target.value = note.tag;
    renderNotes();
    setDirty(true, undefined, { immediate: true });
  });
  $('fieldNoteDate').addEventListener('input', e => {
    const note = getSelectedNote();
    if (!note) return;
    note.date = e.target.value;
    renderNotes();
    setDirty(true);
  });
  $('fieldNoteDate').addEventListener('change', e => {
    const note = getSelectedNote();
    if (!note) return;
    note.date = e.target.value.trim();
    e.target.value = note.date;
    renderNotes();
    setDirty(true, undefined, { immediate: true });
  });
  $('fieldNoteBody').addEventListener('input', e => {
    const note = getSelectedNote();
    if (!note) return;
    note.body = e.target.value;
    updateActiveNoteRowUI(note);
    setDirty(true);
  });
  $('btnMoveNoteUp').addEventListener('click', () => {
    if (!character || !Array.isArray(character.notes)) return;
    const idx = character.notes.findIndex(n => n.id === selectedNoteId);
    if (idx <= 0) return;
    const tmp = character.notes[idx - 1];
    character.notes[idx - 1] = character.notes[idx];
    character.notes[idx] = tmp;
    renderNotes();
    setDirty(true, undefined, { immediate: true });
  });
  $('btnMoveNoteDown').addEventListener('click', () => {
    if (!character || !Array.isArray(character.notes)) return;
    const idx = character.notes.findIndex(n => n.id === selectedNoteId);
    if (idx < 0 || idx >= character.notes.length - 1) return;
    const tmp = character.notes[idx + 1];
    character.notes[idx + 1] = character.notes[idx];
    character.notes[idx] = tmp;
    renderNotes();
    setDirty(true, undefined, { immediate: true });
  });
  $('btnDeleteNote').addEventListener('click', () => {
    if (!character || !Array.isArray(character.notes)) return;
    const idx = character.notes.findIndex(n => n.id === selectedNoteId);
    if (idx < 0) return;
    const deletedTitle = character.notes[idx].title.trim() || 'Untitled Note';
    character.notes.splice(idx, 1);
    selectedNoteId = character.notes[Math.min(idx, character.notes.length - 1)]?.id || null;
    renderNotes({ forceCloseLive: true });
    setDirty(true, undefined, { immediate: true });
    showNotice(`Deleted "${deletedTitle}". (Undo available)`, 'info');
  });
  $('btnRestoreAllResources').addEventListener('click', () => {
    if (!character) return;
    resetResourcesForRest(character, 'all');
    renderResources();
    renderResourcesEditor();
    setDirty(true, undefined, { immediate: true });
  });

  // Page tab switcher (click + ArrowLeft/ArrowRight/Home/End)
  $('pageTabs').addEventListener('click', e => {
    const btn = e.target.closest('.page-tab-btn');
    if (!btn) return;
    closeLiveEditors.forEach(fn => fn());
    setActivePage(Number(btn.dataset.page));
  });
  $('pageTabs').addEventListener('keydown', e => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const tabs = [...$('pageTabs').querySelectorAll('.page-tab-btn')];
    const curIdx = tabs.indexOf(document.activeElement);
    if (curIdx < 0 || !tabs.length) return;
    e.preventDefault();
    let nextIdx = curIdx;
    if (e.key === 'ArrowRight') nextIdx = (curIdx + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') nextIdx = (curIdx - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = tabs.length - 1;
    closeLiveEditors.forEach(fn => fn());
    tabs[nextIdx].focus();
    setActivePage(Number(tabs[nextIdx].dataset.page));
  });

  // Portrait & Organization Symbol uploads (compressed inline data URLs)
  $('btnUploadPortrait').addEventListener('click', () => {
    $('portraitFileInput').value = '';
    $('portraitFileInput').click();
  });
  $('portraitFileInput').addEventListener('change', e => {
    const file = e.target.files && e.target.files[0];
    if (!file || !character) return;
    compressImageFile(file, 420, false, dataUrl => {
      character.details.portrait = dataUrl;
      renderDetailImages();
      setDirty(true, undefined, { immediate: true });
    }, msg => showNotice(msg, 'error'));
  });
  $('btnRemovePortrait').addEventListener('click', () => {
    if (!character) return;
    character.details.portrait = '';
    renderDetailImages();
    setDirty(true, undefined, { immediate: true });
  });

  $('btnUploadSymbol').addEventListener('click', () => {
    $('symbolFileInput').value = '';
    $('symbolFileInput').click();
  });
  $('symbolFileInput').addEventListener('change', e => {
    const file = e.target.files && e.target.files[0];
    if (!file || !character) return;
    compressImageFile(file, 220, true, dataUrl => {
      character.details.organizationSymbol = dataUrl;
      renderDetailImages();
      setDirty(true, undefined, { immediate: true });
    }, msg => showNotice(msg, 'error'));
  });
  $('btnRemoveSymbol').addEventListener('click', () => {
    if (!character) return;
    character.details.organizationSymbol = '';
    renderDetailImages();
    setDirty(true, undefined, { immediate: true });
  });
  bindInput('fieldBackground', (c, v) => { c.background = v; });
  bindInput('fieldPlayerName', (c, v) => { c.playerName = v; });
  bindInput('fieldRace', (c, v) => { c.race = v; });
  bindInput('fieldAlignment', (c, v) => { c.alignment = v; });
  bindInput('fieldXp', (c, v) => { c.xp = Math.max(0, Math.round(toNum(v, 0))); }, true);
  bindInput('fieldOtherProficiencies', (c, v) => { c.otherProficiencies = v; });

  bindInput('fieldAc', (c, v) => { c.combat.ac = Math.round(toNum(v, 10)); });
  bindInput('fieldSpeed', (c, v) => { c.combat.speed = v; });
  bindInput('fieldHpMax', (c, v) => { c.combat.hpMax = Math.max(0, Math.round(toNum(v, 0))); });
  bindInput('fieldHpCurrent', (c, v) => { c.combat.hpCurrent = Math.round(toNum(v, 0)); });
  bindInput('fieldHpTemp', (c, v) => { c.combat.hpTemp = Math.max(0, Math.round(toNum(v, 0))); });
  bindInput('fieldHitDiceTotal', (c, v) => { c.combat.hitDiceTotal = v; });
  bindInput('fieldHitDiceCurrent', (c, v) => { c.combat.hitDiceCurrent = v; });

  bindInput('fieldAttacksNotes', (c, v) => { c.attacksNotes = v; });
  bindInput('fieldCp', (c, v) => { c.currency.cp = Math.max(0, Math.round(toNum(v, 0))); }, true);
  bindInput('fieldSp', (c, v) => { c.currency.sp = Math.max(0, Math.round(toNum(v, 0))); }, true);
  bindInput('fieldEp', (c, v) => { c.currency.ep = Math.max(0, Math.round(toNum(v, 0))); }, true);
  bindInput('fieldGp', (c, v) => { c.currency.gp = Math.max(0, Math.round(toNum(v, 0))); }, true);
  bindInput('fieldPp', (c, v) => { c.currency.pp = Math.max(0, Math.round(toNum(v, 0))); }, true);
  bindInput('fieldEquipment', (c, v) => { c.equipment = v; });

  bindInput('fieldTraits', (c, v) => { c.personality.traits = v; });
  bindInput('fieldIdeals', (c, v) => { c.personality.ideals = v; });
  bindInput('fieldBonds', (c, v) => { c.personality.bonds = v; });
  bindInput('fieldFlaws', (c, v) => { c.personality.flaws = v; });
  bindInput('fieldFeaturesAndTraits', (c, v) => { c.featuresAndTraits = v; });

  // Overrides
  $('pbDisplay').addEventListener('click', () => {
    $('pbOverrideWrap').classList.toggle('hidden');
    if (!$('pbOverrideWrap').classList.contains('hidden')) {
      $('fieldPbOverride').focus();
      openStatBreakdown('pb', $('pbOverrideWrap'));
    } else if (activeBreakdownKey === 'pb') {
      closeStatBreakdown();
    }
  });
  $('fieldPbOverride').addEventListener('input', e => {
    if (!character) return;
    character.proficiencyBonusOverride = toNullableNum(e.target.value);
    updateDerivedDOM();
    setDirty(true);
  });
  $('btnResetPb').addEventListener('click', () => {
    if (!character) return;
    character.proficiencyBonusOverride = null;
    $('fieldPbOverride').value = '';
    $('pbOverrideWrap').classList.add('hidden');
    if (activeBreakdownKey === 'pb') closeStatBreakdown();
    updateDerivedDOM();
    setDirty(true, undefined, { immediate: true });
  });

  $('initDisplay').addEventListener('click', () => {
    $('initOverrideWrap').classList.toggle('hidden');
    if (!$('initOverrideWrap').classList.contains('hidden')) {
      $('fieldInitOverride').focus();
      openStatBreakdown('initiative', $('initOverrideWrap'));
    } else if (activeBreakdownKey === 'initiative') {
      closeStatBreakdown();
    }
  });
  $('fieldInitOverride').addEventListener('input', e => {
    if (!character) return;
    character.combat.initiativeOverride = toNullableNum(e.target.value);
    updateDerivedDOM();
    setDirty(true);
  });
  $('btnResetInit').addEventListener('click', () => {
    if (!character) return;
    character.combat.initiativeOverride = null;
    $('fieldInitOverride').value = '';
    $('initOverrideWrap').classList.add('hidden');
    if (activeBreakdownKey === 'initiative') closeStatBreakdown();
    updateDerivedDOM();
    setDirty(true, undefined, { immediate: true });
  });

  $('btnInspiration').addEventListener('click', () => {
    if (!character) return;
    character.inspiration = !character.inspiration;
    updateDerivedDOM();
    setDirty(true, undefined, { immediate: true });
  });

  $('abilitiesStrip').addEventListener('input', e => {
    const key = e.target.dataset.ability;
    if (!key || !character) return;
    character.abilities[key] = Math.min(30, Math.max(1, Math.round(toNum(e.target.value, 10))));
    updateDerivedDOM();
    setDirty(true);
  });
  $('abilitiesStrip').addEventListener('change', e => {
    const key = e.target.dataset.ability;
    if (!key || !character) return;
    e.target.value = character.abilities[key];
  });
  $('abilitiesStrip').addEventListener('click', e => {
    const btn = e.target.closest('[data-roll-ability]');
    if (!btn || !character) return;
    const key = btn.dataset.rollAbility;
    const ab = ABILITIES.find(a => a.key === key);
    if (!ab) return;
    rollD20Check(`${ab.name} Check`, computeDerived(character).abilityMods[key], { rollKind: 'ability', abilityKey: key });
  });

  $('savingThrowsList').addEventListener('click', e => {
    const key = e.target.dataset.saveToggle;
    if (key && character) {
      character.savingThrows[key] = !character.savingThrows[key];
      updateDerivedDOM();
      setDirty(true, undefined, { immediate: true });
      return;
    }
    const ovKey = e.target.dataset.saveOverrideToggle;
    if (ovKey && character) {
      closeAllProfOverrides();
      const wrap = $(`saveOverrideWrap_${ovKey}`);
      const totalBtn = $(`saveTotal_${ovKey}`);
      const inp = $(`fieldSaveOverride_${ovKey}`);
      totalBtn.classList.add('hidden');
      wrap.classList.remove('hidden');
      inp.value = toNullableNum(character.savingThrowOverrides?.[ovKey]) ?? '';
      inp.focus();
      inp.select();
      openStatBreakdown(`save:${ovKey}`, wrap);
      return;
    }
    const resetKey = e.target.dataset.saveReset;
    if (resetKey && character) {
      if (character.savingThrowOverrides) delete character.savingThrowOverrides[resetKey];
      $(`fieldSaveOverride_${resetKey}`).value = '';
      closeAllProfOverrides();
      updateDerivedDOM();
      setDirty(true, undefined, { immediate: true });
      return;
    }
    const rollBtn = e.target.closest('[data-roll-save]');
    if (!rollBtn || !character) return;
    const sk = rollBtn.dataset.rollSave;
    const ab = ABILITIES.find(a => a.key === sk);
    if (!ab) return;
    rollD20Check(`${ab.name} Save`, computeDerived(character).savingThrows[sk], { rollKind: 'save', abilityKey: sk });
  });
  $('savingThrowsList').addEventListener('input', e => {
    const key = e.target.dataset.saveOverrideInput;
    if (!key || !character) return;
    if (!isPlainObject(character.savingThrowOverrides)) character.savingThrowOverrides = {};
    const val = toNullableNum(e.target.value);
    if (val === null) delete character.savingThrowOverrides[key];
    else character.savingThrowOverrides[key] = Math.round(val);
    updateDerivedDOM();
    setDirty(true);
  });
  $('savingThrowsList').addEventListener('keydown', e => {
    if (e.target.dataset.saveOverrideInput && (e.key === 'Enter' || e.key === 'Escape')) {
      e.preventDefault();
      e.stopPropagation();
      closeAllProfOverrides();
    }
  });

  $('skillsList').addEventListener('click', e => {
    const key = e.target.dataset.skillCycle;
    if (key && character) {
      character.skills[key] = ((character.skills[key] || 0) + 1) % 3;
      updateDerivedDOM();
      setDirty(true, undefined, { immediate: true });
      return;
    }
    const ovKey = e.target.dataset.skillOverrideToggle;
    if (ovKey && character) {
      closeAllProfOverrides();
      const wrap = $(`skillOverrideWrap_${ovKey}`);
      const totalBtn = $(`skillTotal_${ovKey}`);
      const inp = $(`fieldSkillOverride_${ovKey}`);
      totalBtn.classList.add('hidden');
      wrap.classList.remove('hidden');
      inp.value = toNullableNum(character.skillOverrides?.[ovKey]) ?? '';
      inp.focus();
      inp.select();
      openStatBreakdown(`skill:${ovKey}`, wrap);
      return;
    }
    const resetKey = e.target.dataset.skillReset;
    if (resetKey && character) {
      if (character.skillOverrides) delete character.skillOverrides[resetKey];
      $(`fieldSkillOverride_${resetKey}`).value = '';
      closeAllProfOverrides();
      updateDerivedDOM();
      setDirty(true, undefined, { immediate: true });
      return;
    }
    const rollBtn = e.target.closest('[data-roll-skill]');
    if (!rollBtn || !character) return;
    const sk = rollBtn.dataset.rollSkill;
    const skill = SKILLS.find(s => s.key === sk);
    if (!skill) return;
    rollD20Check(skill.name, computeDerived(character).skills[sk], { rollKind: 'ability', abilityKey: skill.ability });
  });
  $('skillsList').addEventListener('input', e => {
    const key = e.target.dataset.skillOverrideInput;
    if (!key || !character) return;
    if (!isPlainObject(character.skillOverrides)) character.skillOverrides = {};
    const val = toNullableNum(e.target.value);
    if (val === null) delete character.skillOverrides[key];
    else character.skillOverrides[key] = Math.round(val);
    updateDerivedDOM();
    setDirty(true);
  });
  $('skillsList').addEventListener('keydown', e => {
    if (e.target.dataset.skillOverrideInput && (e.key === 'Enter' || e.key === 'Escape')) {
      e.preventDefault();
      e.stopPropagation();
      closeAllProfOverrides();
    }
  });

  $('deathSuccessPips').addEventListener('click', e => {
    const n = Number(e.target.dataset.deathSucc);
    if (!n || !character) return;
    character.combat.deathSaves.successes =
      character.combat.deathSaves.successes === n ? n - 1 : n;
    updateDerivedDOM();
    setDirty(true, undefined, { immediate: true });
  });
  $('deathFailurePips').addEventListener('click', e => {
    const n = Number(e.target.dataset.deathFail);
    if (!n || !character) return;
    character.combat.deathSaves.failures =
      character.combat.deathSaves.failures === n ? n - 1 : n;
    updateDerivedDOM();
    setDirty(true, undefined, { immediate: true });
  });

  $('btnAddAttack').addEventListener('click', () => {
    if (!character) return;
    character.attacks.push({ name: '', atkBonus: '', damageType: '' });
    renderAttacks();
    setDirty(true, undefined, { immediate: true });
  });

  // Inline Class & Level Popover (supports multiclassing)
  $('classDisplay').addEventListener('click', () => {
    const pop = $('classPopover');
    const willOpen = pop.classList.contains('hidden');
    if (willOpen) {
      renderClassRows();
      pop.classList.remove('hidden');
      const firstInput = pop.querySelector('input');
      if (firstInput) firstInput.focus();
    } else {
      pop.classList.add('hidden');
    }
  });
  $('btnAddClass').addEventListener('click', () => {
    if (!character) return;
    character.classes.push({ name: '', level: 1 });
    renderClassRows();
    updateDerivedDOM();
    setDirty(true, undefined, { immediate: true });
    const inputs = $('classRows').querySelectorAll('input[type="text"]');
    if (inputs.length) inputs[inputs.length - 1].focus();
  });
  $('btnCloseClassPopover').addEventListener('click', () => {
    $('classPopover').classList.add('hidden');
  });
  document.addEventListener('focusout', e => {
    if (character && isTextEditingElement(e.target)) {
      flushHistoryCommit();
    }
  });
  document.addEventListener('click', e => {
    const pop = $('classPopover');
    if (!pop.classList.contains('hidden') && !$('classFieldWrap').contains(e.target)) {
      pop.classList.add('hidden');
    }
    if (!$('fileMenu').classList.contains('hidden') && !$('fileMenuWrap').contains(e.target)) {
      setFileMenuOpen(false);
    }
    if (!$('hpHelperPopover').classList.contains('hidden') && !$('hpCurrentBox').contains(e.target)) {
      closeHpHelper();
    }
    const bdPop = $('statBreakdownPopover');
    if (
      bdPop &&
      !bdPop.classList.contains('hidden') &&
      !bdPop.contains(e.target) &&
      !(activeBreakdownAnchor && activeBreakdownAnchor.contains(e.target)) &&
      !e.target.closest('.mod-eff-display') &&
      !e.target.closest('#passivePerceptionDisplay') &&
      !e.target.closest('#pbDisplay') &&
      !e.target.closest('#initDisplay') &&
      !e.target.closest('#spellSaveDcDisplay') &&
      !e.target.closest('#spellAttackDisplay') &&
      !e.target.closest('[data-save-override-toggle]') &&
      !e.target.closest('[data-skill-override-toggle]') &&
      !e.target.closest('.prof-override') &&
      !e.target.closest('.inline-override')
    ) {
      closeStatBreakdown();
    }
    if (!e.target.closest('.prof-override') && !e.target.closest('[data-save-override-toggle]') && !e.target.closest('[data-skill-override-toggle]')) {
      closeAllProfOverrides();
    }
    const outsideOverride = (wrapId, triggerId) => {
      const w = $(wrapId);
      const t = $(triggerId);
      if (w && !w.classList.contains('hidden') && !w.contains(e.target) && (!t || !t.contains(e.target))) {
        w.classList.add('hidden');
      }
    };
    outsideOverride('pbOverrideWrap', 'pbDisplay');
    outsideOverride('initOverrideWrap', 'initDisplay');
    outsideOverride('spellDcOverrideWrap', 'spellSaveDcDisplay');
    outsideOverride('spellAtkOverrideWrap', 'spellAttackDisplay');
    outsideOverride('spellPrepOverrideWrap', 'spellPrepSummary');
  });

  // Keyboard shortcuts: Ctrl+S saves, Ctrl+Z/Y/Shift+Z undo/redo (outside text inputs), Escape closes popover
  document.addEventListener('keydown', e => {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (mod && key === 's') {
      e.preventDefault();
      if (character) saveInPlace();
    } else if (mod && !e.altKey && (key === 'z' || key === 'y')) {
      if (!character || isTextEditingElement(document.activeElement)) return;
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        performUndo();
      } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
        e.preventDefault();
        performRedo();
      }
    } else if (!mod && !e.altKey && !e.shiftKey && key === 'd') {
      if (!character || guideOpen || isTextEditingElement(document.activeElement)) return;
      e.preventDefault();
      const isOpen = !$('diceDrawer').classList.contains('hidden');
      setDiceDrawerOpen(!isOpen);
    } else if (!mod && !e.altKey && !e.shiftKey && key === 'm') {
      if (!character || guideOpen || isTextEditingElement(document.activeElement)) return;
      e.preventDefault();
      const isOpen = !$('modifiersModalBackdrop').classList.contains('hidden');
      setModifiersModalOpen(!isOpen);
    } else if (e.key === 'Escape') {
      const hadOverlayOpen =
        !$('fileMenu').classList.contains('hidden') ||
        !$('statusModalBackdrop').classList.contains('hidden') ||
        !$('resourcesModalBackdrop').classList.contains('hidden') ||
        !$('modifiersModalBackdrop').classList.contains('hidden') ||
        !$('statBreakdownPopover').classList.contains('hidden') ||
        !$('restModalBackdrop').classList.contains('hidden') ||
        !$('shareModalBackdrop').classList.contains('hidden') ||
        !$('dropboxModalBackdrop').classList.contains('hidden') ||
        !$('gdriveModalBackdrop').classList.contains('hidden') ||
        !$('diceDrawer').classList.contains('hidden');
      closeAllInlineOverrides();
      setFileMenuOpen(false);
      setStatusModalOpen(false);
      setResourcesModalOpen(false);
      setModifiersModalOpen(false);
      closeRestModal();
      closeShareModal();
      closeDropboxModal();
      closeGDriveModal();
      setDiceDrawerOpen(false);
      clearRollToast();
      if (guideOpen && !hadOverlayOpen) closeGuideView();
    }
  });

  window.addEventListener('pagehide', () => {
    if (character) persistSessionNow();
  });
  window.addEventListener('beforeunload', e => {
    if (character) persistSessionNow();
    if (character && isDirty) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  // Responsive layout switching
  window.addEventListener('resize', () => {
    applyLayoutMode();
    if (!$('fileMenu').classList.contains('hidden')) setFileMenuOpen(false);
  });

  // Print always uses exact classic 3-column US Letter layout & crisp mirror divs
  window.addEventListener('beforeprint', () => {
    syncPrintMirrors();
    applyLayoutMode('classic');
  });
  window.addEventListener('afterprint', () => {
    applyLayoutMode();
  });
}

// Initialize
buildCreateAbilitiesGrid();
buildStaticSheetLists();
buildStatusModal();
buildResourcePresets();
buildSpellbookShell();
initMarkdownFields();
$('siteFooter').textContent = `5echar v${APP_VERSION}`;
applyLayoutMode();
async function startupInit() {
  const handledDropbox = await maybeHandleDropboxCallback();
  if (handledDropbox) {
    await hydrateGDriveAuth();
    return;
  }
  await hydrateDropboxAuth();
  await hydrateGDriveAuth();
  const hash = typeof window !== 'undefined' ? window.location.hash : '';
  if (hash && (hash.startsWith('#s=') || hash.startsWith('#u='))) {
    const loaded = await maybeLoadFromHash();
    if (loaded) return;
  }
  await maybeRestoreSession();
}

bindEvents();
showStartScreen(false);
startupInit();

