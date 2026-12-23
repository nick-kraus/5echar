import { ABILITIES, SKILLS } from '../constants.js';
import { $, escHtml, fmtMod, toNum, toNullableNum } from '../utils.js';
import { getXpProgress, computeTotalGp } from '../rules.js';
import { isBlankAttackEntry } from '../model.js';
import { computeDerived } from '../derived.js';
import { state, pendingNewEntries } from '../state.js';
import {
  setDirty, showUndoableNotice, showStartError, setActivePage,
  applyLayoutMode, updateFileBadge, updateUndoRedoButtons, renderDetailImages,
  syncDocumentTitle, syncDirtyAfterPrune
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
import { renderNotes } from './notes-ui.js';
import { renderInventory, renderInventorySummary } from './inventory-ui.js';
import { syncPrintMirrors } from './markdown-editor.js';
import { updatePreparedSummaryUI, renderAllSpellLevels } from './spellbook.js';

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
    if (pendingNewEntries.has(atk)) {
      row.addEventListener('focusout', e => {
        if (!row.contains(e.relatedTarget) && isBlankAttackEntry(atk)) {
          pruneBlankPendingAttacks();
        }
      });
    }
    container.appendChild(row);
  });
}

function pruneBlankPendingAttacks(excludeAtk = null) {
  const attacks = state.character?.attacks;
  if (!Array.isArray(attacks) || attacks.length === 0) return false;
  const before = attacks.length;
  state.character.attacks = attacks.filter(a => a === excludeAtk || !(pendingNewEntries.has(a) && isBlankAttackEntry(a)));
  if (state.character.attacks.length === before) return false;
  renderAttacks();
  syncDirtyAfterPrune();
  return true;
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
  buildStaticSheetLists, getSheetFieldBindings, renderAttacks, renderClassRows,
  updateDerivedDOM, closeAllProfOverrides, closeHpHelper, closeAllInlineOverrides,
  populateSheetInputs, showSheetView, showStartScreen, pruneBlankPendingAttacks
};
