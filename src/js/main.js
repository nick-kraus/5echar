import {
  APP_VERSION, ABILITIES, SKILLS, MODIFIER_TARGETS, RESOURCE_PRESETS, COMPANION_KINDS,
  SESSION_KEY, DROPBOX_APP_KEY, DICE_LOG_MAX
} from './constants.js';
import {
  $, escHtml, fmtMod, toNum, toNullableNum, isTextEditingElement, slugify
} from './utils.js';
import { createDefaultCharacter } from './model.js';
import { computeDerived } from './derived.js';
import {
  applyDamageToHp, applyHealingToHp, applyDeathSaveRoll, getRollStatusHints,
  rollDiceFormula, makeUniqueResourceId, makeUniqueModId, getModifierTargetLabel,
  normalizeResourceEntry, normalizeModifierEntry,
  createDefaultStatus, normalizeCompanionEntry, makeUniqueCompanionId
} from './rules.js';
import { makeUniqueNoteId, normalizeNoteEntry, serializeNoteToMarkdown, buildNotesZip } from './notes.js';
import { makeUniqueItemId, formatInventorySummaryLines } from './inventory.js';
import { idbDeleteHandle, fetchTextWithRetry } from './storage.js';
import { normalizeGDriveFileName } from './cloud-helpers.js';
import {
  state, history, closeLiveEditors, expandedSpells, openSpellCastUpdaters, spellFilterState,
  noteFilterState, editingCompanionTraits, inventoryFilterState, expandedInventoryIds, editingInventoryNotes
} from './state.js';
import {
  performUndo, performRedo, setDirty, showNotice, hideNotice, showStartError,
  openGuideView, closeGuideView, setActivePage, renderDetailImages, compressImageFile,
  applyLayoutMode, buildCreateAbilitiesGrid, persistSessionNow, cancelHistoryTimer,
  ensureSessionTabId, updateFileBadge, clearSessionState
} from './ui/core.js';
import {
  buildStaticSheetLists, buildSpellbookShell, initMarkdownFields,
  renderAttacks, renderClassRows, renderAllSpellLevels, renderSpellLevel,
  renderSpellSlotPips, refreshOpenSpellCastBars, updatePreparedSummaryUI,
  updateSpellFilterUI, renderPactMagicBar, updateDerivedDOM,
  closeAllProfOverrides, closeHpHelper, closeAllInlineOverrides,
  showSheetView, showStartScreen, resetSpellUiState, syncPrintMirrors, renderMirrorDiv
} from './ui/sheet.js';
import { renderCompanions } from './ui/companions.js';
import { renderNotes, renderNotesPrintList, resetNotesUiState } from './ui/notes-ui.js';
import {
  ensureInventoryState, resetInventoryUiState, renderInventory, renderInventorySummary, renderInventoryPrintView
} from './ui/inventory-ui.js';
import {
  setDiceDrawerOpen, setDiceMode, renderDiceLog, showDiceError, executeRoll, rollD20Check,
  showRollToast, clearRollToast,
  buildStatusModal, renderStatusUI, setStatusModalOpen,
  buildResourcePresets, renderResources, renderResourcesEditor, setResourcesModalOpen,
  openStatBreakdown, closeStatBreakdown, renderModifiersEditor, setModifiersModalOpen,
  openRestModal, closeRestModal, renderRestModal, applyShortRest, applyLongRest,
  openShareModal, closeShareModal
} from './ui/modals.js';
import {
  hydrateDropboxAuth, refreshDropboxFilesList, saveCurrentCharacterToDropbox,
  openDropboxFileByEntry, startDropboxOAuth, disconnectDropbox,
  openDropboxModal, closeDropboxModal, maybeHandleDropboxCallback,
  hydrateGDriveAuth, refreshGDriveFilesList, connectGDrive, disconnectGDrive,
  saveCurrentCharacterToGDrive, openGDriveFileByEntry, openGDriveModal, closeGDriveModal
} from './ui/cloud.js';
import {
  maybeRestoreSession, downloadJsonCopy, downloadOfflineAppHtml,
  saveInPlace, applyLoadedJson, openJsonFile, shareCharacterFileNative, maybeLoadFromHash
} from './ui/file-io.js';
import {
  initCampaignUI, hydrateCampaignSession, maybeHandleServerInviteHash,
  closeCampaignModal, closeConflictModal, closePartyView
} from './ui/campaign.js';

