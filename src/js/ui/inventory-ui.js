import { INVENTORY_CATEGORIES } from '../constants.js';
import { $, escHtml, toNum } from '../utils.js';
import {
  normalizeInventory, normalizeWeight, formatWeight, computeInventorySummary,
  filterInventoryItems, hasPrintableInventory
} from '../inventory.js';
import { computeDerived } from '../derived.js';
import { renderMarkdown, toggleMarkdownTaskLine } from '../markdown.js';
import {
  state, inventoryFilterState, expandedInventoryIds, editingInventoryNotes
} from '../state.js';
import { setDirty, showNotice } from './core.js';
import { openNoteByWikilink } from './notes-ui.js';

function ensureInventoryState() {
  if (!state.character) return null;
  if (!state.character.inventory || typeof state.character.inventory !== 'object') {
    state.character.inventory = normalizeInventory({});
  }
  if (!Array.isArray(state.character.inventory.items)) {
    state.character.inventory.items = [];
  }
  return state.character.inventory;
}

function resetInventoryUiState() {
  inventoryFilterState.query = '';
  inventoryFilterState.category = 'all';
  inventoryFilterState.filter = 'all';
  expandedInventoryIds.clear();
  editingInventoryNotes.clear();
  const searchInp = $('inventorySearchInput');
  if (searchInp) searchInp.value = '';
  const clearBtn = $('btnClearInventorySearch');
  if (clearBtn) clearBtn.classList.add('hidden');
  const catSel = $('inventoryCategoryFilter');
  if (catSel) catSel.value = 'all';
  document.querySelectorAll('[data-inv-filter]').forEach(btn => {
    const active = btn.dataset.invFilter === 'all';
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}

function populateCategoryFilter() {
  const catSel = $('inventoryCategoryFilter');
  if (!catSel || catSel.options.length > 1) return;
  INVENTORY_CATEGORIES.forEach(cat => {
    const opt = document.createElement('option');
    opt.value = cat;
    opt.textContent = cat;
    catSel.appendChild(opt);
  });
}

function updateInventoryFilterButtons() {
  const clearBtn = $('btnClearInventorySearch');
  if (clearBtn) clearBtn.classList.toggle('hidden', !inventoryFilterState.query);
  const catSel = $('inventoryCategoryFilter');
  if (catSel && catSel.value !== inventoryFilterState.category) {
    catSel.value = inventoryFilterState.category;
  }
  document.querySelectorAll('[data-inv-filter]').forEach(btn => {
    const active = btn.dataset.invFilter === inventoryFilterState.filter;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}

function renderInventorySummary() {
  if (!state.character) return;
  const inv = ensureInventoryState();
  const derived = computeDerived(state.character);
  const summary = computeInventorySummary(inv, state.character.currency, derived.effectiveAbilities.str);

  const countBadge = $('invCountBadge');
  if (countBadge) {
    countBadge.textContent = summary.itemCount === 1 ? '1 item' : `${summary.itemCount} items`;
  }

  const attuneBadge = $('invAttuneBadge');
  if (attuneBadge) {
    attuneBadge.textContent = `Attuned: ${summary.attunedCount} / 3`;
    attuneBadge.classList.toggle('is-over', summary.attunementOverLimit);
    attuneBadge.classList.toggle('hidden', summary.attunedCount === 0);
    attuneBadge.title = summary.attunementOverLimit
      ? 'Exceeds standard 5e limit of 3 attuned magic items'
      : 'Magic items currently attuned (standard 5e limit is 3)';
  }

  const trackToggle = $('toggleTrackEncumbrance');
  if (trackToggle) trackToggle.checked = Boolean(inv.trackEncumbrance);

  const tableWrap = $('inventoryTableWrap');
  if (tableWrap) tableWrap.classList.toggle('is-weight-hidden', !inv.trackEncumbrance);

  const encPanel = $('encumbrancePanel');
  if (encPanel) encPanel.classList.toggle('hidden', !inv.trackEncumbrance);

  if (inv.trackEncumbrance) {
    const carryText = $('invCarryText');
    if (carryText) {
      carryText.textContent = `${summary.totalWeight} / ${summary.carryCapacity} lb`;
    }
    const unwtHint = $('invUnweightedHint');
    if (unwtHint) {
      unwtHint.textContent = summary.unweightedCount > 0
        ? `(${summary.unweightedCount} unweighted)`
        : '';
      unwtHint.classList.toggle('hidden', summary.unweightedCount === 0);
    }
    const encBadge = $('invEncumbranceBadge');
    if (encBadge) {
      encBadge.textContent = summary.encumbranceLabel;
      encBadge.className = 'inv-enc-badge';
      if (summary.encumbranceStatus === 'none') {
        encBadge.classList.add('hidden');
      } else {
        encBadge.classList.add(`is-${summary.encumbranceStatus}`);
      }
    }
    const pushText = $('invPushDragText');
    if (pushText) {
      pushText.textContent = `Push/Drag/Lift: ${summary.pushDragLift} lb (STR ${Math.max(1, Math.round(toNum(derived.effectiveAbilities.str, 10)))})`;
    }
    const fill = $('invEncumbranceFill');
    if (fill) {
      fill.style.width = `${summary.pct}%`;
      fill.className = 'inv-bar-fill';
      if (summary.encumbranceStatus !== 'none') {
        fill.classList.add(`is-${summary.encumbranceStatus}`);
      }
    }
    const markers = $('invVariantMarkers');
    if (markers) markers.classList.toggle('hidden', !inv.variantEncumbrance);

    const varToggle = $('toggleVariantEncumbrance');
    if (varToggle) varToggle.checked = Boolean(inv.variantEncumbrance);

    const coinToggle = $('toggleCoinWeight');
    if (coinToggle) coinToggle.checked = Boolean(inv.countCoinWeight);

    const coinHint = $('invCoinWeightHint');
    if (coinHint) {
      coinHint.textContent = inv.countCoinWeight
        ? `(${summary.coinCount} coins = ${summary.coinWeight} lb)`
        : `(${summary.coinCount} coins)`;
    }
  }
}

function renderInventoryPrintView() {
  const container = $('inventoryPrintView');
  if (!container || !state.character) return;
  const inv = ensureInventoryState();
  if (!hasPrintableInventory(inv)) {
    container.innerHTML = '';
    return;
  }

  const derived = computeDerived(state.character);
  const summary = computeInventorySummary(inv, state.character.currency, derived.effectiveAbilities.str);
  const showWeight = Boolean(inv.trackEncumbrance);

  const metaParts = [
    summary.itemCount === 1 ? '1 item' : `${summary.itemCount} items`
  ];
  if (summary.attunedCount > 0) {
    metaParts.push(`Attuned: ${summary.attunedCount}/3${summary.attunementOverLimit ? ' (over limit)' : ''}`);
  }
  if (showWeight) {
    let wtMeta = `Carried: ${summary.totalWeight} / ${summary.carryCapacity} lb`;
    if (inv.countCoinWeight) wtMeta += ` (incl. ${summary.coinWeight} lb coins)`;
    if (summary.unweightedCount > 0) wtMeta += ` (${summary.unweightedCount} unweighted)`;
    if (summary.encumbranceLabel) wtMeta += ` · ${summary.encumbranceLabel}`;
    metaParts.push(wtMeta);
  }

  const rowsHtml = inv.items.map(item => {
    const name = escHtml(item.name.trim() || 'Unnamed Item');
    const flags = [];
    if (item.equipped) flags.push('<span class="inv-print-flag">Equipped</span>');
    if (item.attuned) flags.push('<span class="inv-print-flag is-attuned">Attuned</span>');
    const unitWt = item.weight === null ? '—' : `${formatWeight(item.weight)}`;
    const totalWt = item.weight === null ? '—' : `${formatWeight(item.weight * item.quantity)}`;
    const wtCell = item.weight === null
      ? '—'
      : (item.quantity === 1 ? `${unitWt} lb` : `${totalWt} lb (${unitWt} ea)`);
    const notesRow = item.notes && item.notes.trim()
      ? `<tr class="inv-print-notes-row"><td colspan="${showWeight ? 5 : 4}"><div class="inv-print-notes">${renderMarkdown(item.notes)}</div></td></tr>`
      : '';
    return `
      <tr>
        <td class="inv-print-name-cell"><strong>${name}</strong>${flags.length ? ' ' + flags.join(' ') : ''}</td>
        <td class="inv-print-num">${item.quantity}</td>
        ${showWeight ? `<td class="inv-print-num">${wtCell}</td>` : ''}
        <td>${escHtml(item.category)}</td>
        <td>${escHtml(item.value || '—')}</td>
      </tr>
      ${notesRow}
    `;
  }).join('');

  container.innerHTML = `
    <div class="inv-print-title">Equipment &amp; Inventory</div>
    <div class="inv-print-meta">${escHtml(metaParts.join(' · '))}</div>
    ${inv.items.length > 0 ? `
      <table class="inv-print-table">
        <thead>
          <tr>
            <th>Item</th>
            <th class="inv-print-num">Qty</th>
            ${showWeight ? '<th class="inv-print-num">Weight</th>' : ''}
            <th>Category</th>
            <th>Value</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    ` : '<p class="inv-print-empty">No items recorded.</p>'}
  `;
}

function renderInventory({ focusItemId = null } = {}) {
  if (!state.character) return;
  const page6 = $('page6View');
  const empty = $('inventoryEmpty');
  const filterBar = $('inventoryFilterBar');
  const tableWrap = $('inventoryTableWrap');
  const listEl = $('inventoryList');
  const syncBtn = $('btnSyncEquipmentP1');
  if (!page6 || !empty || !filterBar || !tableWrap || !listEl) return;

  populateCategoryFilter();
  updateInventoryFilterButtons();

  const inv = ensureInventoryState();
  const items = inv.items;

  page6.classList.toggle('is-empty', !hasPrintableInventory(inv));
  empty.classList.toggle('hidden', items.length > 0);
  filterBar.classList.toggle('hidden', items.length === 0);
  tableWrap.classList.toggle('hidden', items.length === 0);
  if (syncBtn) syncBtn.disabled = items.length === 0;

  const isFiltered = Boolean(inventoryFilterState.query.trim())
    || inventoryFilterState.category !== 'all'
    || inventoryFilterState.filter !== 'all';

  const visible = filterInventoryItems(items, inventoryFilterState);
  const countEl = $('inventoryFilterCount');
  if (countEl) {
    countEl.textContent = isFiltered
      ? `${visible.length} of ${items.length}`
      : '';
  }

  listEl.innerHTML = '';

  if (items.length > 0 && visible.length === 0) {
    const noMatch = document.createElement('div');
    noMatch.className = 'inv-no-match';
    noMatch.textContent = 'No items match your search or filters.';
    listEl.appendChild(noMatch);
  } else {
    visible.forEach(item => {
      const idx = items.indexOf(item);
      const wrap = document.createElement('div');
      wrap.className = 'inv-item';
      wrap.dataset.itemId = item.id;

      const row = document.createElement('div');
      row.className = 'inv-row';

      // Equipped toggle
      const eqCell = document.createElement('div');
      eqCell.className = 'inv-col inv-col-eq';
      const eqInp = document.createElement('input');
      eqInp.type = 'checkbox';
      eqInp.className = 'inv-eq-cb';
      eqInp.checked = Boolean(item.equipped);
      eqInp.title = 'Equipped';
      eqInp.setAttribute('aria-label', `${item.name || 'Item'} equipped`);
      eqInp.addEventListener('change', () => {
        item.equipped = eqInp.checked;
        renderInventorySummary();
        renderInventoryPrintView();
        setDirty(true, undefined, { immediate: true });
      });
      eqCell.appendChild(eqInp);

      // Name input
      const nameCell = document.createElement('div');
      nameCell.className = 'inv-col inv-col-name';
      const nameInp = document.createElement('input');
      nameInp.type = 'text';
      nameInp.className = 'inv-name-input';
      nameInp.value = item.name;
      nameInp.placeholder = 'Item name';
      nameInp.setAttribute('aria-label', 'Item name');
      nameInp.addEventListener('input', () => {
        item.name = nameInp.value;
        renderInventoryPrintView();
        setDirty(true);
      });
      nameCell.appendChild(nameInp);

      // Quantity input
      const qtyCell = document.createElement('div');
      qtyCell.className = 'inv-col inv-col-qty';
      const qtyInp = document.createElement('input');
      qtyInp.type = 'number';
      qtyInp.className = 'inv-qty-input';
      qtyInp.min = '0';
      qtyInp.step = '1';
      qtyInp.value = String(item.quantity);
      qtyInp.setAttribute('aria-label', `${item.name || 'Item'} quantity`);
      qtyInp.addEventListener('input', () => {
        item.quantity = Math.max(0, Math.round(toNum(qtyInp.value, 0)));
        renderInventorySummary();
        renderInventoryPrintView();
        setDirty(true);
      });
      qtyInp.addEventListener('change', () => {
        qtyInp.value = String(item.quantity);
      });
      qtyCell.appendChild(qtyInp);

      // Optional unit weight (hidden when Track Weight is OFF)
      const wtCell = document.createElement('div');
      wtCell.className = 'inv-col inv-col-wt';
      const wtInp = document.createElement('input');
      wtInp.type = 'number';
      wtInp.className = 'inv-wt-input';
      wtInp.min = '0';
      wtInp.step = '0.01';
      wtInp.placeholder = '—';
      wtInp.value = item.weight === null ? '' : String(item.weight);
      wtInp.title = 'Unit weight in lb (optional — leave blank to ignore)';
      wtInp.setAttribute('aria-label', `${item.name || 'Item'} unit weight in lb`);
      wtInp.addEventListener('input', () => {
        item.weight = normalizeWeight(wtInp.value);
        renderInventorySummary();
        renderInventoryPrintView();
        setDirty(true);
      });
      wtInp.addEventListener('change', () => {
        wtInp.value = item.weight === null ? '' : String(item.weight);
      });
      wtCell.appendChild(wtInp);

      // Category select
      const catCell = document.createElement('div');
      catCell.className = 'inv-col inv-col-cat';
      const catSel = document.createElement('select');
      catSel.className = 'inv-cat-select';
      catSel.setAttribute('aria-label', `${item.name || 'Item'} category`);
      catSel.innerHTML = INVENTORY_CATEGORIES.map(c =>
        `<option value="${escHtml(c)}"${item.category === c ? ' selected' : ''}>${escHtml(c)}</option>`
      ).join('');
      catSel.addEventListener('change', () => {
        item.category = catSel.value;
        renderInventoryPrintView();
        setDirty(true, undefined, { immediate: true });
      });
      catCell.appendChild(catSel);

      // Value input
      const valCell = document.createElement('div');
      valCell.className = 'inv-col inv-col-val';
      const valInp = document.createElement('input');
      valInp.type = 'text';
      valInp.className = 'inv-val-input';
      valInp.value = item.value;
      valInp.placeholder = 'Value';
      valInp.setAttribute('aria-label', `${item.name || 'Item'} value`);
      valInp.addEventListener('input', () => {
        item.value = valInp.value;
        renderInventoryPrintView();
        setDirty(true);
      });
      valCell.appendChild(valInp);

      // Actions: Attune, Notes toggle, Move Up/Down, Delete
      const actCell = document.createElement('div');
      actCell.className = 'inv-col inv-col-act';

      const attBtn = document.createElement('button');
      attBtn.type = 'button';
      attBtn.className = `inv-icon-btn inv-att-btn${item.attuned ? ' is-attuned' : ''}`;
      attBtn.textContent = '✦';
      attBtn.title = item.attuned ? 'Attuned (click to unattune)' : 'Attune to magic item';
      attBtn.setAttribute('aria-label', `${item.name || 'Item'} attuned`);
      attBtn.setAttribute('aria-pressed', item.attuned ? 'true' : 'false');
      attBtn.addEventListener('click', () => {
        item.attuned = !item.attuned;
        attBtn.classList.toggle('is-attuned', item.attuned);
        attBtn.setAttribute('aria-pressed', item.attuned ? 'true' : 'false');
        attBtn.title = item.attuned ? 'Attuned (click to unattune)' : 'Attune to magic item';
        renderInventorySummary();
        renderInventoryPrintView();
        setDirty(true, undefined, { immediate: true });
      });

      const isExpanded = expandedInventoryIds.has(item.id);
      const notesBtn = document.createElement('button');
      notesBtn.type = 'button';
      notesBtn.className = `inv-icon-btn inv-notes-btn${isExpanded ? ' is-open' : ''}${item.notes && item.notes.trim() ? ' has-notes' : ''}`;
      notesBtn.textContent = '≡';
      notesBtn.title = isExpanded ? 'Hide notes' : 'Show/edit item notes';
      notesBtn.setAttribute('aria-label', `${item.name || 'Item'} notes`);
      notesBtn.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
      notesBtn.addEventListener('click', () => {
        if (expandedInventoryIds.has(item.id)) {
          expandedInventoryIds.delete(item.id);
          editingInventoryNotes.delete(item.id);
        } else {
          expandedInventoryIds.add(item.id);
        }
        renderInventory();
      });

      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'inv-icon-btn inv-move-btn';
      upBtn.textContent = '↑';
      upBtn.disabled = isFiltered || idx <= 0;
      upBtn.title = isFiltered ? 'Clear filters to reorder' : 'Move item up';
      upBtn.setAttribute('aria-label', `Move ${item.name || 'item'} up`);
      upBtn.addEventListener('click', () => {
        if (idx <= 0) return;
        const tmp = items[idx - 1];
        items[idx - 1] = items[idx];
        items[idx] = tmp;
        renderInventory();
        setDirty(true, undefined, { immediate: true });
      });

      const downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'inv-icon-btn inv-move-btn';
      downBtn.textContent = '↓';
      downBtn.disabled = isFiltered || idx >= items.length - 1;
      downBtn.title = isFiltered ? 'Clear filters to reorder' : 'Move item down';
      downBtn.setAttribute('aria-label', `Move ${item.name || 'item'} down`);
      downBtn.addEventListener('click', () => {
        if (idx < 0 || idx >= items.length - 1) return;
        const tmp = items[idx + 1];
        items[idx + 1] = items[idx];
        items[idx] = tmp;
        renderInventory();
        setDirty(true, undefined, { immediate: true });
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'attack-del inv-del-btn';
      delBtn.textContent = '×';
      delBtn.title = 'Remove item';
      delBtn.setAttribute('aria-label', `Remove ${item.name || 'item'}`);
      delBtn.addEventListener('click', () => {
        const removed = (item.name || '').trim() || 'Item';
        expandedInventoryIds.delete(item.id);
        editingInventoryNotes.delete(item.id);
        items.splice(idx, 1);
        renderInventory();
        setDirty(true, undefined, { immediate: true });
        showNotice(`Deleted "${removed}". (Undo available)`, 'info');
      });

      actCell.append(attBtn, notesBtn, upBtn, downBtn, delBtn);
      row.append(eqCell, nameCell, qtyCell, wtCell, catCell, valCell, actCell);
      wrap.appendChild(row);

      if (isExpanded) {
        const drawer = document.createElement('div');
        drawer.className = 'inv-notes-drawer';

        const notesHead = document.createElement('div');
        notesHead.className = 'inv-notes-head';
        notesHead.innerHTML = '<span><strong>Notes / Properties</strong></span><span>Click to edit (Markdown)</span>';

        const notesDiv = document.createElement('div');
        notesDiv.className = 'inv-notes-rendered';
        const renderNotesHtml = () => {
          notesDiv.innerHTML = item.notes && item.notes.trim()
            ? renderMarkdown(item.notes)
            : '<span class="md-placeholder">Click to add properties, charges, or notes…</span>';
        };
        renderNotesHtml();

        const notesTa = document.createElement('textarea');
        notesTa.className = 'inv-notes-ta';
        notesTa.rows = 3;
        notesTa.value = item.notes || '';
        notesTa.placeholder = 'Properties, charges, origin, or Markdown notes…';
        notesTa.setAttribute('aria-label', `${item.name || 'Item'} notes`);

        const isEditing = editingInventoryNotes.has(item.id);
        notesDiv.classList.toggle('hidden', isEditing);
        notesTa.classList.toggle('hidden', !isEditing);

        notesDiv.addEventListener('click', e => {
          const cb = e.target.closest('input.md-task-cb');
          if (cb) {
            e.preventDefault();
            e.stopPropagation();
            const taskIdx = Number(cb.dataset.taskIndex);
            const updated = toggleMarkdownTaskLine(item.notes || '', taskIdx);
            if (updated !== item.notes) {
              item.notes = updated;
              notesTa.value = updated;
              renderNotesHtml();
              renderInventoryPrintView();
              setDirty(true, undefined, { immediate: true });
            }
            return;
          }
          const linkBtn = e.target.closest('.md-wikilink');
          if (linkBtn) {
            e.preventDefault();
            e.stopPropagation();
            openNoteByWikilink(linkBtn.dataset.wikilink || linkBtn.textContent);
            return;
          }
          if (e.target.closest('a')) return;
          editingInventoryNotes.add(item.id);
          notesDiv.classList.add('hidden');
          notesTa.classList.remove('hidden');
          notesTa.focus();
        });

        notesTa.addEventListener('input', () => {
          item.notes = notesTa.value;
          notesBtn.classList.toggle('has-notes', Boolean(item.notes && item.notes.trim()));
          renderInventoryPrintView();
          setDirty(true);
        });
        notesTa.addEventListener('keydown', e => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            notesTa.blur();
          }
        });
        notesTa.addEventListener('blur', () => {
          editingInventoryNotes.delete(item.id);
          renderNotesHtml();
          notesTa.classList.add('hidden');
          notesDiv.classList.remove('hidden');
        });

        drawer.append(notesHead, notesDiv, notesTa);
        wrap.appendChild(drawer);
      }

      listEl.appendChild(wrap);
      if (focusItemId && item.id === focusItemId) {
        nameInp.focus();
      }
    });
  }

  renderInventorySummary();
  renderInventoryPrintView();
}

export {
  ensureInventoryState, resetInventoryUiState, renderInventorySummary,
  renderInventoryPrintView, renderInventory
};
