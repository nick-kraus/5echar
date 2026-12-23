import { FORMAT_ID, SCHEMA_VERSION, APP_VERSION, ABILITIES, SKILLS, FORBIDDEN_KEYS, CONDITIONS } from './constants.js';
import { isPlainObject, toNum, toNullableNum, clampInt, deepClone } from './utils.js';
import {
  createDefaultStatus, normalizeResourceEntry, normalizeCompanionEntry, normalizeModifierEntry
} from './rules.js';
import { normalizeNoteEntry, scoreWeightedFields } from './notes.js';
import { createDefaultInventory, normalizeInventory } from './inventory.js';
import { computeDerived } from './derived.js';

const VALID_ABILITY_KEYS = new Set(ABILITIES.map(a => a.key));
const VALID_SKILL_KEYS = new Set(SKILLS.map(s => s.key));
const CURRENCY_KEYS = ['cp', 'sp', 'ep', 'gp', 'pp'];

function ensureCharFields(nextVersion, spec) {
  return env => {
    const oldChar = isPlainObject(env.character) ? env.character : {};
    const patch = {};
    for (const [k, kind] of Object.entries(spec)) {
      patch[k] = kind === 'array'
        ? (Array.isArray(oldChar[k]) ? oldChar[k] : [])
        : (isPlainObject(oldChar[k]) ? oldChar[k] : {});
    }
    return { ...env, schemaVersion: nextVersion, character: { ...oldChar, ...patch } };
  };
}

function normalizeNonNegIntOrNull(v) {
  const n = toNullableNum(v);
  return n !== null ? Math.max(0, Math.round(n)) : null;
}

function normalizeOverrideMap(curMap, validKeys, baseMap = null) {
  const out = {};
  if (isPlainObject(baseMap)) {
    Object.entries(baseMap).forEach(([k, v]) => {
      if (!FORBIDDEN_KEYS.has(k) && !validKeys.has(k)) out[k] = deepClone(v);
    });
  }
  if (isPlainObject(curMap)) {
    Object.entries(curMap).forEach(([k, v]) => {
      if (FORBIDDEN_KEYS.has(k)) return;
      if (!validKeys.has(k)) {
        out[k] = deepClone(v);
        return;
      }
      const n = toNullableNum(v);
      if (n !== null) out[k] = Math.round(n);
    });
  }
  return out;
}

function normalizePactMagic(rawPact, basePact = null) {
  const src = isPlainObject(rawPact) ? rawPact : {};
  const slotsTotal = clampInt(src.slotsTotal, 0, 0, 9);
  return {
    ...(isPlainObject(basePact) ? deepClone(basePact) : {}),
    ...deepClone(src),
    slotLevel: clampInt(src.slotLevel, 1, 1, 9),
    slotsTotal,
    slotsExpended: clampInt(src.slotsExpended, 0, 0, slotsTotal)
  };
}

const SPELL_STRING_KEYS = ['school', 'castingTime', 'range', 'components', 'duration', 'description', 'materialCost'];

function pickStrings(src, template) {
  const out = {};
  for (const k of Object.keys(template)) out[k] = String(src[k] ?? '');
  return out;
}

function pickNonNegInts(src, keys) {
  const out = {};
  for (const k of keys) out[k] = clampInt(src[k], 0, 0);
  return out;
}

function normalizeSpellList(raw, leveled) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(sp => sp !== null && sp !== undefined && (isPlainObject(sp) || String(sp).trim() !== ''))
    .map(sp => {
      const entry = isPlainObject(sp) ? sp : { name: String(sp) };
      const out = { ...deepClone(entry), name: String(entry.name ?? '') };
      if (leveled) out.prepared = Boolean(entry.prepared);
      for (const k of SPELL_STRING_KEYS) out[k] = String(entry[k] ?? '');
      out.ritual = Boolean(entry.ritual);
      out.concentration = Boolean(entry.concentration);
      out.materialConsumed = Boolean(entry.materialConsumed);
      return out;
    });
}

function serializeSpellList(raw, leveled) {
  return (Array.isArray(raw) ? raw : []).filter(isPlainObject).map(sp => {
    const out = { ...deepClone(sp), name: sp.name };
    if (leveled) out.prepared = Boolean(sp.prepared);
    out.ritual = Boolean(sp.ritual);
    out.concentration = Boolean(sp.concentration);
    out.materialCost = String(sp.materialCost ?? '');
    out.materialConsumed = Boolean(sp.materialConsumed);
    return out;
  });
}

