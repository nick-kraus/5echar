import { FORMAT_ID, SCHEMA_VERSION, APP_VERSION, ABILITIES, SKILLS, FORBIDDEN_KEYS, CONDITIONS } from './constants.js';
import { isPlainObject, toNum, toNullableNum, deepClone } from './utils.js';
import {
  createDefaultStatus, normalizeResourceEntry, normalizeCompanionEntry, normalizeModifierEntry
} from './rules.js';
import { normalizeNoteEntry, fuzzyFieldTokenScore } from './notes.js';
import { createDefaultInventory, normalizeInventory, normalizeInventoryItem } from './inventory.js';
import { computeDerived } from './derived.js';

const MIGRATIONS = {
  1: env => {
    const oldChar = isPlainObject(env.character) ? env.character : {};
    const { className, level, ...restChar } = oldChar;
    return {
      ...env,
      schemaVersion: 2,
      character: {
        ...restChar,
        classes: [
          {
            name: String(className ?? ''),
            level: Math.min(20, Math.max(1, Math.round(toNum(level, 1))))
          }
        ]
      }
    };
  },
  2: env => {
    const oldChar = isPlainObject(env.character) ? env.character : {};
    return {
      ...env,
      schemaVersion: 3,
      character: {
        ...oldChar,
        details: isPlainObject(oldChar.details) ? oldChar.details : {}
      }
    };
  },
  3: env => {
    const oldChar = isPlainObject(env.character) ? env.character : {};
    return {
      ...env,
      schemaVersion: 4,
      character: {
        ...oldChar,
        spellcasting: isPlainObject(oldChar.spellcasting) ? oldChar.spellcasting : {}
      }
    };
  },
  4: env => {
    const oldChar = isPlainObject(env.character) ? env.character : {};
    return {
      ...env,
      schemaVersion: 5,
      character: {
        ...oldChar,
        savingThrowOverrides: isPlainObject(oldChar.savingThrowOverrides) ? oldChar.savingThrowOverrides : {},
        skillOverrides: isPlainObject(oldChar.skillOverrides) ? oldChar.skillOverrides : {}
      }
    };
  },
  5: env => {
    const oldChar = isPlainObject(env.character) ? env.character : {};
    return {
      ...env,
      schemaVersion: 6,
      character: {
        ...oldChar,
        status: isPlainObject(oldChar.status) ? oldChar.status : {}
      }
    };
  },
  6: env => {
    const oldChar = isPlainObject(env.character) ? env.character : {};
    return {
      ...env,
      schemaVersion: 7,
      character: {
        ...oldChar,
        resources: Array.isArray(oldChar.resources) ? oldChar.resources : []
      }
    };
  },
  7: env => {
    const oldChar = isPlainObject(env.character) ? env.character : {};
    return {
      ...env,
      schemaVersion: 8,
      character: {
        ...oldChar,
        companions: Array.isArray(oldChar.companions) ? oldChar.companions : []
      }
    };
  },
  8: env => {
    const oldChar = isPlainObject(env.character) ? env.character : {};
    const oldSpell = isPlainObject(oldChar.spellcasting) ? oldChar.spellcasting : {};
    const oldPact = isPlainObject(oldSpell.pactMagic) ? oldSpell.pactMagic : {};
    return {
      ...env,
      schemaVersion: 9,
      character: {
        ...oldChar,
        spellcasting: {
          ...oldSpell,
          preparedMaxOverride: oldSpell.preparedMaxOverride === undefined ? null : oldSpell.preparedMaxOverride,
          pactMagic: {
            ...oldPact,
            slotLevel: oldPact.slotLevel === undefined ? 1 : oldPact.slotLevel,
            slotsTotal: oldPact.slotsTotal === undefined ? 0 : oldPact.slotsTotal,
            slotsExpended: oldPact.slotsExpended === undefined ? 0 : oldPact.slotsExpended
          }
        }
      }
    };
  },
  9: env => {
    const oldChar = isPlainObject(env.character) ? env.character : {};
    return {
      ...env,
      schemaVersion: 10,
      character: {
        ...oldChar,
        notes: Array.isArray(oldChar.notes) ? oldChar.notes : []
      }
    };
  },
  10: env => {
    const oldChar = isPlainObject(env.character) ? env.character : {};
    return {
      ...env,
      schemaVersion: 11,
      character: {
        ...oldChar,
        modifiers: Array.isArray(oldChar.modifiers) ? oldChar.modifiers : []
      }
    };
  },
  11: env => {
    const oldChar = isPlainObject(env.character) ? env.character : {};
    return {
      ...env,
      schemaVersion: 12,
      character: {
        ...oldChar,
        inventory: isPlainObject(oldChar.inventory) ? oldChar.inventory : {}
      }
    };
  }
};


