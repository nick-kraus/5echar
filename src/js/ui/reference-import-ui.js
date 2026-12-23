import { COMPANION_KINDS, INVENTORY_CATEGORIES } from '../constants.js';
import { $, escHtml, fmtMod, toNum } from '../utils.js';
import { renderMarkdown } from '../markdown.js';
import { makeUniqueItemId, formatWeight } from '../inventory.js';
import { normalizeCompanionEntry, makeUniqueCompanionId } from '../rules.js';
import {
  parseSourceDataInput,
  findDuplicateSpell,
  findDuplicateItem,
  findDuplicateCompanion
} from '../reference-import.js';
import { state, expandedSpells, expandedInventoryIds } from '../state.js';
import {
  toggleModal, setDirty, showNotice, showUndoableNotice, setActivePage, flushHistoryCommit
} from './core.js';
import { renderSpellLevel, updatePreparedSummaryUI, updateSpellFilterUI } from './spellbook.js';
import { ensureInventoryState, renderInventory } from './inventory-ui.js';
import { renderCompanions } from './companions.js';
import { renderAttacks } from './sheet.js';

let refImportTimer = null;
let parsedRecords = [];
let parsedSkipped = [];
let selectedBatchIndices = new Set();

function getRefImportElements() {
  return {
    backdrop: $('refImportModalBackdrop'),
    input: $('refImportInput'),
    status: $('refImportStatus'),
    preview: $('refImportPreview'),
    addBtn: $('btnRefImportAdd'),
    addAnotherBtn: $('btnRefImportAddAnother')
  };
}

function setRefImportStatus(msg, kind = 'info') {
  const el = $('refImportStatus');
  if (!el) return;
  if (!msg) {
    el.textContent = '';
    el.className = 'dropbox-status-msg hidden';
    return;
  }
  el.textContent = msg;
  el.className = `dropbox-status-msg${kind ? ` ${kind}` : ''}`;
}

function getRecordDuplicate(record) {
  if (!state.character || !record) return null;
  if (record.kind === 'spell') return findDuplicateSpell(state.character, record.entry.name, record.level);
  if (record.kind === 'item') return findDuplicateItem(state.character, record.entry.name);
  if (record.kind === 'creature') return findDuplicateCompanion(state.character, record.entry.name);
  return null;
}

function getRecordTypeLabel(kind) {
  if (kind === 'spell') return 'Spell';
  if (kind === 'item') return 'Item';
  return 'Creature';
}

function buildRecordMetaSummary(record) {
  if (record.kind === 'spell') {
    const sp = record.entry;
    const lvlTxt = record.level === 0 ? 'Cantrip' : `Level ${record.level}`;
    const flags = [];
    if (sp.ritual) flags.push('Ritual');
    if (sp.concentration) flags.push('Concentration');
    const materialRows = [];
    if (sp.materialCost && sp.materialConsumed) {
      materialRows.push(['Costly Material', `${sp.materialCost} (consumed on cast)`, 'is-consumed']);
    } else if (sp.materialCost && record.materialConsumeOptional) {
      materialRows.push(['Costly Material', `${sp.materialCost} (reusable; optional consume)`]);
    } else if (sp.materialCost) {
      materialRows.push(['Costly Material', `${sp.materialCost} (reusable)`]);
    } else if (sp.materialConsumed) {
      materialRows.push(['Materials', 'Consumed on cast', 'is-consumed']);
    }
    return [
      ['Level', lvlTxt],
      ['School', sp.school || '—'],
      ['Casting Time', sp.castingTime || '—'],
      ['Range', sp.range || '—'],
      ['Components', sp.components || '—'],
      ['Duration', sp.duration || '—'],
      ...materialRows,
      ...(flags.length ? [['Flags', flags.join(', ')]] : [])
    ];
  }
  if (record.kind === 'item') {
    const it = record.entry;
    return [
      ['Category', it.category],
      ['Weight', it.weight !== null ? `${formatWeight(it.weight)} lb` : '—'],
      ['Value', it.value || '—'],
      ...(record.attunementNote ? [['Attunement', record.attunementNote]] : []),
      ...(record.weaponAttack ? [['Weapon Attack', record.weaponAttack.damageType]] : [])
    ];
  }
  const c = record.entry;
  const abLine = ['str', 'dex', 'con', 'int', 'wis', 'cha']
    .map(k => `${k.toUpperCase()} ${c.abilities[k]} (${fmtMod(Math.floor((toNum(c.abilities[k], 10) - 10) / 2))})`)
    .join(' · ');
  return [
    ['Type', c.creatureType || '—'],
    ['AC', String(c.ac)],
    ['HP', String(c.hpMax)],
    ['Speed', c.speed || '—'],
    ['Abilities', abLine],
    ...(c.senses ? [['Senses', c.senses]] : []),
    ...(c.skills ? [['Skills', c.skills]] : [])
  ];
}

