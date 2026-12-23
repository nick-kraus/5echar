import {
  APP_VERSION, ABILITIES, SKILLS, RESOURCE_PRESETS
} from './constants.js';
import {
  $, escHtml, fmtMod, toNum, toNullableNum, isTextEditingElement,
  deepClone, isPlainObject, triggerBlobDownload
} from './utils.js';
import { getNoteExcerpt } from './markdown.js';
import { createDefaultCharacter, isBlankClassEntry } from './model.js';
import { computeDerived } from './derived.js';
import {
  applyDamageToHp, applyHealingToHp, applyDeathSaveRoll, getRollStatusHints,
  rollDiceFormula, makeUniqueResourceId, makeUniqueModId, getModifierTargetLabel,
  createDefaultStatus, normalizeCompanionEntry, makeUniqueCompanionId, resetResourcesForRest
} from './rules.js';
import { makeUniqueNoteId, normalizeNoteEntry, serializeNoteToMarkdown, buildNotesZip } from './notes.js';
import { makeUniqueItemId, formatInventorySummaryLines, hasPrintableInventory } from './inventory.js';
import { fetchTextWithRetry } from './storage.js';
import { normalizeGDriveFileName } from './cloud-helpers.js';
import {
  state, history, closeLiveEditors, pageLeavePruners, pendingNewEntries,
  expandedSpells, spellFilterState, noteFilterState, inventoryFilterState
} from './state.js';
import {
  performUndo, performRedo, setDirty, showNotice, showUndoableNotice, hideNotice, showStartError,
  openGuideView, closeGuideView, setActivePage, renderDetailImages, compressImageFile,
  LAYOUT_MEDIA_QUERIES, applyLayoutMode, buildCreateAbilitiesGrid, persistSessionNow, flushHistoryCommit,
  syncDirtyAfterPrune, ensureSessionTabId, clearSessionState, clearLinkedSource, copyToClipboard, resetTransientUiState
} from './ui/core.js';
import {
  buildStaticSheetLists, getSheetFieldBindings, renderAttacks, renderClassRows,
  updateDerivedDOM, closeAllProfOverrides, closeHpHelper, closeAllInlineOverrides,
  showSheetView, showStartScreen, pruneBlankPendingAttacks
} from './ui/sheet.js';
import {
  setMarkdownWikilinkHandler, renderMirrorDiv, syncPrintMirrors, initMarkdownFields
} from './ui/markdown-editor.js';
import {
  buildSpellbookShell, renderSpellLevel, renderSpellSlotPips,
  refreshOpenSpellCastBars, updatePreparedSummaryUI, updateSpellFilterUI,
  renderPactMagicBar, renderAllSpellLevels, pruneBlankSpells
} from './ui/spellbook.js';
import { renderCompanions, pruneBlankPendingCompanions } from './ui/companions.js';
import { renderNotes, renderNotesPrintList, openNoteByWikilink, pruneBlankPendingNotes } from './ui/notes-ui.js';
import {
  ensureInventoryState, renderInventory, renderInventorySummary, renderInventoryPrintView,
  pruneBlankPendingItems
} from './ui/inventory-ui.js';
import {
  setDiceDrawerOpen, setDiceMode, renderDiceLog, showDiceError,
  recordRollEntry, executeRoll, modeOverrideFromEvent, rollD20Check, showRollToast, clearRollToast,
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
  maybeHandlePartyTabHash, closeConflictModal
} from './ui/campaign.js';
import {
  closeReferenceImportModal, bindReferenceImportEvents
} from './ui/reference-import-ui.js';

function closeClassPopover({ restoreFocus = false } = {}) {
  const pop = $('classPopover');
  if (!pop || pop.classList.contains('hidden')) return;
  const hadFocus = pop.contains(document.activeElement);
  pop.classList.add('hidden');
  if (state.character && Array.isArray(state.character.classes) && state.character.classes.length > 1) {
    const kept = state.character.classes.filter(cls => !(pendingNewEntries.has(cls) && isBlankClassEntry(cls)));
    const next = kept.length > 0 ? kept : [state.character.classes[0]];
    if (next.length !== state.character.classes.length) {
      state.character.classes = next;
      renderClassRows();
      updateDerivedDOM();
      syncDirtyAfterPrune();
    }
  }
  if (restoreFocus && hadFocus) $('classDisplay').focus();
}

function bindModalClose(backdropId, closeBtnId, closeFn) {
  $(closeBtnId)?.addEventListener('click', closeFn);
  $(backdropId)?.addEventListener('click', e => {
    if (e.target === $(backdropId)) closeFn();
  });
}

function flashButtonLabel(btn, doneLabel, resetLabel) {
  btn.textContent = doneLabel;
  setTimeout(() => { btn.textContent = resetLabel; }, 1800);
}