function createDefaultSpellcasting() {
  const levels = {};
  for (let lvl = 1; lvl <= 9; lvl++) {
    levels[String(lvl)] = { slotsTotal: 0, slotsExpended: 0, spells: [] };
  }
  return {
    className: '',
    ability: 'int',
    saveDcOverride: null,
    attackBonusOverride: null,
    preparedMaxOverride: null,
    pactMagic: { slotLevel: 1, slotsTotal: 0, slotsExpended: 0 },
    cantrips: [],
    levels
  };
}

function createDefaultCharacter() {
  const abilities = {};
  const savingThrows = {};
  ABILITIES.forEach(a => {
    abilities[a.key] = 10;
    savingThrows[a.key] = false;
  });

  const skills = {};
  SKILLS.forEach(s => {
    skills[s.key] = 0; // 0 = None, 1 = Proficient, 2 = Expertise
  });

  return {
    name: '',
    playerName: '',
    classes: [{ name: '', level: 1 }],
    background: '',
    race: '',
    alignment: '',
    xp: 0,
    inspiration: false,
    proficiencyBonusOverride: null,
    abilities,
    savingThrows,
    savingThrowOverrides: {},
    skills,
    skillOverrides: {},
    otherProficiencies: '',
    combat: {
      ac: 10,
      initiativeOverride: null,
      speed: '30 ft',
      hpMax: 0,
      hpCurrent: 0,
      hpTemp: 0,
      hitDiceTotal: '',
      hitDiceCurrent: '',
      deathSaves: { successes: 0, failures: 0 }
    },
    attacks: [
      { name: '', atkBonus: '', damageType: '' },
      { name: '', atkBonus: '', damageType: '' },
      { name: '', atkBonus: '', damageType: '' }
    ],
    attacksNotes: '',
    currency: { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 },
    equipment: '',
    personality: { traits: '', ideals: '', bonds: '', flaws: '' },
    featuresAndTraits: '',
    details: {
      age: '',
      height: '',
      weight: '',
      eyes: '',
      skin: '',
      hair: '',
      appearance: '',
      portrait: '',
      backstory: '',
      allies: '',
      organizationName: '',
      organizationSymbol: '',
      additionalFeatures: '',
      treasure: ''
    },
    spellcasting: createDefaultSpellcasting(),
    status: createDefaultStatus(),
    resources: [],
    companions: [],
    notes: [],
    modifiers: [],
    inventory: createDefaultInventory()
  };
}