function getRecordPreviewMarkdown(record) {
  if (record.kind === 'spell') return record.entry.description || '';
  if (record.kind === 'item') return record.entry.notes || '';
  return record.entry.traits || '';
}

function updateRefImportButtons() {
  const { addBtn, addAnotherBtn } = getRefImportElements();
  if (!addBtn || !addAnotherBtn) return;
  if (parsedRecords.length === 0) {
    addBtn.disabled = true;
    addBtn.textContent = '+ Add to Sheet';
    addAnotherBtn.classList.add('hidden');
  } else if (parsedRecords.length === 1) {
    addBtn.disabled = false;
    addBtn.textContent = '+ Add to Sheet';
    addAnotherBtn.disabled = false;
    addAnotherBtn.classList.remove('hidden');
  } else {
    const count = selectedBatchIndices.size;
    addBtn.disabled = count === 0;
    addBtn.textContent = `+ Add Selected (${count})`;
    addAnotherBtn.classList.add('hidden');
  }
}

function renderRefImportPreview() {
  const { preview } = getRefImportElements();
  if (!preview) return;
  preview.innerHTML = '';

  if (parsedRecords.length === 0) {
    preview.classList.add('hidden');
    updateRefImportButtons();
    return;
  }

  preview.classList.remove('hidden');

  if (parsedSkipped.length > 0) {
    const warn = document.createElement('div');
    warn.className = 'ref-warn-box';
    warn.textContent = `Skipped ${parsedSkipped.length} entry(s): ${parsedSkipped.slice(0, 3).join(' ')}`;
    preview.appendChild(warn);
  }

  if (parsedRecords.length === 1) {
    const record = parsedRecords[0];
    const card = document.createElement('div');
    card.className = 'ref-preview-card';

    const head = document.createElement('div');
    head.className = 'ref-preview-head';
    const badge = document.createElement('span');
    badge.className = `ref-type-badge is-${record.kind}`;
    badge.textContent = getRecordTypeLabel(record.kind);
    const title = document.createElement('strong');
    title.className = 'ref-preview-title';
    title.textContent = record.entry.name || 'Unnamed';
    head.append(badge, title);
    card.appendChild(head);

    if (record.warnings.length > 0) {
      const warn = document.createElement('div');
      warn.className = 'ref-warn-box';
      warn.textContent = record.warnings.join(' ');
      card.appendChild(warn);
    }

    const dup = getRecordDuplicate(record);
    if (dup) {
      const dupBox = document.createElement('label');
      dupBox.className = 'ref-warn-box ref-dup-row';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.id = 'refOptReplaceDup';
      cb.checked = true;
      const msg = document.createElement('span');
      msg.textContent = record.kind === 'spell' && !dup.sameLevel
        ? `"${record.entry.name}" already exists at Level ${dup.level}. Check to replace it there.`
        : `"${record.entry.name}" is already on this sheet. Check to replace the existing entry.`;
      dupBox.append(cb, msg);
      card.appendChild(dupBox);
    }

    const meta = document.createElement('div');
    meta.className = 'ref-preview-meta';
    meta.innerHTML = buildRecordMetaSummary(record)
      .map(([lbl, val, tone]) => `<div><span class="ref-meta-lbl">${escHtml(lbl)}:</span> <span${tone === 'is-consumed' ? ' class="ref-meta-consumed"' : ''}>${escHtml(val)}</span></div>`)
      .join('');
    card.appendChild(meta);

    const opts = document.createElement('div');
    opts.className = 'ref-preview-options';
    if (record.kind === 'spell' && record.level >= 1) {
      opts.innerHTML = '<label class="ref-opt-check"><input type="checkbox" id="refOptSpellPrepared" /> <span>Mark as Prepared</span></label>';
    } else if (record.kind === 'item') {
      const catWrap = document.createElement('label');
      catWrap.className = 'ref-opt-field';
      const catLbl = document.createElement('span');
      catLbl.textContent = 'Category';
      const catSel = document.createElement('select');
      catSel.id = 'refOptItemCategory';
      catSel.setAttribute('aria-label', 'Imported item category');
      INVENTORY_CATEGORIES.forEach(cat => {
        const opt = document.createElement('option');
        opt.value = cat;
        opt.textContent = cat;
        if (cat === record.entry.category) opt.selected = true;
        catSel.appendChild(opt);
      });
      catWrap.append(catLbl, catSel);
      opts.appendChild(catWrap);

      if (record.requiresAttunement) {
        const attWrap = document.createElement('label');
        attWrap.className = 'ref-opt-check';
        attWrap.innerHTML = '<input type="checkbox" id="refOptItemAttuned" /> <span>Mark as Attuned</span>';
        opts.appendChild(attWrap);
      }
      if (record.weaponAttack) {
        const atkWrap = document.createElement('label');
        atkWrap.className = 'ref-opt-check';
        atkWrap.innerHTML = '<input type="checkbox" id="refOptItemAddAttack" /> <span>Also add to Page 1 Attacks</span>';
        opts.appendChild(atkWrap);
      }
    } else if (record.kind === 'creature') {
      const roleWrap = document.createElement('label');
      roleWrap.className = 'ref-opt-field';
      const roleLbl = document.createElement('span');
      roleLbl.textContent = 'Role';
      const roleSel = document.createElement('select');
      roleSel.id = 'refOptCreatureKind';
      roleSel.setAttribute('aria-label', 'Imported creature role');
      COMPANION_KINDS.forEach(k => {
        const opt = document.createElement('option');
        opt.value = k;
        opt.textContent = k;
        if (k === record.entry.kind) opt.selected = true;
        roleSel.appendChild(opt);
      });
      roleWrap.append(roleLbl, roleSel);
      opts.appendChild(roleWrap);
    }
    if (opts.children.length > 0) card.appendChild(opts);

    const mdText = getRecordPreviewMarkdown(record);
    if (mdText) {
      const body = document.createElement('div');
      body.className = 'ref-preview-body md-rendered';
      body.innerHTML = renderMarkdown(mdText);
      card.appendChild(body);
    }
    preview.appendChild(card);
    updateRefImportButtons();
    return;
  }

  // Batch preview
  const head = document.createElement('div');
  head.className = 'ref-batch-head';
  const summary = document.createElement('span');
  summary.textContent = `Found ${parsedRecords.length} entries`;
  const actions = document.createElement('div');
  actions.className = 'campaign-form-row';
  const btnAll = document.createElement('button');
  btnAll.type = 'button';
  btnAll.className = 'btn btn-xs';
  btnAll.textContent = 'Select All';
  btnAll.addEventListener('click', () => {
    selectedBatchIndices = new Set(parsedRecords.map((_, idx) => idx));
    renderRefImportPreview();
  });
  const btnNone = document.createElement('button');
  btnNone.type = 'button';
  btnNone.className = 'btn btn-xs';
  btnNone.textContent = 'Select None';
  btnNone.addEventListener('click', () => {
    selectedBatchIndices.clear();
    renderRefImportPreview();
  });
  actions.append(btnAll, btnNone);
  head.append(summary, actions);
  preview.appendChild(head);

  const list = document.createElement('div');
  list.className = 'ref-batch-list';
  parsedRecords.forEach((record, idx) => {
    const row = document.createElement('label');
    row.className = 'ref-batch-row';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = selectedBatchIndices.has(idx);
    cb.addEventListener('change', () => {
      if (cb.checked) selectedBatchIndices.add(idx);
      else selectedBatchIndices.delete(idx);
      updateRefImportButtons();
    });
    const badge = document.createElement('span');
    badge.className = `ref-type-badge is-${record.kind}`;
    badge.textContent = getRecordTypeLabel(record.kind);
    const info = document.createElement('span');
    info.className = 'ref-batch-info';
    const nameEl = document.createElement('strong');
    nameEl.textContent = record.entry.name;
    const sub = document.createElement('span');
    sub.className = 'ref-batch-sub';
    if (record.kind === 'spell') {
      sub.textContent = `${record.level === 0 ? 'Cantrip' : `Level ${record.level}`}${record.entry.school ? ` · ${record.entry.school}` : ''}`;
    } else if (record.kind === 'item') {
      sub.textContent = record.entry.category;
    } else {
      sub.textContent = record.entry.creatureType || 'Creature';
    }
    info.append(nameEl, sub);
    row.append(cb, badge, info);
    if (getRecordDuplicate(record)) {
      const dupTag = document.createElement('span');
      dupTag.className = 'ref-dup-tag';
      dupTag.textContent = 'Exists';
      row.appendChild(dupTag);
    }
    list.appendChild(row);
  });
  preview.appendChild(list);
  updateRefImportButtons();
}