const MIGRATIONS = {
  1: env => {
    const oldChar = isPlainObject(env.character) ? env.character : {};
    const { className, level, ...restChar } = oldChar;
    return {
      ...env,
      schemaVersion: 2,
      character: {
        ...restChar,
        classes: [{ name: String(className ?? ''), level: clampInt(level, 1, 1, 20) }]
      }
    };
  },
  2: ensureCharFields(3, { details: 'object' }),
  3: ensureCharFields(4, { spellcasting: 'object' }),
  4: ensureCharFields(5, { savingThrowOverrides: 'object', skillOverrides: 'object' }),
  5: ensureCharFields(6, { status: 'object' }),
  6: ensureCharFields(7, { resources: 'array' }),
  7: ensureCharFields(8, { companions: 'array' }),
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
  9: ensureCharFields(10, { notes: 'array' }),
  10: ensureCharFields(11, { modifiers: 'array' }),
  11: ensureCharFields(12, { inventory: 'object' })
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
  const preparedMaxOverride = normalizeNonNegIntOrNull(srcSpell.preparedMaxOverride);
  const cantrips = normalizeSpellList(srcSpell.cantrips, false);
  const levels = {};
  for (let lvl = 1; lvl <= 9; lvl++) {
    const key = String(lvl);
    const rawLvl = isPlainObject(srcLevels[key]) ? srcLevels[key] : {};
    const total = clampInt(rawLvl.slotsTotal, 0, 0, 9);
    const expended = clampInt(rawLvl.slotsExpended, 0, 0, total);
    levels[key] = { ...deepClone(rawLvl), slotsTotal: total, slotsExpended: expended, spells: normalizeSpellList(rawLvl.spells, true) };
  }

  const abilities = {};
  const savingThrows = {};
  const savingThrowOverrides = normalizeOverrideMap(src.savingThrowOverrides, VALID_ABILITY_KEYS);
  ABILITIES.forEach(a => {
    abilities[a.key] = clampInt(srcAb[a.key], 10, 1, 30);
    savingThrows[a.key] = Boolean(srcSaves[a.key]);
  });

  const skills = {};
  const skillOverrides = normalizeOverrideMap(src.skillOverrides, VALID_SKILL_KEYS);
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
        level: clampInt(entry.level, 1, 1, 20)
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
    xp: clampInt(src.xp, 0, 0),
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
      hpMax: clampInt(srcCombat.hpMax, 0, 0),
      hpCurrent: Math.round(toNum(srcCombat.hpCurrent, 0)),
      hpTemp: clampInt(srcCombat.hpTemp, 0, 0),
      hitDiceTotal: String(srcCombat.hitDiceTotal ?? ''),
      hitDiceCurrent: String(srcCombat.hitDiceCurrent ?? ''),
      deathSaves: {
        successes: clampInt(srcDeath.successes, 0, 0, 3),
        failures: clampInt(srcDeath.failures, 0, 0, 3)
      }
    },
    attacks,
    attacksNotes: String(src.attacksNotes ?? ''),
    currency: pickNonNegInts(srcCurr, CURRENCY_KEYS),
    equipment: String(src.equipment ?? ''),
    personality: pickStrings(srcPers, base.personality),
    featuresAndTraits: String(src.featuresAndTraits ?? ''),
    details: pickStrings(srcDetails, base.details),
    spellcasting: {
      ...deepClone(srcSpell),
      className: String(srcSpell.className ?? ''),
      ability: validSpellAb,
      saveDcOverride: toNullableNum(srcSpell.saveDcOverride),
      attackBonusOverride: toNullableNum(srcSpell.attackBonusOverride),
      preparedMaxOverride,
      pactMagic: normalizePactMagic(srcSpell.pactMagic),
      cantrips,
      levels
    },
    status: {
      ...deepClone(srcStatus),
      exhaustion: clampInt(srcStatus.exhaustion, 0, 0, 6),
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
  const baseSpell = isPlainObject(baseChar.spellcasting) ? baseChar.spellcasting : {};
  const mergedPrepOv = normalizeNonNegIntOrNull(char.spellcasting.preparedMaxOverride);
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
      spells: serializeSpellList(curLvl.spells, true)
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
      savingThrowOverrides: normalizeOverrideMap(char.savingThrowOverrides, VALID_ABILITY_KEYS, baseChar.savingThrowOverrides),
      skills: { ...(isPlainObject(baseChar.skills) ? baseChar.skills : {}), ...char.skills },
      skillOverrides: normalizeOverrideMap(char.skillOverrides, VALID_SKILL_KEYS, baseChar.skillOverrides),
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
      currency: { ...(isPlainObject(baseChar.currency) ? baseChar.currency : {}), ...char.currency },
      equipment: char.equipment,
      personality: { ...(isPlainObject(baseChar.personality) ? baseChar.personality : {}), ...char.personality },
      featuresAndTraits: char.featuresAndTraits,
      details: { ...(isPlainObject(baseChar.details) ? baseChar.details : {}), ...char.details },
      spellcasting: {
        ...baseSpell,
        className: char.spellcasting.className,
        ability: char.spellcasting.ability,
        saveDcOverride: char.spellcasting.saveDcOverride,
        attackBonusOverride: char.spellcasting.attackBonusOverride,
        preparedMaxOverride: mergedPrepOv,
        pactMagic: normalizePactMagic(char.spellcasting.pactMagic, baseSpell.pactMagic),
        cantrips: serializeSpellList(char.spellcasting.cantrips, false),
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
      inventory: {
        ...(isPlainObject(baseChar.inventory) ? deepClone(baseChar.inventory) : {}),
        ...normalizeInventory(char.inventory)
      }
    },
    extensions: isPlainObject(baseEnv.extensions) ? baseEnv.extensions : {}
  };
}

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
  const override = normalizeNonNegIntOrNull(sp.preparedMaxOverride);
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
    const fields = [
      [String(sp?.name ?? '').toLowerCase(), 4],
      [String(sp?.school ?? '').toLowerCase(), 3],
      [String(sp?.components ?? '').toLowerCase(), 2],
      [String(sp?.materialCost ?? '').toLowerCase(), 1]
    ];
    if (scoreWeightedFields(query, fields) === null) return false;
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

  const pact = normalizePactMagic(spellcasting.pactMagic);
  if (pact.slotsTotal > 0 && pact.slotLevel >= minLvl) {
    const remaining = pact.slotsTotal - pact.slotsExpended;
    options.push({
      kind: 'pact',
      level: pact.slotLevel,
      remaining,
      total: pact.slotsTotal,
      label: `Pact Lv ${pact.slotLevel} — ${remaining}/${pact.slotsTotal}`
    });
  }
  return options;
}