function bindDiceAndCombatEvents() {
  $('btnUndo').addEventListener('click', performUndo);
  $('btnRedo').addEventListener('click', performRedo);
  $('btnDiceDrawer').addEventListener('click', () => {
    setDiceDrawerOpen($('diceDrawer').classList.contains('hidden'));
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
  $('btnRollInit').addEventListener('click', e => {
    if (state.character) rollD20Check('Initiative', computeDerived(state.character).initiative, { rollKind: 'init', modeOverride: modeOverrideFromEvent(e) });
  });
  $('btnRollSpellAtk').addEventListener('click', e => {
    if (state.character) rollD20Check('Spell Attack', computeDerived(state.character).spellAttackBonus, { rollKind: 'attack', modeOverride: modeOverrideFromEvent(e) });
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
    recordRollEntry(entry);
    renderStatusUI();
    updateDerivedDOM();
    setDirty(true, undefined, { immediate: true });
    if ($('diceDrawer').classList.contains('hidden')) showRollToast([entry]);
  });

  const bindDeathPips = (containerId, attr, field) => {
    $(containerId).addEventListener('click', e => {
      const n = Number(e.target.dataset[attr]);
      if (!n || !state.character) return;
      const ds = state.character.combat.deathSaves;
      ds[field] = ds[field] === n ? n - 1 : n;
      updateDerivedDOM();
      setDirty(true, undefined, { immediate: true });
    });
  };
  bindDeathPips('deathSuccessPips', 'deathSucc', 'successes');
  bindDeathPips('deathFailurePips', 'deathFail', 'failures');

  $('btnAddAttack').addEventListener('click', () => {
    if (!state.character) return;
    const atk = { name: '', atkBonus: '', damageType: '' };
    pendingNewEntries.add(atk);
    state.character.attacks.push(atk);
    renderAttacks();
    setDirty(true, undefined, { immediate: true });
    const inputs = $('attacksList').querySelectorAll('input[type="text"]');
    if (inputs.length >= 3) inputs[inputs.length - 3].focus();
  });
}

function bindHpHelperEvents() {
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
  $('hpHelperAmount').addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const raw = $('hpHelperAmount').value.trim();
    if (e.shiftKey || raw.startsWith('+')) $('btnHpHeal').click();
    else $('btnHpDamage').click();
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
        onClick: e => {
          const conSave = computeDerived(state.character).savingThrows.con;
          const roll = rollD20Check(`Concentration (${concName})`, conSave, { rollKind: 'save', abilityKey: 'con', modeOverride: modeOverrideFromEvent(e) });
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
    if (res.wasAtZero) {
      btns.push({
        label: '+1 Death Save Failure',
        primary: true,
        onClick: () => {
          const ds = state.character.combat.deathSaves;
          ds.failures = Math.min(3, (Number(ds.failures) || 0) + 1);
          updateDerivedDOM();
          setDirty(true, undefined, { immediate: true });
          showHpFeedback(`Added 1 Death Save failure (now <strong>${ds.failures}/3</strong>).`);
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
}

function bindCloudModal({
  openBtnId, startBtnId, closeBtnId, backdropId, connectBtnId, disconnectBtnId,
  refreshBtnId, saveBtnId, filesListId, openSelector, openDatasetKey, filesKey,
  openModal, closeModal, onConnect, onDisconnect, onRefresh, onSave, onOpenEntry, setFileMenuOpen
}) {
  $(openBtnId).addEventListener('click', () => { setFileMenuOpen(false); openModal(); });
  $(startBtnId).addEventListener('click', () => openModal());
  bindModalClose(backdropId, closeBtnId, closeModal);
  $(connectBtnId).addEventListener('click', onConnect);
  $(disconnectBtnId).addEventListener('click', onDisconnect);
  $(refreshBtnId).addEventListener('click', onRefresh);
  $(saveBtnId).addEventListener('click', onSave);
  $(filesListId).addEventListener('click', e => {
    const btn = e.target.closest(openSelector);
    if (!btn) return;
    const idx = Number(btn.dataset[openDatasetKey]);
    if (idx >= 0 && idx < state[filesKey].length) onOpenEntry(state[filesKey][idx]);
  });
}

function bindFileMenuAndCloudEvents(setFileMenuOpen) {
  $('btnFileMenu').addEventListener('click', e => {
    e.stopPropagation();
    const willOpen = $('fileMenu').classList.contains('hidden');
    setFileMenuOpen(willOpen);
    if (willOpen && e.detail === 0) {
      requestAnimationFrame(() => {
        const items = Array.from($('fileMenu').querySelectorAll('[role="menuitem"]')).filter(el => !el.disabled);
        items[0]?.focus();
      });
    }
  });
  $('btnFileMenu').addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setFileMenuOpen(true);
      requestAnimationFrame(() => {
        const items = Array.from($('fileMenu').querySelectorAll('[role="menuitem"]')).filter(el => !el.disabled);
        items[0]?.focus();
      });
    }
  });
  $('fileMenu').addEventListener('keydown', e => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const items = Array.from($('fileMenu').querySelectorAll('[role="menuitem"]')).filter(el => !el.disabled && el.offsetParent !== null);
    if (!items.length) return;
    e.preventDefault();
    const cur = items.indexOf(document.activeElement);
    let next = 0;
    if (e.key === 'ArrowDown') next = cur < 0 ? 0 : (cur + 1) % items.length;
    else if (e.key === 'ArrowUp') next = cur <= 0 ? items.length - 1 : cur - 1;
    else if (e.key === 'End') next = items.length - 1;
    items[next].focus();
  });
  $('btnStartTopLoad').addEventListener('click', openJsonFile);
  $('btnLoadJson').addEventListener('click', () => { setFileMenuOpen(false); openJsonFile(); });
  $('btnSaveJson').addEventListener('click', () => { setFileMenuOpen(false); saveInPlace(); });
  $('btnDownloadJson').addEventListener('click', () => { setFileMenuOpen(false); downloadJsonCopy(); });
  $('btnOpenShare').addEventListener('click', () => { setFileMenuOpen(false); openShareModal(); });

  bindCloudModal({
    openBtnId: 'btnOpenDropbox', startBtnId: 'btnStartDropbox',
    closeBtnId: 'btnCloseDropboxModal', backdropId: 'dropboxModalBackdrop',
    connectBtnId: 'btnDropboxConnect', disconnectBtnId: 'btnDropboxDisconnect',
    refreshBtnId: 'btnDropboxRefresh', saveBtnId: 'btnDropboxSaveCurrent',
    filesListId: 'dropboxFilesList', openSelector: '[data-dropbox-open-idx]',
    openDatasetKey: 'dropboxOpenIdx', filesKey: 'dropboxFilesCache',
    openModal: openDropboxModal, closeModal: closeDropboxModal,
    onConnect: startDropboxOAuth, onDisconnect: disconnectDropbox,
    onRefresh: () => refreshDropboxFilesList(),
    onSave: () => saveCurrentCharacterToDropbox($('dropboxSaveNameInput').value, { fromModal: true }),
    onOpenEntry: openDropboxFileByEntry, setFileMenuOpen
  });
  bindCloudModal({
    openBtnId: 'btnOpenGDrive', startBtnId: 'btnStartGDrive',
    closeBtnId: 'btnCloseGDriveModal', backdropId: 'gdriveModalBackdrop',
    connectBtnId: 'btnGDriveConnect', disconnectBtnId: 'btnGDriveDisconnect',
    refreshBtnId: 'btnGDriveRefresh', saveBtnId: 'btnGDriveSaveCurrent',
    filesListId: 'gdriveFilesList', openSelector: '[data-gdrive-open-idx]',
    openDatasetKey: 'gdriveOpenIdx', filesKey: 'gdriveFilesCache',
    openModal: openGDriveModal, closeModal: closeGDriveModal,
    onConnect: connectGDrive, onDisconnect: disconnectGDrive,
    onRefresh: () => refreshGDriveFilesList(),
    onSave: () => {
      const rawName = $('gdriveSaveNameInput').value;
      const normName = normalizeGDriveFileName(rawName, state.character?.name || 'character');
      saveCurrentCharacterToGDrive(rawName, {
        existingFileId: state.currentGDriveFileId && normName.toLowerCase() === state.currentFileName.toLowerCase()
          ? state.currentGDriveFileId
          : '',
        fromModal: true
      });
    },
    onOpenEntry: openGDriveFileByEntry, setFileMenuOpen
  });

  $('btnExportNotesZip').addEventListener('click', () => {
    setFileMenuOpen(false);
    if (!state.character || !Array.isArray(state.character.notes) || state.character.notes.length === 0) {
      showNotice('No notes to export yet.', 'info');
      return;
    }
    const { fileName, fileNames, bytes } = buildNotesZip(state.character.name, state.character.notes);
    triggerBlobDownload(new Blob([bytes], { type: 'application/zip' }), fileName);
    showNotice(`Exported ${fileNames.length} note${fileNames.length === 1 ? '' : 's'} to "${fileName}".`, 'info');
  });
  $('btnDownloadAppHtml').addEventListener('click', () => { setFileMenuOpen(false); downloadOfflineAppHtml(); });
  $('btnOpenGuide').addEventListener('click', () => { setFileMenuOpen(false); openGuideView(); });
  $('btnCloseGuideTop').addEventListener('click', () => closeGuideView());
  $('btnCloseGuideBottom').addEventListener('click', () => closeGuideView());
  $('guideView').addEventListener('click', e => {
    const btn = e.target.closest('[data-guide-jump]');
    if (!btn) return;
    const target = $(btn.dataset.guideJump);
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  $('btnPrint').addEventListener('click', () => {
    setFileMenuOpen(false);
    if (state.guideOpen) closeGuideView({ restoreFocus: false });
    window.print();
  });
  $('noticeClose').addEventListener('click', hideNotice);
}

function bindShareAndRestEvents() {
  bindModalClose('shareModalBackdrop', 'btnCloseShareModal', closeShareModal);
  const copyPlain = async (text, btn, resetLabel) => {
    await copyToClipboard(text);
    flashButtonLabel(btn, '✓ Copied!', resetLabel);
  };
  $('btnCopyShareLink').addEventListener('click', async () => {
    const btn = $('btnCopyShareLink');
    if (!state.activeSharePayloads) return;
    try {
      if (typeof ClipboardItem === 'function' && navigator.clipboard && typeof navigator.clipboard.write === 'function') {
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/html': new Blob([state.activeSharePayloads.html], { type: 'text/html' }),
            'text/plain': new Blob([state.activeSharePayloads.plain], { type: 'text/plain' })
          })
        ]);
        flashButtonLabel(btn, '✓ Copied!', 'Copy Link');
        return;
      }
      await copyPlain(state.activeSharePayloads.plain, btn, 'Copy Link');
    } catch {
      try {
        await copyPlain(state.activeSharePayloads.plain, btn, 'Copy Link');
      } catch {
        $('shareLinkInput').select();
        btn.textContent = 'Select & Ctrl+C';
      }
    }
  });
  $('btnCopyShareMarkdown').addEventListener('click', async () => {
    const btn = $('btnCopyShareMarkdown');
    if (!state.activeSharePayloads) return;
    try { await copyPlain(state.activeSharePayloads.markdown, btn, 'Copy Markdown'); }
    catch { btn.textContent = 'Copy failed'; }
  });
  $('btnCopyShareRaw').addEventListener('click', async () => {
    const btn = $('btnCopyShareRaw');
    if (!state.activeSharePayloads) return;
    try { await copyPlain(state.activeSharePayloads.plain, btn, 'Copy Raw URL'); }
    catch { $('shareLinkInput').select(); btn.textContent = 'Select & Ctrl+C'; }
  });
  $('btnNativeShareFile').addEventListener('click', shareCharacterFileNative);
  $('btnShareDownload').addEventListener('click', downloadJsonCopy);

  $('btnRestModal').addEventListener('click', () => openRestModal('short'));
  $('btnOpenRest').addEventListener('click', () => openRestModal('short'));
  bindModalClose('restModalBackdrop', 'btnCloseRestModal', closeRestModal);
  $('btnCancelRest').addEventListener('click', closeRestModal);
  const restTabs = Array.from(document.querySelectorAll('[data-rest-tab]'));
  restTabs.forEach((btn, idx) => {
    btn.addEventListener('click', () => {
      state.restModalTab = btn.dataset.restTab;
      $('restModalBody')?.setAttribute('aria-labelledby', btn.id || 'tabRestShort');
      renderRestModal();
    });
    btn.addEventListener('keydown', e => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      let next = idx;
      if (e.key === 'ArrowRight') next = (idx + 1) % restTabs.length;
      else if (e.key === 'ArrowLeft') next = (idx - 1 + restTabs.length) % restTabs.length;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = restTabs.length - 1;
      restTabs[next].focus();
      restTabs[next].click();
    });
  });

  const queueShortRestHitDie = (sides, rolled, conMod) => {
    const gain = Math.max(0, rolled + conMod);
    state.restPendingSpend.set(sides, (state.restPendingSpend.get(sides) || 0) + 1);
    state.restPendingHealed += gain;
    state.restRollLog.push(`d${sides} (${rolled}${fmtMod(conMod)}) = +${gain}`);
    renderRestModal();
  };
  $('restModalBody').addEventListener('click', e => {
    const rollBtn = e.target.closest('[data-spend-roll]');
    if (rollBtn && state.character) {
      const sides = Number(rollBtn.dataset.spendRoll);
      const entry = executeRoll(`1d${sides}`, `Short Rest Hit Die (d${sides})`, { ignoreMode: true, openDrawer: false });
      queueShortRestHitDie(sides, entry ? entry.total : 1, computeDerived(state.character).abilityMods.con);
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
      queueShortRestHitDie(sides, rawRoll, computeDerived(state.character).abilityMods.con);
    }
  });

  const REST_OPT_MAP = {
    optClearTempHp: 'clearTempHp',
    optReduceExhaustion: 'reduceExhaustion',
    optClearConcentration: 'clearConcentration'
  };
  $('restModalBody').addEventListener('change', e => {
    const optKey = REST_OPT_MAP[e.target.id];
    if (!optKey) return;
    state.restOpts[optKey] = e.target.checked;
    renderRestModal();
  });
  $('btnApplyRest').addEventListener('click', () => {
    if (state.restModalTab === 'short') applyShortRest();
    else applyLongRest();
  });
}

