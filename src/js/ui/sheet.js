import { ABILITIES, SKILLS } from '../constants.js';
import { $, escHtml, fmtMod, toNum, toNullableNum, isPlainObject } from '../utils.js';
import { renderMarkdown, renderMarkdownLine, toggleMarkdownTaskLine } from '../markdown.js';
import { getXpProgress, computeTotalGp } from '../rules.js';
import { computePreparedSummary, matchesSpellFilter, getAvailableCastSlots } from '../model.js';
import { computeDerived } from '../derived.js';
import {
  state, closeLiveEditors, expandedSpells, openSpellCastUpdaters, spellFilterState
} from '../state.js';
import {
  setDirty, showNotice, showUndoableNotice, showStartError, setActivePage,
  applyLayoutMode, updateFileBadge, updateUndoRedoButtons, renderDetailImages,
  syncDocumentTitle
} from './core.js';
import {
  modeOverrideFromEvent, rollAttackRow, renderStatusUI, renderResources, renderResourcesEditor,
  renderModifiersStrip, renderModifiersEditor, renderStatBreakdown, closeStatBreakdown,
  setDiceDrawerOpen, setStatusModalOpen, setResourcesModalOpen, setModifiersModalOpen,
  closeRestModal, closeShareModal
} from './modals.js';
import { closeDropboxModal, closeGDriveModal } from './cloud.js';
import {
  closeConflictModal,
  renderPartySwitcherBar, renderReadOnlyBanner
} from './campaign.js';
import { renderCompanions } from './companions.js';
import { renderNotes, renderNotesPrintList, openNoteByWikilink, resetNotesUiState } from './notes-ui.js';
import { renderInventory, renderInventorySummary, renderInventoryPrintView } from './inventory-ui.js';

function createClickToEditMarkdown({
  getValue, setValue, placeholder, inputPlaceholder = '',
  viewClass, textareaClass = '', rows = 0, ariaLabel = '',
  isEditing = () => false, setEditing = () => {},
  focusOpen = false, preventTaskDefault = false, escapeToBlur = false,
  onInput = null, onTaskToggle = null
}) {
  const view = document.createElement('div');
  view.className = viewClass;
  if (focusOpen) view.tabIndex = 0;

  const ta = document.createElement('textarea');
  if (textareaClass) ta.className = textareaClass;
  if (rows > 0) ta.rows = rows;
  ta.value = getValue() || '';
  if (inputPlaceholder) ta.placeholder = inputPlaceholder;
  if (ariaLabel) ta.setAttribute('aria-label', ariaLabel);

  const renderView = () => {
    const val = getValue() || '';
    view.innerHTML = val.trim()
      ? renderMarkdown(val)
      : `<span class="md-placeholder">${escHtml(placeholder)}</span>`;
  };
  renderView();

  const editing = isEditing();
  view.classList.toggle('hidden', editing);
  ta.classList.toggle('hidden', !editing);

  const openEdit = () => {
    setEditing(true);
    view.classList.add('hidden');
    ta.classList.remove('hidden');
    ta.focus();
  };
  const closeEdit = () => {
    setEditing(false);
    renderView();
    ta.classList.add('hidden');
    view.classList.remove('hidden');
  };

  let pointerInitiated = false;
  if (focusOpen) {
    view.addEventListener('pointerdown', () => {
      pointerInitiated = true;
      setTimeout(() => { pointerInitiated = false; }, 0);
    });
  }
  view.addEventListener('click', e => {
    pointerInitiated = false;
    if (e.target && e.target.closest) {
      if (e.target.closest('a')) return;
      const wikiBtn = e.target.closest('.md-wikilink');
      if (wikiBtn) {
        e.preventDefault();
        e.stopPropagation();
        openNoteByWikilink(wikiBtn.dataset.wikilink || wikiBtn.textContent || '');
        return;
      }
      const cb = e.target.closest('.md-task-cb');
      if (cb) {
        if (preventTaskDefault) e.preventDefault();
        e.stopPropagation();
        const lineIdx = Number(cb.dataset.taskLine);
        if (Number.isInteger(lineIdx)) {
          const prev = getValue() || '';
          const updated = toggleMarkdownTaskLine(prev, lineIdx);
          if (updated !== prev) {
            setValue(updated);
            ta.value = updated;
            renderView();
            if (onTaskToggle) onTaskToggle(updated);
            setDirty(true, undefined, { immediate: true });
          }
        }
        return;
      }
    }
    openEdit();
  });
  if (focusOpen) view.addEventListener('focus', () => { if (!pointerInitiated) openEdit(); });
  ta.addEventListener('input', () => {
    setValue(ta.value);
    if (onInput) onInput(ta.value);
    setDirty(true);
  });
  if (escapeToBlur) {
    ta.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        ta.blur();
      }
    });
  }
  ta.addEventListener('blur', closeEdit);

  return { view, textarea: ta, renderView };
}