function isBlankText(v) {
  return String(v ?? '').trim() === '';
}

function isBlankSpellEntry(sp) {
  if (!isPlainObject(sp)) return true;
  if (['name', ...SPELL_STRING_KEYS].some(k => !isBlankText(sp[k]))) return false;
  return !sp.prepared && !sp.ritual && !sp.concentration && !sp.materialConsumed;
}

function isBlankInventoryItem(item) {
  if (!isPlainObject(item)) return true;
  if (!isBlankText(item.name) || !isBlankText(item.value) || !isBlankText(item.notes)) return false;
  return item.weight === null
    && toNum(item.quantity, 1) === 1
    && (item.category || 'Gear') === 'Gear'
    && !item.equipped
    && !item.attuned;
}

function isBlankCompanionEntry(comp) {
  if (!isPlainObject(comp)) return true;
  if (['name', 'creatureType', 'senses', 'skills', 'traits'].some(k => !isBlankText(comp[k]))) return false;
  if ((comp.kind || 'Companion') !== 'Companion') return false;
  if (toNum(comp.ac, 10) !== 10 || toNum(comp.hpMax, 10) !== 10 || toNum(comp.hpCurrent, 10) !== 10) return false;
  if (String(comp.speed ?? '30 ft').trim() !== '30 ft') return false;
  const ab = isPlainObject(comp.abilities) ? comp.abilities : {};
  return ABILITIES.every(a => toNum(ab[a.key], 10) === 10);
}

function isBlankNoteEntry(note) {
  if (!isPlainObject(note)) return true;
  return isBlankText(note.title) && isBlankText(note.tag) && isBlankText(note.body);
}

function isBlankAttackEntry(atk) {
  if (!isPlainObject(atk)) return true;
  return isBlankText(atk.name) && isBlankText(atk.atkBonus) && isBlankText(atk.damageType);
}

function isBlankResourceEntry(res) {
  if (!isPlainObject(res)) return true;
  return isBlankText(res.name)
    && toNum(res.current, 1) === 1
    && toNum(res.max, 1) === 1
    && (res.resetOn || 'long') === 'long'
    && (res.display || 'pips') === 'pips';
}

function isBlankModifierEntry(mod) {
  if (!isPlainObject(mod)) return true;
  return isBlankText(mod.label)
    && mod.enabled !== false
    && (mod.target || 'ac') === 'ac'
    && (mod.mode || 'add') === 'add'
    && toNum(mod.value, 1) === 1;
}

function isBlankClassEntry(cls) {
  if (!isPlainObject(cls)) return true;
  return isBlankText(cls.name) && toNum(cls.level, 1) === 1;
}

export {
  createDefaultSpellcasting, createDefaultCharacter,
  normalizeCharacter, parseAndLoadJsonText, serializeEnvelope,
  computePreparedSummary, matchesSpellFilter, getAvailableCastSlots,
  isBlankSpellEntry, isBlankInventoryItem, isBlankCompanionEntry, isBlankNoteEntry,
  isBlankAttackEntry, isBlankResourceEntry, isBlankModifierEntry, isBlankClassEntry
};
