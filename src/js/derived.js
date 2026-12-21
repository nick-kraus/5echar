import { ABILITIES, SKILLS } from './constants.js';
import { isPlainObject, toNum, toNullableNum, fmtMod, clampInt } from './utils.js';
import { applyModList, applySpeedModifiers, formatModParts } from './rules.js';

function makeBreakdown(label, total, displayTotal, parts, text, { autoDisplay = displayTotal, overridden = false, modified = false } = {}) {
  return { label, total, displayTotal, autoDisplay, overridden, modified, parts, text };
}

function resolveDerivedStat({ label, baseVal, baseLabel, baseParts = null, mods = [], override = null, signed = false, clampMin = -Infinity, clampMax = Infinity }) {
  const fmt = v => (signed ? fmtMod(v) : String(v));
  const res = applyModList(baseVal, baseLabel, mods, { clampMin, clampMax, signed });
  const parts = !res.hasSet && baseParts ? [...baseParts, ...res.parts.slice(1)] : res.parts;
  const formulaText = baseParts && !res.hasSet ? formatModParts(parts) : res.text;
  const overridden = override !== null && override !== undefined;
  const value = overridden ? override : res.value;
  const displayTotal = fmt(value);
  const autoDisplay = fmt(res.value);
  const breakdown = makeBreakdown(
    label,
    value,
    displayTotal,
    overridden ? [{ label: 'Manual override', value, display: displayTotal, kind: 'override' }] : parts,
    overridden ? `${displayTotal} (Manual override; auto ${autoDisplay} = ${formulaText})` : `${autoDisplay} = ${formulaText}`,
    { autoDisplay, overridden, modified: res.modified }
  );
  return { auto: res.value, value, modified: res.modified, breakdown };
}

