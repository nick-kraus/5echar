import {
  PUBLIC_SHARE_URL, DICE_LOG_MAX, ROLL_TOAST_MS, ABILITIES, SKILLS, CONDITIONS, EXHAUSTION_EFFECTS,
  RESOURCE_RESET_LABELS, RESOURCE_PRESETS, MODIFIER_TARGET_GROUPS, MODIFIER_TARGETS
} from '../constants.js';
import { $, escHtml, fmtMod, toNum } from '../utils.js';
import {
  getModifierTargetLabel, applyDamageToHp, computeEffectiveHpMax, applyHealingToHp,
  parseHitDicePool, formatHitDicePool, computeLongRestHitDiceRecovery, resetResourcesForRest,
  doubleDamageDice, getRollStatusHints, createDefaultStatus, computeStatusEffects, rollDiceFormula,
  parseBonusString, extractDamageFormula
} from '../rules.js';
import { computeDerived, getBreakdownEntry } from '../derived.js';
import {
  stripImagesForShare, encodeShareFragment, canShareCharacterFile,
  buildShareLinkPayloads, getShareBaseUrl
} from '../share.js';
import { state } from '../state.js';
import {
  setDirty, showNotice, rememberAndFocusModal, restoreModalFocus
} from './core.js';
import { updateDerivedDOM, renderAllSpellLevels, populateSheetInputs } from './sheet.js';
import { buildSerializedJson } from './file-io.js';

function clearRollToast() {
  if (state.rollToastTimer !== null) {
    clearTimeout(state.rollToastTimer);
    state.rollToastTimer = null;
  }
  const stack = $('rollToastStack');
  if (stack) stack.innerHTML = '';
}

function scheduleToastDismiss(el) {
  if (state.rollToastTimer !== null) clearTimeout(state.rollToastTimer);
  state.rollToastTimer = setTimeout(() => {
    state.rollToastTimer = null;
    el.classList.add('fade-out');
    setTimeout(() => { if (el.parentNode) el.remove(); }, 230);
  }, ROLL_TOAST_MS);
}

function showRollToast(entries, errorMsg = null, opts = {}) {
  const stack = $('rollToastStack');
  if (!stack) return;
  clearRollToast();

  const toast = document.createElement('div');
  toast.className = `roll-toast${errorMsg ? ' error' : ''}`;
  toast.setAttribute('role', 'status');
  toast.title = 'Click to open Dice Roller & full log';

  if (errorMsg) {
    toast.innerHTML = `
      <div class="roll-toast-label">Dice Roll Error</div>
      <div class="roll-toast-detail">${escHtml(errorMsg)}</div>
    `;
  } else {
    const rowsHtml = entries.map(entry => {
      const badge = entry.crit === 'nat20'
        ? '<span class="dice-badge nat20">Nat 20</span>'
        : entry.crit === 'nat1'
          ? '<span class="dice-badge nat1">Nat 1</span>'
          : '';
      const hintHtml = Array.isArray(entry.hints) && entry.hints.length
        ? `<div class="roll-hint-note">⚠ ${escHtml(entry.hints.join(' · '))}</div>`
        : '';
      const outcomeHtml = entry.outcome
        ? `<div class="roll-hint-note" style="color:${entry.crit === 'nat20' ? '#6ee7a0' : '#f4c76b'};">${escHtml(entry.outcome)}</div>`
        : '';
      return `
        <div class="roll-toast-row">
          <div class="roll-toast-meta">
            <div class="roll-toast-label">${escHtml(entry.label)}${badge}</div>
            <div class="roll-toast-detail">${formatRollDetailHtml(entry)}</div>
            ${outcomeHtml}${hintHtml}
          </div>
          <div class="roll-toast-total${entry.crit ? ` ${entry.crit}` : ''}">${entry.total}</div>
        </div>
      `;
    }).join('');
    toast.innerHTML = `${rowsHtml}<div class="roll-toast-hint">Click for history</div>`;

    if (opts.critAction) {
      const critBtn = document.createElement('button');
      critBtn.type = 'button';
      critBtn.className = 'roll-crit-btn';
      critBtn.textContent = `Roll Crit Damage (${opts.critAction.formula})`;
      critBtn.addEventListener('click', ev => {
        ev.stopPropagation();
        executeRoll(opts.critAction.formula, `${opts.critAction.name} — Crit Damage`, { ignoreMode: true, openDrawer: false });
      });
      toast.insertBefore(critBtn, toast.lastElementChild);
    }
  }

  toast.addEventListener('click', () => {
    clearRollToast();
    setDiceDrawerOpen(true);
  });
  toast.addEventListener('mouseenter', () => {
    if (state.rollToastTimer !== null) {
      clearTimeout(state.rollToastTimer);
      state.rollToastTimer = null;
    }
  });
  toast.addEventListener('mouseleave', () => scheduleToastDismiss(toast));

  stack.appendChild(toast);
  scheduleToastDismiss(toast);
}

function formatRollDetailHtml(entry) {
  const parts = [];
  entry.terms.forEach((t, idx) => {
    if (t.kind === 'mod') {
      if (t.value === 0 && entry.terms.length > 1) return;
      const signStr = t.value >= 0 ? (idx > 0 ? ' + ' : '') : (idx > 0 ? ' − ' : '−');
      parts.push(`${signStr}${Math.abs(t.value)}`);
    } else {
      const prefix = idx > 0 ? (t.sign < 0 ? ' − ' : ' + ') : (t.sign < 0 ? '−' : '');
      const vals = [];
      t.kept.forEach(v => vals.push(`<strong>${v}</strong>`));
      t.dropped.forEach(v => vals.push(`<span class="dice-dropped">${v}</span>`));
      parts.push(`${prefix}[${vals.join(', ')}]`);
    }
  });
  const modeTag = entry.appliedMode === 'adv' ? ' (Adv)' : entry.appliedMode === 'dis' ? ' (Dis)' : '';
  return `${escHtml(entry.formula)}${modeTag}: ${parts.join('')}`;
}

function setDiceDrawerOpen(open) {
  const drawer = $('diceDrawer');
  const btn = $('btnDiceDrawer');
  if (!drawer || !btn) return;
  drawer.classList.toggle('hidden', !open);
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) clearRollToast();
}