function runSourceImportParse() {
  const { input } = getRefImportElements();
  if (!input) return;
  const raw = input.value;
  if (!raw.trim()) {
    parsedRecords = [];
    parsedSkipped = [];
    selectedBatchIndices.clear();
    setRefImportStatus('', 'info');
    renderRefImportPreview();
    return;
  }
  try {
    const res = parseSourceDataInput(raw);
    parsedRecords = res.records;
    parsedSkipped = res.skipped;
    selectedBatchIndices = new Set(res.records.map((_, idx) => idx));
    setRefImportStatus('', 'info');
  } catch (err) {
    parsedRecords = [];
    parsedSkipped = [];
    selectedBatchIndices.clear();
    setRefImportStatus(err?.message || 'Unable to parse pasted data.', 'error');
  }
  renderRefImportPreview();
}

function scheduleSourceImportParse() {
  if (refImportTimer !== null) clearTimeout(refImportTimer);
  refImportTimer = setTimeout(() => {
    refImportTimer = null;
    runSourceImportParse();
  }, 150);
}

function insertSingleSourceRecord(record, opts = {}) {
  const replaceDup = Boolean(opts.replaceDup);
  let targetPage = 3;

  if (record.kind === 'spell') {
    const lvl = record.level;
    const entry = { ...record.entry };
    if (lvl >= 1 && opts.prepared) entry.prepared = true;
    const dup = replaceDup ? findDuplicateSpell(state.character, entry.name, lvl) : null;
    if (dup) {
      if (dup.sameLevel) {
        const list = lvl === 0 ? state.character.spellcasting.cantrips : state.character.spellcasting.levels[String(lvl)].spells;
        list[dup.index] = entry;
      } else {
        const oldList = dup.level === 0 ? state.character.spellcasting.cantrips : state.character.spellcasting.levels[String(dup.level)].spells;
        oldList.splice(dup.index, 1);
        const newList = lvl === 0 ? state.character.spellcasting.cantrips : state.character.spellcasting.levels[String(lvl)].spells;
        newList.push(entry);
        renderSpellLevel(dup.level);
      }
      expandedSpells.add(`${lvl}:${dup.sameLevel ? dup.index : (lvl === 0 ? state.character.spellcasting.cantrips.length - 1 : state.character.spellcasting.levels[String(lvl)].spells.length - 1)}`);
    } else {
      const list = lvl === 0 ? state.character.spellcasting.cantrips : state.character.spellcasting.levels[String(lvl)].spells;
      list.push(entry);
      expandedSpells.add(`${lvl}:${list.length - 1}`);
    }
    renderSpellLevel(lvl);
    updatePreparedSummaryUI();
    updateSpellFilterUI();
    targetPage = 3;
    return { targetPage, replaced: Boolean(dup), label: `${entry.name} (${lvl === 0 ? 'Cantrip' : `Level ${lvl}`})` };
  }

  if (record.kind === 'item') {
    const inv = ensureInventoryState();
    const dup = replaceDup ? findDuplicateItem(state.character, record.entry.name) : null;
    const nextItem = {
      ...record.entry,
      id: dup ? dup.item.id : makeUniqueItemId(inv.items),
      category: opts.category || record.entry.category,
      attuned: Boolean(opts.attuned)
    };
    if (dup) {
      inv.items[dup.index] = nextItem;
    } else {
      inv.items.push(nextItem);
    }
    expandedInventoryIds.add(nextItem.id);
    renderInventory();
    if (opts.addAttack && record.weaponAttack) {
      if (!Array.isArray(state.character.attacks)) state.character.attacks = [];
      state.character.attacks.push({ ...record.weaponAttack });
      renderAttacks();
    }
    targetPage = 6;
    return { targetPage, replaced: Boolean(dup), label: nextItem.name };
  }

  if (!Array.isArray(state.character.companions)) state.character.companions = [];
  const dup = replaceDup ? findDuplicateCompanion(state.character, record.entry.name) : null;
  const nextComp = normalizeCompanionEntry({
    ...record.entry,
    id: dup ? dup.companion.id : makeUniqueCompanionId(state.character.companions),
    kind: opts.creatureKind || record.entry.kind
  });
  if (dup) {
    state.character.companions[dup.index] = nextComp;
  } else {
    state.character.companions.push(nextComp);
  }
  renderCompanions();
  targetPage = 4;
  return { targetPage, replaced: Boolean(dup), label: nextComp.name };
}