function renderProfRow({ kind, key, labelHtml, dotLabel, ovLabel, rollTitle, d20Hint }) {
  const isSave = kind === 'save';
  const toggleAttr = isSave ? `data-save-toggle="${key}"` : `data-skill-cycle="${key}" title="Click to cycle: None → Proficient → Expertise"`;
  return `
    <div class="prof-row">
      <button type="button" class="prof-dot" id="${kind}Dot_${key}" ${toggleAttr} data-level="0" aria-label="${dotLabel}"></button>
      <button type="button" class="prof-total prof-total-btn" id="${kind}Total_${key}" data-${kind}-override-toggle="${key}" title="Click to manually override ${ovLabel}">+0</button>
      <span class="inline-override prof-override hidden no-print" id="${kind}OverrideWrap_${key}">
        <input type="number" id="field${isSave ? 'Save' : 'Skill'}Override_${key}" data-${kind}-override-input="${key}" placeholder="Auto" aria-label="${ovLabel} override" />
        <button type="button" class="btn btn-xs btn-ghost" data-${kind}-reset="${key}" title="Reset ${ovLabel} to auto">↺</button>
      </span>
      <span class="prof-name">${labelHtml}</span>
      <button type="button" class="prof-d20-btn no-print" data-roll-${kind}="${key}" title="${rollTitle}" aria-label="${rollTitle}">${d20Hint}</button>
    </div>
  `;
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

  $('savingThrowsList').innerHTML = ABILITIES.map(a => renderProfRow({
    kind: 'save',
    key: a.key,
    labelHtml: a.name,
    dotLabel: `Toggle ${a.name} saving throw proficiency`,
    ovLabel: `${a.name} saving throw`,
    rollTitle: `Roll ${a.name} saving throw`,
    d20Hint
  })).join('');

  $('skillsList').innerHTML = SKILLS.map(s => {
    const abLabel = s.ability.charAt(0).toUpperCase() + s.ability.slice(1);
    return renderProfRow({
      kind: 'skill',
      key: s.key,
      labelHtml: `${s.name} <span class="prof-ability">(${abLabel})</span>`,
      dotLabel: `Cycle ${s.name} proficiency`,
      ovLabel: s.name,
      rollTitle: `Roll ${s.name}`,
      d20Hint
    });
  }).join('');

  const buildDeathPips = (attr, cls, label) => [1, 2, 3].map(n =>
    `<button type="button" class="death-pip ${cls}" data-${attr}="${n}" aria-label="Death save ${label} ${n}"></button>`
  ).join('');
  $('deathSuccessPips').innerHTML = buildDeathPips('death-succ', 'success', 'success');
  $('deathFailurePips').innerHTML = buildDeathPips('death-fail', 'failure', 'failure');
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
    const explicitLabel = ta.getAttribute('aria-label')
      || document.querySelector(`label[for="${CSS.escape(id)}"]`)?.textContent?.trim()
      || div.closest('.box, .field-group')?.querySelector('.micro-label')?.textContent?.trim()
      || id.replace(/^field/, '').replace(/([A-Z])/g, ' $1').trim();
    div.setAttribute('tabindex', '0');
    div.setAttribute('role', 'textbox');
    div.setAttribute('aria-multiline', 'true');
    div.setAttribute('aria-label', explicitLabel);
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
          inp.setAttribute('aria-label', `${explicitLabel}, line ${idx + 1}`);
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

              const PREFIX_RULES = [
                { re: /^(\s*[-*•]\s+\[)[ xX](\]\s+)(.*)$/, content: 3, next: m => `${m[1]} ${m[2]}` },
                { re: /^(\s*[-*•]\s+)(.*)$/, content: 2, next: m => m[1] },
                { re: /^(\s*)(\d+)([.)]\s+)(.*)$/, content: 4, next: m => `${m[1]}${Number(m[2]) + 1}${m[3]}` },
                { re: /^(\s*>\s+)(.*)$/, content: 2, next: m => m[1] }
              ];
              let nextPrefix = '';
              for (const rule of PREFIX_RULES) {
                const m = before.match(rule.re);
                if (!m) continue;
                if (!m[rule.content].trim() && !after.trim()) {
                  lines[idx] = '';
                  syncToSource();
                  renderLive(idx, 0);
                  return;
                }
                nextPrefix = rule.next(m);
                break;
              }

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
            const moveVertical = delta => {
              const targetIdx = idx + delta;
              if (targetIdx < 0 || targetIdx >= lines.length) return;
              const edgePos = delta < 0 ? 0 : inp.value.length;
              const beforePos = inp.selectionStart;
              if (beforePos === edgePos) {
                e.preventDefault();
                renderLive(targetIdx, delta < 0 ? 0 : lines[targetIdx].length);
              } else {
                setTimeout(() => {
                  if (document.activeElement === inp && inp.selectionStart === beforePos) {
                    renderLive(targetIdx, Math.min(lines[targetIdx].length, beforePos));
                  }
                }, 0);
              }
            };
            if (e.key === 'ArrowUp') moveVertical(-1);
            else if (e.key === 'ArrowDown') moveVertical(1);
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

    let pointerInitiated = false;
    div.addEventListener('pointerdown', () => {
      pointerInitiated = true;
      setTimeout(() => { pointerInitiated = false; }, 0);
    });
    div.addEventListener('click', e => {
      pointerInitiated = false;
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
    div.addEventListener('focus', () => { if (!pointerInitiated) openEditor(0); });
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
    rollBtn.title = 'Roll attack and damage (Shift+Click: Adv, Alt+Click: Disadv)';
    rollBtn.setAttribute('aria-label', `Roll ${atk.name || `attack ${idx + 1}`}`);
    rollBtn.addEventListener('click', e => {
      rollAttackRow(state.character.attacks[idx], { modeOverride: modeOverrideFromEvent(e) });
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
      showUndoableNotice(`Deleted "${removed}".`);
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

function renderSlotPips(container, total, expended, ariaPrefix, titlePrefix, onToggle) {
  if (!container) return;
  container.innerHTML = '';
  for (let i = 1; i <= total; i++) {
    const pip = document.createElement('button');
    pip.type = 'button';
    const isExp = i <= expended;
    pip.className = `slot-pip${isExp ? ' expended' : ''}`;
    pip.textContent = isExp ? '×' : '';
    pip.title = `${titlePrefix} ${i} (${isExp ? 'expended' : 'available'})`;
    pip.setAttribute('aria-label', `${ariaPrefix} ${i}`);
    pip.addEventListener('click', () => onToggle(expended === i ? i - 1 : i));
    container.appendChild(pip);
  }
}

function renderSpellSlotPips(lvl) {
  if (lvl === 0) return;
  const entry = state.character.spellcasting.levels[String(lvl)];
  if (!entry) return;
  renderSlotPips($(`slotPips_${lvl}`), entry.slotsTotal, entry.slotsExpended, `Level ${lvl} slot`, 'Slot', next => {
    entry.slotsExpended = next;
    renderSpellSlotPips(lvl);
    refreshOpenSpellCastBars();
    setDirty(true, undefined, { immediate: true });
  });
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
    const active = chip.dataset.spellFilter === spellFilterState.mode;
    chip.classList.toggle('active', active);
    chip.setAttribute('aria-pressed', active ? 'true' : 'false');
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

  renderSlotPips($('pactSlotPips'), pact.slotsTotal, pact.slotsExpended, 'Pact Magic slot', 'Pact slot', next => {
    pact.slotsExpended = next;
    renderPactMagicBar();
    refreshOpenSpellCastBars();
    setDirty(true, undefined, { immediate: true });
  });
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
  showUndoableNotice(
    `Cast ${spellName}${spentLabel ? ` ${spentLabel}` : ''}.` +
    (notes.length ? ` ${notes.join('. ')}.` : '')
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
    let drawerEl = null;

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
          if (drawerEl) drawerEl.classList.toggle('is-filtered-out', !nowMatch);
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
      showUndoableNotice(`Deleted "${removed}".`);
    });
    row.appendChild(del);

    container.appendChild(row);

    if (isExpanded) {
      drawerEl = buildSpellDetailDrawer({ lvl, idx, rowKey, sp, nameBtn, syncBadges, toggleExpand, focusNewIdx });
      drawerEl.classList.toggle('is-filtered-out', !isMatch);
      container.appendChild(drawerEl);
    }
  });
}

function buildSpellDetailDrawer({ lvl, idx, rowKey, sp, nameBtn, syncBadges, toggleExpand, focusNewIdx }) {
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
    const fieldId = `spell_${lvl}_${idx}_${key}`;
    const lbl = document.createElement('label');
    lbl.textContent = labelText;
    lbl.htmlFor = fieldId;
    const inp = document.createElement('input');
    inp.id = fieldId;
    inp.type = 'text';
    inp.value = sp[key] || '';
    inp.placeholder = placeholder;
    inp.addEventListener('input', () => {
      sp[key] = inp.value;
      if (key === 'name') {
        nameBtn.textContent = sp.name || (lvl === 0 ? 'Unnamed cantrip' : 'Unnamed spell');
        nameBtn.classList.toggle('empty', !sp.name);
      }
      if (key === 'materialCost') syncBadges();
      setDirty(true);
    });
    wrap.append(lbl, inp);
    return { wrap, inp };
  };

  const nameField = makeField('Spell Name', 'name', 'e.g. Shield', true);
  grid.append(
    nameField.wrap,
    makeField('School', 'school', 'Abjuration').wrap,
    makeField('Casting Time', 'castingTime', '1 reaction').wrap,
    makeField('Range', 'range', 'Self').wrap,
    makeField('Components', 'components', 'V, S').wrap,
    makeField('Duration', 'duration', '1 round', true).wrap,
    makeField('Material Cost', 'materialCost', 'e.g. 10 gp charcoal, incense', true).wrap
  );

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
  const descEditor = createClickToEditMarkdown({
    getValue: () => sp.description || '',
    setValue: v => { sp.description = v; },
    placeholder: 'Click to add a description...',
    inputPlaceholder: 'Full spell description (supports **bold**, *italic*, - lists)...',
    viewClass: 'spell-desc-view',
    rows: 4,
    focusOpen: true,
    escapeToBlur: true
  });
  descWrap.append(descLbl, descEditor.view, descEditor.textarea);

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
  if (focusNewIdx === idx) {
    requestAnimationFrame(() => nameField.inp.focus());
  }
  return drawer;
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

function syncEffectiveDisplay(baseInp, effEl, isModified, valueText, titleText) {
  if (!baseInp || !effEl) return;
  baseInp.classList.toggle('mod-base-hidden', isModified);
  effEl.classList.toggle('hidden', !isModified);
  if (isModified) {
    effEl.textContent = String(valueText);
    effEl.title = titleText;
  }
}

function syncDerivedButton(el, text, overridden, modified, titleText) {
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('overridden', Boolean(overridden));
  el.classList.toggle('mod-active', Boolean(modified));
  el.title = titleText;
}

function syncProfOverrideRow(kind, key, total, ovRaw, modified, breakdownText) {
  const ov = toNullableNum(ovRaw);
  const totalEl = $(`${kind}Total_${key}`);
  syncDerivedButton(totalEl, fmtMod(total), ov !== null, modified, `${breakdownText} — click to inspect or override`);
  const inp = $(`field${kind === 'save' ? 'Save' : 'Skill'}Override_${key}`);
  if (inp && document.activeElement !== inp) inp.value = ov !== null ? ov : '';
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
    const abModded = Boolean(d.abilityModified[a.key]);
    syncEffectiveDisplay(
      $(`score_${a.key}`), $(`scoreEffective_${a.key}`), abModded,
      d.effectiveAbilities[a.key], `${d.breakdowns.abilities[a.key].text} — click to inspect or edit base score`
    );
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
    syncProfOverrideRow(
      'save', a.key, d.savingThrows[a.key],
      state.character.savingThrowOverrides?.[a.key],
      d.saveModified[a.key], d.breakdowns.savingThrows[a.key].text
    );
  });

  SKILLS.forEach(s => {
    const rank = state.character.skills[s.key] || 0;
    const dot = $(`skillDot_${s.key}`);
    dot.dataset.level = String(rank);
    dot.textContent = rank === 2 ? '★' : rank === 1 ? '●' : '';
    syncProfOverrideRow(
      'skill', s.key, d.skills[s.key],
      state.character.skillOverrides?.[s.key],
      d.skillModified[s.key], d.breakdowns.skills[s.key].text
    );
  });

  syncDerivedButton($('pbDisplay'), fmtMod(d.pb), state.character.proficiencyBonusOverride !== null, d.pbModified, `${d.breakdowns.pb.text} — click to inspect or override`);
  syncDerivedButton($('passivePerceptionDisplay'), d.passivePerception, false, d.breakdowns.passivePerception.modified, `${d.breakdowns.passivePerception.text} — click for breakdown`);
  syncDerivedButton($('initDisplay'), fmtMod(d.initiative), state.character.combat.initiativeOverride !== null, d.initModified, `${d.breakdowns.initiative.text} — click to inspect or override`);

  syncEffectiveDisplay($('fieldAc'), $('acEffectiveDisplay'), Boolean(d.acModified), d.ac, `${d.breakdowns.ac.text} — click to inspect or edit base AC`);
  syncEffectiveDisplay($('fieldSpeed'), $('speedEffectiveDisplay'), Boolean(d.speedModified), d.speed, `${d.breakdowns.speed.text} — click to inspect or edit base Speed`);
  syncEffectiveDisplay($('fieldHpMax'), $('hpMaxEffectiveDisplay'), Boolean(d.hpMaxModified), d.hpMax, `${d.breakdowns.hpMax.text} — click to inspect or edit base HP Max`);

  const inspBtn = $('btnInspiration');
  inspBtn.setAttribute('aria-pressed', state.character.inspiration ? 'true' : 'false');
  inspBtn.textContent = state.character.inspiration ? '★' : '';

  document.querySelectorAll('[data-death-succ]').forEach(btn => {
    btn.classList.toggle('active', state.character.combat.deathSaves.successes >= Number(btn.dataset.deathSucc));
  });
  document.querySelectorAll('[data-death-fail]').forEach(btn => {
    btn.classList.toggle('active', state.character.combat.deathSaves.failures >= Number(btn.dataset.deathFail));
  });

  syncDerivedButton($('spellSaveDcDisplay'), d.spellSaveDc, state.character.spellcasting.saveDcOverride !== null, d.spellDcModified, `${d.breakdowns.spellSaveDc.text} — click to inspect or override`);
  syncDerivedButton($('spellAttackDisplay'), fmtMod(d.spellAttackBonus), state.character.spellcasting.attackBonusOverride !== null, d.spellAtkModified, `${d.breakdowns.spellAttackBonus.text} — click to inspect or override`);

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

