import { ABILITIES, SKILLS } from './constants.js';
import { isPlainObject, toNum, toNullableNum, fmtMod } from './utils.js';
import { applyModList, applySpeedModifiers } from './rules.js';

function computeDerived(char) {
  const rawMods = Array.isArray(char.modifiers) ? char.modifiers : [];
  const activeMods = rawMods.filter(m => m && m.enabled !== false && Number.isFinite(Number(m.value)));
  const modsByTarget = new Map();
  const pushMod = (target, m) => {
    if (!modsByTarget.has(target)) modsByTarget.set(target, []);
    modsByTarget.get(target).push(m);
  };
  activeMods.forEach(m => {
    const tgt = String(m.target || '').trim();
    if (tgt) pushMod(tgt, m);
  });
  const getMods = (...targets) => {
    const out = [];
    targets.forEach(t => {
      const arr = modsByTarget.get(t);
      if (arr) out.push(...arr);
    });
    return out;
  };

  // 1. Abilities (apply ability:* set/add BEFORE modifier calc)
  const baseAbilities = {};
  const effectiveAbilities = {};
  const abilityModified = {};
  const abilityMods = {};
  const abilityBreakdowns = {};
  ABILITIES.forEach(a => {
    const baseScore = Math.min(30, Math.max(1, Math.round(toNum(char.abilities[a.key], 10))));
    baseAbilities[a.key] = baseScore;
    const res = applyModList(baseScore, 'Base', getMods(`ability:${a.key}`), { clampMin: 1, clampMax: 30, signed: false });
    effectiveAbilities[a.key] = res.value;
    abilityModified[a.key] = res.modified;
    abilityMods[a.key] = Math.floor((res.value - 10) / 2);
    abilityBreakdowns[a.key] = {
      label: `${a.name} Score`,
      total: res.value,
      displayTotal: String(res.value),
      autoDisplay: String(res.value),
      overridden: false,
      modified: res.modified,
      parts: res.parts,
      text: `${res.value} = ${res.text}`
    };
  });

  // 2. Classes & Proficiency Bonus
  const classes = Array.isArray(char.classes) && char.classes.length > 0 ? char.classes : [{ name: '', level: 1 }];
  const totalLevel = Math.max(
    1,
    classes.reduce((sum, cl) => sum + Math.max(1, Math.round(toNum(cl.level, 1))), 0)
  );
  const classSummary = classes
    .map(cl => {
      const nm = String(cl.name || '').trim();
      const lv = Math.max(1, Math.round(toNum(cl.level, 1)));
      return nm ? `${nm} ${lv}` : `Level ${lv}`;
    })
    .join(' / ');
  const autoPbBase = Math.min(6, Math.ceil(Math.min(20, totalLevel) / 4) + 1);
  const pbRes = applyModList(autoPbBase, `Level ${totalLevel}`, getMods('pb'), { signed: true });
  const autoPb = pbRes.value;
  const pbOverridden = char.proficiencyBonusOverride !== null;
  const pb = pbOverridden ? char.proficiencyBonusOverride : autoPb;
  const pbBreakdown = {
    label: 'Proficiency Bonus',
    total: pb,
    displayTotal: fmtMod(pb),
    autoDisplay: fmtMod(autoPb),
    overridden: pbOverridden,
    modified: pbRes.modified,
    parts: pbOverridden
      ? [{ label: 'Manual override', value: pb, display: fmtMod(pb), kind: 'override' }]
      : pbRes.parts,
    text: pbOverridden
      ? `${fmtMod(pb)} (Manual override; auto ${fmtMod(autoPb)} = ${pbRes.text})`
      : `${fmtMod(autoPb)} = ${pbRes.text}`
  };

  // 3. Saving Throws (allSaves + save:<key>)
  const saveOv = isPlainObject(char.savingThrowOverrides) ? char.savingThrowOverrides : {};
  const autoSavingThrows = {};
  const savingThrows = {};
  const saveModified = {};
  const saveBreakdowns = {};
  ABILITIES.forEach(a => {
    const isProf = Boolean(char.savingThrows[a.key]);
    const baseParts = [{ label: a.abbr, value: abilityMods[a.key], display: fmtMod(abilityMods[a.key]), kind: 'base' }];
    let baseSave = abilityMods[a.key];
    if (isProf) {
      baseSave += pb;
      baseParts.push({ label: 'Proficiency', value: pb, display: fmtMod(pb), kind: 'add' });
    }
    const saveMods = getMods('allSaves', `save:${a.key}`);
    const modRes = applyModList(baseSave, a.abbr, saveMods, { signed: true });
    const hasSet = modRes.hasSet;
    const parts = hasSet ? modRes.parts : [...baseParts, ...modRes.parts.slice(1)];
    const formulaText = parts
      .map((p, idx) => (idx === 0 ? `${p.display} (${p.label})` : `${p.value >= 0 ? '+ ' : '− '}${Math.abs(p.value)} (${p.label})`))
      .join(' ');
    autoSavingThrows[a.key] = modRes.value;
    saveModified[a.key] = modRes.modified;
    const ov = toNullableNum(saveOv[a.key]);
    const overridden = ov !== null;
    savingThrows[a.key] = overridden ? Math.round(ov) : modRes.value;
    saveBreakdowns[a.key] = {
      label: `${a.name} Save`,
      total: savingThrows[a.key],
      displayTotal: fmtMod(savingThrows[a.key]),
      autoDisplay: fmtMod(modRes.value),
      overridden,
      modified: modRes.modified,
      parts: overridden
        ? [{ label: 'Manual override', value: savingThrows[a.key], display: fmtMod(savingThrows[a.key]), kind: 'override' }]
        : parts,
      text: overridden
        ? `${fmtMod(savingThrows[a.key])} (Manual override; auto ${fmtMod(modRes.value)} = ${formulaText})`
        : `${fmtMod(modRes.value)} = ${formulaText}`
    };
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
    const baseParts = [{ label: abAbbr, value: abilityMods[s.ability], display: fmtMod(abilityMods[s.ability]), kind: 'base' }];
    let baseSkill = abilityMods[s.ability];
    if (rank === 1) {
      baseSkill += pb;
      baseParts.push({ label: 'Proficiency', value: pb, display: fmtMod(pb), kind: 'add' });
    } else if (rank === 2) {
      baseSkill += rank * pb;
      baseParts.push({ label: 'Expertise (2×PB)', value: rank * pb, display: fmtMod(rank * pb), kind: 'add' });
    }
    const skMods = getMods('allSkills', `skill:${s.key}`);
    const modRes = applyModList(baseSkill, abAbbr, skMods, { signed: true });
    const parts = modRes.hasSet ? modRes.parts : [...baseParts, ...modRes.parts.slice(1)];
    const formulaText = parts
      .map((p, idx) => (idx === 0 ? `${p.display} (${p.label})` : `${p.value >= 0 ? '+ ' : '− '}${Math.abs(p.value)} (${p.label})`))
      .join(' ');
    autoSkills[s.key] = modRes.value;
    skillModified[s.key] = modRes.modified;
    const ov = toNullableNum(skillOv[s.key]);
    const overridden = ov !== null;
    skills[s.key] = overridden ? Math.round(ov) : modRes.value;
    skillBreakdowns[s.key] = {
      label: s.name,
      total: skills[s.key],
      displayTotal: fmtMod(skills[s.key]),
      autoDisplay: fmtMod(modRes.value),
      overridden,
      modified: modRes.modified,
      parts: overridden
        ? [{ label: 'Manual override', value: skills[s.key], display: fmtMod(skills[s.key]), kind: 'override' }]
        : parts,
      text: overridden
        ? `${fmtMod(skills[s.key])} (Manual override; auto ${fmtMod(modRes.value)} = ${formulaText})`
        : `${fmtMod(modRes.value)} = ${formulaText}`
    };
  });

  // 5. Passive Perception
  const passivePerception = 10 + skills.perception;
  const passivePerceptionBreakdown = {
    label: 'Passive Perception',
    total: passivePerception,
    displayTotal: String(passivePerception),
    autoDisplay: String(passivePerception),
    overridden: false,
    modified: skillModified.perception || toNullableNum(skillOv.perception) !== null,
    parts: [
      { label: 'Base', value: 10, display: '10', kind: 'base' },
      { label: 'Perception', value: skills.perception, display: fmtMod(skills.perception), kind: 'add' }
    ],
    text: `${passivePerception} = 10 (Base) ${skills.perception >= 0 ? '+ ' : '− '}${Math.abs(skills.perception)} (Perception)`
  };

  // 6. Initiative
  const initRes = applyModList(abilityMods.dex, 'DEX', getMods('init'), { signed: true });
  const autoInitiative = initRes.value;
  const initOverridden = char.combat.initiativeOverride !== null;
  const initiative = initOverridden ? char.combat.initiativeOverride : autoInitiative;
  const initiativeBreakdown = {
    label: 'Initiative',
    total: initiative,
    displayTotal: fmtMod(initiative),
    autoDisplay: fmtMod(autoInitiative),
    overridden: initOverridden,
    modified: initRes.modified,
    parts: initOverridden
      ? [{ label: 'Manual override', value: initiative, display: fmtMod(initiative), kind: 'override' }]
      : initRes.parts,
    text: initOverridden
      ? `${fmtMod(initiative)} (Manual override; auto ${fmtMod(autoInitiative)} = ${initRes.text})`
      : `${fmtMod(autoInitiative)} = ${initRes.text}`
  };

  // 7. Spellcasting
  const sp = isPlainObject(char.spellcasting) ? char.spellcasting : {};
  const spellAbility = ['int', 'wis', 'cha'].includes(sp.ability) ? sp.ability : 'int';
  const spellAbAbbr = spellAbility.toUpperCase();
  const spellAbilityMod = abilityMods[spellAbility];
  const dcBaseParts = [
    { label: 'Base', value: 8, display: '8', kind: 'base' },
    { label: 'PB', value: pb, display: fmtMod(pb), kind: 'add' },
    { label: spellAbAbbr, value: spellAbilityMod, display: fmtMod(spellAbilityMod), kind: 'add' }
  ];
  const dcBase = 8 + pb + spellAbilityMod;
  const dcRes = applyModList(dcBase, 'Base', getMods('spellDC'), { signed: false });
  const dcParts = dcRes.hasSet ? dcRes.parts : [...dcBaseParts, ...dcRes.parts.slice(1)];
  const dcFormulaText = dcParts
    .map((p, idx) => (idx === 0 ? `${p.display} (${p.label})` : `${p.value >= 0 ? '+ ' : '− '}${Math.abs(p.value)} (${p.label})`))
    .join(' ');
  const autoSpellSaveDc = dcRes.value;
  const dcOverridden = sp.saveDcOverride != null;
  const spellSaveDc = dcOverridden ? sp.saveDcOverride : autoSpellSaveDc;
  const spellDcBreakdown = {
    label: 'Spell Save DC',
    total: spellSaveDc,
    displayTotal: String(spellSaveDc),
    autoDisplay: String(autoSpellSaveDc),
    overridden: dcOverridden,
    modified: dcRes.modified,
    parts: dcOverridden
      ? [{ label: 'Manual override', value: spellSaveDc, display: String(spellSaveDc), kind: 'override' }]
      : dcParts,
    text: dcOverridden
      ? `${spellSaveDc} (Manual override; auto ${autoSpellSaveDc} = ${dcFormulaText})`
      : `${autoSpellSaveDc} = ${dcFormulaText}`
  };

  const atkBaseParts = [
    { label: 'PB', value: pb, display: fmtMod(pb), kind: 'base' },
    { label: spellAbAbbr, value: spellAbilityMod, display: fmtMod(spellAbilityMod), kind: 'add' }
  ];
  const atkBase = pb + spellAbilityMod;
  const atkRes = applyModList(atkBase, 'PB', getMods('spellAtk'), { signed: true });
  const atkParts = atkRes.hasSet ? atkRes.parts : [...atkBaseParts, ...atkRes.parts.slice(1)];
  const atkFormulaText = atkParts
    .map((p, idx) => (idx === 0 ? `${p.display} (${p.label})` : `${p.value >= 0 ? '+ ' : '− '}${Math.abs(p.value)} (${p.label})`))
    .join(' ');
  const autoSpellAttackBonus = atkRes.value;
  const atkOverridden = sp.attackBonusOverride != null;
  const spellAttackBonus = atkOverridden ? sp.attackBonusOverride : autoSpellAttackBonus;
  const spellAtkBreakdown = {
    label: 'Spell Attack Bonus',
    total: spellAttackBonus,
    displayTotal: fmtMod(spellAttackBonus),
    autoDisplay: fmtMod(autoSpellAttackBonus),
    overridden: atkOverridden,
    modified: atkRes.modified,
    parts: atkOverridden
      ? [{ label: 'Manual override', value: spellAttackBonus, display: fmtMod(spellAttackBonus), kind: 'override' }]
      : atkParts,
    text: atkOverridden
      ? `${fmtMod(spellAttackBonus)} (Manual override; auto ${fmtMod(autoSpellAttackBonus)} = ${atkFormulaText})`
      : `${fmtMod(autoSpellAttackBonus)} = ${atkFormulaText}`
  };

  // 8. Combat totals (AC, HP Max, Speed)
  const baseAc = Math.round(toNum(char.combat.ac, 10));
  const acRes = applyModList(baseAc, 'Base', getMods('ac'), { signed: false });
  const acBreakdown = {
    label: 'Armor Class',
    total: acRes.value,
    displayTotal: String(acRes.value),
    autoDisplay: String(acRes.value),
    overridden: false,
    modified: acRes.modified,
    parts: acRes.parts,
    text: `${acRes.value} = ${acRes.text}`
  };

  const baseHpMax = Math.max(0, Math.round(toNum(char.combat.hpMax, 0)));
  const hpMaxRes = applyModList(baseHpMax, 'Base', getMods('hpMax'), { clampMin: 0, signed: false });
  const hpMaxBreakdown = {
    label: 'HP Maximum',
    total: hpMaxRes.value,
    displayTotal: String(hpMaxRes.value),
    autoDisplay: String(hpMaxRes.value),
    overridden: false,
    modified: hpMaxRes.modified,
    parts: hpMaxRes.parts,
    text: `${hpMaxRes.value} = ${hpMaxRes.text}`
  };

  const speedRes = applySpeedModifiers(char.combat.speed, getMods('speed'));
  const speedBreakdown = {
    label: 'Speed',
    total: speedRes.value,
    displayTotal: speedRes.value,
    autoDisplay: speedRes.value,
    overridden: false,
    modified: speedRes.modified,
    parts: speedRes.parts,
    text: speedRes.text
  };

  return {
    baseAbilities,
    effectiveAbilities,
    abilityModified,
    abilityMods,
    totalLevel,
    classSummary,
    autoPb,
    pb,
    pbModified: pbRes.modified,
    autoSavingThrows,
    savingThrows,
    saveModified,
    autoSkills,
    skills,
    skillModified,
    passivePerception,
    autoInitiative,
    initiative,
    initModified: initRes.modified,
    spellAbility,
    spellAbilityMod,
    autoSpellSaveDc,
    spellSaveDc,
    spellDcModified: dcRes.modified,
    autoSpellAttackBonus,
    spellAttackBonus,
    spellAtkModified: atkRes.modified,
    ac: acRes.value,
    acModified: acRes.modified,
    hpMax: hpMaxRes.value,
    hpMaxModified: hpMaxRes.modified,
    speed: speedRes.value,
    speedModified: speedRes.modified,
    activeModifierCount: activeMods.length,
    breakdowns: {
      ac: acBreakdown,
      hpMax: hpMaxBreakdown,
      speed: speedBreakdown,
      pb: pbBreakdown,
      initiative: initiativeBreakdown,
      passivePerception: passivePerceptionBreakdown,
      spellSaveDc: spellDcBreakdown,
      spellAttackBonus: spellAtkBreakdown,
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