function normalizeCharacter(raw) {
  const base = createDefaultCharacter();
  const src = isPlainObject(raw) ? raw : {};
  const srcAb = isPlainObject(src.abilities) ? src.abilities : {};
  const srcSaves = isPlainObject(src.savingThrows) ? src.savingThrows : {};
  const srcSkills = isPlainObject(src.skills) ? src.skills : {};
  const srcCombat = isPlainObject(src.combat) ? src.combat : {};
  const srcDeath = isPlainObject(srcCombat.deathSaves) ? srcCombat.deathSaves : {};
  const srcCurr = isPlainObject(src.currency) ? src.currency : {};
  const srcPers = isPlainObject(src.personality) ? src.personality : {};
  const srcDetails = isPlainObject(src.details) ? src.details : {};
  const srcSpell = isPlainObject(src.spellcasting) ? src.spellcasting : {};
  const srcLevels = isPlainObject(srcSpell.levels) ? srcSpell.levels : {};
  const srcStatus = isPlainObject(src.status) ? src.status : {};
  const rawConditions = Array.isArray(srcStatus.conditions) ? srcStatus.conditions : [];
  const seenConds = new Set();
  const conditions = [];
  rawConditions.forEach(c => {
    const val = String(c ?? '').trim();
    if (!val) return;
    const lower = val.toLowerCase();
    const normalized = CONDITIONS.some(def => def.id === lower) ? lower : val;
    if (!seenConds.has(normalized)) {
      seenConds.add(normalized);
      conditions.push(normalized);
    }
  });

  const validSpellAb = ['int', 'wis', 'cha'].includes(srcSpell.ability) ? srcSpell.ability : 'int';
  const srcPact = isPlainObject(srcSpell.pactMagic) ? srcSpell.pactMagic : {};
  const pactSlotLevel = Math.min(9, Math.max(1, Math.round(toNum(srcPact.slotLevel, 1))));
  const pactSlotsTotal = Math.min(9, Math.max(0, Math.round(toNum(srcPact.slotsTotal, 0))));
  const pactSlotsExpended = Math.min(pactSlotsTotal, Math.max(0, Math.round(toNum(srcPact.slotsExpended, 0))));
  const rawPrepOv = toNullableNum(srcSpell.preparedMaxOverride);
  const preparedMaxOverride = rawPrepOv !== null ? Math.max(0, Math.round(rawPrepOv)) : null;
  const normalizeSpellDetails = entry => ({
    school: String(entry.school ?? ''),
    castingTime: String(entry.castingTime ?? ''),
    range: String(entry.range ?? ''),
    components: String(entry.components ?? ''),
    duration: String(entry.duration ?? ''),
    description: String(entry.description ?? ''),
    ritual: Boolean(entry.ritual),
    concentration: Boolean(entry.concentration),
    materialCost: String(entry.materialCost ?? '')
  });
  const cantrips = Array.isArray(srcSpell.cantrips)
    ? srcSpell.cantrips
        .filter(sp => sp !== null && sp !== undefined && (isPlainObject(sp) || String(sp).trim() !== ''))
        .map(sp => {
          const entry = isPlainObject(sp) ? sp : { name: String(sp) };
          return { ...deepClone(entry), name: String(entry.name ?? ''), ...normalizeSpellDetails(entry) };
        })
    : [];
  const levels = {};
  for (let lvl = 1; lvl <= 9; lvl++) {
    const key = String(lvl);
    const rawLvl = isPlainObject(srcLevels[key]) ? srcLevels[key] : {};
    const total = Math.min(9, Math.max(0, Math.round(toNum(rawLvl.slotsTotal, 0))));
    const expended = Math.min(total, Math.max(0, Math.round(toNum(rawLvl.slotsExpended, 0))));
    const spells = Array.isArray(rawLvl.spells)
      ? rawLvl.spells
          .filter(sp => sp !== null && sp !== undefined && (isPlainObject(sp) || String(sp).trim() !== ''))
          .map(sp => {
            const entry = isPlainObject(sp) ? sp : { name: String(sp) };
            return {
              ...deepClone(entry),
              name: String(entry.name ?? ''),
              prepared: Boolean(entry.prepared),
              ...normalizeSpellDetails(entry)
            };
          })
      : [];
    levels[key] = { ...deepClone(rawLvl), slotsTotal: total, slotsExpended: expended, spells };
  }

  const abilities = {};
  const savingThrows = {};
  const rawSaveOv = isPlainObject(src.savingThrowOverrides) ? src.savingThrowOverrides : {};
  const savingThrowOverrides = {};
  Object.entries(rawSaveOv).forEach(([k, v]) => {
    if (FORBIDDEN_KEYS.has(k)) return;
    const isKnown = ABILITIES.some(a => a.key === k);
    if (!isKnown) {
      savingThrowOverrides[k] = deepClone(v);
      return;
    }
    const n = toNullableNum(v);
    if (n !== null) savingThrowOverrides[k] = Math.round(n);
  });
  ABILITIES.forEach(a => {
    abilities[a.key] = Math.min(30, Math.max(1, Math.round(toNum(srcAb[a.key], 10))));
    savingThrows[a.key] = Boolean(srcSaves[a.key]);
  });

  const skills = {};
  const rawSkillOv = isPlainObject(src.skillOverrides) ? src.skillOverrides : {};
  const skillOverrides = {};
  Object.entries(rawSkillOv).forEach(([k, v]) => {
    if (FORBIDDEN_KEYS.has(k)) return;
    const isKnown = SKILLS.some(s => s.key === k);
    if (!isKnown) {
      skillOverrides[k] = deepClone(v);
      return;
    }
    const n = toNullableNum(v);
    if (n !== null) skillOverrides[k] = Math.round(n);
  });
  SKILLS.forEach(s => {
    const val = Math.round(toNum(srcSkills[s.key], 0));
    skills[s.key] = val === 1 || val === 2 ? val : 0;
  });

  const attacks = Array.isArray(src.attacks)
    ? src.attacks.filter(isPlainObject).map(r => ({
        ...deepClone(r),
        name: String(r.name ?? ''),
        atkBonus: String(r.atkBonus ?? ''),
        damageType: String(r.damageType ?? '')
      }))
    : base.attacks;

  const normClasses = Array.isArray(src.classes)
    ? src.classes.filter(isPlainObject).map(entry => ({
        ...deepClone(entry),
        name: String(entry.name ?? ''),
        level: Math.min(20, Math.max(1, Math.round(toNum(entry.level, 1))))
      }))
    : [];
  const classes = normClasses.length > 0 ? normClasses : base.classes;

  return {
    ...base,
    name: String(src.name ?? ''),
    playerName: String(src.playerName ?? ''),
    classes,
    background: String(src.background ?? ''),
    race: String(src.race ?? ''),
    alignment: String(src.alignment ?? ''),
    xp: Math.max(0, Math.round(toNum(src.xp, 0))),
    inspiration: Boolean(src.inspiration),
    proficiencyBonusOverride: toNullableNum(src.proficiencyBonusOverride),
    abilities,
    savingThrows,
    savingThrowOverrides,
    skills,
    skillOverrides,
    otherProficiencies: String(src.otherProficiencies ?? ''),
    combat: {
      ac: Math.round(toNum(srcCombat.ac, 10)),
      initiativeOverride: toNullableNum(srcCombat.initiativeOverride),
      speed: String(srcCombat.speed ?? '30 ft'),
      hpMax: Math.max(0, Math.round(toNum(srcCombat.hpMax, 0))),
      hpCurrent: Math.round(toNum(srcCombat.hpCurrent, 0)),
      hpTemp: Math.max(0, Math.round(toNum(srcCombat.hpTemp, 0))),
      hitDiceTotal: String(srcCombat.hitDiceTotal ?? ''),
      hitDiceCurrent: String(srcCombat.hitDiceCurrent ?? ''),
      deathSaves: {
        successes: Math.min(3, Math.max(0, Math.round(toNum(srcDeath.successes, 0)))),
        failures: Math.min(3, Math.max(0, Math.round(toNum(srcDeath.failures, 0))))
      }
    },
    attacks,
    attacksNotes: String(src.attacksNotes ?? ''),
    currency: {
      cp: Math.max(0, Math.round(toNum(srcCurr.cp, 0))),
      sp: Math.max(0, Math.round(toNum(srcCurr.sp, 0))),
      ep: Math.max(0, Math.round(toNum(srcCurr.ep, 0))),
      gp: Math.max(0, Math.round(toNum(srcCurr.gp, 0))),
      pp: Math.max(0, Math.round(toNum(srcCurr.pp, 0)))
    },
    equipment: String(src.equipment ?? ''),
    personality: {
      traits: String(srcPers.traits ?? ''),
      ideals: String(srcPers.ideals ?? ''),
      bonds: String(srcPers.bonds ?? ''),
      flaws: String(srcPers.flaws ?? '')
    },
    featuresAndTraits: String(src.featuresAndTraits ?? ''),
    details: {
      age: String(srcDetails.age ?? ''),
      height: String(srcDetails.height ?? ''),
      weight: String(srcDetails.weight ?? ''),
      eyes: String(srcDetails.eyes ?? ''),
      skin: String(srcDetails.skin ?? ''),
      hair: String(srcDetails.hair ?? ''),
      appearance: String(srcDetails.appearance ?? ''),
      portrait: String(srcDetails.portrait ?? ''),
      backstory: String(srcDetails.backstory ?? ''),
      allies: String(srcDetails.allies ?? ''),
      organizationName: String(srcDetails.organizationName ?? ''),
      organizationSymbol: String(srcDetails.organizationSymbol ?? ''),
      additionalFeatures: String(srcDetails.additionalFeatures ?? ''),
      treasure: String(srcDetails.treasure ?? '')
    },
    spellcasting: {
      ...deepClone(srcSpell),
      className: String(srcSpell.className ?? ''),
      ability: validSpellAb,
      saveDcOverride: toNullableNum(srcSpell.saveDcOverride),
      attackBonusOverride: toNullableNum(srcSpell.attackBonusOverride),
      preparedMaxOverride,
      pactMagic: {
        ...deepClone(srcPact),
        slotLevel: pactSlotLevel,
        slotsTotal: pactSlotsTotal,
        slotsExpended: pactSlotsExpended
      },
      cantrips,
      levels
    },
    status: {
      ...deepClone(srcStatus),
      exhaustion: Math.min(6, Math.max(0, Math.round(toNum(srcStatus.exhaustion, 0)))),
      conditions,
      concentration: String(srcStatus.concentration ?? '')
    },
    resources: Array.isArray(src.resources)
      ? src.resources.filter(isPlainObject).map((entry, idx) => normalizeResourceEntry(entry, idx))
      : [],
    companions: Array.isArray(src.companions)
      ? src.companions.filter(isPlainObject).map((entry, idx) => normalizeCompanionEntry(entry, idx))
      : [],
    notes: Array.isArray(src.notes)
      ? src.notes.filter(isPlainObject).map((entry, idx) => normalizeNoteEntry(entry, idx))
      : [],
    modifiers: Array.isArray(src.modifiers)
      ? src.modifiers.filter(isPlainObject).map((entry, idx) => normalizeModifierEntry(entry, idx))
      : [],
    inventory: normalizeInventory(src.inventory)
  };
}