function getSheetFieldBindings() {
  const toNonNegInt = v => Math.max(0, Math.round(toNum(v, 0)));
  return [
    { id: 'fieldName', el: $('fieldName'), get: c => c.name, set: (c, v) => { c.name = v; $('fieldNameP2').value = v; syncDocumentTitle(v); } },
    { id: 'fieldNameP2', el: $('fieldNameP2'), get: c => c.name, set: (c, v) => { c.name = v; $('fieldName').value = v; syncDocumentTitle(v); } },
    { id: 'fieldBackground', el: $('fieldBackground'), get: c => c.background, set: (c, v) => { c.background = v; } },
    { id: 'fieldPlayerName', el: $('fieldPlayerName'), get: c => c.playerName, set: (c, v) => { c.playerName = v; } },
    { id: 'fieldRace', el: $('fieldRace'), get: c => c.race, set: (c, v) => { c.race = v; } },
    { id: 'fieldAlignment', el: $('fieldAlignment'), get: c => c.alignment, set: (c, v) => { c.alignment = v; } },
    { id: 'fieldXp', el: $('fieldXp'), get: c => c.xp, set: (c, v) => { c.xp = toNonNegInt(v); }, recalc: true },
    { id: 'fieldOtherProficiencies', el: $('fieldOtherProficiencies'), get: c => c.otherProficiencies, set: (c, v) => { c.otherProficiencies = v; } },
    { id: 'fieldAc', el: $('fieldAc'), get: c => c.combat.ac, set: (c, v) => { c.combat.ac = Math.round(toNum(v, 10)); } },
    { id: 'fieldSpeed', el: $('fieldSpeed'), get: c => c.combat.speed, set: (c, v) => { c.combat.speed = v; } },
    { id: 'fieldHpMax', el: $('fieldHpMax'), get: c => c.combat.hpMax, set: (c, v) => { c.combat.hpMax = toNonNegInt(v); } },
    { id: 'fieldHpCurrent', el: $('fieldHpCurrent'), get: c => c.combat.hpCurrent, set: (c, v) => { c.combat.hpCurrent = Math.round(toNum(v, 0)); } },
    { id: 'fieldHpTemp', el: $('fieldHpTemp'), get: c => c.combat.hpTemp, set: (c, v) => { c.combat.hpTemp = toNonNegInt(v); } },
    { id: 'fieldHitDiceTotal', el: $('fieldHitDiceTotal'), get: c => c.combat.hitDiceTotal, set: (c, v) => { c.combat.hitDiceTotal = v; } },
    { id: 'fieldHitDiceCurrent', el: $('fieldHitDiceCurrent'), get: c => c.combat.hitDiceCurrent, set: (c, v) => { c.combat.hitDiceCurrent = v; } },
    { id: 'fieldAttacksNotes', el: $('fieldAttacksNotes'), get: c => c.attacksNotes, set: (c, v) => { c.attacksNotes = v; } },
    { id: 'fieldCp', el: $('fieldCp'), get: c => c.currency.cp, set: (c, v) => { c.currency.cp = toNonNegInt(v); }, recalc: true },
    { id: 'fieldSp', el: $('fieldSp'), get: c => c.currency.sp, set: (c, v) => { c.currency.sp = toNonNegInt(v); }, recalc: true },
    { id: 'fieldEp', el: $('fieldEp'), get: c => c.currency.ep, set: (c, v) => { c.currency.ep = toNonNegInt(v); }, recalc: true },
    { id: 'fieldGp', el: $('fieldGp'), get: c => c.currency.gp, set: (c, v) => { c.currency.gp = toNonNegInt(v); }, recalc: true },
    { id: 'fieldPp', el: $('fieldPp'), get: c => c.currency.pp, set: (c, v) => { c.currency.pp = toNonNegInt(v); }, recalc: true },
    { id: 'fieldEquipment', el: $('fieldEquipment'), get: c => c.equipment, set: (c, v) => { c.equipment = v; } },
    { id: 'fieldTraits', el: $('fieldTraits'), get: c => c.personality.traits, set: (c, v) => { c.personality.traits = v; } },
    { id: 'fieldIdeals', el: $('fieldIdeals'), get: c => c.personality.ideals, set: (c, v) => { c.personality.ideals = v; } },
    { id: 'fieldBonds', el: $('fieldBonds'), get: c => c.personality.bonds, set: (c, v) => { c.personality.bonds = v; } },
    { id: 'fieldFlaws', el: $('fieldFlaws'), get: c => c.personality.flaws, set: (c, v) => { c.personality.flaws = v; } },
    { id: 'fieldFeaturesAndTraits', el: $('fieldFeaturesAndTraits'), get: c => c.featuresAndTraits, set: (c, v) => { c.featuresAndTraits = v; } },
    { id: 'fieldAge', el: $('fieldAge'), get: c => c.details.age, set: (c, v) => { c.details.age = v; } },
    { id: 'fieldHeight', el: $('fieldHeight'), get: c => c.details.height, set: (c, v) => { c.details.height = v; } },
    { id: 'fieldWeight', el: $('fieldWeight'), get: c => c.details.weight, set: (c, v) => { c.details.weight = v; } },
    { id: 'fieldEyes', el: $('fieldEyes'), get: c => c.details.eyes, set: (c, v) => { c.details.eyes = v; } },
    { id: 'fieldSkin', el: $('fieldSkin'), get: c => c.details.skin, set: (c, v) => { c.details.skin = v; } },
    { id: 'fieldHair', el: $('fieldHair'), get: c => c.details.hair, set: (c, v) => { c.details.hair = v; } },
    { id: 'fieldAppearance', el: $('fieldAppearance'), get: c => c.details.appearance, set: (c, v) => { c.details.appearance = v; } },
    { id: 'fieldBackstory', el: $('fieldBackstory'), get: c => c.details.backstory, set: (c, v) => { c.details.backstory = v; } },
    { id: 'fieldAllies', el: $('fieldAllies'), get: c => c.details.allies, set: (c, v) => { c.details.allies = v; } },
    { id: 'fieldOrgName', el: $('fieldOrgName'), get: c => c.details.organizationName, set: (c, v) => { c.details.organizationName = v; } },
    { id: 'fieldAdditionalFeatures', el: $('fieldAdditionalFeatures'), get: c => c.details.additionalFeatures, set: (c, v) => { c.details.additionalFeatures = v; } },
    { id: 'fieldTreasure', el: $('fieldTreasure'), get: c => c.details.treasure, set: (c, v) => { c.details.treasure = v; } },
    { id: 'fieldSpellClass', el: $('fieldSpellClass'), get: c => c.spellcasting.className, set: (c, v) => { c.spellcasting.className = v; } }
  ];
}

