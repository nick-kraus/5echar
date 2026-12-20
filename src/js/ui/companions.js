import { ABILITIES, COMPANION_KINDS } from '../constants.js';
import { $, fmtMod, toNum } from '../utils.js';
import { normalizeCompanionEntry, makeUniqueCompanionId } from '../rules.js';
import { renderMarkdown, toggleMarkdownTaskLine } from '../markdown.js';
import { state, editingCompanionTraits } from '../state.js';
import { setDirty, showNotice } from './core.js';
import { renderMirrorDiv } from './sheet.js';
import { rollD20Check } from './modals.js';
import { openNoteByWikilink } from './notes-ui.js';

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


export { renderCompanions };