function setDiceMode(mode) {
  state.diceMode = mode === 'adv' || mode === 'dis' ? mode : 'normal';
  document.querySelectorAll('.dice-mode-btn').forEach(btn => {
    const active = btn.dataset.diceMode === state.diceMode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}

function renderDiceLog() {
  const latestEl = $('diceLatest');
  const logEl = $('diceLog');
  if (!latestEl || !logEl) return;

  if (state.diceLog.length === 0) {
    latestEl.classList.add('hidden');
    logEl.innerHTML = '<div class="dice-log-empty">Click a die, enter a formula, or click any ability, save, skill, attack, or spell attack on the sheet.</div>';
    return;
  }

  const latest = state.diceLog[0];
  latestEl.classList.remove('hidden');
  const badge = latest.crit === 'nat20'
    ? '<span class="dice-badge nat20">Nat 20</span>'
    : latest.crit === 'nat1'
      ? '<span class="dice-badge nat1">Nat 1</span>'
      : '';
  $('diceLatestLabel').innerHTML = `${escHtml(latest.label)}${badge}`;
  const totalEl = $('diceLatestTotal');
  totalEl.textContent = String(latest.total);
  totalEl.className = `dice-latest-total${latest.crit ? ` ${latest.crit}` : ''}`;
  $('diceLatestDetail').innerHTML =
    formatRollDetailHtml(latest) +
    (latest.outcome ? `<div class="roll-hint-note">${escHtml(latest.outcome)}</div>` : '') +
    (Array.isArray(latest.hints) && latest.hints.length
      ? `<div class="roll-hint-note">⚠ ${escHtml(latest.hints.join(' · '))}</div>`
      : '');

  // Optional 1-click Crit Damage button right inside the Dice Drawer spotlight
  const oldCrit = document.getElementById('diceLatestCritBtn');
  if (oldCrit) oldCrit.remove();
  if (latest.critAction) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'diceLatestCritBtn';
    btn.className = 'roll-crit-btn';
    btn.textContent = `Roll Crit Damage (${latest.critAction.formula})`;
    btn.addEventListener('click', () => {
      executeRoll(latest.critAction.formula, `${latest.critAction.name} — Crit Damage`, { ignoreMode: true, openDrawer: true });
    });
    $('diceLatest').appendChild(btn);
  }

  logEl.innerHTML = state.diceLog.map(entry => {
    const b = entry.crit === 'nat20'
      ? '<span class="dice-badge nat20">20</span>'
      : entry.crit === 'nat1'
        ? '<span class="dice-badge nat1">1</span>'
        : '';
    const h = Array.isArray(entry.hints) && entry.hints.length
      ? `<div class="roll-hint-note">⚠ ${escHtml(entry.hints.join(' · '))}</div>`
      : '';
    const o = entry.outcome
      ? `<div class="roll-hint-note">${escHtml(entry.outcome)}</div>`
      : '';
    return `
      <div class="dice-log-item">
        <div class="dice-log-meta">
          <div class="dice-log-title">${escHtml(entry.label)}${b}</div>
          <div class="dice-log-sub">${formatRollDetailHtml(entry)}</div>
          ${o}${h}
        </div>
        <div class="dice-log-total${entry.crit ? ` ${entry.crit}` : ''}">${entry.total}</div>
      </div>
    `;
  }).join('');
}

function showDiceError(msg) {
  const el = $('diceError');
  if (!el) return;
  if (!msg) {
    el.textContent = '';
    el.classList.add('hidden');
    return;
  }
  el.textContent = msg;
  el.classList.remove('hidden');
}

function executeRoll(formula, label = '', opts = {}) {
  const openDrawer = opts.openDrawer !== false;
  const notify = opts.notify !== false;
  try {
    showDiceError('');
    const entry = rollDiceFormula(formula, {
      mode: opts.ignoreMode ? 'normal' : state.diceMode,
      label
    });
    if (Array.isArray(opts.hints) && opts.hints.length) entry.hints = opts.hints;
    if (opts.outcome) entry.outcome = opts.outcome;
    if (opts.critAction) entry.critAction = opts.critAction;
    state.diceLog.unshift(entry);
    if (state.diceLog.length > DICE_LOG_MAX) state.diceLog.length = DICE_LOG_MAX;
    renderDiceLog();
    const drawerOpen = !$('diceDrawer').classList.contains('hidden');
    if (openDrawer) {
      setDiceDrawerOpen(true);
    } else if (notify && !drawerOpen) {
      showRollToast([entry], null, { critAction: opts.critAction });
    }
    return entry;
  } catch (err) {
    const drawerOpen = !$('diceDrawer').classList.contains('hidden');
    if (openDrawer || drawerOpen) {
      setDiceDrawerOpen(true);
      showDiceError(err.message);
    } else if (notify) {
      showRollToast([], err.message);
    }
    return null;
  }
}

function rollD20Check(label, bonus, opts = {}) {
  const mod = Math.round(toNum(bonus, 0));
  const formula = mod === 0 ? '1d20' : `1d20${mod > 0 ? '+' : ''}${mod}`;
  const hints = opts.rollKind && state.character
    ? getRollStatusHints(state.character.status, opts.rollKind, opts.abilityKey || null)
    : [];
  return executeRoll(formula, label, { openDrawer: false, hints });
}

function rollAttackRow(atk) {
  if (!atk) return;
  const name = (atk.name || 'Attack').trim();
  const atkBonus = parseBonusString(atk.atkBonus);
  const dmgFormula = extractDamageFormula(atk.damageType);
  const drawerOpen = !$('diceDrawer').classList.contains('hidden');
  if (atkBonus === null && !dmgFormula) {
    const msg = `No rollable bonus or damage dice found for "${name}".`;
    if (drawerOpen) {
      showDiceError(msg);
    } else {
      showRollToast([], msg);
    }
    return;
  }
  // Roll damage first so attack appears above it in both Session Log and toast
  const rolled = [];
  let critAction = null;
  if (dmgFormula) {
    const dmgEntry = executeRoll(dmgFormula, `${name} — Damage`, { ignoreMode: true, openDrawer: false, notify: false });
    if (dmgEntry) rolled.unshift(dmgEntry);
  }
  if (atkBonus !== null) {
    const mod = Math.round(toNum(atkBonus, 0));
    const formula = mod === 0 ? '1d20' : `1d20${mod > 0 ? '+' : ''}${mod}`;
    const hints = state.character ? getRollStatusHints(state.character.status, 'attack') : [];
    const atkEntry = executeRoll(formula, `${name} — Attack`, { openDrawer: false, notify: false, hints });
    if (atkEntry) {
      if (atkEntry.crit === 'nat20' && dmgFormula) {
        const doubled = doubleDamageDice(dmgFormula);
        if (doubled) {
          critAction = { name, formula: doubled };
          atkEntry.critAction = critAction;
          renderDiceLog();
        }
      }
      rolled.unshift(atkEntry);
    }
  }
  if (rolled.length && !drawerOpen) {
    showRollToast(rolled, null, { critAction });
  }
}


function buildStatusModal() {
  const exBar = $('exhaustionBar');
  if (exBar) {
    exBar.innerHTML = [0, 1, 2, 3, 4, 5, 6].map(lvl => {
      const title = lvl === 0
        ? 'No exhaustion'
        : `Level ${lvl}: ${EXHAUSTION_EFFECTS[lvl - 1]} (cumulative)`;
      return `<button type="button" class="ex-btn${lvl === 0 ? ' zero' : ''}" data-ex-level="${lvl}" title="${escHtml(title)}">${lvl}</button>`;
    }).join('');
  }
  const grid = $('conditionsGrid');
  if (grid) {
    grid.innerHTML = CONDITIONS.map(c =>
      `<button type="button" class="cond-chip" data-cond-id="${c.id}" title="${escHtml(c.summary)}">${escHtml(c.name)}</button>`
    ).join('');
  }
}

function renderStatusUI() {
  if (!state.character) return;
  const st = state.character.status || createDefaultStatus();
  const fx = computeStatusEffects(st);

  // Topbar Concentration badge (visible across all tabs)
  const concTop = $('concHeaderBadge');
  if (concTop) {
    if (fx.concentration) {
      concTop.textContent = `Conc: ${fx.concentration}`;
      concTop.classList.remove('hidden');
    } else {
      concTop.classList.add('hidden');
    }
  }

  // Non-destructive speed / HP max reminder pills
  const spdBadge = $('speedStatusBadge');
  if (spdBadge) {
    if (fx.speedHint === 'zero') {
      spdBadge.textContent = '0';
      spdBadge.title = 'Effective speed is 0 due to active exhaustion or condition (base value preserved).';
      spdBadge.classList.remove('hidden');
    } else if (fx.speedHint === 'half') {
      spdBadge.textContent = '½';
      spdBadge.title = 'Effective speed is halved due to Exhaustion level 2+ (base value preserved).';
      spdBadge.classList.remove('hidden');
    } else {
      spdBadge.classList.add('hidden');
    }
  }
  const hpBadge = $('hpMaxStatusBadge');
  if (hpBadge) {
    if (fx.hpMaxHint === 'half') {
      hpBadge.textContent = '½';
      hpBadge.title = 'Effective HP maximum is halved due to Exhaustion level 4+ (base value preserved).';
      hpBadge.classList.remove('hidden');
    } else {
      hpBadge.classList.add('hidden');
    }
  }

  // Compact Status Strip in Combat Vitals (omitted in print when empty!)
  const strip = $('statusStrip');
  const pills = $('statusPills');
  if (strip && pills) {
    strip.classList.toggle('is-empty', !fx.isActive);
    if (!fx.isActive) {
      pills.innerHTML = '<span class="status-clear-text">Clear</span>';
    } else {
      const parts = [];
      if (fx.exhaustion > 0) {
        parts.push(`<span class="status-pill exhaustion">Exh ${fx.exhaustion}</span>`);
      }
      if (fx.concentration) {
        parts.push(`<span class="status-pill concentration">Conc: ${escHtml(fx.concentration)}</span>`);
      }
      fx.conditionItems.forEach(c => {
        parts.push(`<span class="status-pill condition">${escHtml(c.name)}</span>`);
      });
      pills.innerHTML = parts.join('');
    }
  }

  // Sync Modal Controls
  const concInput = $('fieldConcentration');
  if (concInput && document.activeElement !== concInput) {
    concInput.value = st.concentration || '';
  }
  const exLabel = $('exhaustionLevelLabel');
  if (exLabel) exLabel.textContent = `Level ${fx.exhaustion}`;
  document.querySelectorAll('[data-ex-level]').forEach(btn => {
    const active = Number(btn.dataset.exLevel) === fx.exhaustion;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
  const activeIds = new Set(st.conditions || []);
  document.querySelectorAll('[data-cond-id]').forEach(btn => {
    const active = activeIds.has(btn.dataset.condId);
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });

  const fxBox = $('statusEffectsBox');
  if (fxBox) {
    if (!fx.isActive) {
      fxBox.innerHTML = '<div class="status-effects-empty">No active exhaustion, conditions, or concentration.</div>';
    } else {
      const lines = [];
      if (fx.concentration) {
        lines.push(`<li><strong>Concentrating on:</strong> ${escHtml(fx.concentration)} <em>(CON save on damage: DC 10 or half damage, whichever is higher)</em></li>`);
      }
      fx.exhaustionLines.forEach((txt, i) => {
        lines.push(`<li><strong>Exhaustion ${i + 1}:</strong> ${escHtml(txt)}</li>`);
      });
      fx.conditionItems.forEach(c => {
        lines.push(`<li><strong>${escHtml(c.name)}:</strong> ${escHtml(c.summary)}</li>`);
      });
      fxBox.innerHTML = `<strong>Active Effects</strong><ul>${lines.join('')}</ul>`;
    }
  }
}


function buildResourcePresets() {
  const sel = $('resourcePresetSelect');
  if (!sel) return;
  sel.innerHTML = RESOURCE_PRESETS.map((p, idx) =>
    `<option value="${idx}">${escHtml(p.name)} (${p.max}, ${RESOURCE_RESET_LABELS[p.resetOn]})</option>`
  ).join('');
}

function renderResources() {
  if (!state.character) return;
  const box = $('resourcesBox');
  const listEl = $('resourcesList');
  if (!box || !listEl) return;
  const items = Array.isArray(state.character.resources) ? state.character.resources : [];
  box.classList.toggle('is-empty', items.length === 0);

  if (items.length === 0) {
    listEl.innerHTML = '<span class="resources-empty-note no-print">No tracked counters yet</span>';
    return;
  }

  listEl.innerHTML = '';
  items.forEach((res, idx) => {
    const row = document.createElement('div');
    row.className = 'res-row';

    const nameWrap = document.createElement('div');
    nameWrap.className = 'res-name-wrap';
    const nameEl = document.createElement('span');
    nameEl.className = 'res-name';
    nameEl.textContent = res.name || 'Unnamed resource';
    nameEl.title = `${res.name || 'Unnamed resource'} (${res.current}/${res.max})`;
    const tag = document.createElement('span');
    tag.className = 'res-reset-tag';
    tag.textContent = RESOURCE_RESET_LABELS[res.resetOn] || 'LR';
    tag.title = res.resetOn === 'short'
      ? 'Resets on Short Rest'
      : res.resetOn === 'long'
        ? 'Resets on Long Rest'
        : res.resetOn === 'dawn'
          ? 'Resets at Dawn'
          : 'Manual reset';
    nameWrap.append(nameEl, tag);

    const controls = document.createElement('div');
    controls.className = 'res-controls';

    if (res.display === 'pips' && res.max <= 10) {
      const pips = document.createElement('div');
      pips.className = 'res-pips';
      for (let i = 1; i <= res.max; i++) {
        const pip = document.createElement('button');
        pip.type = 'button';
        const filled = i <= res.current;
        pip.className = `res-pip${filled ? ' filled' : ''}`;
        pip.title = `${res.name}: ${res.current} / ${res.max} (click to toggle)`;
        pip.setAttribute('aria-label', `${res.name} charge ${i} of ${res.max}`);
        pip.addEventListener('click', () => {
          // Toggle filled charge down/up cleanly
          res.current = res.current === i ? i - 1 : i;
          renderResources();
          setDirty(true, undefined, { immediate: true });
        });
        pips.appendChild(pip);
      }
      controls.appendChild(pips);
    } else {
      const counter = document.createElement('div');
      counter.className = 'res-counter';
      const minus = document.createElement('button');
      minus.type = 'button';
      minus.className = 'res-step-btn no-print';
      minus.textContent = '−';
      minus.disabled = res.current <= 0;
      minus.setAttribute('aria-label', `Spend 1 ${res.name}`);
      minus.addEventListener('click', () => {
        res.current = Math.max(0, res.current - 1);
        renderResources();
        setDirty(true, undefined, { immediate: true });
      });
      const val = document.createElement('span');
      val.textContent = `${res.current} / ${res.max}`;
      const plus = document.createElement('button');
      plus.type = 'button';
      plus.className = 'res-step-btn no-print';
      plus.textContent = '+';
      plus.disabled = res.current >= res.max;
      plus.setAttribute('aria-label', `Regain 1 ${res.name}`);
      plus.addEventListener('click', () => {
        res.current = Math.min(res.max, res.current + 1);
        renderResources();
        setDirty(true, undefined, { immediate: true });
      });
      counter.append(minus, val, plus);
      controls.appendChild(counter);
    }

    row.append(nameWrap, controls);
    listEl.appendChild(row);
  });
}

function renderResourcesEditor() {
  const container = $('resourcesEditList');
  if (!container || !state.character) return;
  const items = state.character.resources;
  container.innerHTML = '';

  if (items.length === 0) {
    container.innerHTML = '<div class="status-effects-empty" style="padding:8px 4px;">No counters yet. Add a custom resource or choose an SRD preset below.</div>';
    return;
  }

  items.forEach((res, idx) => {
    const row = document.createElement('div');
    row.className = 'res-edit-row';

    const nameInp = document.createElement('input');
    nameInp.type = 'text';
    nameInp.value = res.name;
    nameInp.placeholder = 'Resource name';
    nameInp.setAttribute('aria-label', `Resource ${idx + 1} name`);
    nameInp.addEventListener('input', () => {
      res.name = nameInp.value;
      renderResources();
      setDirty(true);
    });

    const curInp = document.createElement('input');
    curInp.type = 'number';
    curInp.min = '0';
    curInp.max = String(res.max);
    curInp.value = String(res.current);
    curInp.setAttribute('aria-label', `${res.name || 'Resource'} current`);
    curInp.addEventListener('input', () => {
      res.current = Math.min(res.max, Math.max(0, Math.round(toNum(curInp.value, 0))));
      renderResources();
      setDirty(true);
    });

    const maxInp = document.createElement('input');
    maxInp.type = 'number';
    maxInp.min = '1';
    maxInp.max = '999';
    maxInp.value = String(res.max);
    maxInp.setAttribute('aria-label', `${res.name || 'Resource'} max`);
    maxInp.addEventListener('input', () => {
      res.max = Math.min(999, Math.max(1, Math.round(toNum(maxInp.value, 1))));
      if (res.current > res.max) res.current = res.max;
      curInp.max = String(res.max);
      curInp.value = String(res.current);
      renderResources();
      setDirty(true);
    });

    const resetSel = document.createElement('select');
    resetSel.setAttribute('aria-label', `${res.name || 'Resource'} reset timing`);
    resetSel.innerHTML = [
      ['short', 'Short Rest'],
      ['long', 'Long Rest'],
      ['dawn', 'Dawn'],
      ['manual', 'Manual']
    ].map(([v, label]) => `<option value="${v}"${res.resetOn === v ? ' selected' : ''}>${label}</option>`).join('');
    resetSel.addEventListener('change', () => {
      res.resetOn = resetSel.value;
      renderResources();
      setDirty(true, undefined, { immediate: true });
    });

    const dispSel = document.createElement('select');
    dispSel.setAttribute('aria-label', `${res.name || 'Resource'} display mode`);
    dispSel.innerHTML = [
      ['pips', 'Pips'],
      ['counter', 'Counter']
    ].map(([v, label]) => `<option value="${v}"${res.display === v ? ' selected' : ''}>${label}</option>`).join('');
    dispSel.addEventListener('change', () => {
      res.display = dispSel.value;
      renderResources();
      setDirty(true, undefined, { immediate: true });
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'attack-del';
    delBtn.textContent = '×';
    delBtn.title = 'Remove resource';
    delBtn.addEventListener('click', () => {
      const removed = (res.name || '').trim() || 'resource';
      items.splice(idx, 1);
      renderResources();
      renderResourcesEditor();
      setDirty(true, undefined, { immediate: true });
      showNotice(`Deleted "${removed}". (Undo available)`, 'info');
    });

    const makeCell = (labelText, child, extraCls = '') => {
      const cell = document.createElement('div');
      cell.className = extraCls ? `res-cell ${extraCls}` : 'res-cell';
      if (labelText) {
        const lbl = document.createElement('span');
        lbl.className = 'res-mob-lbl';
        lbl.textContent = labelText;
        cell.appendChild(lbl);
      }
      cell.appendChild(child);
      return cell;
    };

    row.append(
      makeCell('Name', nameInp, 'res-cell-name'),
      makeCell('Current', curInp),
      makeCell('Max', maxInp),
      makeCell('Resets', resetSel),
      makeCell('Display', dispSel),
      makeCell('', delBtn, 'res-cell-del')
    );
    container.appendChild(row);
  });
}


function setResourcesModalOpen(open) {
  const backdrop = $('resourcesModalBackdrop');
  if (!backdrop) return;
  if (open) {
    backdrop.classList.remove('hidden');
    renderResourcesEditor();
    rememberAndFocusModal(backdrop, $('btnCloseResourcesModal'));
  } else {
    restoreModalFocus(backdrop);
  }
}

/* -----------------------------------------------------------------------
   GLOBAL MODIFIERS & STAT BREAKDOWN POPOVER
   ----------------------------------------------------------------------- */

function getBreakdownBaseConfig(statKey) {
  if (!state.character || !statKey) return null;
  if (statKey === 'ac') return { label: 'Base AC', type: 'number', value: state.character.combat.ac, fieldId: 'fieldAc' };
  if (statKey === 'hpMax') return { label: 'Base HP Max', type: 'number', value: state.character.combat.hpMax, fieldId: 'fieldHpMax' };
  if (statKey === 'speed') return { label: 'Base Speed', type: 'text', value: state.character.combat.speed, fieldId: 'fieldSpeed' };
  if (statKey.startsWith('ability:')) {
    const abKey = statKey.slice(8);
    const ab = ABILITIES.find(a => a.key === abKey);
    if (ab) return { label: `Base ${ab.abbr}`, type: 'number', value: state.character.abilities[abKey], fieldId: `score_${abKey}` };
  }
  return null;
}

function positionBreakdownPopover(anchorEl) {
  const pop = $('statBreakdownPopover');
  if (!pop || !anchorEl || typeof anchorEl.getBoundingClientRect !== 'function') return;
  const rect = anchorEl.getBoundingClientRect();
  const popW = pop.offsetWidth || 272;
  const popH = pop.offsetHeight || 160;
  const margin = 10;
  let left = rect.left + rect.width / 2 - popW / 2;
  left = Math.max(margin, Math.min(window.innerWidth - popW - margin, left));
  let top = rect.bottom + 8;
  if (top + popH > window.innerHeight - margin) {
    top = Math.max(margin, rect.top - popH - 8);
  }
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
}

function renderStatBreakdown() {
  const pop = $('statBreakdownPopover');
  if (!pop || pop.classList.contains('hidden') || !state.character || !state.activeBreakdownKey) return;
  const d = computeDerived(state.character);
  const entry = getBreakdownEntry(d, state.activeBreakdownKey);
  if (!entry) {
    closeStatBreakdown();
    return;
  }
  $('breakdownTitle').textContent = entry.label;
  $('breakdownTotal').textContent = entry.displayTotal;
  const listEl = $('breakdownList');
  listEl.innerHTML = entry.parts.map((p, idx) => {
    const cls = p.kind === 'override' ? 'breakdown-part is-override' : 'breakdown-part';
    const prefix = idx > 0 && p.kind !== 'override' && p.value >= 0 ? '+ ' : (idx > 0 && p.kind !== 'override' ? '− ' : '');
    const valStr = idx === 0 || p.kind === 'override'
      ? p.display
      : `${prefix}${Math.abs(p.value)}`;
    const extra = p.baseNote ? ` <span style="color:var(--text-muted);font-size:10.5px;">(${escHtml(p.baseNote)})</span>` : '';
    return `<div class="${cls}"><span>${escHtml(p.label)}${extra}</span><span class="breakdown-part-val">${escHtml(valStr)}</span></div>`;
  }).join('');

  const noteEl = $('breakdownNote');
  if (entry.overridden) {
    noteEl.textContent = `Manual override active. Auto value: ${entry.autoDisplay}. Clear override to return to automatic calculation.`;
    noteEl.classList.remove('hidden');
  } else if (state.activeBreakdownKey === 'speed' && state.character.modifiers?.some(m => m.enabled && m.target === 'speed') && !entry.modified) {
    noteEl.textContent = 'Speed has no leading number to adjust. Add a number like "30 ft" or use Set mode.';
    noteEl.classList.remove('hidden');
  } else {
    noteEl.textContent = '';
    noteEl.classList.add('hidden');
  }

  const baseCfg = getBreakdownBaseConfig(state.activeBreakdownKey);
  const baseRow = $('breakdownBaseRow');
  const baseInp = $('breakdownBaseInput');
  if (baseCfg) {
    baseRow.classList.remove('hidden');
    $('breakdownBaseLabel').textContent = baseCfg.label;
    baseInp.type = baseCfg.type;
    if (baseCfg.type === 'number') {
      baseInp.min = state.activeBreakdownKey.startsWith('ability:') ? '1' : '0';
      if (state.activeBreakdownKey.startsWith('ability:')) baseInp.max = '30';
      else baseInp.removeAttribute('max');
    } else {
      baseInp.removeAttribute('min');
      baseInp.removeAttribute('max');
    }
    if (document.activeElement !== baseInp) {
      baseInp.value = String(baseCfg.value ?? '');
    }
  } else {
    baseRow.classList.add('hidden');
  }

  if (state.activeBreakdownAnchor && document.body.contains(state.activeBreakdownAnchor)) {
    positionBreakdownPopover(state.activeBreakdownAnchor);
  }
}

function openStatBreakdown(statKey, anchorEl) {
  if (!state.character || !statKey) return;
  const pop = $('statBreakdownPopover');
  if (!pop) return;
  state.activeBreakdownKey = statKey;
  state.activeBreakdownAnchor = anchorEl || null;
  pop.classList.remove('hidden');
  renderStatBreakdown();
}

function closeStatBreakdown() {
  const pop = $('statBreakdownPopover');
  if (pop) pop.classList.add('hidden');
  state.activeBreakdownKey = null;
  state.activeBreakdownAnchor = null;
}

function buildModifierTargetOptions(selectedTarget) {
  const known = MODIFIER_TARGETS.some(t => t.value === selectedTarget);
  const groupsHtml = MODIFIER_TARGET_GROUPS.map(g =>
    `<optgroup label="${escHtml(g.label)}">${g.items.map(it =>
      `<option value="${escHtml(it.value)}"${it.value === selectedTarget ? ' selected' : ''}>${escHtml(it.label)}</option>`
    ).join('')}</optgroup>`
  ).join('');
  if (!known && selectedTarget) {
    return `<option value="${escHtml(selectedTarget)}" selected>${escHtml(selectedTarget)} (custom)</option>${groupsHtml}`;
  }
  return groupsHtml;
}

function renderModifiersStrip() {
  if (!state.character) return;
  const pillsEl = $('modifiersPills');
  if (!pillsEl) return;
  const mods = Array.isArray(state.character.modifiers) ? state.character.modifiers : [];
  const active = mods.filter(m => m && m.enabled !== false);
  if (mods.length === 0) {
    pillsEl.innerHTML = '<span class="status-clear-text">None</span>';
    return;
  }
  if (active.length === 0) {
    pillsEl.innerHTML = `<span class="status-clear-text">${mods.length} disabled</span>`;
    return;
  }
  const uniqueLabels = [];
  const seen = new Set();
  active.forEach(m => {
    const name = String(m.label || '').trim() || getModifierTargetLabel(m.target);
    if (!seen.has(name)) {
      seen.add(name);
      uniqueLabels.push(name);
    }
  });
  const maxShown = 3;
  const shown = uniqueLabels.slice(0, maxShown);
  const extraCount = uniqueLabels.length - shown.length;
  const parts = shown.map(lbl => `<span class="mod-pill">${escHtml(lbl)}</span>`);
  if (extraCount > 0) parts.push(`<span class="mod-pill is-more">+${extraCount}</span>`);
  pillsEl.innerHTML = parts.join('');
}

function renderModifiersEditor() {
  if (!state.character) return;
  const listEl = $('modifiersEditList');
  if (!listEl) return;
  const mods = Array.isArray(state.character.modifiers) ? state.character.modifiers : [];
  if (mods.length === 0) {
    listEl.innerHTML = '<div class="status-effects-empty">No modifiers yet. Click <strong>+ Add Modifier</strong> below to track magic items, feats, or buffs.</div>';
    return;
  }
  listEl.innerHTML = mods.map((m, idx) => `
    <div class="mod-edit-row${m.enabled === false ? ' is-disabled' : ''}" data-mod-idx="${idx}">
      <input type="checkbox" data-mod-field="enabled" aria-label="Enable modifier ${idx + 1}"${m.enabled !== false ? ' checked' : ''} />
      <input type="text" class="mod-col-label" data-mod-field="label" value="${escHtml(m.label)}" placeholder="e.g. Ring of Protection" aria-label="Modifier label" />
      <select class="mod-col-target" data-mod-field="target" aria-label="Modifier target">${buildModifierTargetOptions(m.target)}</select>
      <select class="mod-col-mode" data-mod-field="mode" aria-label="Modifier mode">
        <option value="add"${m.mode !== 'set' ? ' selected' : ''}>Add</option>
        <option value="set"${m.mode === 'set' ? ' selected' : ''}>Set</option>
      </select>
      <input type="number" class="mod-col-val" data-mod-field="value" value="${Number(m.value) || 0}" aria-label="Modifier value" />
      <button type="button" class="btn btn-xs btn-ghost" data-mod-delete="${idx}" title="Delete modifier" aria-label="Delete modifier" style="color:var(--accent);">×</button>
    </div>
  `).join('');
}

function setModifiersModalOpen(open) {
  const backdrop = $('modifiersModalBackdrop');
  if (!backdrop) return;
  if (open) {
    closeStatBreakdown();
    backdrop.classList.remove('hidden');
    renderModifiersEditor();
    rememberAndFocusModal(backdrop, $('btnCloseModifiersModal'));
  } else {
    restoreModalFocus(backdrop);
  }
}

/* -----------------------------------------------------------------------
   SHORT REST & LONG REST MODAL STATE
   ----------------------------------------------------------------------- */

function getEffectiveHdCurrentPool() {
  const base = parseHitDicePool(state.character.combat.hitDiceCurrent);
  const out = base.map(d => {
    const spent = state.restPendingSpend.get(d.sides) || 0;
    return { sides: d.sides, count: Math.max(0, d.count - spent) };
  });
  return out;
}

function openRestModal(tab = 'short') {
  if (!state.character) return;
  state.restModalTab = tab === 'long' ? 'long' : 'short';
  state.restPendingSpend = new Map();
  state.restPendingHealed = 0;
  state.restRollLog = [];
  state.restOpts = {
    clearTempHp: true,
    reduceExhaustion: (state.character.status?.exhaustion || 0) > 0,
    clearConcentration: Boolean((state.character.status?.concentration || '').trim())
  };
  $('restModalBackdrop').classList.remove('hidden');
  renderRestModal();
  rememberAndFocusModal($('restModalBackdrop'), $('btnCloseRestModal'));
}

function closeRestModal() {
  restoreModalFocus($('restModalBackdrop'));
}

function renderRestModal() {
  if (!state.character) return;
  const body = $('restModalBody');
  const applyBtn = $('btnApplyRest');
  document.querySelectorAll('[data-rest-tab]').forEach(btn => {
    const active = btn.dataset.restTab === state.restModalTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });

  const d = computeDerived(state.character);
  const conMod = d.abilityMods.con;
  const hpCur = state.character.combat.hpCurrent;
  const hpMax = d.hpMax;
  const fx = computeStatusEffects(state.character.status);

  if (state.restModalTab === 'short') {
    applyBtn.textContent = 'Apply Short Rest';
    const remainingPool = getEffectiveHdCurrentPool();
    const basePool = parseHitDicePool(state.character.combat.hitDiceCurrent);
    const totalSpent = [...state.restPendingSpend.values()].reduce((a, b) => a + b, 0);
    const effectiveMax = computeEffectiveHpMax(hpMax, fx.exhaustion);
    const nextHp = effectiveMax > 0 ? Math.max(hpCur, Math.min(effectiveMax, hpCur + state.restPendingHealed)) : hpCur + state.restPendingHealed;
    const shortRes = (state.character.resources || []).filter(r => r.resetOn === 'short' && r.current < r.max);
    const pact = state.character.spellcasting.pactMagic || { slotLevel: 1, slotsTotal: 0, slotsExpended: 0 };
    const hasPactToRestore = pact.slotsTotal > 0 && pact.slotsExpended > 0;
    const hasWizard = state.character.classes.some(cl => /wizard/i.test(cl.name || ''));
    const hasWarlock = state.character.classes.some(cl => /warlock/i.test(cl.name || ''));

    const hdRowsHtml = basePool.length === 0
      ? '<div class="status-effects-empty">No remaining Hit Dice parsed. Enter dice like <code>3d10 + 2d6</code> in the Hit Dice box to spend them here.</div>'
      : basePool.map(entry => {
          const rem = remainingPool.find(x => x.sides === entry.sides)?.count ?? 0;
          const spent = state.restPendingSpend.get(entry.sides) || 0;
          return `
            <div class="rest-hd-row">
              <div>
                <span class="rest-hd-label">d${entry.sides}</span>
                <span style="color:var(--text-muted);font-size:11px;margin-left:5px;">${rem} remaining${spent ? ` (${spent} queued)` : ''}</span>
              </div>
              <div class="rest-hd-actions">
                <button type="button" class="btn btn-xs btn-primary" data-spend-roll="${entry.sides}" ${rem <= 0 ? 'disabled' : ''}>Roll ${fmtMod(conMod)}</button>
                <input type="number" min="1" max="${entry.sides}" placeholder="Roll" id="manualHdRoll_${entry.sides}" aria-label="Manual d${entry.sides} roll" ${rem <= 0 ? 'disabled' : ''} />
                <button type="button" class="btn btn-xs" data-spend-manual="${entry.sides}" ${rem <= 0 ? 'disabled' : ''}>Add</button>
              </div>
            </div>
          `;
        }).join('');

    const summaryLines = [];
    if (totalSpent > 0 || state.restPendingHealed > 0) {
      const maxLabel = effectiveMax > 0
        ? ` / ${effectiveMax}${fx.hpMaxHint === 'half' ? ' (½ max, Exh 4+)' : ''}`
        : '';
      summaryLines.push(`<li><strong>Hit Points:</strong> ${hpCur} → <strong>${nextHp}</strong>${maxLabel} (+${state.restPendingHealed} rolled)</li>`);
      summaryLines.push(`<li><strong>Hit Dice:</strong> spend ${totalSpent} (${escHtml(formatHitDicePool(remainingPool) || '0')} left)</li>`);
    } else {
      const maxLabel = effectiveMax > 0
        ? ` / ${effectiveMax}${fx.hpMaxHint === 'half' ? ' (½ max, Exh 4+)' : ''}`
        : '';
      summaryLines.push(`<li><strong>Hit Points:</strong> ${hpCur}${maxLabel} <em>(spend Hit Dice above to heal)</em></li>`);
    }
    if (hasPactToRestore) {
      summaryLines.push(`<li><strong>Pact Magic (Lv ${pact.slotLevel}):</strong> restore <strong>${pact.slotsExpended}</strong> expended slot${pact.slotsExpended === 1 ? '' : 's'}</li>`);
    }
    if (shortRes.length > 0) {
      shortRes.forEach(r => {
        summaryLines.push(`<li><strong>${escHtml(r.name)}:</strong> ${r.current}/${r.max} → <strong>${r.max}/${r.max}</strong></li>`);
      });
    } else if (!hasPactToRestore) {
      summaryLines.push('<li><strong>Short-Rest Resources:</strong> All already full (or none tracked).</li>');
    }

    const notes = [];
    if (hasWizard) notes.push('Wizard reminder: You may use <strong>Arcane Recovery</strong> once per day to recover expended spell slots.');
    if (hasWarlock && pact.slotsTotal === 0) notes.push('Warlock reminder: Restore your <strong>Pact Magic</strong> spell slots on a Short Rest.');
    if (fx.hpMaxHint === 'half') notes.push('Exhaustion level 4+: Effective HP maximum is halved until Exhaustion drops below 4.');

    body.innerHTML = `
      <div>
        <div class="status-section-title">
          <span>Spend Hit Dice (CON ${fmtMod(conMod)}, min 0/die)</span>
          <span style="color:var(--text-main);">HP ${hpCur} / ${effectiveMax > 0 ? effectiveMax : hpMax}${effectiveMax > 0 && fx.hpMaxHint === 'half' ? ` (½ of ${hpMax})` : ''}</span>
        </div>
        <div class="rest-hd-list">${hdRowsHtml}</div>
        ${state.restRollLog.length ? `<div style="margin-top:6px;font-size:11px;color:var(--text-muted);">Queued: ${state.restRollLog.map(escHtml).join(' · ')}</div>` : ''}
      </div>
      <div class="rest-summary-box">
        <strong>Changes on Apply</strong>
        <ul>${summaryLines.join('')}</ul>
      </div>
      ${notes.map(n => `<div class="rest-note">${n}</div>`).join('')}
    `;
  } else {
    applyBtn.textContent = 'Apply Long Rest';
    const hdRec = computeLongRestHitDiceRecovery(state.character.combat.hitDiceTotal, state.character.combat.hitDiceCurrent);
    let expendedSlots = 0;
    for (let lvl = 1; lvl <= 9; lvl++) {
      expendedSlots += state.character.spellcasting.levels[String(lvl)]?.slotsExpended || 0;
    }
    const pactLong = state.character.spellcasting.pactMagic || { slotLevel: 1, slotsTotal: 0, slotsExpended: 0 };
    if (pactLong.slotsTotal > 0) expendedSlots += pactLong.slotsExpended || 0;
    const longRes = (state.character.resources || []).filter(
      r => (r.resetOn === 'short' || r.resetOn === 'long') && r.current < r.max
    );
    const hasDeathSaves = state.character.combat.deathSaves.successes > 0 || state.character.combat.deathSaves.failures > 0;

    const lines = [];
    const postExh = state.restOpts.reduceExhaustion && fx.exhaustion > 0 ? fx.exhaustion - 1 : fx.exhaustion;
    const targetHp = computeEffectiveHpMax(hpMax, postExh);
    const exhHpNote = postExh >= 4 && hpMax > 0 ? ' <em>(½ max, Exh 4+)</em>' : '';
    lines.push(`<li><strong>Hit Points:</strong> ${hpCur} → <strong>${targetHp}</strong>${exhHpNote}</li>`);
    if (state.character.combat.hpTemp > 0) {
      lines.push(`<li><strong>Temp HP:</strong> ${state.restOpts.clearTempHp ? `${state.character.combat.hpTemp} → <strong>0</strong>` : `keep ${state.character.combat.hpTemp}`}</li>`);
    }
    if (hdRec.totalCount > 0) {
      lines.push(`<li><strong>Hit Dice:</strong> regain up to ${hdRec.cap} (${escHtml(state.character.combat.hitDiceCurrent || '0')} → <strong>${escHtml(hdRec.nextStr || '0')}</strong>)</li>`);
    }
    lines.push(`<li><strong>Spell Slots:</strong> ${expendedSlots > 0 ? `restore <strong>${expendedSlots}</strong> expended slot${expendedSlots === 1 ? '' : 's'}` : 'all already full'}</li>`);
    if (hasDeathSaves) {
      lines.push('<li><strong>Death Saves:</strong> reset to 0 / 0</li>');
    }
    if (longRes.length > 0) {
      longRes.forEach(r => {
        lines.push(`<li><strong>${escHtml(r.name)}:</strong> ${r.current}/${r.max} → <strong>${r.max}/${r.max}</strong></li>`);
      });
    } else {
      lines.push('<li><strong>Resources (SR/LR):</strong> all already full (Dawn/Manual unchanged).</li>');
    }
    if (fx.exhaustion > 0 && state.restOpts.reduceExhaustion) {
      lines.push(`<li><strong>Exhaustion:</strong> ${fx.exhaustion} → <strong>${fx.exhaustion - 1}</strong></li>`);
    }
    if (fx.concentration && state.restOpts.clearConcentration) {
      lines.push(`<li><strong>Concentration:</strong> end <em>${escHtml(fx.concentration)}</em></li>`);
    }

    const checks = [];
    if (state.character.combat.hpTemp > 0) {
      checks.push(`<label class="rest-option-row"><input type="checkbox" id="optClearTempHp"${state.restOpts.clearTempHp ? ' checked' : ''} /> Clear Temporary HP (${state.character.combat.hpTemp} → 0)</label>`);
    }
    if (fx.exhaustion > 0) {
      checks.push(`<label class="rest-option-row"><input type="checkbox" id="optReduceExhaustion"${state.restOpts.reduceExhaustion ? ' checked' : ''} /> Had food &amp; water (reduce Exhaustion ${fx.exhaustion} → ${fx.exhaustion - 1})</label>`);
    }
    if (fx.concentration) {
      checks.push(`<label class="rest-option-row"><input type="checkbox" id="optClearConcentration"${state.restOpts.clearConcentration ? ' checked' : ''} /> End active Concentration (${escHtml(fx.concentration)})</label>`);
    }

    body.innerHTML = `
      <div class="rest-summary-box">
        <strong>Long Rest Preview (8 hours)</strong>
        <ul>${lines.join('')}</ul>
      </div>
      ${checks.length ? `<div style="display:flex;flex-direction:column;gap:6px;">${checks.join('')}</div>` : ''}
      ${postExh >= 4 && hpMax > 0 ? '<div class="rest-note">Exhaustion level 4+: Effective HP maximum remains halved until Exhaustion drops below 4.</div>' : ''}
    `;
  }
}

function applyShortRest() {
  if (!state.character) return;
  const remainingPool = getEffectiveHdCurrentPool();
  const totalSpent = [...state.restPendingSpend.values()].reduce((a, b) => a + b, 0);
  const beforeHp = state.character.combat.hpCurrent;
  if (totalSpent > 0 || state.restPendingHealed > 0) {
    const effectiveMax = computeEffectiveHpMax(computeDerived(state.character).hpMax, state.character.status?.exhaustion || 0);
    state.character.combat.hpCurrent = effectiveMax > 0
      ? Math.max(beforeHp, Math.min(effectiveMax, beforeHp + state.restPendingHealed))
      : beforeHp + state.restPendingHealed;
    if (totalSpent > 0) {
      state.character.combat.hitDiceCurrent = formatHitDicePool(remainingPool) || '0';
    }
  }
  let pactRestored = 0;
  const pact = state.character.spellcasting.pactMagic;
  if (pact && pact.slotsTotal > 0 && pact.slotsExpended > 0) {
    pactRestored = pact.slotsExpended;
    pact.slotsExpended = 0;
  }
  const resCount = resetResourcesForRest(state.character, 'short');
  closeRestModal();
  populateSheetInputs();
  setDirty(true, undefined, { immediate: true });
  showNotice(
    `Short Rest applied: HP ${beforeHp} → ${state.character.combat.hpCurrent}` +
    (totalSpent ? `, spent ${totalSpent} Hit Die/Dice` : '') +
    (pactRestored ? `, restored ${pactRestored} Pact slot${pactRestored === 1 ? '' : 's'}` : '') +
    (resCount ? `, restored ${resCount} resource${resCount === 1 ? '' : 's'}` : '') +
    '. (Undo available)',
    'info'
  );
}

function applyLongRest() {
  if (!state.character) return;
  const beforeHp = state.character.combat.hpCurrent;
  const postExh = state.restOpts.reduceExhaustion && state.character.status.exhaustion > 0
    ? state.character.status.exhaustion - 1
    : state.character.status.exhaustion;
  state.character.combat.hpCurrent = computeEffectiveHpMax(computeDerived(state.character).hpMax, postExh);
  if (state.restOpts.clearTempHp) state.character.combat.hpTemp = 0;

  const hdRec = computeLongRestHitDiceRecovery(state.character.combat.hitDiceTotal, state.character.combat.hitDiceCurrent);
  if (hdRec.totalCount > 0 && hdRec.regainedCount > 0) {
    state.character.combat.hitDiceCurrent = hdRec.nextStr;
  }

  let slotsRestored = 0;
  for (let lvl = 1; lvl <= 9; lvl++) {
    const entry = state.character.spellcasting.levels[String(lvl)];
    if (entry && entry.slotsExpended > 0) {
      slotsRestored += entry.slotsExpended;
      entry.slotsExpended = 0;
    }
  }
  const pactLong = state.character.spellcasting.pactMagic;
  if (pactLong && pactLong.slotsTotal > 0 && pactLong.slotsExpended > 0) {
    slotsRestored += pactLong.slotsExpended;
    pactLong.slotsExpended = 0;
  }
  state.character.combat.deathSaves.successes = 0;
  state.character.combat.deathSaves.failures = 0;

  const resCount = resetResourcesForRest(state.character, 'long');
  if (state.restOpts.reduceExhaustion && state.character.status.exhaustion > 0) {
    state.character.status.exhaustion -= 1;
  }
  if (state.restOpts.clearConcentration) {
    state.character.status.concentration = '';
  }

  closeRestModal();
  populateSheetInputs();
  setDirty(true, undefined, { immediate: true });
  showNotice(
    `Long Rest applied: HP ${beforeHp} → ${state.character.combat.hpCurrent}` +
    (hdRec.regainedCount ? `, +${hdRec.regainedCount} Hit Die/Dice` : '') +
    (slotsRestored ? `, restored ${slotsRestored} spell slot${slotsRestored === 1 ? '' : 's'}` : '') +
    (resCount ? `, restored ${resCount} resource${resCount === 1 ? '' : 's'}` : '') +
    '. (Undo available)',
    'info'
  );
}

function setStatusModalOpen(open) {
  const backdrop = $('statusModalBackdrop');
  if (!backdrop) return;
  if (open) {
    backdrop.classList.remove('hidden');
    renderStatusUI();
    rememberAndFocusModal(backdrop, $('btnCloseStatusModal'));
  } else {
    restoreModalFocus(backdrop);
  }
}


async function openShareModal() {
  if (!state.character) return;
  const backdrop = $('shareModalBackdrop');
  const input = $('shareLinkInput');
  const sizeEl = $('shareLinkSize');
  const warnEl = $('shareLinkWarn');
  const copyBtn = $('btnCopyShareLink');
  const nativeBtn = $('btnNativeShareFile');
  const fileHint = $('shareFileHint');

  copyBtn.textContent = 'Copy Link';
  $('btnCopyShareMarkdown').textContent = 'Copy Markdown';
  $('btnCopyShareRaw').textContent = 'Copy Raw URL';
  state.activeSharePayloads = null;
  input.value = 'Generating link…';
  sizeEl.textContent = '';
  warnEl.classList.add('hidden');
  warnEl.textContent = '';

  const supportsShareFile = canShareCharacterFile();
  nativeBtn.classList.toggle('hidden', !supportsShareFile);
  fileHint.textContent = supportsShareFile
    ? 'Send your full .5echar file using your device share menu.'
    : 'Use Download .5echar Copy to save or send the full file.';

  backdrop.classList.remove('hidden');
  rememberAndFocusModal(backdrop, $('btnCloseShareModal'));

  try {
    const { envelope } = buildSerializedJson();
    const { envelope: linkEnv, removedImages } = stripImagesForShare(envelope);
    const { fragment, compressed } = await encodeShareFragment(JSON.stringify(linkEnv));
    const isLocalFile = window.location.protocol === 'file:' || window.location.origin === 'null';
    const baseUrl = getShareBaseUrl(window.location, PUBLIC_SHARE_URL);
    const fullUrl = `${baseUrl}${fragment}`;
    const derivedSummary = computeDerived(state.character).classSummary;
    state.activeSharePayloads = buildShareLinkPayloads(state.character, derivedSummary, fullUrl);
    input.value = fullUrl;
    sizeEl.textContent = `${fullUrl.length.toLocaleString()} chars${compressed ? '' : ' (uncompressed)'}`;

    const warnings = [];
    if (removedImages) {
      warnings.push('Portrait / organization symbol images were omitted from the link. Use Share File or Download to include images.');
    }
    $('shareLinkMeta').textContent = isLocalFile
      ? 'Snapshot of your character right now. Uses your hosted 5echar link.'
      : 'Snapshot of your character right now — future edits do not update this link.';
    if (warnings.length) {
      warnEl.textContent = warnings.join(' ');
      warnEl.classList.remove('hidden');
    }
  } catch (err) {
    input.value = '';
    warnEl.textContent = `Could not create share link: ${err.message}`;
    warnEl.classList.remove('hidden');
  }
}

function closeShareModal() {
  restoreModalFocus($('shareModalBackdrop'));
}

/* -----------------------------------------------------------------------
   DROPBOX APP FOLDER SYNC (OAuth 2.0 PKCE, zero external SDK)
   ----------------------------------------------------------------------- */

export {
  clearRollToast, scheduleToastDismiss, showRollToast, formatRollDetailHtml,
  setDiceDrawerOpen, setDiceMode, renderDiceLog, showDiceError,
  executeRoll, rollD20Check, rollAttackRow,
  buildStatusModal, renderStatusUI, setStatusModalOpen,
  buildResourcePresets, renderResources, renderResourcesEditor, setResourcesModalOpen,
  getBreakdownBaseConfig, positionBreakdownPopover, renderStatBreakdown,
  openStatBreakdown, closeStatBreakdown,
  buildModifierTargetOptions, renderModifiersStrip, renderModifiersEditor, setModifiersModalOpen,
  getEffectiveHdCurrentPool, openRestModal, closeRestModal, renderRestModal,
  applyShortRest, applyLongRest,
  openShareModal, closeShareModal
};