function populateSheetInputs() {
  getSheetFieldBindings().forEach(({ el, get }) => {
    if (el) el.value = get(state.character);
  });
  $('fieldPbOverride').value = state.character.proficiencyBonusOverride ?? '';
  ABILITIES.forEach(a => {
    $(`score_${a.key}`).value = state.character.abilities[a.key];
  });
  $('fieldInitOverride').value = state.character.combat.initiativeOverride ?? '';
  renderDetailImages();

  closeAllInlineOverrides();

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

function setSheetChromeVisible(isSheet) {
  state.guideOpen = false;
  $('guideView').classList.add('hidden');
  $('startScreen').classList.toggle('hidden', isSheet);
  $('sheetContainer').classList.toggle('hidden', !isSheet);
  ['pageTabs', 'btnUndo', 'btnRedo', 'btnDiceDrawer', 'btnRestModal'].forEach(id => {
    $(id).classList.toggle('hidden', !isSheet);
  });
  $('btnStartTopLoad').classList.toggle('hidden', isSheet);
  $('fileMenu').classList.add('hidden');
  $('btnFileMenu').setAttribute('aria-expanded', 'false');
  showStartError('');
}

function showSheetView(preservePage = false) {
  document.body.classList.add('is-sheet-view');
  applyLayoutMode();
  setSheetChromeVisible(true);
  $('fileMenuWrap').classList.remove('hidden');
  if (!preservePage) setActivePage(1);
  populateSheetInputs();
  updateFileBadge();
  updateUndoRedoButtons();
  renderPartySwitcherBar();
  renderReadOnlyBanner();
  syncDocumentTitle(state.character.name);
}

function showStartScreen(openCreateForm = false) {
  document.body.classList.remove('is-sheet-view');
  setSheetChromeVisible(false);
  setDiceDrawerOpen(false);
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
  closeConflictModal();
  updateUndoRedoButtons();
  $('startChoiceView').classList.toggle('hidden', openCreateForm);
  $('createCharacterForm').classList.toggle('hidden', !openCreateForm);
  syncDocumentTitle('');
}

export {
  buildStaticSheetLists, createClickToEditMarkdown, getSheetFieldBindings,
  renderMirrorDiv, syncPrintMirrors,
  initMarkdownFields, renderAttacks, renderClassRows,
  buildSpellbookShell, renderSpellSlotPips, refreshOpenSpellCastBars,
  updatePreparedSummaryUI, updateSpellFilterUI, renderPactMagicBar,
  renderSpellLevel, resetSpellUiState, renderAllSpellLevels,
  updateDerivedDOM, closeAllProfOverrides, closeHpHelper, closeAllInlineOverrides,
  populateSheetInputs, showSheetView, showStartScreen
};