function computeDerived(char) {
  const rawMods = Array.isArray(char.modifiers) ? char.modifiers : [];
  const activeMods = rawMods.filter(m => m && m.enabled !== false && Number.isFinite(Number(m.value)));
  const modsByTarget = new Map();
  activeMods.forEach(m => {
    const tgt = String(m.target || '').trim();
    if (!tgt) return;
    if (!modsByTarget.has(tgt)) modsByTarget.set(tgt, []);
    modsByTarget.get(tgt).push(m);
  });
  const getMods = (...targets) => targets.flatMap(t => modsByTarget.get(t) || []);

  // 1. Abilities (apply ability:* set/add BEFORE modifier calc)
  const baseAbilities = {};
  const effectiveAbilities = {};
  const abilityModified = {};
  const abilityMods = {};
  const abilityBreakdowns = {};
  ABILITIES.forEach(a => {
    const baseScore = clampInt(char.abilities[a.key], 10, 1, 30);
    baseAbilities[a.key] = baseScore;
    const r = resolveDerivedStat({
      label: `${a.name} Score`, baseVal: baseScore, baseLabel: 'Base',
      mods: getMods(`ability:${a.key}`), clampMin: 1, clampMax: 30
    });
    effectiveAbilities[a.key] = r.value;
    abilityModified[a.key] = r.modified;
    abilityMods[a.key] = Math.floor((r.value - 10) / 2);
    abilityBreakdowns[a.key] = r.breakdown;
  });

  // 2. Classes & Proficiency Bonus
  const classes = Array.isArray(char.classes) && char.classes.length > 0 ? char.classes : [{ name: '', level: 1 }];
  const totalLevel = Math.max(1, classes.reduce((sum, cl) => sum + clampInt(cl.level, 1, 1), 0));
  const classSummary = classes.map(cl => {
    const nm = String(cl.name || '').trim();
    const lv = clampInt(cl.level, 1, 1);
    return nm ? `${nm} ${lv}` : `Level ${lv}`;
  }).join(' / ');
  const autoPbBase = Math.min(6, Math.ceil(Math.min(20, totalLevel) / 4) + 1);
  const pbStat = resolveDerivedStat({
    label: 'Proficiency Bonus', baseVal: autoPbBase, baseLabel: `Level ${totalLevel}`,
    mods: getMods('pb'), override: char.proficiencyBonusOverride, signed: true
  });
  const pb = pbStat.value;

  // 3. Saving Throws (allSaves + save:<key>)
  const saveOv = isPlainObject(char.savingThrowOverrides) ? char.savingThrowOverrides : {};
  const autoSavingThrows = {};
  const savingThrows = {};
  const saveModified = {};
  const saveBreakdowns = {};
  ABILITIES.forEach(a => {
    const mod = abilityMods[a.key];
    const baseParts = [{ label: a.abbr, value: mod, display: fmtMod(mod), kind: 'base' }];
    let baseSave = mod;
    if (char.savingThrows[a.key]) {
      baseSave += pb;
      baseParts.push({ label: 'Proficiency', value: pb, display: fmtMod(pb), kind: 'add' });
    }
    const ov = toNullableNum(saveOv[a.key]);
    const r = resolveDerivedStat({
      label: `${a.name} Save`, baseVal: baseSave, baseLabel: a.abbr, baseParts,
      mods: getMods('allSaves', `save:${a.key}`), override: ov === null ? null : Math.round(ov), signed: true
    });
    autoSavingThrows[a.key] = r.auto;
    savingThrows[a.key] = r.value;
    saveModified[a.key] = r.modified;
    saveBreakdowns[a.key] = r.breakdown;
  });

  // 4. Skills (allSkills + skill:<key>)
  const skillOv = isPlainObject(char.skillOverrides) ? char.skillOverrides : {};
  const autoSkills = {};
  const skills = {};
  const skillModified = {};
  const skillBreakdowns = {};
  SKILLS.forEach(s => {
    const rank = char.skills[s.key] || 0;
    const abAbbr = s.ability.toUpperCase();
    const mod = abilityMods[s.ability];
    const baseParts = [{ label: abAbbr, value: mod, display: fmtMod(mod), kind: 'base' }];
    let baseSkill = mod;
    if (rank === 1 || rank === 2) {
      baseSkill += rank * pb;
      baseParts.push({ label: rank === 2 ? 'Expertise (2×PB)' : 'Proficiency', value: rank * pb, display: fmtMod(rank * pb), kind: 'add' });
    }
    const ov = toNullableNum(skillOv[s.key]);
    const r = resolveDerivedStat({
      label: s.name, baseVal: baseSkill, baseLabel: abAbbr, baseParts,
      mods: getMods('allSkills', `skill:${s.key}`), override: ov === null ? null : Math.round(ov), signed: true
    });
    autoSkills[s.key] = r.auto;
    skills[s.key] = r.value;
    skillModified[s.key] = r.modified;
    skillBreakdowns[s.key] = r.breakdown;
  });

  // 5. Passive Perception
  const passivePerception = 10 + skills.perception;
  const ppParts = [
    { label: 'Base', value: 10, display: '10', kind: 'base' },
    { label: 'Perception', value: skills.perception, display: fmtMod(skills.perception), kind: 'add' }
  ];
  const passivePerceptionBreakdown = makeBreakdown(
    'Passive Perception', passivePerception, String(passivePerception), ppParts,
    `${passivePerception} = ${formatModParts(ppParts)}`,
    { modified: skillModified.perception || toNullableNum(skillOv.perception) !== null }
  );

  // 6. Initiative
  const initStat = resolveDerivedStat({
    label: 'Initiative', baseVal: abilityMods.dex, baseLabel: 'DEX',
    mods: getMods('init'), override: char.combat.initiativeOverride, signed: true
  });

  // 7. Spellcasting
  const sp = isPlainObject(char.spellcasting) ? char.spellcasting : {};
  const spellAbility = ['int', 'wis', 'cha'].includes(sp.ability) ? sp.ability : 'int';
  const spellAbAbbr = spellAbility.toUpperCase();
  const spellAbilityMod = abilityMods[spellAbility];
  const dcStat = resolveDerivedStat({
    label: 'Spell Save DC',
    baseVal: 8 + pb + spellAbilityMod,
    baseLabel: 'Base',
    baseParts: [
      { label: 'Base', value: 8, display: '8', kind: 'base' },
      { label: 'PB', value: pb, display: fmtMod(pb), kind: 'add' },
      { label: spellAbAbbr, value: spellAbilityMod, display: fmtMod(spellAbilityMod), kind: 'add' }
    ],
    mods: getMods('spellDC'),
    override: sp.saveDcOverride != null ? sp.saveDcOverride : null
  });
  const atkStat = resolveDerivedStat({
    label: 'Spell Attack Bonus',
    baseVal: pb + spellAbilityMod,
    baseLabel: 'PB',
    baseParts: [
      { label: 'PB', value: pb, display: fmtMod(pb), kind: 'base' },
      { label: spellAbAbbr, value: spellAbilityMod, display: fmtMod(spellAbilityMod), kind: 'add' }
    ],
    mods: getMods('spellAtk'),
    override: sp.attackBonusOverride != null ? sp.attackBonusOverride : null,
    signed: true
  });

  // 8. Combat totals (AC, HP Max, Speed)
  const acStat = resolveDerivedStat({
    label: 'Armor Class', baseVal: Math.round(toNum(char.combat.ac, 10)), baseLabel: 'Base', mods: getMods('ac')
  });
  const hpMaxStat = resolveDerivedStat({
    label: 'HP Maximum', baseVal: clampInt(char.combat.hpMax, 0, 0), baseLabel: 'Base', mods: getMods('hpMax'), clampMin: 0
  });
  const speedRes = applySpeedModifiers(char.combat.speed, getMods('speed'));
  const speedBreakdown = makeBreakdown(
    'Speed', speedRes.value, speedRes.value, speedRes.parts, speedRes.text, { modified: speedRes.modified }
  );

  return {
    baseAbilities,
    effectiveAbilities,
    abilityModified,
    abilityMods,
    totalLevel,
    classSummary,
    autoPb: pbStat.auto,
    pb,
    pbModified: pbStat.modified,
    autoSavingThrows,
    savingThrows,
    saveModified,
    autoSkills,
    skills,
    skillModified,
    passivePerception,
    autoInitiative: initStat.auto,
    initiative: initStat.value,
    initModified: initStat.modified,
    spellAbility,
    spellAbilityMod,
    autoSpellSaveDc: dcStat.auto,
    spellSaveDc: dcStat.value,
    spellDcModified: dcStat.modified,
    autoSpellAttackBonus: atkStat.auto,
    spellAttackBonus: atkStat.value,
    spellAtkModified: atkStat.modified,
    ac: acStat.value,
    acModified: acStat.modified,
    hpMax: hpMaxStat.value,
    hpMaxModified: hpMaxStat.modified,
    speed: speedRes.value,
    speedModified: speedRes.modified,
    activeModifierCount: activeMods.length,
    breakdowns: {
      ac: acStat.breakdown,
      hpMax: hpMaxStat.breakdown,
      speed: speedBreakdown,
      pb: pbStat.breakdown,
      initiative: initStat.breakdown,
      passivePerception: passivePerceptionBreakdown,
      spellSaveDc: dcStat.breakdown,
      spellAttackBonus: atkStat.breakdown,
      abilities: abilityBreakdowns,
      savingThrows: saveBreakdowns,
      skills: skillBreakdowns
    }
  };
}


function getBreakdownEntry(derived, statKey) {
  if (!derived || !derived.breakdowns || !statKey) return null;
  if (statKey.startsWith('ability:')) return derived.breakdowns.abilities[statKey.slice(8)] || null;
  if (statKey.startsWith('save:')) return derived.breakdowns.savingThrows[statKey.slice(5)] || null;
  if (statKey.startsWith('skill:')) return derived.breakdowns.skills[statKey.slice(6)] || null;
  return derived.breakdowns[statKey] || null;
}


export { computeDerived, getBreakdownEntry };