function commitSourceImport({ keepOpen = false } = {}) {
  if (!state.character || parsedRecords.length === 0) return;

  if (parsedRecords.length === 1) {
    const record = parsedRecords[0];
    const { preview } = getRefImportElements();
    const res = insertSingleSourceRecord(record, {
      replaceDup: Boolean(preview?.querySelector('#refOptReplaceDup')?.checked),
      prepared: Boolean(preview?.querySelector('#refOptSpellPrepared')?.checked),
      category: preview?.querySelector('#refOptItemCategory')?.value || record.entry.category,
      attuned: Boolean(preview?.querySelector('#refOptItemAttuned')?.checked),
      addAttack: Boolean(preview?.querySelector('#refOptItemAddAttack')?.checked),
      creatureKind: preview?.querySelector('#refOptCreatureKind')?.value || record.entry.kind
    });
    setDirty(true, undefined, { immediate: true });
    flushHistoryCommit();
    const verb = res.replaced ? 'Replaced' : 'Imported';
    showUndoableNotice(`${verb} ${getRecordTypeLabel(record.kind).toLowerCase()} "${res.label}".`);

    if (keepOpen) {
      const { input } = getRefImportElements();
      if (input) {
        input.value = '';
        input.focus();
      }
      parsedRecords = [];
      parsedSkipped = [];
      selectedBatchIndices.clear();
      setRefImportStatus(`${verb} "${res.label}". Paste another entry below.`, 'info');
      renderRefImportPreview();
    } else {
      closeReferenceImportModal();
      if (state.activePage !== res.targetPage) setActivePage(res.targetPage);
    }
    return;
  }

  const chosen = parsedRecords.filter((_, idx) => selectedBatchIndices.has(idx));
  if (chosen.length === 0) return;
  let lastPage = state.activePage;
  chosen.forEach(record => {
    const res = insertSingleSourceRecord(record, { replaceDup: false });
    lastPage = res.targetPage;
  });
  setDirty(true, undefined, { immediate: true });
  flushHistoryCommit();
  closeReferenceImportModal();
  if (chosen.every(r => r.kind === chosen[0].kind) && state.activePage !== lastPage) {
    setActivePage(lastPage);
  }
  showUndoableNotice(`Imported ${chosen.length} entries.`);
}