function bindStartAndCreateEvents(setFileMenuOpen) {
  const resetCreateCharacterForm = () => {
    const form = $('createCharacterForm');
    if (form) form.reset();
    ABILITIES.forEach(a => {
      const modEl = $(`newAbMod_${a.key}`);
      if (modEl) modEl.textContent = '+0';
    });
  };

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
    clearLinkedSource();
    state.isDirty = false;
    clearSessionState();
    resetTransientUiState();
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
        rawSample = await fetchTextWithRetry('./samples/lyra-vance.5echar', { fetchOptions: { cache: 'default' } });
      } catch (err) {
        showStartError(`Could not load sample character (${err.message}).`);
        return;
      } finally {
        btn.disabled = false;
        btn.textContent = origLabel;
        sampleLoading = false;
      }
    }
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
    c.classes = [{ name: $('newClass').value.trim(), level: Math.min(20, Math.max(1, Math.round(toNum($('newLevel').value, 1)))) }];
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
    clearLinkedSource();
    state.diceLog = [];
    renderDiceLog();
    ensureSessionTabId();
    resetTransientUiState();
    history.reset(state.character, false);
    hideNotice();
    showSheetView();
    setDirty(true, undefined, { skipHistory: true });
  });
}

function bindSheetFields() {
  getSheetFieldBindings().forEach(({ id, el, set, recalc }) => {
    if (!el) return;
    el.addEventListener('input', e => {
      if (!state.character) return;
      set(state.character, e.target.value);
      if (recalc) updateDerivedDOM();
      const mirror = document.querySelector(`.print-mirror[data-mirror-for="${id}"]`);
      if (mirror && !mirror.classList.contains('hidden')) renderMirrorDiv(mirror);
      setDirty(true);
    });
  });

  $('fieldSpellAbility').addEventListener('change', e => {
    if (!state.character) return;
    state.character.spellcasting.ability = ['int', 'wis', 'cha'].includes(e.target.value) ? e.target.value : 'int';
    updateDerivedDOM();
    setDirty(true, undefined, { immediate: true });
  });
}

