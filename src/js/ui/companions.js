import { ABILITIES, COMPANION_KINDS } from '../constants.js';
import { $, fmtMod, toNum } from '../utils.js';
import { isBlankCompanionEntry } from '../model.js';
import { state, editingCompanionTraits, pendingNewEntries } from '../state.js';
import { setDirty, showUndoableNotice, syncDirtyAfterPrune } from './core.js';
import { modeOverrideFromEvent, rollD20Check } from './modals.js';
import { createClickToEditMarkdown } from './markdown-editor.js';

function makeCompanionInput(type, value, ariaLabel, { className = '', placeholder = '', min = null, max = null, onInput } = {}) {
  const inp = document.createElement('input');
  inp.type = type;
  if (className) inp.className = className;
  if (min !== null) inp.min = String(min);
  if (max !== null) inp.max = String(max);
  if (placeholder) inp.placeholder = placeholder;
  inp.value = String(value);
  if (ariaLabel) inp.setAttribute('aria-label', ariaLabel);
  if (onInput) inp.addEventListener('input', () => onInput(inp));
  return inp;
}

function makeCompanionVital(labelText, child) {
  const wrap = document.createElement('div');
  wrap.className = 'comp-vital';
  const lbl = document.createElement('span');
  lbl.className = 'comp-vital-label';
  lbl.textContent = labelText;
  wrap.append(lbl, child);
  return wrap;
}

function renderCompanions() {
  if (!state.character) return;
  const page4 = $('page4View');
  const grid = $('companionsGrid');
  const empty = $('companionsEmpty');
  if (!page4 || !grid || !empty) return;

  const items = Array.isArray(state.character.companions) ? state.character.companions : [];
  page4.classList.toggle('is-empty', items.length === 0);
  empty.classList.toggle('hidden', items.length > 0);
  grid.innerHTML = '';

  items.forEach((comp, idx) => {
    const card = document.createElement('div');
    card.className = 'comp-card';

    // Header
    const head = document.createElement('div');
    head.className = 'comp-head';
    const label = comp.name || 'Companion';
    const nameInp = makeCompanionInput('text', comp.name, `Companion ${idx + 1} name`, {
      className: 'comp-name-input',
      placeholder: 'Companion name',
      onInput: inp => { comp.name = inp.value; setDirty(true); }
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
      showUndoableNotice(`Deleted "${removed}".`);
    });
    head.append(nameInp, kindSel, delBtn);

    const typeInp = makeCompanionInput('text', comp.creatureType, `${label} type and CR`, {
      className: 'comp-type-input',
      placeholder: 'Size, type (CR)',
      onInput: inp => { comp.creatureType = inp.value; setDirty(true); }
    });

    // Vitals (AC, HP cur/max with steppers, Speed)
    const vitals = document.createElement('div');
    vitals.className = 'comp-vitals';

    const acInp = makeCompanionInput('number', comp.ac, `${label} AC`, {
      min: 0,
      onInput: inp => { comp.ac = Math.max(0, Math.round(toNum(inp.value, 10))); setDirty(true); }
    });

    const hpRow = document.createElement('div');
    hpRow.className = 'comp-hp-row';
    const minusBtn = document.createElement('button');
    minusBtn.type = 'button';
    minusBtn.className = 'comp-hp-step no-print';
    minusBtn.textContent = '−';
    minusBtn.setAttribute('aria-label', `Damage ${comp.name || 'companion'} 1 HP`);
    const hpCurInp = makeCompanionInput('number', comp.hpCurrent, `${label} current HP`, {
      min: 0,
      onInput: inp => { comp.hpCurrent = Math.max(0, Math.round(toNum(inp.value, 0))); setDirty(true); }
    });
    const slash = document.createElement('span');
    slash.textContent = '/';
    slash.style.fontSize = '11px';
    slash.style.color = 'var(--text-muted)';
    const hpMaxInp = makeCompanionInput('number', comp.hpMax, `${label} max HP`, {
      min: 0,
      onInput: inp => { comp.hpMax = Math.max(0, Math.round(toNum(inp.value, 0))); setDirty(true); }
    });
    const plusBtn = document.createElement('button');
    plusBtn.type = 'button';
    plusBtn.className = 'comp-hp-step no-print';
    plusBtn.textContent = '+';
    plusBtn.setAttribute('aria-label', `Heal ${comp.name || 'companion'} 1 HP`);

    const stepHp = delta => {
      const raw = comp.hpCurrent + delta;
      comp.hpCurrent = delta > 0 && comp.hpMax > 0 ? Math.min(comp.hpMax, raw) : Math.max(0, raw);
      hpCurInp.value = String(comp.hpCurrent);
      setDirty(true, undefined, { immediate: true });
    };
    minusBtn.addEventListener('click', () => stepHp(-1));
    plusBtn.addEventListener('click', () => stepHp(1));
    hpRow.append(minusBtn, hpCurInp, slash, hpMaxInp, plusBtn);

    const spdInp = makeCompanionInput('text', comp.speed, `${label} speed`, {
      onInput: inp => { comp.speed = inp.value; setDirty(true); }
    });

    vitals.append(
      makeCompanionVital('AC', acInp),
      makeCompanionVital('HP (Current / Max)', hpRow),
      makeCompanionVital('Speed', spdInp)
    );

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
      modBtn.addEventListener('click', e => {
        const mod = Math.floor((comp.abilities[a.key] - 10) / 2);
        rollD20Check(`${comp.name || 'Companion'} — ${a.name}`, mod, { modeOverride: modeOverrideFromEvent(e) });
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
      const metaId = `comp_${comp.id}_${key}`;
      const ml = document.createElement('label');
      ml.textContent = label;
      ml.htmlFor = metaId;
      const mi = document.createElement('input');
      mi.id = metaId;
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

    const traitsEditor = createClickToEditMarkdown({
      getValue: () => comp.traits || '',
      setValue: v => { comp.traits = v; },
      placeholder: 'Click to add traits, attacks, or notes (Markdown supported)',
      inputPlaceholder: '- **Bite:** Melee +4 to hit, **2d4+2 piercing**',
      viewClass: 'comp-traits-rendered',
      textareaClass: 'comp-traits-ta no-print',
      escapeToBlur: true,
      isEditing: () => editingCompanionTraits.has(comp.id),
      setEditing: on => {
        if (on) editingCompanionTraits.add(comp.id);
        else editingCompanionTraits.delete(comp.id);
      }
    });

    traitsBox.append(traitsHead, traitsEditor.view, traitsEditor.textarea);

    card.append(head, typeInp, vitals, abGrid, meta, traitsBox);
    grid.appendChild(card);
  });
}


function pruneBlankPendingCompanions() {
  const items = state.character?.companions;
  if (!Array.isArray(items) || items.length === 0) return false;
  const removedIds = [];
  state.character.companions = items.filter(c => {
    if (pendingNewEntries.has(c) && isBlankCompanionEntry(c)) {
      removedIds.push(c.id);
      return false;
    }
    return true;
  });
  if (removedIds.length === 0) return false;
  removedIds.forEach(id => editingCompanionTraits.delete(id));
  renderCompanions();
  syncDirtyAfterPrune();
  return true;
}

export { renderCompanions, pruneBlankPendingCompanions };
