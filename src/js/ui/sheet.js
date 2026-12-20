import {
  ABILITIES, SKILLS, COMPANION_KINDS, APP_VERSION
} from '../constants.js';
import { $, escHtml, fmtMod, toNum, toNullableNum, isPlainObject } from '../utils.js';
import { renderMarkdown, renderMarkdownLine, toggleMarkdownTaskLine } from '../markdown.js';
import {
  computeStatusEffects, getXpProgress, computeTotalGp, applyDamageToHp, computeEffectiveHpMax
} from '../rules.js';
import { computePreparedSummary, matchesSpellFilter, getAvailableCastSlots } from '../model.js';
import { computeDerived } from '../derived.js';
import {
  state, closeLiveEditors, expandedSpells, openSpellCastUpdaters, spellFilterState
} from '../state.js';
import {
  setDirty, showNotice, hideNotice, showStartError, setActivePage,
  applyLayoutMode, updateFileBadge, updateUndoRedoButtons, renderDetailImages,
  closeGuideView, scheduleSessionPersist, persistSessionNow
} from './core.js';
import {
  rollD20Check, rollAttackRow, renderStatusUI, renderResources, renderResourcesEditor,
  renderModifiersStrip, renderModifiersEditor, renderStatBreakdown, closeStatBreakdown,
  setDiceDrawerOpen, setStatusModalOpen, setResourcesModalOpen, setModifiersModalOpen,
  closeRestModal, closeShareModal
} from './modals.js';
import { closeDropboxModal, closeGDriveModal } from './cloud.js';
import {
  closeCampaignModal, closeConflictModal, closePartyView,
  renderPartySwitcherBar, renderReadOnlyBanner
} from './campaign.js';
import { renderCompanions } from './companions.js';
import { renderNotes, renderNotesPrintList, openNoteByWikilink, resetNotesUiState } from './notes-ui.js';
import { renderInventory, renderInventorySummary, renderInventoryPrintView } from './inventory-ui.js';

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
  renderInventoryPrintView();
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
  state.character.attacks.forEach((atk, idx) => {
    const row = document.createElement('div');
    row.className = 'attack-row';

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.value = atk.name;
    nameInput.placeholder = 'Weapon / Spell';
    nameInput.setAttribute('aria-label', `Attack ${idx + 1} name`);
    nameInput.addEventListener('input', () => {
      state.character.attacks[idx].name = nameInput.value;
      setDirty(true);
    });

    const bonusInput = document.createElement('input');
    bonusInput.type = 'text';
    bonusInput.value = atk.atkBonus;
    bonusInput.placeholder = '+5';
    bonusInput.setAttribute('aria-label', `Attack ${idx + 1} bonus`);
    bonusInput.addEventListener('input', () => {
      state.character.attacks[idx].atkBonus = bonusInput.value;
      setDirty(true);
    });

    const dmgInput = document.createElement('input');
    dmgInput.type = 'text';
    dmgInput.value = atk.damageType;
    dmgInput.placeholder = '1d8+3 slashing';
    dmgInput.setAttribute('aria-label', `Attack ${idx + 1} damage and type`);
    dmgInput.addEventListener('input', () => {
      state.character.attacks[idx].damageType = dmgInput.value;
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
      rollAttackRow(state.character.attacks[idx]);
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'attack-del no-print';
    delBtn.textContent = '×';
    delBtn.title = 'Remove row';
    delBtn.addEventListener('click', () => {
      const removed = (state.character.attacks[idx]?.name || '').trim() || 'attack row';
      state.character.attacks.splice(idx, 1);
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
  state.character.classes.forEach((cl, idx) => {
    const row = document.createElement('div');
    row.className = 'class-row';

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.value = cl.name;
    nameInput.placeholder = 'e.g. Fighter';
    nameInput.setAttribute('aria-label', `Class ${idx + 1} name`);
    nameInput.addEventListener('input', () => {
      state.character.classes[idx].name = nameInput.value;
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
      state.character.classes[idx].level = Math.min(20, Math.max(1, Math.round(toNum(lvlInput.value, 1))));
      updateDerivedDOM();
      setDirty(true);
    });
    lvlInput.addEventListener('change', () => {
      lvlInput.value = state.character.classes[idx].level;
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'attack-del';
    delBtn.textContent = '×';
    delBtn.title = 'Remove class';
    delBtn.disabled = state.character.classes.length <= 1;
    delBtn.style.opacity = state.character.classes.length <= 1 ? '0.35' : '1';
    delBtn.addEventListener('click', e => {
      e.stopPropagation();
      if (state.character.classes.length <= 1) return;
      state.character.classes.splice(idx, 1);
      renderClassRows();
      updateDerivedDOM();
      setDirty(true, undefined, { immediate: true });
    });

    row.append(nameInput, lvlInput, delBtn);
    container.appendChild(row);
  });
}

/* Page 3: Classic 3-column Spellbook (0-2 | 3-5 | 6-9) */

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
  const entry = state.character.spellcasting.levels[String(lvl)];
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


function refreshOpenSpellCastBars() {
  for (const fn of openSpellCastUpdaters.values()) fn();
}

function updatePreparedSummaryUI() {
  if (!state.character) return;
  const sum = computePreparedSummary(state.character);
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
  if (!state.character) return;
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
  let total = state.character.spellcasting.cantrips.length;
  let shown = state.character.spellcasting.cantrips.filter(sp => matchesSpellFilter(sp, 0, spellFilterState)).length;
  for (let lvl = 1; lvl <= 9; lvl++) {
    const list = state.character.spellcasting.levels[String(lvl)]?.spells || [];
    total += list.length;
    shown += list.filter(sp => matchesSpellFilter(sp, lvl, spellFilterState)).length;
  }
  countEl.textContent = `${shown} / ${total} shown`;
  countEl.classList.remove('hidden');
}

function renderPactMagicBar() {
  if (!state.character) return;
  if (!isPlainObject(state.character.spellcasting.pactMagic)) {
    state.character.spellcasting.pactMagic = { slotLevel: 1, slotsTotal: 0, slotsExpended: 0 };
  }
  const pact = state.character.spellcasting.pactMagic;
  const hasSlots = pact.slotsTotal > 0;
  const bar = $('pactMagicBar');
  const addBtn = $('btnShowPactMagic');
  if (!bar || !addBtn) return;

  const visible = hasSlots || state.showPactBarEmpty;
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
  if (!state.character || !sp) return;
  const spellName = String(sp.name || '').trim() || (lvl === 0 ? 'Cantrip' : `Level ${lvl} spell`);
  const notes = [];
  let spentLabel = '';

  if (choice && choice.kind === 'ritual') {
    spentLabel = 'as Ritual (no slot spent)';
  } else if (choice && choice.kind === 'pact') {
    const pact = state.character.spellcasting.pactMagic;
    if (!pact || pact.slotsExpended >= pact.slotsTotal) {
      showNotice(`No Pact Magic slots left to cast ${spellName}.`, 'error');
      return;
    }
    pact.slotsExpended += 1;
    spentLabel = `using Pact Lv ${pact.slotLevel} slot`;
  } else if (choice && choice.kind === 'standard') {
    const entry = state.character.spellcasting.levels[String(choice.level)];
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
    const prev = String(state.character.status?.concentration || '').trim();
    if (prev && prev.toLowerCase() !== spellName.toLowerCase()) {
      state.character.status.concentration = spellName;
      notes.push(`Concentration: ${prev} → ${spellName}`);
    } else if (!prev) {
      state.character.status.concentration = spellName;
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
    ? state.character.spellcasting.cantrips
    : state.character.spellcasting.levels[String(lvl)].spells;
  const container = $(`spellRows_${lvl}`);
  if (!container) return;
  container.innerHTML = '';
  for (const k of [...openSpellCastUpdaters.keys()]) {
    if (k.startsWith(`${lvl}:`)) openSpellCastUpdaters.delete(k);
  }

  if (lvl > 0) {
    $(`slotsTotal_${lvl}`).value = state.character.spellcasting.levels[String(lvl)].slotsTotal;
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

        const slotOpts = getAvailableCastSlots(state.character.spellcasting, lvl);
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
  state.showPactBarEmpty = false;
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
  if (!state.character) return;
  const d = computeDerived(state.character);

  const hasNamedClass = state.character.classes.some(cl => String(cl.name || '').trim().length > 0);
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
    const isSaveProf = Boolean(state.character.savingThrows[a.key]);
    saveDot.dataset.level = isSaveProf ? '1' : '0';
    saveDot.textContent = isSaveProf ? '●' : '';
    const saveOv = toNullableNum(state.character.savingThrowOverrides?.[a.key]);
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
    const rank = state.character.skills[s.key] || 0;
    const dot = $(`skillDot_${s.key}`);
    dot.dataset.level = String(rank);
    dot.textContent = rank === 2 ? '★' : rank === 1 ? '●' : '';
    const skillOv = toNullableNum(state.character.skillOverrides?.[s.key]);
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
  pbEl.classList.toggle('overridden', state.character.proficiencyBonusOverride !== null);
  pbEl.classList.toggle('mod-active', Boolean(d.pbModified));
  pbEl.title = `${d.breakdowns.pb.text} — click to inspect or override`;

  const passiveEl = $('passivePerceptionDisplay');
  passiveEl.textContent = d.passivePerception;
  passiveEl.classList.toggle('mod-active', Boolean(d.breakdowns.passivePerception.modified));
  passiveEl.title = `${d.breakdowns.passivePerception.text} — click for breakdown`;

  const initEl = $('initDisplay');
  initEl.textContent = fmtMod(d.initiative);
  initEl.classList.toggle('overridden', state.character.combat.initiativeOverride !== null);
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
  inspBtn.setAttribute('aria-pressed', state.character.inspiration ? 'true' : 'false');
  inspBtn.textContent = state.character.inspiration ? '★' : '';

  document.querySelectorAll('[data-death-succ]').forEach(btn => {
    const n = Number(btn.dataset.deathSucc);
    btn.classList.toggle('active', state.character.combat.deathSaves.successes >= n);
  });
  document.querySelectorAll('[data-death-fail]').forEach(btn => {
    const n = Number(btn.dataset.deathFail);
    btn.classList.toggle('active', state.character.combat.deathSaves.failures >= n);
  });

  const spDcEl = $('spellSaveDcDisplay');
  spDcEl.textContent = d.spellSaveDc;
  spDcEl.classList.toggle('overridden', state.character.spellcasting.saveDcOverride !== null);
  spDcEl.classList.toggle('mod-active', Boolean(d.spellDcModified));
  spDcEl.title = `${d.breakdowns.spellSaveDc.text} — click to inspect or override`;

  const spAtkEl = $('spellAttackDisplay');
  spAtkEl.textContent = fmtMod(d.spellAttackBonus);
  spAtkEl.classList.toggle('overridden', state.character.spellcasting.attackBonusOverride !== null);
  spAtkEl.classList.toggle('mod-active', Boolean(d.spellAtkModified));
  spAtkEl.title = `${d.breakdowns.spellAttackBonus.text} — click to inspect or override`;

  updatePreparedSummaryUI();
  renderModifiersStrip();
  renderStatBreakdown();

  // XP next-level progress tooltip & ready-to-level badge
  const xpInfo = getXpProgress(state.character.xp, d.totalLevel);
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
    const gpTotal = computeTotalGp(state.character.currency);
    coinTotalEl.textContent = `${gpTotal % 1 === 0 ? gpTotal : gpTotal.toFixed(2)} gp`;
  }
  renderInventorySummary();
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
  $('fieldName').value = state.character.name;
  $('fieldBackground').value = state.character.background;
  $('fieldPlayerName').value = state.character.playerName;
  $('fieldRace').value = state.character.race;
  $('fieldAlignment').value = state.character.alignment;
  $('fieldXp').value = state.character.xp;

  $('fieldPbOverride').value = state.character.proficiencyBonusOverride ?? '';
  ABILITIES.forEach(a => {
    $(`score_${a.key}`).value = state.character.abilities[a.key];
  });
  $('fieldOtherProficiencies').value = state.character.otherProficiencies;

  $('fieldAc').value = state.character.combat.ac;
  $('fieldInitOverride').value = state.character.combat.initiativeOverride ?? '';
  $('fieldSpeed').value = state.character.combat.speed;
  $('fieldHpMax').value = state.character.combat.hpMax;
  $('fieldHpCurrent').value = state.character.combat.hpCurrent;
  $('fieldHpTemp').value = state.character.combat.hpTemp;
  $('fieldHitDiceTotal').value = state.character.combat.hitDiceTotal;
  $('fieldHitDiceCurrent').value = state.character.combat.hitDiceCurrent;

  $('fieldAttacksNotes').value = state.character.attacksNotes;
  $('fieldCp').value = state.character.currency.cp;
  $('fieldSp').value = state.character.currency.sp;
  $('fieldEp').value = state.character.currency.ep;
  $('fieldGp').value = state.character.currency.gp;
  $('fieldPp').value = state.character.currency.pp;
  $('fieldEquipment').value = state.character.equipment;

  $('fieldTraits').value = state.character.personality.traits;
  $('fieldIdeals').value = state.character.personality.ideals;
  $('fieldBonds').value = state.character.personality.bonds;
  $('fieldFlaws').value = state.character.personality.flaws;
  $('fieldFeaturesAndTraits').value = state.character.featuresAndTraits;

  // Page 2 fields
  $('fieldNameP2').value = state.character.name;
  $('fieldAge').value = state.character.details.age;
  $('fieldHeight').value = state.character.details.height;
  $('fieldWeight').value = state.character.details.weight;
  $('fieldEyes').value = state.character.details.eyes;
  $('fieldSkin').value = state.character.details.skin;
  $('fieldHair').value = state.character.details.hair;
  $('fieldAppearance').value = state.character.details.appearance;
  $('fieldBackstory').value = state.character.details.backstory;
  $('fieldAllies').value = state.character.details.allies;
  $('fieldOrgName').value = state.character.details.organizationName;
  $('fieldAdditionalFeatures').value = state.character.details.additionalFeatures;
  $('fieldTreasure').value = state.character.details.treasure;
  renderDetailImages();

  closeAllInlineOverrides();

  // Page 3 fields
  $('fieldSpellClass').value = state.character.spellcasting.className;
  $('fieldSpellAbility').value = state.character.spellcasting.ability;
  $('fieldSpellDcOverride').value = state.character.spellcasting.saveDcOverride ?? '';
  $('fieldSpellAtkOverride').value = state.character.spellcasting.attackBonusOverride ?? '';

  renderClassRows();
  renderAttacks();
  renderAllSpellLevels();
  renderStatusUI();
  renderResources();
  renderCompanions();
  renderNotes({ forceCloseLive: true });
  renderInventory();
  renderModifiersStrip();
  if (!$('resourcesModalBackdrop').classList.contains('hidden')) renderResourcesEditor();
  if (!$('modifiersModalBackdrop').classList.contains('hidden')) renderModifiersEditor();
  updateDerivedDOM();
  syncPrintMirrors();
}

function showSheetView(preservePage = false) {
  state.guideOpen = false;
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
  renderPartySwitcherBar();
  renderReadOnlyBanner();
  document.title = state.character.name
    ? `${state.character.name} — D&D 5e Character Sheet`
    : 'D&D 5e Character Sheet';
}

function showStartScreen(openCreateForm = false) {
  state.guideOpen = false;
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
  closeCampaignModal();
  closeConflictModal();
  closePartyView();
  $('partyView')?.classList.add('hidden');
  updateUndoRedoButtons();
  $('startChoiceView').classList.toggle('hidden', openCreateForm);
  $('createCharacterForm').classList.toggle('hidden', !openCreateForm);
  showStartError('');
  document.title = 'D&D 5e Character Sheet';
}

/* -----------------------------------------------------------------------
   7. FILE I/O: IN-PLACE SAVE (draw.io pattern) + DOWNLOAD COPY
   ----------------------------------------------------------------------- */

export {
  buildStaticSheetLists, renderMirrorDiv, syncPrintMirrors, autoSizeLineInput,
  initMarkdownFields, renderAttacks, renderClassRows,
  buildSpellbookShell, renderSpellSlotPips, refreshOpenSpellCastBars,
  updatePreparedSummaryUI, updateSpellFilterUI, renderPactMagicBar, castSpellAction,
  renderSpellLevel, resetSpellUiState, renderAllSpellLevels,
  updateDerivedDOM, closeAllProfOverrides, closeHpHelper, closeAllInlineOverrides,
  populateSheetInputs, showSheetView, showStartScreen
};