function bindInlineOverride({ displayId, wrapId, inputId, resetBtnId, breakdownKey, setVal, onReset = null }) {
  $(displayId).addEventListener('click', () => {
    const wrap = $(wrapId);
    wrap.classList.toggle('hidden');
    if (!wrap.classList.contains('hidden')) {
      $(inputId).focus();
      if (breakdownKey) openStatBreakdown(breakdownKey, wrap);
    } else if (breakdownKey && state.activeBreakdownKey === breakdownKey) {
      closeStatBreakdown();
    }
  });
  $(inputId).addEventListener('input', e => {
    if (!state.character) return;
    setVal(state.character, toNullableNum(e.target.value));
    if (onReset) onReset();
    else updateDerivedDOM();
    setDirty(true);
  });
  $(inputId).addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      $(wrapId).classList.add('hidden');
      if (breakdownKey && state.activeBreakdownKey === breakdownKey) closeStatBreakdown();
      $(displayId).focus();
    }
  });
  $(resetBtnId).addEventListener('click', () => {
    if (!state.character) return;
    setVal(state.character, null);
    $(inputId).value = '';
    $(wrapId).classList.add('hidden');
    if (breakdownKey && state.activeBreakdownKey === breakdownKey) closeStatBreakdown();
    if (onReset) onReset();
    else updateDerivedDOM();
    setDirty(true, undefined, { immediate: true });
  });
}

function bindProficiencyList({
  listId, items, toggleKey, ovToggleKey, resetKey, ovInputKey, rollKey,
  onToggle, ovMapKey, wrapPrefix, totalPrefix, inputPrefix, breakdownPrefix,
  rollKind, getLabel, getVal, getAbility
}) {
  const listEl = $(listId);
  listEl.addEventListener('click', e => {
    const tKey = e.target.dataset[toggleKey];
    if (tKey && state.character) {
      onToggle(state.character, tKey);
      updateDerivedDOM();
      setDirty(true, undefined, { immediate: true });
      return;
    }
    const ovKey = e.target.dataset[ovToggleKey];
    if (ovKey && state.character) {
      closeAllProfOverrides();
      const wrap = $(`${wrapPrefix}_${ovKey}`);
      const inp = $(`${inputPrefix}_${ovKey}`);
      $(`${totalPrefix}_${ovKey}`).classList.add('hidden');
      wrap.classList.remove('hidden');
      inp.value = toNullableNum(state.character[ovMapKey]?.[ovKey]) ?? '';
      inp.focus();
      inp.select();
      openStatBreakdown(`${breakdownPrefix}:${ovKey}`, wrap);
      return;
    }
    const rKey = e.target.dataset[resetKey];
    if (rKey && state.character) {
      if (state.character[ovMapKey]) delete state.character[ovMapKey][rKey];
      $(`${inputPrefix}_${rKey}`).value = '';
      closeAllProfOverrides();
      updateDerivedDOM();
      setDirty(true, undefined, { immediate: true });
      return;
    }
    const rollBtn = e.target.closest(`[data-roll-${breakdownPrefix}]`);
    if (!rollBtn || !state.character) return;
    const rk = rollBtn.dataset[rollKey];
    const item = items.find(x => x.key === rk);
    if (!item) return;
    rollD20Check(getLabel(item), getVal(computeDerived(state.character), rk), { rollKind, abilityKey: getAbility(item), modeOverride: modeOverrideFromEvent(e) });
  });
  listEl.addEventListener('input', e => {
    const key = e.target.dataset[ovInputKey];
    if (!key || !state.character) return;
    if (!isPlainObject(state.character[ovMapKey])) state.character[ovMapKey] = {};
    const val = toNullableNum(e.target.value);
    if (val === null) delete state.character[ovMapKey][key];
    else state.character[ovMapKey][key] = Math.round(val);
    updateDerivedDOM();
    setDirty(true);
  });
  listEl.addEventListener('keydown', e => {
    if (e.target.dataset[ovInputKey] && (e.key === 'Enter' || e.key === 'Escape')) {
      e.preventDefault();
      e.stopPropagation();
      closeAllProfOverrides();
    }
  });
}