function migrateEnvelope(parsed) {
  if (!isPlainObject(parsed)) {
    throw new Error('This does not look like a valid character file.');
  }
  if (parsed.format !== FORMAT_ID) {
    throw new Error(`Unrecognized format "${String(parsed.format ?? 'missing')}". Expected "${FORMAT_ID}".`);
  }
  const fileVersion = parsed.schemaVersion;
  if (!Number.isInteger(fileVersion) || fileVersion < 1) {
    throw new Error(`Invalid schemaVersion "${String(fileVersion)}". Expected a positive integer.`);
  }
  if (!isPlainObject(parsed.character)) {
    throw new Error('Invalid save file: missing "character" object.');
  }

  let current = deepClone(parsed);
  const migratedFrom = fileVersion < SCHEMA_VERSION ? fileVersion : null;
  const isFutureVersion = fileVersion > SCHEMA_VERSION;

  while (current.schemaVersion < SCHEMA_VERSION) {
    const fn = MIGRATIONS[current.schemaVersion];
    if (typeof fn !== 'function') {
      throw new Error(`Missing migration path from schemaVersion ${current.schemaVersion} to ${current.schemaVersion + 1}.`);
    }
    current = fn(current);
  }

  if (!isPlainObject(current.extensions)) {
    current.extensions = {};
  }

  return {
    character: normalizeCharacter(current.character),
    preservedEnvelope: current,
    originalSchemaVersion: fileVersion,
    migratedFrom,
    isFutureVersion
  };
}

