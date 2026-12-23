import { INVENTORY_CATEGORIES } from '../constants.js';
import { $, escHtml, toNum } from '../utils.js';
import {
  normalizeInventory, normalizeWeight, formatWeight, computeInventorySummary,
  filterInventoryItems, hasPrintableInventory
} from '../inventory.js';
import { computeDerived } from '../derived.js';
import { isBlankInventoryItem } from '../model.js';
import { renderMarkdown } from '../markdown.js';
import {
  state, inventoryFilterState, expandedInventoryIds, editingInventoryNotes, pendingNewEntries
} from '../state.js';
import { setDirty, showUndoableNotice, syncDirtyAfterPrune } from './core.js';
import { createClickToEditMarkdown } from './markdown-editor.js';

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
  updateInventoryFilterButtons();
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

function getInventoryDerivedSummary(inv) {
  const derived = computeDerived(state.character);
  return {
    derived,
    summary: computeInventorySummary(inv, state.character.currency, derived.effectiveAbilities.str)
  };
}

function renderInventorySummary(precomputed = null) {
  if (!state.character) return;
  const inv = ensureInventoryState();
  const { derived, summary } = precomputed || getInventoryDerivedSummary(inv);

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

function renderInventoryPrintView(precomputed = null) {
  const container = $('inventoryPrintView');
  if (!container || !state.character) return;
  const inv = ensureInventoryState();
  if (!hasPrintableInventory(inv)) {
    container.innerHTML = '';
    return;
  }

  const { summary } = precomputed || getInventoryDerivedSummary(inv);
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

  const makeCell = (cls, child) => {
    const cell = document.createElement('div');
    cell.className = `inv-col ${cls}`;
    cell.appendChild(child);
    return cell;
  };
  const moveItem = (idx, delta) => {
    const target = idx + delta;
    if (idx < 0 || target < 0 || target >= items.length) return;
    [items[idx], items[target]] = [items[target], items[idx]];
    renderInventory();
    setDirty(true, undefined, { immediate: true });
  };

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
      wrap.addEventListener('keydown', e => {
        if (e.key === 'Escape' && !editingInventoryNotes.has(item.id) && pendingNewEntries.has(item) && isBlankInventoryItem(item)) {
          e.stopPropagation();
          pruneBlankPendingItems();
        }
      });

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
      qtyInp.addEventListener('change', () => { qtyInp.value = String(item.quantity); });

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
      wtInp.addEventListener('change', () => { wtInp.value = item.weight === null ? '' : String(item.weight); });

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

      const actCell = document.createElement('div');
      actCell.className = 'inv-col inv-col-act';

      const makeIconBtn = (cls, text, title, ariaLabel, { disabled = false, pressed = null, expanded = null, onClick } = {}) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = cls;
        b.textContent = text;
        b.title = title;
        b.disabled = disabled;
        b.setAttribute('aria-label', ariaLabel);
        if (pressed !== null) b.setAttribute('aria-pressed', pressed ? 'true' : 'false');
        if (expanded !== null) b.setAttribute('aria-expanded', expanded ? 'true' : 'false');
        b.addEventListener('click', onClick);
        return b;
      };

      const attBtn = makeIconBtn(
        `inv-icon-btn inv-att-btn${item.attuned ? ' is-attuned' : ''}`,
        '✦',
        item.attuned ? 'Attuned (click to unattune)' : 'Attune to magic item',
        `${item.name || 'Item'} attuned`,
        {
          pressed: item.attuned,
          onClick: () => {
            item.attuned = !item.attuned;
            attBtn.classList.toggle('is-attuned', item.attuned);
            attBtn.setAttribute('aria-pressed', item.attuned ? 'true' : 'false');
            attBtn.title = item.attuned ? 'Attuned (click to unattune)' : 'Attune to magic item';
            renderInventorySummary();
            renderInventoryPrintView();
            setDirty(true, undefined, { immediate: true });
          }
        }
      );

      const isExpanded = expandedInventoryIds.has(item.id);
      const notesBtn = makeIconBtn(
        `inv-icon-btn inv-notes-btn${isExpanded ? ' is-open' : ''}${item.notes && item.notes.trim() ? ' has-notes' : ''}`,
        '≡',
        isExpanded ? 'Hide notes' : 'Show/edit item notes',
        `${item.name || 'Item'} notes`,
        {
          expanded: isExpanded,
          onClick: () => {
            if (expandedInventoryIds.has(item.id)) {
              if (pendingNewEntries.has(item) && isBlankInventoryItem(item)) {
                pruneBlankPendingItems();
                return;
              }
              expandedInventoryIds.delete(item.id);
              editingInventoryNotes.delete(item.id);
            } else {
              expandedInventoryIds.add(item.id);
            }
            renderInventory();
          }
        }
      );

      const upBtn = makeIconBtn(
        'inv-icon-btn inv-move-btn', '↑',
        isFiltered ? 'Clear filters to reorder' : 'Move item up',
        `Move ${item.name || 'item'} up`,
        { disabled: isFiltered || idx <= 0, onClick: () => moveItem(idx, -1) }
      );
      const downBtn = makeIconBtn(
        'inv-icon-btn inv-move-btn', '↓',
        isFiltered ? 'Clear filters to reorder' : 'Move item down',
        `Move ${item.name || 'item'} down`,
        { disabled: isFiltered || idx >= items.length - 1, onClick: () => moveItem(idx, 1) }
      );
      const delBtn = makeIconBtn(
        'attack-del inv-del-btn', '×', 'Remove item', `Remove ${item.name || 'item'}`,
        {
          onClick: () => {
            const removed = (item.name || '').trim() || 'Item';
            expandedInventoryIds.delete(item.id);
            editingInventoryNotes.delete(item.id);
            items.splice(idx, 1);
            renderInventory();
            setDirty(true, undefined, { immediate: true });
            showUndoableNotice(`Deleted "${removed}".`);
          }
        }
      );

      actCell.append(attBtn, notesBtn, upBtn, downBtn, delBtn);
      row.append(
        makeCell('inv-col-eq', eqInp),
        makeCell('inv-col-name', nameInp),
        makeCell('inv-col-qty', qtyInp),
        makeCell('inv-col-wt', wtInp),
        makeCell('inv-col-cat', catSel),
        makeCell('inv-col-val', valInp),
        actCell
      );
      wrap.appendChild(row);

      if (isExpanded) {
        const drawer = document.createElement('div');
        drawer.className = 'inv-notes-drawer';
        const notesHead = document.createElement('div');
        notesHead.className = 'inv-notes-head';
        notesHead.innerHTML = '<span><strong>Notes / Properties</strong></span><span>Click to edit (Markdown)</span>';

        const notesEditor = createClickToEditMarkdown({
          getValue: () => item.notes || '',
          setValue: v => { item.notes = v; },
          placeholder: 'Click to add properties, charges, or notes…',
          inputPlaceholder: 'Properties, charges, origin, or Markdown notes…',
          viewClass: 'inv-notes-rendered',
          textareaClass: 'inv-notes-ta',
          rows: 3,
          ariaLabel: `${item.name || 'Item'} notes`,
          isEditing: () => editingInventoryNotes.has(item.id),
          setEditing: on => {
            if (on) editingInventoryNotes.add(item.id);
            else editingInventoryNotes.delete(item.id);
          },
          preventTaskDefault: true,
          escapeToBlur: true,
          onInput: val => {
            notesBtn.classList.toggle('has-notes', Boolean(val && val.trim()));
            renderInventoryPrintView();
          },
          onTaskToggle: () => renderInventoryPrintView()
        });

        drawer.append(notesHead, notesEditor.view, notesEditor.textarea);
        wrap.appendChild(drawer);
      }

      listEl.appendChild(wrap);
      if (focusItemId && item.id === focusItemId) {
        nameInp.focus();
      }
    });
  }

  const precomputed = getInventoryDerivedSummary(inv);
  renderInventorySummary(precomputed);
  renderInventoryPrintView(precomputed);
}

function pruneBlankPendingItems() {
  const items = state.character?.inventory?.items;
  if (!Array.isArray(items) || items.length === 0) return false;
  const removedIds = [];
  state.character.inventory.items = items.filter(it => {
    if (pendingNewEntries.has(it) && isBlankInventoryItem(it)) {
      removedIds.push(it.id);
      return false;
    }
    return true;
  });
  if (removedIds.length === 0) return false;
  removedIds.forEach(id => {
    expandedInventoryIds.delete(id);
    editingInventoryNotes.delete(id);
  });
  renderInventory();
  syncDirtyAfterPrune();
  return true;
}

export {
  ensureInventoryState, resetInventoryUiState, renderInventorySummary,
  renderInventoryPrintView, renderInventory, pruneBlankPendingItems
};