function bindStatAndProficiencyEvents() {
  bindInlineOverride({ displayId: 'pbDisplay', wrapId: 'pbOverrideWrap', inputId: 'fieldPbOverride', resetBtnId: 'btnResetPb', breakdownKey: 'pb', setVal: (c, v) => { c.proficiencyBonusOverride = v; } });
  bindInlineOverride({ displayId: 'initDisplay', wrapId: 'initOverrideWrap', inputId: 'fieldInitOverride', resetBtnId: 'btnResetInit', breakdownKey: 'initiative', setVal: (c, v) => { c.combat.initiativeOverride = v; } });
  bindInlineOverride({ displayId: 'spellSaveDcDisplay', wrapId: 'spellDcOverrideWrap', inputId: 'fieldSpellDcOverride', resetBtnId: 'btnResetSpellDc', breakdownKey: 'spellSaveDc', setVal: (c, v) => { c.spellcasting.saveDcOverride = v; } });
  bindInlineOverride({ displayId: 'spellAttackDisplay', wrapId: 'spellAtkOverrideWrap', inputId: 'fieldSpellAtkOverride', resetBtnId: 'btnResetSpellAtk', breakdownKey: 'spellAttackBonus', setVal: (c, v) => { c.spellcasting.attackBonusOverride = v; } });
  bindInlineOverride({
    displayId: 'spellPrepSummary', wrapId: 'spellPrepOverrideWrap', inputId: 'fieldPrepMaxOverride', resetBtnId: 'btnResetPrepMax', breakdownKey: null,
    setVal: (c, v) => { c.spellcasting.preparedMaxOverride = v !== null ? Math.max(0, Math.round(v)) : null; },
    onReset: updatePreparedSummaryUI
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
    if (key && state.character) e.target.value = state.character.abilities[key];
  });
  $('abilitiesStrip').addEventListener('click', e => {
    const effBtn = e.target.closest('[data-ability-eff]');
    if (effBtn && state.character) {
      openStatBreakdown(`ability:${effBtn.dataset.abilityEff}`, effBtn);
      return;
    }
    const btn = e.target.closest('[data-roll-ability]');
    if (!btn || !state.character) return;
    const key = btn.dataset.rollAbility;
    const ab = ABILITIES.find(a => a.key === key);
    if (ab) rollD20Check(`${ab.name} Check`, computeDerived(state.character).abilityMods[key], { rollKind: 'ability', abilityKey: key, modeOverride: modeOverrideFromEvent(e) });
  });

  bindProficiencyList({
    listId: 'savingThrowsList', items: ABILITIES,
    toggleKey: 'saveToggle', ovToggleKey: 'saveOverrideToggle', resetKey: 'saveReset', ovInputKey: 'saveOverrideInput', rollKey: 'rollSave',
    onToggle: (c, k) => { c.savingThrows[k] = !c.savingThrows[k]; },
    ovMapKey: 'savingThrowOverrides', wrapPrefix: 'saveOverrideWrap', totalPrefix: 'saveTotal', inputPrefix: 'fieldSaveOverride', breakdownPrefix: 'save',
    rollKind: 'save', getLabel: a => `${a.name} Save`, getVal: (d, k) => d.savingThrows[k], getAbility: a => a.key
  });
  bindProficiencyList({
    listId: 'skillsList', items: SKILLS,
    toggleKey: 'skillCycle', ovToggleKey: 'skillOverrideToggle', resetKey: 'skillReset', ovInputKey: 'skillOverrideInput', rollKey: 'rollSkill',
    onToggle: (c, k) => { c.skills[k] = ((c.skills[k] || 0) + 1) % 3; },
    ovMapKey: 'skillOverrides', wrapPrefix: 'skillOverrideWrap', totalPrefix: 'skillTotal', inputPrefix: 'fieldSkillOverride', breakdownPrefix: 'skill',
    rollKind: 'ability', getLabel: s => s.name, getVal: (d, k) => d.skills[k], getAbility: s => s.ability
  });

  $('classDisplay').addEventListener('click', () => {
    const pop = $('classPopover');
    const willOpen = pop.classList.contains('hidden');
    if (willOpen) {
      renderClassRows();
      pop.classList.remove('hidden');
      pop.querySelector('input')?.focus();
    } else {
      closeClassPopover();
    }
  });
  $('btnAddClass').addEventListener('click', () => {
    if (!state.character) return;
    const newCls = { name: '', level: 1 };
    pendingNewEntries.add(newCls);
    state.character.classes.push(newCls);
    renderClassRows();
    updateDerivedDOM();
    setDirty(true, undefined, { immediate: true });
    const inputs = $('classRows').querySelectorAll('input[type="text"]');
    if (inputs.length) inputs[inputs.length - 1].focus();
  });
  $('btnCloseClassPopover').addEventListener('click', () => closeClassPopover({ restoreFocus: true }));
}