function parseAndLoadJsonText(rawText) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new Error(`Could not read this character file (${err.message}).`);
  }
  return migrateEnvelope(parsed);
}

function serializeEnvelope(char, preservedEnvelope) {
  const baseEnv = isPlainObject(preservedEnvelope) ? deepClone(preservedEnvelope) : {};
  const baseChar = isPlainObject(baseEnv.character) ? baseEnv.character : {};
  const baseCombat = isPlainObject(baseChar.combat) ? baseChar.combat : {};
  const baseDeath = isPlainObject(baseCombat.deathSaves) ? baseCombat.deathSaves : {};
  const baseAb = isPlainObject(baseChar.abilities) ? baseChar.abilities : {};
  const baseSaves = isPlainObject(baseChar.savingThrows) ? baseChar.savingThrows : {};
  const baseSaveOv = isPlainObject(baseChar.savingThrowOverrides) ? baseChar.savingThrowOverrides : {};
  const baseSkillOv = isPlainObject(baseChar.skillOverrides) ? baseChar.skillOverrides : {};
  const cleanOverrideMap = (baseMap, curMap, validKeys) => {
    const out = {};
    Object.entries(baseMap).forEach(([k, v]) => {
      if (FORBIDDEN_KEYS.has(k)) return;
      if (!validKeys.has(k)) out[k] = deepClone(v);
    });
    Object.entries(isPlainObject(curMap) ? curMap : {}).forEach(([k, v]) => {
      if (FORBIDDEN_KEYS.has(k)) return;
      if (!validKeys.has(k)) {
        out[k] = deepClone(v);
        return;
      }
      const n = toNullableNum(v);
      if (n !== null) out[k] = Math.round(n);
    });
    return out;
  };
  const validAbKeys = new Set(ABILITIES.map(a => a.key));
  const validSkillKeys = new Set(SKILLS.map(s => s.key));
  const baseCurr = isPlainObject(baseChar.currency) ? baseChar.currency : {};
  const basePers = isPlainObject(baseChar.personality) ? baseChar.personality : {};
  const baseDetails = isPlainObject(baseChar.details) ? baseChar.details : {};
  const baseSpell = isPlainObject(baseChar.spellcasting) ? baseChar.spellcasting : {};
  const basePact = isPlainObject(baseSpell.pactMagic) ? baseSpell.pactMagic : {};
  const curPact = isPlainObject(char.spellcasting.pactMagic) ? char.spellcasting.pactMagic : {};
  const pactSlotLevel = Math.min(9, Math.max(1, Math.round(toNum(curPact.slotLevel, 1))));
  const pactSlotsTotal = Math.min(9, Math.max(0, Math.round(toNum(curPact.slotsTotal, 0))));
  const pactSlotsExpended = Math.min(pactSlotsTotal, Math.max(0, Math.round(toNum(curPact.slotsExpended, 0))));
  const rawPrepOvSave = toNullableNum(char.spellcasting.preparedMaxOverride);
  const mergedPrepOv = rawPrepOvSave !== null ? Math.max(0, Math.round(rawPrepOvSave)) : null;
  const baseSpellLevels = isPlainObject(baseSpell.levels) ? baseSpell.levels : {};
  const mergedSpellLevels = { ...deepClone(baseSpellLevels) };
  for (let lvl = 1; lvl <= 9; lvl++) {
    const key = String(lvl);
    const baseLvl = isPlainObject(baseSpellLevels[key]) ? baseSpellLevels[key] : {};
    const curLvl = char.spellcasting.levels[key] || { slotsTotal: 0, slotsExpended: 0, spells: [] };
    mergedSpellLevels[key] = {
      ...baseLvl,
      slotsTotal: curLvl.slotsTotal,
      slotsExpended: curLvl.slotsExpended,
      spells: (Array.isArray(curLvl.spells) ? curLvl.spells : []).filter(isPlainObject).map(sp => ({
        ...deepClone(sp),
        name: sp.name,
        prepared: Boolean(sp.prepared),
        ritual: Boolean(sp.ritual),
        concentration: Boolean(sp.concentration),
        materialCost: String(sp.materialCost ?? '')
      }))
    };
  }

  const mergedVersion = Math.max(
    SCHEMA_VERSION,
    Number.isInteger(baseEnv.schemaVersion) ? baseEnv.schemaVersion : SCHEMA_VERSION
  );

  return {
    ...baseEnv,
    format: FORMAT_ID,
    schemaVersion: mergedVersion,
    appVersion: APP_VERSION,
    savedAt: new Date().toISOString(),
    character: {
      ...baseChar,
      name: char.name,
      playerName: char.playerName,
      classes: (Array.isArray(char.classes) ? char.classes : []).filter(isPlainObject).map(cl => ({
        ...deepClone(cl),
        name: cl.name,
        level: cl.level
      })),
      background: char.background,
      race: char.race,
      alignment: char.alignment,
      xp: char.xp,
      inspiration: char.inspiration,
      proficiencyBonusOverride: char.proficiencyBonusOverride,
      abilities: { ...baseAb, ...char.abilities },
      savingThrows: { ...baseSaves, ...char.savingThrows },
      savingThrowOverrides: cleanOverrideMap(baseSaveOv, char.savingThrowOverrides, validAbKeys),
      skills: { ...(isPlainObject(baseChar.skills) ? baseChar.skills : {}), ...char.skills },
      skillOverrides: cleanOverrideMap(baseSkillOv, char.skillOverrides, validSkillKeys),
      otherProficiencies: char.otherProficiencies,
      combat: {
        ...baseCombat,
        ac: char.combat.ac,
        initiativeOverride: char.combat.initiativeOverride,
        speed: char.combat.speed,
        hpMax: char.combat.hpMax,
        hpCurrent: char.combat.hpCurrent,
        hpTemp: char.combat.hpTemp,
        hitDiceTotal: char.combat.hitDiceTotal,
        hitDiceCurrent: char.combat.hitDiceCurrent,
        deathSaves: {
          ...baseDeath,
          successes: char.combat.deathSaves.successes,
          failures: char.combat.deathSaves.failures
        }
      },
      attacks: (Array.isArray(char.attacks) ? char.attacks : []).filter(isPlainObject).map(row => ({
        ...deepClone(row),
        name: row.name,
        atkBonus: row.atkBonus,
        damageType: row.damageType
      })),
      attacksNotes: char.attacksNotes,
      currency: { ...baseCurr, ...char.currency },
      equipment: char.equipment,
      personality: { ...basePers, ...char.personality },
      featuresAndTraits: char.featuresAndTraits,
      details: { ...baseDetails, ...char.details },
      spellcasting: {
        ...baseSpell,
        className: char.spellcasting.className,
        ability: char.spellcasting.ability,
        saveDcOverride: char.spellcasting.saveDcOverride,
        attackBonusOverride: char.spellcasting.attackBonusOverride,
        preparedMaxOverride: mergedPrepOv,
        pactMagic: {
          ...deepClone(basePact),
          ...deepClone(curPact),
          slotLevel: pactSlotLevel,
          slotsTotal: pactSlotsTotal,
          slotsExpended: pactSlotsExpended
        },
        cantrips: (Array.isArray(char.spellcasting.cantrips) ? char.spellcasting.cantrips : []).filter(isPlainObject).map(sp => ({
          ...deepClone(sp),
          name: sp.name,
          ritual: Boolean(sp.ritual),
          concentration: Boolean(sp.concentration),
          materialCost: String(sp.materialCost ?? '')
        })),
        levels: mergedSpellLevels
      },
      status: {
        ...(isPlainObject(baseChar.status) ? deepClone(baseChar.status) : {}),
        exhaustion: char.status.exhaustion,
        conditions: [...char.status.conditions],
        concentration: char.status.concentration
      },
      resources: Array.isArray(char.resources)
        ? char.resources.map((entry, idx) => normalizeResourceEntry(entry, idx))
        : [],
      companions: Array.isArray(char.companions)
        ? char.companions.map((entry, idx) => normalizeCompanionEntry(entry, idx))
        : [],
      notes: Array.isArray(char.notes)
        ? char.notes.map((entry, idx) => normalizeNoteEntry(entry, idx))
        : [],
      modifiers: Array.isArray(char.modifiers)
        ? char.modifiers.map((entry, idx) => normalizeModifierEntry(entry, idx))
        : [],
      inventory: (() => {
        const baseInv = isPlainObject(baseChar.inventory) ? deepClone(baseChar.inventory) : {};
        const curInv = isPlainObject(char.inventory) ? char.inventory : {};
        return {
          ...baseInv,
          trackEncumbrance: Boolean(curInv.trackEncumbrance),
          variantEncumbrance: Boolean(curInv.variantEncumbrance),
          countCoinWeight: Boolean(curInv.countCoinWeight),
          items: Array.isArray(curInv.items)
            ? curInv.items.filter(isPlainObject).map((entry, idx) => normalizeInventoryItem(entry, idx))
            : []
        };
      })()
    },
    extensions: isPlainObject(baseEnv.extensions) ? baseEnv.extensions : {}
  };
}