function bindEvents() {
  $('btnUndo').addEventListener('click', performUndo);
  $('btnRedo').addEventListener('click', performRedo);
  $('btnDiceDrawer').addEventListener('click', () => {
    const isOpen = !$('diceDrawer').classList.contains('hidden');
    setDiceDrawerOpen(!isOpen);
  });
  $('btnCloseDiceDrawer').addEventListener('click', () => setDiceDrawerOpen(false));
  $('btnClearDiceLog').addEventListener('click', () => {
    state.diceLog = [];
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
    if (!state.character) return;
    rollD20Check('Initiative', computeDerived(state.character).initiative, { rollKind: 'init' });
  });
  $('btnRollSpellAtk').addEventListener('click', () => {
    if (!state.character) return;
    rollD20Check('Spell Attack', computeDerived(state.character).spellAttackBonus, { rollKind: 'attack' });
  });
  $('btnRollDeathSave').addEventListener('click', () => {
    if (!state.character) return;
    const entry = rollDiceFormula('1d20', { mode: 'normal', label: 'Death Save' });
    const hints = getRollStatusHints(state.character.status, 'save', null);
    if (hints.length) entry.hints = hints;
    const res = applyDeathSaveRoll(state.character.combat.deathSaves, entry.total);
    state.character.combat.deathSaves.successes = res.successes;
    state.character.combat.deathSaves.failures = res.failures;
    if (res.regainedHp > 0) {
      state.character.combat.hpCurrent = Math.max(state.character.combat.hpCurrent, res.regainedHp);
      $('fieldHpCurrent').value = state.character.combat.hpCurrent;
      const uIdx = state.character.status.conditions.indexOf('unconscious');
      if (uIdx >= 0) state.character.status.conditions.splice(uIdx, 1);
    }
    entry.outcome = res.outcome;
    state.diceLog.unshift(entry);
    if (state.diceLog.length > DICE_LOG_MAX) state.diceLog.length = DICE_LOG_MAX;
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
    if (!state.character) return;
    const amt = Math.round(toNum($('hpHelperAmount').value, 0));
    if (amt <= 0) return;
    const res = applyDamageToHp(state.character.combat.hpCurrent, state.character.combat.hpTemp, amt);
    state.character.combat.hpTemp = res.nextTemp;
    state.character.combat.hpCurrent = res.nextCurrent;
    $('fieldHpTemp').value = res.nextTemp;
    $('fieldHpCurrent').value = res.nextCurrent;
    $('hpHelperAmount').value = '';
    setDirty(true, undefined, { immediate: true });

    const parts = [`Took <strong>${res.damage}</strong> damage`];
    if (res.absorbedByTemp > 0) parts.push(`(${res.absorbedByTemp} absorbed by Temp HP)`);
    parts.push(`→ HP <strong>${res.nextCurrent}</strong>`);
    const btns = [];
    const concName = (state.character.status?.concentration || '').trim();
    if (concName && res.concDc !== null) {
      btns.push({
        label: `Roll CON Save (DC ${res.concDc})`,
        primary: true,
        onClick: () => {
          const conSave = computeDerived(state.character).savingThrows.con;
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
                  state.character.status.concentration = '';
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
    if (res.droppedToZero && !state.character.status.conditions.includes('unconscious')) {
      btns.push({
        label: 'Mark Unconscious',
        onClick: () => {
          if (!state.character.status.conditions.includes('unconscious')) {
            state.character.status.conditions.push('unconscious');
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
    if (!state.character) return;
    const amt = Math.round(toNum($('hpHelperAmount').value, 0));
    if (amt <= 0) return;
    const res = applyHealingToHp(state.character.combat.hpCurrent, computeDerived(state.character).hpMax, amt, state.character.status?.exhaustion || 0);
    state.character.combat.hpCurrent = res.nextCurrent;
    $('fieldHpCurrent').value = res.nextCurrent;
    $('hpHelperAmount').value = '';
    const extras = [];
    if (res.revivedFromZero) {
      state.character.combat.deathSaves.successes = 0;
      state.character.combat.deathSaves.failures = 0;
      extras.push('Death Saves reset');
      const uIdx = state.character.status.conditions.indexOf('unconscious');
      if (uIdx >= 0) {
        state.character.status.conditions.splice(uIdx, 1);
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
    if (!state.character) return;
    const amt = Math.max(0, Math.round(toNum($('hpHelperAmount').value, 0)));
    const cur = Math.max(0, Math.round(toNum(state.character.combat.hpTemp, 0)));
    $('hpHelperAmount').value = '';
    if (amt >= cur) {
      state.character.combat.hpTemp = amt;
      $('fieldHpTemp').value = amt;
      setDirty(true, undefined, { immediate: true });
      showHpFeedback(`Temp HP set to <strong>${amt}</strong>${cur > 0 && amt > cur ? ` (replaced ${cur}; does not stack)` : ''}.`);
    } else {
      showHpFeedback(`Kept higher Temp HP <strong>${cur}</strong> (5e Temp HP does not stack).`, [
        {
          label: `Replace with ${amt}`,
          onClick: () => {
            state.character.combat.hpTemp = amt;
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
      const hasChar = Boolean(state.character);
      const hasNotes = Boolean(hasChar && Array.isArray(state.character.notes) && state.character.notes.length > 0);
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
    if (idx >= 0 && idx < state.dropboxFilesCache.length) {
      openDropboxFileByEntry(state.dropboxFilesCache[idx]);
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
    const normName = normalizeGDriveFileName(rawName, state.character?.name || 'character');
    saveCurrentCharacterToGDrive(rawName, {
      existingFileId: state.currentGDriveFileId && normName.toLowerCase() === state.currentFileName.toLowerCase()
        ? state.currentGDriveFileId
        : '',
      fromModal: true
    });
  });
  $('gdriveFilesList').addEventListener('click', e => {
    const btn = e.target.closest('[data-gdrive-open-idx]');
    if (!btn) return;
    const idx = Number(btn.dataset.gdriveOpenIdx);
    if (idx >= 0 && idx < state.gdriveFilesCache.length) {
      openGDriveFileByEntry(state.gdriveFilesCache[idx]);
    }
  });
  $('btnExportNotesZip').addEventListener('click', () => {
    setFileMenuOpen(false);
    if (!state.character || !Array.isArray(state.character.notes) || state.character.notes.length === 0) {
      showNotice('No notes to export yet.', 'info');
      return;
    }
    const { fileName, fileNames, bytes } = buildNotesZip(state.character.name, state.character.notes);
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
    if (!state.activeSharePayloads) return;
    try {
      if (typeof ClipboardItem === 'function' && navigator.clipboard && typeof navigator.clipboard.write === 'function') {
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/html': new Blob([state.activeSharePayloads.html], { type: 'text/html' }),
            'text/plain': new Blob([state.activeSharePayloads.plain], { type: 'text/plain' })
          })
        ]);
        btn.textContent = '✓ Copied!';
        setTimeout(() => { btn.textContent = 'Copy Link'; }, 1800);
        return;
      }
      await copyPlainFallback(state.activeSharePayloads.plain, btn, '✓ Copied!', 'Copy Link');
    } catch {
      try {
        await copyPlainFallback(state.activeSharePayloads.plain, btn, '✓ Copied!', 'Copy Link');
      } catch {
        input.select();
        btn.textContent = 'Select & Ctrl+C';
      }
    }
  });
  $('btnCopyShareMarkdown').addEventListener('click', async () => {
    const btn = $('btnCopyShareMarkdown');
    if (!state.activeSharePayloads) return;
    try {
      await copyPlainFallback(state.activeSharePayloads.markdown, btn, '✓ Copied!', 'Copy Markdown');
    } catch {
      btn.textContent = 'Copy failed';
    }
  });
  $('btnCopyShareRaw').addEventListener('click', async () => {
    const btn = $('btnCopyShareRaw');
    const input = $('shareLinkInput');
    if (!state.activeSharePayloads) return;
    try {
      await copyPlainFallback(state.activeSharePayloads.plain, btn, '✓ Copied!', 'Copy Raw URL');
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
      state.restModalTab = btn.dataset.restTab;
      renderRestModal();
    });
  });
  $('restModalBody').addEventListener('click', e => {
    const rollBtn = e.target.closest('[data-spend-roll]');
    if (rollBtn && state.character) {
      const sides = Number(rollBtn.dataset.spendRoll);
      const conMod = computeDerived(state.character).abilityMods.con;
      const entry = executeRoll(`1d${sides}`, `Short Rest Hit Die (d${sides})`, { ignoreMode: true, openDrawer: false });
      const rolled = entry ? entry.total : 1;
      const gain = Math.max(0, rolled + conMod);
      state.restPendingSpend.set(sides, (state.restPendingSpend.get(sides) || 0) + 1);
      state.restPendingHealed += gain;
      state.restRollLog.push(`d${sides} (${rolled}${fmtMod(conMod)}) = +${gain}`);
      renderRestModal();
      return;
    }
    const manualBtn = e.target.closest('[data-spend-manual]');
    if (manualBtn && state.character) {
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
      const conMod = computeDerived(state.character).abilityMods.con;
      const gain = Math.max(0, rawRoll + conMod);
      state.restPendingSpend.set(sides, (state.restPendingSpend.get(sides) || 0) + 1);
      state.restPendingHealed += gain;
      state.restRollLog.push(`d${sides} (${rawRoll}${fmtMod(conMod)}) = +${gain}`);
      renderRestModal();
    }
  });
  $('restModalBody').addEventListener('change', e => {
    if (e.target.id === 'optClearTempHp') {
      state.restOpts.clearTempHp = e.target.checked;
      renderRestModal();
    } else if (e.target.id === 'optReduceExhaustion') {
      state.restOpts.reduceExhaustion = e.target.checked;
      renderRestModal();
    } else if (e.target.id === 'optClearConcentration') {
      state.restOpts.clearConcentration = e.target.checked;
      renderRestModal();
    }
  });
  $('btnApplyRest').addEventListener('click', () => {
    if (state.restModalTab === 'short') applyShortRest();
    else applyLongRest();
  });
  $('btnPrint').addEventListener('click', () => {
    setFileMenuOpen(false);
    if (state.guideOpen) closeGuideView({ restoreFocus: false });
    window.print();
  });
  $('noticeClose').addEventListener('click', hideNotice);

  $('btnNewCharacter').addEventListener('click', () => {
    setFileMenuOpen(false);
    if (!state.character) {
      resetCreateCharacterForm();
      showStartScreen(true);
      return;
    }
    if (state.isDirty && !confirm('You have unsaved changes. Start a new character anyway?')) return;
    state.character = null;
    state.preservedEnvelope = null;
    state.currentFileHandle = null;
    state.currentFileName = '';
    state.currentDropboxPath = '';
    state.currentGDriveFileId = '';
    state.isDirty = false;
    clearSessionState();
    cancelHistoryTimer();
    resetSpellUiState();
    history.clear();
    state.diceLog = [];
    clearRollToast();
    showDiceError('');
    renderDiceLog();
    hideNotice();
    showStartScreen(false);
  });

  $('jsonFileInput').addEventListener('change', e => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (state.character && state.isDirty && !confirm('You have unsaved changes. Replace the current character with this file?')) {
      return;
    }
    const reader = new FileReader();
    reader.onload = ev => applyLoadedJson(String(ev.target.result || ''), null, file.name);
    reader.onerror = () => {
      const msg = 'Could not read the selected file.';
      if (!state.character) showStartError(msg);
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
  let cachedSampleRaw = '';
  let sampleLoading = false;
  $('btnStartSample').addEventListener('click', async () => {
    if (sampleLoading) return;
    showStartError('');
    const btn = $('btnStartSample');
    const sampleEl = $('embeddedSampleData');
    let rawSample = '';
    if (sampleEl && sampleEl.textContent.trim()) {
      rawSample = sampleEl.textContent;
    } else if (cachedSampleRaw) {
      rawSample = cachedSampleRaw;
    } else {
      sampleLoading = true;
      const origLabel = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Loading sample...';
      try {
        rawSample = await fetchTextWithRetry('./samples/lyra-vance.5echar', {
          fetchOptions: { cache: 'default' }
        });
      } catch (err) {
        showStartError(`Could not load sample character (${err.message}).`);
        return;
      } finally {
        btn.disabled = false;
        btn.textContent = origLabel;
        sampleLoading = false;
      }
    }
    // Load as an unlinked copy so saving never overwrites samples/lyra-vance.5echar
    applyLoadedJson(rawSample, null, '');
    if (state.character) {
      if (!sampleEl?.textContent?.trim()) cachedSampleRaw = rawSample;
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

    state.character = c;
    state.preservedEnvelope = null;
    state.currentFileHandle = null;
    state.currentFileName = '';
    state.currentFileLastModified = 0;
    state.currentDropboxPath = '';
    state.currentGDriveFileId = '';
    state.currentCampaignCharId = '';
    state.currentCampaignId = '';
    state.currentCampaignVersion = 0;
    state.currentSheetReadOnly = false;
    state.currentLocalBinderId = '';
    state.diceLog = [];
    renderDiceLog();
    if (state.sessionTabId) idbDeleteHandle(state.sessionTabId);
    ensureSessionTabId();
    cancelHistoryTimer();
    resetSpellUiState();
    resetInventoryUiState();
    history.reset(state.character, false);
    hideNotice();
    showSheetView();
    setDirty(true, undefined, { skipHistory: true });
  });

  // Direct text/number bindings (focus-safe)
  const bindInput = (id, setter, recalc = false) => {
    $(id).addEventListener('input', e => {
      if (!state.character) return;
      setter(state.character, e.target.value);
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
    if (!state.character) return;
    state.character.spellcasting.ability = ['int', 'wis', 'cha'].includes(e.target.value) ? e.target.value : 'int';
    updateDerivedDOM();
    setDirty(true, undefined, { immediate: true });
  });

  // Spell Save DC & Spell Attack Bonus overrides
  $('spellSaveDcDisplay').addEventListener('click', () => {
    $('spellDcOverrideWrap').classList.toggle('hidden');
    if (!$('spellDcOverrideWrap').classList.contains('hidden')) {
      $('fieldSpellDcOverride').focus();
      openStatBreakdown('spellSaveDc', $('spellDcOverrideWrap'));
    } else if (state.activeBreakdownKey === 'spellSaveDc') {
      closeStatBreakdown();
    }
  });
  $('fieldSpellDcOverride').addEventListener('input', e => {
    if (!state.character) return;
    state.character.spellcasting.saveDcOverride = toNullableNum(e.target.value);
    updateDerivedDOM();
    setDirty(true);
  });
  $('btnResetSpellDc').addEventListener('click', () => {
    if (!state.character) return;
    state.character.spellcasting.saveDcOverride = null;
    $('fieldSpellDcOverride').value = '';
    $('spellDcOverrideWrap').classList.add('hidden');
    if (state.activeBreakdownKey === 'spellSaveDc') closeStatBreakdown();
    updateDerivedDOM();
    setDirty(true, undefined, { immediate: true });
  });

  $('spellAttackDisplay').addEventListener('click', () => {
    $('spellAtkOverrideWrap').classList.toggle('hidden');
    if (!$('spellAtkOverrideWrap').classList.contains('hidden')) {
      $('fieldSpellAtkOverride').focus();
      openStatBreakdown('spellAttackBonus', $('spellAtkOverrideWrap'));
    } else if (state.activeBreakdownKey === 'spellAttackBonus') {
      closeStatBreakdown();
    }
  });
  $('fieldSpellAtkOverride').addEventListener('input', e => {
    if (!state.character) return;
    state.character.spellcasting.attackBonusOverride = toNullableNum(e.target.value);
    updateDerivedDOM();
    setDirty(true);
  });
  $('btnResetSpellAtk').addEventListener('click', () => {
    if (!state.character) return;
    state.character.spellcasting.attackBonusOverride = null;
    $('fieldSpellAtkOverride').value = '';
    $('spellAtkOverrideWrap').classList.add('hidden');
    if (state.activeBreakdownKey === 'spellAttackBonus') closeStatBreakdown();
    updateDerivedDOM();
    setDirty(true, undefined, { immediate: true });
  });

  // Delegated spellbook events (Add spell, Slots Total)
  $('spellbookGrid').addEventListener('click', e => {
    const addBtn = e.target.closest('[data-add-spell]');
    if (!addBtn || !state.character) return;
    const lvl = Number(addBtn.dataset.addSpell);
    const list = lvl === 0
      ? state.character.spellcasting.cantrips
      : state.character.spellcasting.levels[String(lvl)].spells;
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
    if (!totalLvl || !state.character) return;
    const total = Math.min(9, Math.max(0, Math.round(toNum(e.target.value, 0))));
    const entry = state.character.spellcasting.levels[totalLvl];
    entry.slotsTotal = total;
    if (entry.slotsExpended > total) entry.slotsExpended = total;
    renderSpellSlotPips(Number(totalLvl));
    refreshOpenSpellCastBars();
    setDirty(true);
  });
  $('spellbookGrid').addEventListener('change', e => {
    const totalLvl = e.target.dataset.slotsTotal;
    if (!totalLvl || !state.character) return;
    e.target.value = state.character.spellcasting.levels[totalLvl].slotsTotal;
  });

  // Feature F: Spell toolbar & Pact Magic listeners
  $('spellSearchInput').addEventListener('input', e => {
    spellFilterState.query = e.target.value;
    renderAllSpellLevels();
  });
  $('spellSearchInput').addEventListener('keydown', e => {
    if (e.key !== 'Enter' || !state.character) return;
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
    if (!state.character) return;
    const wrap = $('spellPrepOverrideWrap');
    wrap.classList.toggle('hidden');
    if (!wrap.classList.contains('hidden')) {
      $('fieldPrepMaxOverride').focus();
    }
  });
  $('fieldPrepMaxOverride').addEventListener('input', e => {
    if (!state.character) return;
    const raw = toNullableNum(e.target.value);
    state.character.spellcasting.preparedMaxOverride = raw !== null ? Math.max(0, Math.round(raw)) : null;
    updatePreparedSummaryUI();
    setDirty(true);
  });
  $('btnResetPrepMax').addEventListener('click', () => {
    if (!state.character) return;
    state.character.spellcasting.preparedMaxOverride = null;
    $('fieldPrepMaxOverride').value = '';
    $('spellPrepOverrideWrap').classList.add('hidden');
    updatePreparedSummaryUI();
    setDirty(true, undefined, { immediate: true });
  });
  $('btnShowPactMagic').addEventListener('click', () => {
    if (!state.character) return;
    state.showPactBarEmpty = true;
    renderPactMagicBar();
    $('fieldPactSlotsTotal').focus();
  });
  $('btnHidePactMagic').addEventListener('click', () => {
    if (!state.character) return;
    state.showPactBarEmpty = false;
    if (state.character.spellcasting.pactMagic.slotsTotal > 0) {
      state.character.spellcasting.pactMagic.slotsTotal = 0;
      state.character.spellcasting.pactMagic.slotsExpended = 0;
      setDirty(true, undefined, { immediate: true });
    }
    renderPactMagicBar();
    refreshOpenSpellCastBars();
  });
  $('fieldPactSlotLevel').addEventListener('input', e => {
    if (!state.character) return;
    state.character.spellcasting.pactMagic.slotLevel = Math.min(9, Math.max(1, Math.round(toNum(e.target.value, 1))));
    renderPactMagicBar();
    refreshOpenSpellCastBars();
    setDirty(true);
  });
  $('fieldPactSlotsTotal').addEventListener('input', e => {
    if (!state.character) return;
    const total = Math.min(9, Math.max(0, Math.round(toNum(e.target.value, 0))));
    const pact = state.character.spellcasting.pactMagic;
    pact.slotsTotal = total;
    if (pact.slotsExpended > total) pact.slotsExpended = total;
    state.showPactBarEmpty = true;
    renderPactMagicBar();
    refreshOpenSpellCastBars();
    setDirty(true);
  });

  const openStatus = () => { if (state.character) setStatusModalOpen(true); };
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
    if (!state.character) return;
    state.character.status.concentration = e.target.value;
    renderStatusUI();
    setDirty(true);
  });
  $('btnClearConcentration').addEventListener('click', () => {
    if (!state.character) return;
    state.character.status.concentration = '';
    $('fieldConcentration').value = '';
    renderStatusUI();
    setDirty(true, undefined, { immediate: true });
  });
  $('btnClearAllStatus').addEventListener('click', () => {
    if (!state.character) return;
    state.character.status = createDefaultStatus();
    $('fieldConcentration').value = '';
    renderStatusUI();
    setDirty(true, undefined, { immediate: true });
  });
  $('exhaustionBar').addEventListener('click', e => {
    const btn = e.target.closest('[data-ex-level]');
    if (!btn || !state.character) return;
    state.character.status.exhaustion = Number(btn.dataset.exLevel);
    renderStatusUI();
    setDirty(true, undefined, { immediate: true });
  });
  $('conditionsGrid').addEventListener('click', e => {
    const btn = e.target.closest('[data-cond-id]');
    if (!btn || !state.character) return;
    const id = btn.dataset.condId;
    const list = state.character.status.conditions;
    const idx = list.indexOf(id);
    if (idx >= 0) list.splice(idx, 1);
    else list.push(id);
    renderStatusUI();
    setDirty(true, undefined, { immediate: true });
  });

  $('btnManageResources').addEventListener('click', () => {
    if (state.character) setResourcesModalOpen(true);
  });
  $('btnCloseResourcesModal').addEventListener('click', () => setResourcesModalOpen(false));
  $('resourcesModalBackdrop').addEventListener('click', e => {
    if (e.target === $('resourcesModalBackdrop')) setResourcesModalOpen(false);
  });

  // Global Modifiers strip, modal & stat breakdown popover
  $('modifiersStrip').addEventListener('click', () => {
    if (state.character) setModifiersModalOpen(true);
  });
  $('modifiersStrip').addEventListener('keydown', e => {
    if ((e.key === 'Enter' || e.key === ' ') && state.character) {
      e.preventDefault();
      setModifiersModalOpen(true);
    }
  });
  $('btnCloseModifiersModal').addEventListener('click', () => setModifiersModalOpen(false));
  $('modifiersModalBackdrop').addEventListener('click', e => {
    if (e.target === $('modifiersModalBackdrop')) setModifiersModalOpen(false);
  });
  $('btnAddModifier').addEventListener('click', () => {
    if (!state.character) return;
    if (!Array.isArray(state.character.modifiers)) state.character.modifiers = [];
    state.character.modifiers.push({
      id: makeUniqueModId(state.character.modifiers),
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
    if (!state.character || !Array.isArray(state.character.modifiers)) return;
    const row = e.target.closest('[data-mod-idx]');
    const field = e.target.dataset.modField;
    if (!row || !field || field === 'enabled' || field === 'target' || field === 'mode') return;
    const idx = Number(row.dataset.modIdx);
    const entry = state.character.modifiers[idx];
    if (!entry) return;
    if (field === 'label') entry.label = e.target.value;
    else if (field === 'value') entry.value = Math.round(toNum(e.target.value, 0));
    updateDerivedDOM();
    setDirty(true);
  });
  $('modifiersEditList').addEventListener('change', e => {
    if (!state.character || !Array.isArray(state.character.modifiers)) return;
    const row = e.target.closest('[data-mod-idx]');
    const field = e.target.dataset.modField;
    if (!row || !field) return;
    const idx = Number(row.dataset.modIdx);
    const entry = state.character.modifiers[idx];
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
    if (!delBtn || !state.character || !Array.isArray(state.character.modifiers)) return;
    const idx = Number(delBtn.dataset.modDelete);
    if (idx < 0 || idx >= state.character.modifiers.length) return;
    const removed = state.character.modifiers[idx];
    state.character.modifiers.splice(idx, 1);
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
    if (!btn || !state.character) return;
    openStatBreakdown(`ability:${btn.dataset.abilityEff}`, btn);
  });
  $('btnCloseBreakdown').addEventListener('click', closeStatBreakdown);
  $('btnBreakdownOpenMods').addEventListener('click', () => {
    closeStatBreakdown();
    if (state.character) setModifiersModalOpen(true);
  });
  $('breakdownBaseInput').addEventListener('input', e => {
    if (!state.character || !state.activeBreakdownKey) return;
    const val = e.target.value;
    if (state.activeBreakdownKey === 'ac') {
      state.character.combat.ac = Math.round(toNum(val, 10));
      $('fieldAc').value = state.character.combat.ac;
    } else if (state.activeBreakdownKey === 'hpMax') {
      state.character.combat.hpMax = Math.max(0, Math.round(toNum(val, 0)));
      $('fieldHpMax').value = state.character.combat.hpMax;
    } else if (state.activeBreakdownKey === 'speed') {
      state.character.combat.speed = val;
      $('fieldSpeed').value = val;
    } else if (state.activeBreakdownKey.startsWith('ability:')) {
      const abKey = state.activeBreakdownKey.slice(8);
      const clamped = Math.min(30, Math.max(1, Math.round(toNum(val, 10))));
      state.character.abilities[abKey] = clamped;
      $(`score_${abKey}`).value = clamped;
    }
    updateDerivedDOM();
    setDirty(true);
  });
  $('btnAddCustomResource').addEventListener('click', () => {
    if (!state.character) return;
    state.character.resources.push({
      id: makeUniqueResourceId(state.character.resources),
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
    if (!state.character) return;
    const idx = Number($('resourcePresetSelect').value);
    const preset = RESOURCE_PRESETS[idx];
    if (!preset) return;
    state.character.resources.push({
      id: makeUniqueResourceId(state.character.resources),
      ...deepClone(preset),
      current: preset.max
    });
    renderResources();
    renderResourcesEditor();
    setDirty(true, undefined, { immediate: true });
  });
  $('btnAddBlankCompanion').addEventListener('click', () => {
    if (!state.character) return;
    state.character.companions.push(normalizeCompanionEntry({
      id: makeUniqueCompanionId(state.character.companions),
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
    if (!state.character) return;
    if (!Array.isArray(state.character.notes)) state.character.notes = [];
    const newNote = normalizeNoteEntry({
      id: makeUniqueNoteId(state.character.notes),
      title: '',
      tag: '',
      date: new Date().toISOString().slice(0, 10),
      body: ''
    }, state.character.notes.length);
    state.character.notes.unshift(newNote);
    state.selectedNoteId = newNote.id;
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
    if (e.key !== 'Enter' || !state.character || !Array.isArray(state.character.notes)) return;
    const firstBtn = $('notesList').querySelector('.note-list-item[data-note-id]');
    if (!firstBtn) return;
    e.preventDefault();
    state.selectedNoteId = firstBtn.dataset.noteId;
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
    if (!state.character || !Array.isArray(state.character.notes)) return null;
    return state.character.notes.find(n => n.id === state.selectedNoteId) || null;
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
    if (!state.character || !Array.isArray(state.character.notes)) return;
    const idx = state.character.notes.findIndex(n => n.id === state.selectedNoteId);
    if (idx <= 0) return;
    const tmp = state.character.notes[idx - 1];
    state.character.notes[idx - 1] = state.character.notes[idx];
    state.character.notes[idx] = tmp;
    renderNotes();
    setDirty(true, undefined, { immediate: true });
  });
  $('btnMoveNoteDown').addEventListener('click', () => {
    if (!state.character || !Array.isArray(state.character.notes)) return;
    const idx = state.character.notes.findIndex(n => n.id === state.selectedNoteId);
    if (idx < 0 || idx >= state.character.notes.length - 1) return;
    const tmp = state.character.notes[idx + 1];
    state.character.notes[idx + 1] = state.character.notes[idx];
    state.character.notes[idx] = tmp;
    renderNotes();
    setDirty(true, undefined, { immediate: true });
  });
  $('btnDeleteNote').addEventListener('click', () => {
    if (!state.character || !Array.isArray(state.character.notes)) return;
    const idx = state.character.notes.findIndex(n => n.id === state.selectedNoteId);
    if (idx < 0) return;
    const deletedTitle = state.character.notes[idx].title.trim() || 'Untitled Note';
    state.character.notes.splice(idx, 1);
    state.selectedNoteId = state.character.notes[Math.min(idx, state.character.notes.length - 1)]?.id || null;
    renderNotes({ forceCloseLive: true });
    setDirty(true, undefined, { immediate: true });
    showNotice(`Deleted "${deletedTitle}". (Undo available)`, 'info');
  });
  // Structured Equipment & Inventory tab (Page 6)
  $('btnAddInventoryItem').addEventListener('click', () => {
    if (!state.character) return;
    const inv = ensureInventoryState();
    const newItem = {
      id: makeUniqueItemId(inv.items),
      name: '',
      quantity: 1,
      weight: null,
      category: 'Gear',
      equipped: false,
      attuned: false,
      value: '',
      notes: ''
    };
    inv.items.push(newItem);
    // Clear active filters so the newly added row is immediately visible
    if (inventoryFilterState.query || inventoryFilterState.category !== 'all' || inventoryFilterState.filter !== 'all') {
      inventoryFilterState.query = '';
      inventoryFilterState.category = 'all';
      inventoryFilterState.filter = 'all';
      const searchInp = $('inventorySearchInput');
      if (searchInp) searchInp.value = '';
    }
    renderInventory({ focusItemId: newItem.id });
    setDirty(true, undefined, { immediate: true });
  });
  $('toggleTrackEncumbrance').addEventListener('change', e => {
    if (!state.character) return;
    const inv = ensureInventoryState();
    inv.trackEncumbrance = Boolean(e.target.checked);
    renderInventorySummary();
    renderInventoryPrintView();
    $('page6View')?.classList.toggle('is-empty', !(
      inv.items.length > 0 || inv.trackEncumbrance || inv.variantEncumbrance || inv.countCoinWeight
    ));
    setDirty(true, undefined, { immediate: true });
  });
  $('toggleVariantEncumbrance').addEventListener('change', e => {
    if (!state.character) return;
    const inv = ensureInventoryState();
    inv.variantEncumbrance = Boolean(e.target.checked);
    renderInventorySummary();
    renderInventoryPrintView();
    setDirty(true, undefined, { immediate: true });
  });
  $('toggleCoinWeight').addEventListener('change', e => {
    if (!state.character) return;
    const inv = ensureInventoryState();
    inv.countCoinWeight = Boolean(e.target.checked);
    renderInventorySummary();
    renderInventoryPrintView();
    setDirty(true, undefined, { immediate: true });
  });
  $('btnSyncEquipmentP1').addEventListener('click', () => {
    if (!state.character) return;
    const inv = ensureInventoryState();
    const summary = formatInventorySummaryLines(inv.items);
    if (!summary) {
      showNotice('Add a named item before copying to Page 1.', 'warning');
      return;
    }
    state.character.equipment = summary;
    $('fieldEquipment').value = summary;
    const mirror = document.querySelector('.print-mirror[data-mirror-for="fieldEquipment"]');
    if (mirror) renderMirrorDiv(mirror);
    setDirty(true, undefined, { immediate: true });
    showNotice('Copied item summary to Page 1 Equipment box. (Undo available)', 'info');
  });
  $('inventorySearchInput').addEventListener('input', e => {
    inventoryFilterState.query = e.target.value;
    renderInventory();
  });
  $('btnClearInventorySearch').addEventListener('click', () => {
    inventoryFilterState.query = '';
    $('inventorySearchInput').value = '';
    renderInventory();
    $('inventorySearchInput').focus();
  });
  $('inventoryCategoryFilter').addEventListener('change', e => {
    inventoryFilterState.category = e.target.value;
    renderInventory();
  });
  document.querySelectorAll('[data-inv-filter]').forEach(btn => {
    btn.addEventListener('click', () => {
      inventoryFilterState.filter = btn.dataset.invFilter || 'all';
      renderInventory();
    });
  });
  $('btnRestoreAllResources').addEventListener('click', () => {
    if (!state.character) return;
    resetResourcesForRest(state.character, 'all');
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
    if (!file || !state.character) return;
    compressImageFile(file, 420, false, dataUrl => {
      state.character.details.portrait = dataUrl;
      renderDetailImages();
      setDirty(true, undefined, { immediate: true });
    }, msg => showNotice(msg, 'error'));
  });
  $('btnRemovePortrait').addEventListener('click', () => {
    if (!state.character) return;
    state.character.details.portrait = '';
    renderDetailImages();
    setDirty(true, undefined, { immediate: true });
  });

  $('btnUploadSymbol').addEventListener('click', () => {
    $('symbolFileInput').value = '';
    $('symbolFileInput').click();
  });
  $('symbolFileInput').addEventListener('change', e => {
    const file = e.target.files && e.target.files[0];
    if (!file || !state.character) return;
    compressImageFile(file, 220, true, dataUrl => {
      state.character.details.organizationSymbol = dataUrl;
      renderDetailImages();
      setDirty(true, undefined, { immediate: true });
    }, msg => showNotice(msg, 'error'));
  });
  $('btnRemoveSymbol').addEventListener('click', () => {
    if (!state.character) return;
    state.character.details.organizationSymbol = '';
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
    } else if (state.activeBreakdownKey === 'pb') {
      closeStatBreakdown();
    }
  });
  $('fieldPbOverride').addEventListener('input', e => {
    if (!state.character) return;
    state.character.proficiencyBonusOverride = toNullableNum(e.target.value);
    updateDerivedDOM();
    setDirty(true);
  });
  $('btnResetPb').addEventListener('click', () => {
    if (!state.character) return;
    state.character.proficiencyBonusOverride = null;
    $('fieldPbOverride').value = '';
    $('pbOverrideWrap').classList.add('hidden');
    if (state.activeBreakdownKey === 'pb') closeStatBreakdown();
    updateDerivedDOM();
    setDirty(true, undefined, { immediate: true });
  });

  $('initDisplay').addEventListener('click', () => {
    $('initOverrideWrap').classList.toggle('hidden');
    if (!$('initOverrideWrap').classList.contains('hidden')) {
      $('fieldInitOverride').focus();
      openStatBreakdown('initiative', $('initOverrideWrap'));
    } else if (state.activeBreakdownKey === 'initiative') {
      closeStatBreakdown();
    }
  });
  $('fieldInitOverride').addEventListener('input', e => {
    if (!state.character) return;
    state.character.combat.initiativeOverride = toNullableNum(e.target.value);
    updateDerivedDOM();
    setDirty(true);
  });
  $('btnResetInit').addEventListener('click', () => {
    if (!state.character) return;
    state.character.combat.initiativeOverride = null;
    $('fieldInitOverride').value = '';
    $('initOverrideWrap').classList.add('hidden');
    if (state.activeBreakdownKey === 'initiative') closeStatBreakdown();
    updateDerivedDOM();
    setDirty(true, undefined, { immediate: true });
  });

  $('btnInspiration').addEventListener('click', () => {
    if (!state.character) return;
    state.character.inspiration = !state.character.inspiration;
    updateDerivedDOM();
    setDirty(true, undefined, { immediate: true });
  });

  $('abilitiesStrip').addEventListener('input', e => {
    const key = e.target.dataset.ability;
    if (!key || !state.character) return;
    state.character.abilities[key] = Math.min(30, Math.max(1, Math.round(toNum(e.target.value, 10))));
    updateDerivedDOM();
    setDirty(true);
  });
  $('abilitiesStrip').addEventListener('change', e => {
    const key = e.target.dataset.ability;
    if (!key || !state.character) return;
    e.target.value = state.character.abilities[key];
  });
  $('abilitiesStrip').addEventListener('click', e => {
    const btn = e.target.closest('[data-roll-ability]');
    if (!btn || !state.character) return;
    const key = btn.dataset.rollAbility;
    const ab = ABILITIES.find(a => a.key === key);
    if (!ab) return;
    rollD20Check(`${ab.name} Check`, computeDerived(state.character).abilityMods[key], { rollKind: 'ability', abilityKey: key });
  });

  $('savingThrowsList').addEventListener('click', e => {
    const key = e.target.dataset.saveToggle;
    if (key && state.character) {
      state.character.savingThrows[key] = !state.character.savingThrows[key];
      updateDerivedDOM();
      setDirty(true, undefined, { immediate: true });
      return;
    }
    const ovKey = e.target.dataset.saveOverrideToggle;
    if (ovKey && state.character) {
      closeAllProfOverrides();
      const wrap = $(`saveOverrideWrap_${ovKey}`);
      const totalBtn = $(`saveTotal_${ovKey}`);
      const inp = $(`fieldSaveOverride_${ovKey}`);
      totalBtn.classList.add('hidden');
      wrap.classList.remove('hidden');
      inp.value = toNullableNum(state.character.savingThrowOverrides?.[ovKey]) ?? '';
      inp.focus();
      inp.select();
      openStatBreakdown(`save:${ovKey}`, wrap);
      return;
    }
    const resetKey = e.target.dataset.saveReset;
    if (resetKey && state.character) {
      if (state.character.savingThrowOverrides) delete state.character.savingThrowOverrides[resetKey];
      $(`fieldSaveOverride_${resetKey}`).value = '';
      closeAllProfOverrides();
      updateDerivedDOM();
      setDirty(true, undefined, { immediate: true });
      return;
    }
    const rollBtn = e.target.closest('[data-roll-save]');
    if (!rollBtn || !state.character) return;
    const sk = rollBtn.dataset.rollSave;
    const ab = ABILITIES.find(a => a.key === sk);
    if (!ab) return;
    rollD20Check(`${ab.name} Save`, computeDerived(state.character).savingThrows[sk], { rollKind: 'save', abilityKey: sk });
  });
  $('savingThrowsList').addEventListener('input', e => {
    const key = e.target.dataset.saveOverrideInput;
    if (!key || !state.character) return;
    if (!isPlainObject(state.character.savingThrowOverrides)) state.character.savingThrowOverrides = {};
    const val = toNullableNum(e.target.value);
    if (val === null) delete state.character.savingThrowOverrides[key];
    else state.character.savingThrowOverrides[key] = Math.round(val);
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
    if (key && state.character) {
      state.character.skills[key] = ((state.character.skills[key] || 0) + 1) % 3;
      updateDerivedDOM();
      setDirty(true, undefined, { immediate: true });
      return;
    }
    const ovKey = e.target.dataset.skillOverrideToggle;
    if (ovKey && state.character) {
      closeAllProfOverrides();
      const wrap = $(`skillOverrideWrap_${ovKey}`);
      const totalBtn = $(`skillTotal_${ovKey}`);
      const inp = $(`fieldSkillOverride_${ovKey}`);
      totalBtn.classList.add('hidden');
      wrap.classList.remove('hidden');
      inp.value = toNullableNum(state.character.skillOverrides?.[ovKey]) ?? '';
      inp.focus();
      inp.select();
      openStatBreakdown(`skill:${ovKey}`, wrap);
      return;
    }
    const resetKey = e.target.dataset.skillReset;
    if (resetKey && state.character) {
      if (state.character.skillOverrides) delete state.character.skillOverrides[resetKey];
      $(`fieldSkillOverride_${resetKey}`).value = '';
      closeAllProfOverrides();
      updateDerivedDOM();
      setDirty(true, undefined, { immediate: true });
      return;
    }
    const rollBtn = e.target.closest('[data-roll-skill]');
    if (!rollBtn || !state.character) return;
    const sk = rollBtn.dataset.rollSkill;
    const skill = SKILLS.find(s => s.key === sk);
    if (!skill) return;
    rollD20Check(skill.name, computeDerived(state.character).skills[sk], { rollKind: 'ability', abilityKey: skill.ability });
  });
  $('skillsList').addEventListener('input', e => {
    const key = e.target.dataset.skillOverrideInput;
    if (!key || !state.character) return;
    if (!isPlainObject(state.character.skillOverrides)) state.character.skillOverrides = {};
    const val = toNullableNum(e.target.value);
    if (val === null) delete state.character.skillOverrides[key];
    else state.character.skillOverrides[key] = Math.round(val);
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
    if (!n || !state.character) return;
    state.character.combat.deathSaves.successes =
      state.character.combat.deathSaves.successes === n ? n - 1 : n;
    updateDerivedDOM();
    setDirty(true, undefined, { immediate: true });
  });
  $('deathFailurePips').addEventListener('click', e => {
    const n = Number(e.target.dataset.deathFail);
    if (!n || !state.character) return;
    state.character.combat.deathSaves.failures =
      state.character.combat.deathSaves.failures === n ? n - 1 : n;
    updateDerivedDOM();
    setDirty(true, undefined, { immediate: true });
  });

  $('btnAddAttack').addEventListener('click', () => {
    if (!state.character) return;
    state.character.attacks.push({ name: '', atkBonus: '', damageType: '' });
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
    if (!state.character) return;
    state.character.classes.push({ name: '', level: 1 });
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
    if (state.character && isTextEditingElement(e.target)) {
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
      !(state.activeBreakdownAnchor && state.activeBreakdownAnchor.contains(e.target)) &&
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
      if (state.character) saveInPlace();
    } else if (mod && !e.altKey && (key === 'z' || key === 'y')) {
      if (!state.character || isTextEditingElement(document.activeElement)) return;
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        performUndo();
      } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
        e.preventDefault();
        performRedo();
      }
    } else if (!mod && !e.altKey && !e.shiftKey && key === 'd') {
      if (!state.character || state.guideOpen || isTextEditingElement(document.activeElement)) return;
      e.preventDefault();
      const isOpen = !$('diceDrawer').classList.contains('hidden');
      setDiceDrawerOpen(!isOpen);
    } else if (!mod && !e.altKey && !e.shiftKey && key === 'm') {
      if (!state.character || state.guideOpen || isTextEditingElement(document.activeElement)) return;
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
        Boolean($('campaignModalBackdrop') && !$('campaignModalBackdrop').classList.contains('hidden')) ||
        Boolean($('conflictModalBackdrop') && !$('conflictModalBackdrop').classList.contains('hidden')) ||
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
      closeCampaignModal();
      closeConflictModal();
      setDiceDrawerOpen(false);
      clearRollToast();
      if (state.guideOpen && !hadOverlayOpen) closeGuideView();
      else if (!hadOverlayOpen && $('partyView') && !$('partyView').classList.contains('hidden')) closePartyView();
    }
  });

  window.addEventListener('pagehide', () => {
    if (state.character) persistSessionNow();
  });
  window.addEventListener('beforeunload', e => {
    if (state.character) persistSessionNow();
    if (state.character && state.isDirty) {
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
  if (hash && hash.startsWith('#server=')) {
    const handledServer = await maybeHandleServerInviteHash();
    if (handledServer) return;
  }
  await hydrateCampaignSession();
  if (hash && (hash.startsWith('#s=') || hash.startsWith('#u='))) {
    const loaded = await maybeLoadFromHash();
    if (loaded) return;
  }
  await maybeRestoreSession();
}

bindEvents();
initCampaignUI();
showStartScreen(false);
startupInit();