function bindSpellbookEvents() {
  $('spellbookGrid').addEventListener('click', e => {
    const addBtn = e.target.closest('[data-add-spell]');
    if (!addBtn || !state.character) return;
    const lvl = Number(addBtn.dataset.addSpell);
    const list = lvl === 0
      ? state.character.spellcasting.cantrips
      : state.character.spellcasting.levels[String(lvl)].spells;
    const blankDetails = { school: '', castingTime: '', range: '', components: '', duration: '', description: '', ritual: false, concentration: false, materialCost: '', materialConsumed: false };
    const newSpell = lvl === 0 ? { name: '', ...blankDetails } : { name: '', prepared: false, ...blankDetails };
    pendingNewEntries.add(newSpell);
    list.push(newSpell);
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
    if (totalLvl && state.character) e.target.value = state.character.spellcasting.levels[totalLvl].slotsTotal;
  });

  $('spellSearchInput').addEventListener('input', e => {
    spellFilterState.query = e.target.value;
    renderAllSpellLevels();
  });
  $('spellSearchInput').addEventListener('keydown', e => {
    if (e.key !== 'Enter' || !state.character) return;
    e.preventDefault();
    $('spellbookGrid').querySelector('.spell-row:not(.is-filtered-out) .spell-name-btn')?.click();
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
}

function bindStatusResourcesAndModifiersEvents() {
  const openStatus = () => { if (state.character) setStatusModalOpen(true); };
  $('statusStrip').addEventListener('click', openStatus);
  $('concHeaderBadge').addEventListener('click', openStatus);
  bindModalClose('statusModalBackdrop', 'btnCloseStatusModal', () => setStatusModalOpen(false));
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
    const list = state.character.status.conditions;
    const idx = list.indexOf(btn.dataset.condId);
    if (idx >= 0) list.splice(idx, 1);
    else list.push(btn.dataset.condId);
    renderStatusUI();
    setDirty(true, undefined, { immediate: true });
  });

  $('btnManageResources').addEventListener('click', () => { if (state.character) setResourcesModalOpen(true); });
  bindModalClose('resourcesModalBackdrop', 'btnCloseResourcesModal', () => setResourcesModalOpen(false));
  const addResource = (entry, focusLastText = false) => {
    state.character.resources.push(entry);
    renderResources();
    renderResourcesEditor();
    setDirty(true, undefined, { immediate: true });
    if (focusLastText) {
      const inputs = $('resourcesEditList').querySelectorAll('input[type="text"]');
      if (inputs.length) inputs[inputs.length - 1].focus();
    }
  };
  $('btnAddCustomResource').addEventListener('click', () => {
    if (!state.character) return;
    const entry = { id: makeUniqueResourceId(state.character.resources), name: '', current: 1, max: 1, resetOn: 'long', display: 'pips' };
    pendingNewEntries.add(entry);
    addResource(entry, true);
  });
  $('btnAddPresetResource').addEventListener('click', () => {
    if (!state.character) return;
    const preset = RESOURCE_PRESETS[Number($('resourcePresetSelect').value)];
    if (preset) addResource({ id: makeUniqueResourceId(state.character.resources), ...deepClone(preset), current: preset.max });
  });
  $('btnRestoreAllResources').addEventListener('click', () => {
    if (!state.character) return;
    resetResourcesForRest(state.character, 'all');
    renderResources();
    renderResourcesEditor();
    setDirty(true, undefined, { immediate: true });
  });

  $('modifiersStrip').addEventListener('click', () => { if (state.character) setModifiersModalOpen(true); });
  bindModalClose('modifiersModalBackdrop', 'btnCloseModifiersModal', () => setModifiersModalOpen(false));
  $('btnAddModifier').addEventListener('click', () => {
    if (!state.character) return;
    if (!Array.isArray(state.character.modifiers)) state.character.modifiers = [];
    const newMod = { id: makeUniqueModId(state.character.modifiers), label: '', enabled: true, target: 'ac', mode: 'add', value: 1 };
    pendingNewEntries.add(newMod);
    state.character.modifiers.push(newMod);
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
    if (!row || (field !== 'label' && field !== 'value')) return;
    const entry = state.character.modifiers[Number(row.dataset.modIdx)];
    if (!entry) return;
    if (field === 'label') entry.label = e.target.value;
    else entry.value = Math.round(toNum(e.target.value, 0));
    updateDerivedDOM();
    setDirty(true);
  });
  $('modifiersEditList').addEventListener('change', e => {
    if (!state.character || !Array.isArray(state.character.modifiers)) return;
    const row = e.target.closest('[data-mod-idx]');
    const field = e.target.dataset.modField;
    if (!row || !field) return;
    const entry = state.character.modifiers[Number(row.dataset.modIdx)];
    if (!entry) return;
    if (field === 'enabled') {
      entry.enabled = Boolean(e.target.checked);
      row.classList.toggle('is-disabled', !entry.enabled);
    } else if (field === 'target') entry.target = String(e.target.value || 'ac');
    else if (field === 'mode') entry.mode = e.target.value === 'set' ? 'set' : 'add';
    else if (field === 'value') entry.value = Math.round(toNum(e.target.value, 0));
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

  [['acEffectiveDisplay', 'ac'], ['hpMaxEffectiveDisplay', 'hpMax'], ['speedEffectiveDisplay', 'speed'], ['passivePerceptionDisplay', 'passivePerception']].forEach(([id, key]) => {
    $(id).addEventListener('click', () => openStatBreakdown(key, $(id)));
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
}

function bindNotesCompanionsAndInventoryEvents() {
  $('btnAddBlankCompanion').addEventListener('click', () => {
    if (!state.character) return;
    const newComp = normalizeCompanionEntry({
      id: makeUniqueCompanionId(state.character.companions),
      name: '', kind: 'Companion', hpCurrent: 10, hpMax: 10
    });
    pendingNewEntries.add(newComp);
    state.character.companions.push(newComp);
    renderCompanions();
    setDirty(true, undefined, { immediate: true });
    const inputs = $('companionsGrid').querySelectorAll('.comp-name-input');
    if (inputs.length) inputs[inputs.length - 1].focus();
  });

  const getSelectedNote = () => (state.character && Array.isArray(state.character.notes))
    ? (state.character.notes.find(n => n.id === state.selectedNoteId) || null)
    : null;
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
  const bindTrimmedNoteField = (id, key) => {
    $(id).addEventListener('input', e => {
      const note = getSelectedNote();
      if (!note) return;
      note[key] = e.target.value;
      renderNotes();
      setDirty(true);
    });
    $(id).addEventListener('change', e => {
      const note = getSelectedNote();
      if (!note) return;
      note[key] = e.target.value.trim();
      e.target.value = note[key];
      renderNotes();
      setDirty(true, undefined, { immediate: true });
    });
  };
  const moveSelectedNote = delta => {
    const notes = state.character?.notes;
    if (!Array.isArray(notes)) return;
    const idx = notes.findIndex(n => n.id === state.selectedNoteId);
    const target = idx + delta;
    if (idx < 0 || target < 0 || target >= notes.length) return;
    [notes[idx], notes[target]] = [notes[target], notes[idx]];
    renderNotes();
    setDirty(true, undefined, { immediate: true });
  };

  $('btnAddNote').addEventListener('click', () => {
    if (!state.character) return;
    if (!Array.isArray(state.character.notes)) state.character.notes = [];
    const newNote = normalizeNoteEntry({
      id: makeUniqueNoteId(state.character.notes),
      title: '', tag: '', date: new Date().toISOString().slice(0, 10), body: ''
    }, state.character.notes.length);
    pendingNewEntries.add(newNote);
    state.character.notes.unshift(newNote);
    state.selectedNoteId = newNote.id;
    noteFilterState.query = '';
    noteFilterState.tag = 'all';
    $('notesSearchInput').value = '';
    renderNotes({ forceCloseLive: true });
    $('fieldNoteTitle').focus();
    setDirty(true, undefined, { immediate: true });
  });
  $('notesSearchInput').addEventListener('input', e => { noteFilterState.query = e.target.value; renderNotes(); });
  $('notesSearchInput').addEventListener('keydown', e => {
    if (e.key !== 'Enter' || !state.character || !Array.isArray(state.character.notes)) return;
    const firstBtn = $('notesList').querySelector('.note-list-item[data-note-id]');
    if (!firstBtn) return;
    e.preventDefault();
    pruneBlankPendingNotes(firstBtn.dataset.noteId);
    state.selectedNoteId = firstBtn.dataset.noteId;
    renderNotes({ forceCloseLive: true });
  });
  $('btnCopyNoteMd').addEventListener('click', async () => {
    const note = getSelectedNote();
    if (!note) return;
    try {
      await copyToClipboard(serializeNoteToMarkdown(note, { frontmatter: false }));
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
  $('fieldNoteTitle').addEventListener('input', e => {
    const note = getSelectedNote();
    if (!note) return;
    note.title = e.target.value;
    updateActiveNoteRowUI(note);
    setDirty(true);
  });
  bindTrimmedNoteField('fieldNoteTag', 'tag');
  bindTrimmedNoteField('fieldNoteDate', 'date');
  $('fieldNoteBody').addEventListener('input', e => {
    const note = getSelectedNote();
    if (!note) return;
    note.body = e.target.value;
    updateActiveNoteRowUI(note);
    setDirty(true);
  });
  $('btnMoveNoteUp').addEventListener('click', () => moveSelectedNote(-1));
  $('btnMoveNoteDown').addEventListener('click', () => moveSelectedNote(1));
  $('btnDeleteNote').addEventListener('click', () => {
    const notes = state.character?.notes;
    if (!Array.isArray(notes)) return;
    const idx = notes.findIndex(n => n.id === state.selectedNoteId);
    if (idx < 0) return;
    const deletedTitle = notes[idx].title.trim() || 'Untitled Note';
    notes.splice(idx, 1);
    state.selectedNoteId = notes[Math.min(idx, notes.length - 1)]?.id || null;
    renderNotes({ forceCloseLive: true });
    setDirty(true, undefined, { immediate: true });
    showUndoableNotice(`Deleted "${deletedTitle}".`);
  });

  $('btnAddInventoryItem').addEventListener('click', () => {
    if (!state.character) return;
    const inv = ensureInventoryState();
    const newItem = {
      id: makeUniqueItemId(inv.items),
      name: '', quantity: 1, weight: null, category: 'Gear',
      equipped: false, attuned: false, value: '', notes: ''
    };
    pendingNewEntries.add(newItem);
    inv.items.push(newItem);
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
  [
    ['toggleTrackEncumbrance', 'trackEncumbrance', true],
    ['toggleVariantEncumbrance', 'variantEncumbrance', false],
    ['toggleCoinWeight', 'countCoinWeight', false]
  ].forEach(([id, key, updateEmpty]) => {
    $(id).addEventListener('change', e => {
      if (!state.character) return;
      const inv = ensureInventoryState();
      inv[key] = Boolean(e.target.checked);
      renderInventorySummary();
      renderInventoryPrintView();
      if (updateEmpty) $('page6View')?.classList.toggle('is-empty', !hasPrintableInventory(inv));
      setDirty(true, undefined, { immediate: true });
    });
  });
  $('btnSyncEquipmentP1').addEventListener('click', () => {
    if (!state.character) return;
    const summary = formatInventorySummaryLines(ensureInventoryState().items);
    if (!summary) {
      showNotice('Add a named item before copying to Page 1.', 'warning');
      return;
    }
    const existingEq = (state.character.equipment || '').trim();
    if (existingEq && existingEq !== summary && !confirm('Replace the existing Page 1 Equipment text with a summary of your structured inventory? (You can still Undo afterward.)')) {
      return;
    }
    state.character.equipment = summary;
    $('fieldEquipment').value = summary;
    const mirror = document.querySelector('.print-mirror[data-mirror-for="fieldEquipment"]');
    if (mirror) renderMirrorDiv(mirror);
    setDirty(true, undefined, { immediate: true });
    showUndoableNotice('Copied item summary to Page 1 Equipment box.');
  });
  $('inventorySearchInput').addEventListener('input', e => { inventoryFilterState.query = e.target.value; renderInventory(); });
  $('btnClearInventorySearch').addEventListener('click', () => {
    inventoryFilterState.query = '';
    $('inventorySearchInput').value = '';
    renderInventory();
    $('inventorySearchInput').focus();
  });
  $('inventoryCategoryFilter').addEventListener('change', e => { inventoryFilterState.category = e.target.value; renderInventory(); });
  document.querySelectorAll('[data-inv-filter]').forEach(btn => {
    btn.addEventListener('click', () => { inventoryFilterState.filter = btn.dataset.invFilter || 'all'; renderInventory(); });
  });
}

function bindImageSlot({ btnId, inputId, removeBtnId, maxDim, preferPng, key }) {
  $(btnId).addEventListener('click', () => {
    $(inputId).value = '';
    $(inputId).click();
  });
  $(inputId).addEventListener('change', e => {
    const file = e.target.files && e.target.files[0];
    if (!file || !state.character) return;
    compressImageFile(file, maxDim, preferPng, dataUrl => {
      state.character.details[key] = dataUrl;
      renderDetailImages();
      setDirty(true, undefined, { immediate: true });
    }, msg => showNotice(msg, 'error'));
  });
  $(removeBtnId).addEventListener('click', () => {
    if (!state.character) return;
    state.character.details[key] = '';
    renderDetailImages();
    setDirty(true, undefined, { immediate: true });
  });
}

function bindImagesNavigationAndGlobalEvents(setFileMenuOpen) {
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
    const nextIdx = e.key === 'ArrowRight' ? (curIdx + 1) % tabs.length
      : e.key === 'ArrowLeft' ? (curIdx - 1 + tabs.length) % tabs.length
      : e.key === 'Home' ? 0 : tabs.length - 1;
    closeLiveEditors.forEach(fn => fn());
    tabs[nextIdx].focus();
    setActivePage(Number(tabs[nextIdx].dataset.page));
  });

  bindImageSlot({ btnId: 'btnUploadPortrait', inputId: 'portraitFileInput', removeBtnId: 'btnRemovePortrait', maxDim: 420, preferPng: false, key: 'portrait' });
  bindImageSlot({ btnId: 'btnUploadSymbol', inputId: 'symbolFileInput', removeBtnId: 'btnRemoveSymbol', maxDim: 220, preferPng: true, key: 'organizationSymbol' });

  document.addEventListener('focusout', e => {
    if (state.character && isTextEditingElement(e.target)) flushHistoryCommit();
  });

  const outsideOverridePairs = [
    ['pbOverrideWrap', 'pbDisplay'],
    ['initOverrideWrap', 'initDisplay'],
    ['spellDcOverrideWrap', 'spellSaveDcDisplay'],
    ['spellAtkOverrideWrap', 'spellAttackDisplay'],
    ['spellPrepOverrideWrap', 'spellPrepSummary']
  ];
  document.addEventListener('click', e => {
    const pop = $('classPopover');
    if (!pop.classList.contains('hidden') && !$('classFieldWrap').contains(e.target)) closeClassPopover();
    if (!$('fileMenu').classList.contains('hidden') && !$('fileMenuWrap').contains(e.target)) setFileMenuOpen(false);
    if (!$('hpHelperPopover').classList.contains('hidden') && !$('hpCurrentBox').contains(e.target)) closeHpHelper();
    const bdPop = $('statBreakdownPopover');
    if (
      bdPop && !bdPop.classList.contains('hidden') && !bdPop.contains(e.target) &&
      !(state.activeBreakdownAnchor && state.activeBreakdownAnchor.contains(e.target)) &&
      !e.target.closest('.mod-eff-display, #passivePerceptionDisplay, #pbDisplay, #initDisplay, #spellSaveDcDisplay, #spellAttackDisplay, [data-save-override-toggle], [data-skill-override-toggle], .prof-override, .inline-override')
    ) {
      closeStatBreakdown();
    }
    if (!e.target.closest('.prof-override, [data-save-override-toggle], [data-skill-override-toggle]')) closeAllProfOverrides();
    outsideOverridePairs.forEach(([wrapId, triggerId]) => {
      const w = $(wrapId);
      const t = $(triggerId);
      if (w && !w.classList.contains('hidden') && !w.contains(e.target) && (!t || !t.contains(e.target))) w.classList.add('hidden');
    });
  });

  const getOverlayClosers = () => [
    ['classPopover', () => closeClassPopover({ restoreFocus: true })],
    ['fileMenu', () => setFileMenuOpen(false)],
    ['statusModalBackdrop', () => setStatusModalOpen(false)],
    ['resourcesModalBackdrop', () => setResourcesModalOpen(false)],
    ['modifiersModalBackdrop', () => setModifiersModalOpen(false)],
    ['statBreakdownPopover', closeStatBreakdown],
    ['restModalBackdrop', closeRestModal],
    ['shareModalBackdrop', closeShareModal],
    ['dropboxModalBackdrop', closeDropboxModal],
    ['gdriveModalBackdrop', closeGDriveModal],
    ['refImportModalBackdrop', closeReferenceImportModal],
    ['conflictModalBackdrop', closeConflictModal],
    ['diceDrawer', () => setDiceDrawerOpen(false)]
  ];

  document.addEventListener('keydown', e => {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (mod && key === 's') {
      e.preventDefault();
      if (state.character) saveInPlace();
    } else if (mod && !e.altKey && (key === 'z' || key === 'y')) {
      if (!state.character || isTextEditingElement(document.activeElement)) return;
      if (key === 'z' && !e.shiftKey) { e.preventDefault(); performUndo(); }
      else if (key === 'y' || (key === 'z' && e.shiftKey)) { e.preventDefault(); performRedo(); }
    } else if (!mod && !e.altKey && !e.shiftKey && key === 'd') {
      if (!state.character || state.guideOpen || isTextEditingElement(document.activeElement)) return;
      if ((document.activeElement?.tagName || '').toLowerCase() === 'select') return;
      e.preventDefault();
      const isOpen = !$('diceDrawer').classList.contains('hidden');
      setDiceDrawerOpen(!isOpen);
    } else if (!mod && !e.altKey && !e.shiftKey && key === 'm') {
      if (!state.character || state.guideOpen || isTextEditingElement(document.activeElement)) return;
      if ((document.activeElement?.tagName || '').toLowerCase() === 'select') return;
      const otherModalIds = [
        'statusModalBackdrop', 'resourcesModalBackdrop', 'restModalBackdrop',
        'shareModalBackdrop', 'dropboxModalBackdrop', 'gdriveModalBackdrop',
        'refImportModalBackdrop', 'conflictModalBackdrop'
      ];
      if (otherModalIds.some(id => { const el = $(id); return Boolean(el && !el.classList.contains('hidden')); })) return;
      e.preventDefault();
      const isOpen = !$('modifiersModalBackdrop').classList.contains('hidden');
      setModifiersModalOpen(!isOpen);
    } else if (e.key === 'Escape') {
      const closers = getOverlayClosers();
      const hadOverlayOpen = closers.some(([id]) => {
        const el = $(id);
        return Boolean(el && !el.classList.contains('hidden'));
      });
      closeAllInlineOverrides();
      closers.forEach(([, fn]) => fn());
      clearRollToast();
      if (state.guideOpen && !hadOverlayOpen) closeGuideView();
    }
  });

  window.addEventListener('pagehide', () => { if (state.character) persistSessionNow(); });
  window.addEventListener('beforeunload', e => {
    if (state.character) persistSessionNow();
    if (state.character && state.isDirty) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
  let layoutRafId = null;
  const scheduleLayoutMode = () => {
    if (layoutRafId !== null) cancelAnimationFrame(layoutRafId);
    layoutRafId = requestAnimationFrame(() => {
      layoutRafId = null;
      applyLayoutMode();
    });
  };
  window.addEventListener('resize', () => {
    scheduleLayoutMode();
    if (!$('fileMenu').classList.contains('hidden')) setFileMenuOpen(false);
  });
  if (typeof window.matchMedia === 'function') {
    LAYOUT_MEDIA_QUERIES.forEach(query => {
      const mql = window.matchMedia(query);
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', scheduleLayoutMode);
      }
    });
  }
  window.addEventListener('beforeprint', () => {
    syncPrintMirrors();
    renderNotesPrintList();
    renderInventoryPrintView();
    applyLayoutMode('classic');
  });
  window.addEventListener('afterprint', () => { applyLayoutMode(); });
}

function bindEvents() {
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
      const left = Math.max(margin, Math.min(window.innerWidth - menuW - margin, Math.round(btnRect.right - menuW)));
      menu.style.top = `${Math.max(margin, top)}px`;
      menu.style.left = `${left}px`;
      menu.style.maxHeight = `${Math.max(140, window.innerHeight - Math.max(margin, top) - margin)}px`;
    } else {
      const hadFocus = menu.contains(document.activeElement);
      menu.classList.add('hidden');
      if (hadFocus) $('btnFileMenu').focus();
    }
    $('btnFileMenu').setAttribute('aria-expanded', open ? 'true' : 'false');
  };

  bindDiceAndCombatEvents();
  bindHpHelperEvents();
  bindFileMenuAndCloudEvents(setFileMenuOpen);
  bindShareAndRestEvents();
  bindStartAndCreateEvents(setFileMenuOpen);
  bindSheetFields();
  bindStatAndProficiencyEvents();
  bindSpellbookEvents();
  bindStatusResourcesAndModifiersEvents();
  bindNotesCompanionsAndInventoryEvents();
  bindReferenceImportEvents();
  bindImagesNavigationAndGlobalEvents(setFileMenuOpen);
}

setMarkdownWikilinkHandler(openNoteByWikilink);
pageLeavePruners.push(prevPage => {
  if (prevPage === 1) pruneBlankPendingAttacks();
  else if (prevPage === 3) pruneBlankSpells();
  else if (prevPage === 4) pruneBlankPendingCompanions();
  else if (prevPage === 5) pruneBlankPendingNotes(null);
  else if (prevPage === 6) pruneBlankPendingItems();
});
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
  if (hash && (hash.startsWith('#server=') || hash.startsWith('#signup=') || hash.startsWith('#reset='))) {
    const handledServer = await maybeHandleServerInviteHash();
    if (handledServer) return;
  }
  await hydrateCampaignSession();
  if (hash && hash.startsWith('#party-tab=')) {
    const handledPartyTab = await maybeHandlePartyTabHash();
    if (handledPartyTab) return;
  }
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