/* -----------------------------------------------------------------------
   3. PURE 5E (2014) DERIVED CALCULATIONS
   ----------------------------------------------------------------------- */

function computePreparedSummary(char, derived = null) {
  const d = derived || computeDerived(char);
  const sp = char?.spellcasting || createDefaultSpellcasting();
  let count = 0;
  for (let lvl = 1; lvl <= 9; lvl++) {
    const list = sp.levels?.[String(lvl)]?.spells;
    if (Array.isArray(list)) {
      for (const entry of list) {
        if (entry && entry.prepared) count++;
      }
    }
  }

  let matchedPrepCaster = false;
  let autoSum = 0;
  const classes = Array.isArray(char?.classes) ? char.classes : [];
  for (const cl of classes) {
    const name = String(cl?.name || '').trim().toLowerCase();
    const lvl = Math.max(1, Math.round(toNum(cl?.level, 1)));
    if (/\bwizard\b/.test(name)) {
      matchedPrepCaster = true;
      autoSum += Math.max(1, lvl + d.abilityMods.int);
    } else if (/\bcleric\b|\bdruid\b/.test(name)) {
      matchedPrepCaster = true;
      autoSum += Math.max(1, lvl + d.abilityMods.wis);
    } else if (/\bpaladin\b/.test(name) && lvl >= 2) {
      matchedPrepCaster = true;
      autoSum += Math.max(1, Math.floor(lvl / 2) + d.abilityMods.cha);
    }
  }

  const autoMax = matchedPrepCaster ? autoSum : null;
  const rawOv = toNullableNum(sp.preparedMaxOverride);
  const override = rawOv !== null ? Math.max(0, Math.round(rawOv)) : null;
  const limit = override !== null ? override : autoMax;

  return {
    count,
    autoMax,
    override,
    limit,
    isOverLimit: limit !== null && count > limit
  };
}