function openReferenceImportModal() {
  if (!state.character) return;
  const { backdrop, input } = getRefImportElements();
  toggleModal(true, backdrop, input, () => {
    if (input) input.value = '';
    parsedRecords = [];
    parsedSkipped = [];
    selectedBatchIndices.clear();
    setRefImportStatus('', 'info');
    renderRefImportPreview();
  });
}

function closeReferenceImportModal() {
  if (refImportTimer !== null) {
    clearTimeout(refImportTimer);
    refImportTimer = null;
  }
  toggleModal(false, $('refImportModalBackdrop'));
}

function bindReferenceImportEvents() {
  $('btnImportSpell')?.addEventListener('click', () => openReferenceImportModal());
  $('btnImportItem')?.addEventListener('click', () => openReferenceImportModal());
  $('btnImportCompanion')?.addEventListener('click', () => openReferenceImportModal());

  const { backdrop, input, addBtn, addAnotherBtn } = getRefImportElements();
  $('btnCloseRefImportModal')?.addEventListener('click', closeReferenceImportModal);
  $('btnCancelRefImport')?.addEventListener('click', closeReferenceImportModal);
  backdrop?.addEventListener('click', e => {
    if (e.target === backdrop) closeReferenceImportModal();
  });

  input?.addEventListener('input', scheduleSourceImportParse);
  input?.addEventListener('dragover', e => {
    e.preventDefault();
    input.classList.add('is-dragover');
  });
  input?.addEventListener('dragleave', () => input.classList.remove('is-dragover'));
  input?.addEventListener('drop', async e => {
    e.preventDefault();
    input.classList.remove('is-dragover');
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    if (file.size > 1024 * 1024) {
      setRefImportStatus('Dropped file exceeds the 1 MB import limit.', 'error');
      return;
    }
    try {
      input.value = await file.text();
      runSourceImportParse();
    } catch {
      setRefImportStatus('Could not read the dropped file.', 'error');
    }
  });

  $('btnRefImportPaste')?.addEventListener('click', async () => {
    if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
      setRefImportStatus('Clipboard paste is unavailable in this browser. Press Ctrl+V inside the box instead.', 'warning');
      input?.focus();
      return;
    }
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) {
        setRefImportStatus('Clipboard is empty.', 'warning');
        return;
      }
      if (input) input.value = text;
      runSourceImportParse();
    } catch {
      setRefImportStatus('Clipboard access was denied. Press Ctrl+V inside the box instead.', 'warning');
      input?.focus();
    }
  });

  $('btnRefImportClear')?.addEventListener('click', () => {
    if (input) {
      input.value = '';
      input.focus();
    }
    parsedRecords = [];
    parsedSkipped = [];
    selectedBatchIndices.clear();
    setRefImportStatus('', 'info');
    renderRefImportPreview();
  });

  addBtn?.addEventListener('click', () => commitSourceImport({ keepOpen: false }));
  addAnotherBtn?.addEventListener('click', () => commitSourceImport({ keepOpen: true }));
}

export {
  openReferenceImportModal,
  closeReferenceImportModal,
  bindReferenceImportEvents
};
