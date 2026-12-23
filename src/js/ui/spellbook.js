import { $, isPlainObject } from '../utils.js';
import { computePreparedSummary, matchesSpellFilter, getAvailableCastSlots, isBlankSpellEntry } from '../model.js';
import { state, expandedSpells, openSpellCastUpdaters, spellFilterState, pendingNewEntries } from '../state.js';
import { setDirty, showNotice, showUndoableNotice, syncDirtyAfterPrune } from './core.js';
import { createClickToEditMarkdown } from './markdown-editor.js';
import { renderStatusUI } from './modals.js';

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

  if (sp.materialConsumed) {
    const mCost = String(sp.materialCost || '').trim();
    notes.push(mCost ? `Consumed: ${mCost}` : 'Consumes material component');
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
      if (expandedSpells.has(rowKey)) {
        if (isBlankSpellEntry(sp)) {
          removeSpellAtIndex(lvl, idx);
          renderSpellLevel(lvl);
          updatePreparedSummaryUI();
          updateSpellFilterUI();
          syncDirtyAfterPrune();
          return;
        }
        expandedSpells.delete(rowKey);
      } else {
        expandedSpells.add(rowKey);
      }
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
      const mConsumed = Boolean(sp.materialConsumed);
      if (mCost || mConsumed) {
        const b = document.createElement('span');
        b.className = `spell-badge badge-m${mConsumed ? ' is-consumed' : ''} no-print`;
        if (mCost && mConsumed) {
          b.textContent = '$×';
          b.title = `Consumes component on cast: ${mCost}`;
        } else if (mConsumed) {
          b.textContent = 'M×';
          b.title = 'Consumes material component on cast';
        } else {
          b.textContent = '$';
          b.title = `Requires costly component (reusable): ${mCost}`;
        }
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
    makeField('Costly Material', 'materialCost', 'e.g. 100 gp pearl, 300 gp diamonds', true).wrap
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
  flagsRow.append(
    makeFlag('Ritual (R)', 'ritual'),
    makeFlag('Concentration (C)', 'concentration'),
    makeFlag('Consumes Material', 'materialConsumed')
  );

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
}

function removeSpellAtIndex(lvl, idx) {
  const list = lvl === 0
    ? state.character.spellcasting.cantrips
    : state.character.spellcasting.levels[String(lvl)]?.spells;
  if (!Array.isArray(list) || idx < 0 || idx >= list.length) return;
  list.splice(idx, 1);
  const nextExpanded = new Set();
  const prefix = `${lvl}:`;
  for (const key of expandedSpells) {
    if (!key.startsWith(prefix)) { nextExpanded.add(key); continue; }
    const k = Number(key.slice(prefix.length));
    if (k < idx) nextExpanded.add(key);
    else if (k > idx) nextExpanded.add(`${lvl}:${k - 1}`);
  }
  expandedSpells.clear();
  nextExpanded.forEach(k => expandedSpells.add(k));
}

function pruneBlankSpells() {
  if (!state.character?.spellcasting) return false;
  let removedAny = false;
  for (let lvl = 0; lvl <= 9; lvl++) {
    const list = lvl === 0
      ? state.character.spellcasting.cantrips
      : state.character.spellcasting.levels[String(lvl)]?.spells;
    if (!Array.isArray(list)) continue;
    let lvlChanged = false;
    for (let idx = list.length - 1; idx >= 0; idx--) {
      const sp = list[idx];
      if (isBlankSpellEntry(sp) && (pendingNewEntries.has(sp) || expandedSpells.has(`${lvl}:${idx}`))) {
        removeSpellAtIndex(lvl, idx);
        lvlChanged = true;
        removedAny = true;
      }
    }
    if (lvlChanged) renderSpellLevel(lvl);
  }
  if (removedAny) {
    updatePreparedSummaryUI();
    updateSpellFilterUI();
    syncDirtyAfterPrune();
  }
  return removedAny;
}

function renderAllSpellLevels() {
  for (let lvl = 0; lvl <= 9; lvl++) renderSpellLevel(lvl);
  updatePreparedSummaryUI();
  updateSpellFilterUI();
  renderPactMagicBar();
}

export {
  buildSpellbookShell, renderSpellSlotPips, refreshOpenSpellCastBars,
  updatePreparedSummaryUI, updateSpellFilterUI, renderPactMagicBar,
  renderSpellLevel, resetSpellUiState, renderAllSpellLevels, pruneBlankSpells
};