function matchesSpellFilter(sp, lvl, filterState) {
  const mode = filterState?.mode || 'all';
  const query = String(filterState?.query || '').trim().toLowerCase();

  if (mode === 'prepared' && !(lvl > 0 && Boolean(sp?.prepared))) return false;
  if (mode === 'ritual' && !Boolean(sp?.ritual)) return false;
  if (mode === 'concentration' && !Boolean(sp?.concentration)) return false;

  if (query) {
    const tokens = query.split(/\s+/).filter(Boolean);
    const fields = [
      [String(sp?.name ?? '').toLowerCase(), 4],
      [String(sp?.school ?? '').toLowerCase(), 3],
      [String(sp?.components ?? '').toLowerCase(), 2],
      [String(sp?.materialCost ?? '').toLowerCase(), 1]
    ];
    for (const tok of tokens) {
      let best = 0;
      for (const [text, weight] of fields) {
        const s = fuzzyFieldTokenScore(text, tok, weight);
        if (s > best) best = s;
      }
      if (best === 0) return false;
    }
  }
  return true;
}

function getAvailableCastSlots(spellcasting, minLevel) {
  const minLvl = Math.max(0, Math.round(toNum(minLevel, 0)));
  if (minLvl === 0 || !spellcasting) return [];

  const options = [];
  for (let lvl = minLvl; lvl <= 9; lvl++) {
    const entry = spellcasting.levels?.[String(lvl)];
    const total = Math.max(0, Math.round(toNum(entry?.slotsTotal, 0)));
    const expended = Math.min(total, Math.max(0, Math.round(toNum(entry?.slotsExpended, 0))));
    if (total > 0) {
      const remaining = total - expended;
      options.push({
        kind: 'standard',
        level: lvl,
        remaining,
        total,
        label: `Lv ${lvl}${lvl > minLvl ? ' (upcast)' : ''} — ${remaining}/${total}`
      });
    }
  }

  const pact = spellcasting.pactMagic;
  const pactLvl = Math.min(9, Math.max(1, Math.round(toNum(pact?.slotLevel, 1))));
  const pactTotal = Math.max(0, Math.round(toNum(pact?.slotsTotal, 0)));
  const pactExpended = Math.min(pactTotal, Math.max(0, Math.round(toNum(pact?.slotsExpended, 0))));
  if (pactTotal > 0 && pactLvl >= minLvl) {
    const remaining = pactTotal - pactExpended;
    options.push({
      kind: 'pact',
      level: pactLvl,
      remaining,
      total: pactTotal,
      label: `Pact Lv ${pactLvl} — ${remaining}/${pactTotal}`
    });
  }
  return options;
}

/* -----------------------------------------------------------------------
   4. APPLICATION STATE (IN-MEMORY + FILE SYSTEM ACCESS HANDLE)
   ----------------------------------------------------------------------- */

export {
  MIGRATIONS, createDefaultSpellcasting, createDefaultCharacter,
  normalizeCharacter, migrateEnvelope, parseAndLoadJsonText, serializeEnvelope,
  computePreparedSummary, matchesSpellFilter, getAvailableCastSlots
};
