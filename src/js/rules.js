import { ABILITIES, SKILLS, MODIFIER_TARGETS, XP_THRESHOLDS, EXHAUSTION_EFFECTS, CONDITIONS, COMPANION_KINDS } from './constants.js';
import { isPlainObject, toNum, fmtMod, deepClone } from './utils.js';

function getModifierTargetLabel(target) {
  const found = MODIFIER_TARGETS.find(t => t.value === target);
  return found ? found.label : String(target || 'Unknown');
}

function normalizeModifierEntry(raw, fallbackIdx = 0) {
  const src = isPlainObject(raw) ? raw : {};
  const id = String(src.id || '').trim() || `mod_${fallbackIdx + 1}`;
  const label = String(src.label ?? '');
  const enabled = src.enabled !== false;
  const target = String(src.target ?? '').trim() || 'ac';
  const mode = src.mode === 'set' ? 'set' : 'add';
  const value = Math.round(toNum(src.value, 0));
  return {
    ...deepClone(src),
    id,
    label,
    enabled,
    target,
    mode,
    value
  };
}

function makeUniqueModId(existingMods) {
  const used = new Set((Array.isArray(existingMods) ? existingMods : []).map(m => String(m?.id || '')));
  let n = (Array.isArray(existingMods) ? existingMods.length : 0) + 1;
  while (used.has(`mod_${n}`)) n++;
  return `mod_${n}`;
}

function formatModPartValue(val, signed) {
  return signed ? fmtMod(val) : String(val);
}

function applyModList(baseVal, baseLabel, mods, { clampMin = -Infinity, clampMax = Infinity, signed = false } = {}) {
  const list = Array.isArray(mods) ? mods : [];
  const setMods = list.filter(m => m && m.mode === 'set');
  const addMods = list.filter(m => m && m.mode !== 'set');
  const parts = [];
  let running;
  let hasSet = false;
  if (setMods.length > 0) {
    hasSet = true;
    const winner = setMods[setMods.length - 1];
    const setVal = Math.round(toNum(winner.value, baseVal));
    const lbl = String(winner.label || '').trim() || 'Modifier';
    parts.push({ label: `${lbl} (set)`, value: setVal, display: formatModPartValue(setVal, signed), kind: 'set', baseNote: `replaces base ${formatModPartValue(baseVal, signed)}` });
    running = setVal;
  } else {
    parts.push({ label: baseLabel, value: baseVal, display: formatModPartValue(baseVal, signed), kind: 'base' });
    running = baseVal;
  }
  addMods.forEach(m => {
    const delta = Math.round(toNum(m.value, 0));
    const lbl = String(m.label || '').trim() || 'Modifier';
    running += delta;
    parts.push({ label: lbl, value: delta, display: fmtMod(delta), kind: 'add' });
  });
  const clamped = Math.min(clampMax, Math.max(clampMin, running));
  if (clamped !== running) {
    parts.push({ label: clamped === clampMin ? 'Min clamp' : 'Max clamp', value: clamped - running, display: fmtMod(clamped - running), kind: 'clamp' });
  }
  const text = parts
    .map((p, idx) => {
      if (idx === 0) return `${p.display} (${p.label})`;
      return `${p.value >= 0 ? '+ ' : '− '}${Math.abs(p.value)} (${p.label})`;
    })
    .join(' ');
  return {
    value: clamped,
    modified: list.length > 0,
    hasSet,
    parts,
    text
  };
}

function applySpeedModifiers(baseSpeedStr, speedMods) {
  const raw = String(baseSpeedStr ?? '').trim() || '30 ft';
  const mods = Array.isArray(speedMods) ? speedMods : [];
  if (mods.length === 0) {
    return {
      value: raw,
      modified: false,
      baseNum: null,
      effectiveNum: null,
      parts: [{ label: 'Base', value: raw, display: raw, kind: 'base' }],
      text: raw
    };
  }
  const match = raw.match(/^(-?\d+)\s*(.*)$/);
  const setMods = mods.filter(m => m && m.mode === 'set');
  const addMods = mods.filter(m => m && m.mode !== 'set');
  if (!match && setMods.length === 0) {
    return {
      value: raw,
      modified: false,
      baseNum: null,
      effectiveNum: null,
      parts: [{ label: 'Base', value: raw, display: raw, kind: 'base' }],
      text: `${raw} (no leading number to adjust)`
    };
  }
  const baseNum = match ? Number(match[1]) : 0;
  const suffix = match ? (match[2] ? ` ${match[2]}` : ' ft') : ' ft';
  const res = applyModList(baseNum, match ? 'Base' : raw, mods, { clampMin: 0, signed: false });
  const formatted = `${res.value}${suffix}`;
  return {
    value: formatted,
    modified: res.modified,
    baseNum: match ? baseNum : null,
    effectiveNum: res.value,
    parts: res.parts,
    text: `${formatted} = ${res.text}`
  };
}

function normalizeResourceEntry(raw, fallbackIdx = 0) {
  const src = isPlainObject(raw) ? raw : {};
  const max = Math.min(999, Math.max(1, Math.round(toNum(src.max, 1))));
  const current = Math.min(max, Math.max(0, Math.round(toNum(src.current, max))));
  const resetOn = ['short', 'long', 'dawn', 'manual'].includes(src.resetOn) ? src.resetOn : 'long';
  const display = src.display === 'counter' ? 'counter' : 'pips';
  const id = String(src.id || '').trim() || `res_${fallbackIdx + 1}`;
  return {
    ...deepClone(src),
    id,
    name: String(src.name ?? ''),
    current,
    max,
    resetOn,
    display
  };
}

function makeUniqueResourceId(existingList) {
  const used = new Set((existingList || []).map(r => r.id));
  let n = 1;
  while (used.has(`res_${n}`)) n++;
  return `res_${n}`;
}

function resetResourcesForRest(char, restType) {
  if (!char || !Array.isArray(char.resources)) return 0;
  let restored = 0;
  char.resources.forEach(r => {
    const shouldReset =
      restType === 'all' ||
      (restType === 'short' && r.resetOn === 'short') ||
      (restType === 'long' && (r.resetOn === 'short' || r.resetOn === 'long'));
    if (shouldReset && r.current < r.max) {
      r.current = r.max;
      restored++;
    }
  });
  return restored;
}

/* Hit Dice parsing & Long Rest recovery (supports multiclass e.g. "3d10 + 2d6") */
function parseHitDicePool(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return [];
  const bySides = new Map();
  const re = /(\d+)\s*d\s*(\d+)/gi;
  let m;
  while ((m = re.exec(s)) !== null) {
    const count = Number(m[1]);
    const sides = Number(m[2]);
    if (count > 0 && sides >= 2) {
      bySides.set(sides, (bySides.get(sides) || 0) + count);
    }
  }
  return [...bySides.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([sides, count]) => ({ count, sides }));
}

function formatHitDicePool(pool) {
  return (pool || [])
    .filter(d => d.count > 0)
    .sort((a, b) => b.sides - a.sides)
    .map(d => `${d.count}d${d.sides}`)
    .join(' + ');
}

function computeLongRestHitDiceRecovery(totalStr, currentStr) {
  const totalPool = parseHitDicePool(totalStr);
  const curPool = parseHitDicePool(currentStr);
  if (totalPool.length === 0) {
    return { totalCount: 0, cap: 0, regainedCount: 0, nextPool: curPool, nextStr: String(currentStr ?? '') };
  }
  const totalCount = totalPool.reduce((sum, d) => sum + d.count, 0);
  const cap = Math.max(1, Math.floor(totalCount / 2));
  const curBySides = new Map(curPool.map(d => [d.sides, d.count]));
  let remaining = cap;
  let regainedCount = 0;

  const nextPool = totalPool.map(d => {
    const cur = Math.min(d.count, curBySides.get(d.sides) || 0);
    const missing = Math.max(0, d.count - cur);
    const gain = Math.min(missing, remaining);
    remaining -= gain;
    regainedCount += gain;
    return { sides: d.sides, count: cur + gain };
  });

  return {
    totalCount,
    cap,
    regainedCount,
    nextPool,
    nextStr: formatHitDicePool(nextPool)
  };
}

/* -----------------------------------------------------------------------
   COMBAT & QOL PURE HELPERS (HP, DEATH SAVES, CRIT, STATUS HINTS, XP, GP)
   ----------------------------------------------------------------------- */

function getXpProgress(xp, currentLevel = 1) {
  const val = Math.max(0, Math.round(toNum(xp, 0)));
  const lvl = Math.min(20, Math.max(1, Math.round(toNum(currentLevel, 1))));
  let xpLevel = 1;
  for (let i = 0; i < XP_THRESHOLDS.length; i++) {
    if (val >= XP_THRESHOLDS[i]) xpLevel = i + 1;
  }
  const nextThreshold = lvl < 20 ? XP_THRESHOLDS[lvl] : null;
  return {
    xp: val,
    currentLevel: lvl,
    xpLevel,
    nextThreshold,
    remaining: nextThreshold !== null ? Math.max(0, nextThreshold - val) : 0,
    readyToLevel: nextThreshold !== null && val >= nextThreshold
  };
}

function computeTotalGp(currency) {
  const c = isPlainObject(currency) ? currency : {};
  const total =
    Math.max(0, toNum(c.cp, 0)) / 100 +
    Math.max(0, toNum(c.sp, 0)) / 10 +
    Math.max(0, toNum(c.ep, 0)) / 2 +
    Math.max(0, toNum(c.gp, 0)) +
    Math.max(0, toNum(c.pp, 0)) * 10;
  return Math.round(total * 100) / 100;
}

function applyDamageToHp(hpCurrent, hpTemp, amount) {
  const dmg = Math.max(0, Math.round(toNum(amount, 0)));
  const tempStart = Math.max(0, Math.round(toNum(hpTemp, 0)));
  const curStart = Math.max(0, Math.round(toNum(hpCurrent, 0)));
  const absorbed = Math.min(tempStart, dmg);
  const overflow = dmg - absorbed;
  const nextTemp = tempStart - absorbed;
  const nextCurrent = Math.max(0, curStart - overflow);
  const concDc = dmg > 0 ? Math.max(10, Math.floor(dmg / 2)) : null;
  return {
    damage: dmg,
    absorbedByTemp: absorbed,
    hpLost: curStart - nextCurrent,
    nextTemp,
    nextCurrent,
    droppedToZero: curStart > 0 && nextCurrent === 0,
    concDc
  };
}

function computeEffectiveHpMax(hpMax, exhaustion = 0) {
  const base = Math.max(0, Math.round(toNum(hpMax, 0)));
  const exh = Math.min(6, Math.max(0, Math.round(toNum(exhaustion, 0))));
  return exh >= 4 && base > 0 ? Math.max(1, Math.floor(base / 2)) : base;
}

function applyHealingToHp(hpCurrent, hpMax, amount, exhaustion = 0) {
  const heal = Math.max(0, Math.round(toNum(amount, 0)));
  const curStart = Math.max(0, Math.round(toNum(hpCurrent, 0)));
  const baseMax = Math.max(0, Math.round(toNum(hpMax, 0)));
  const exh = Math.min(6, Math.max(0, Math.round(toNum(exhaustion, 0))));
  const effectiveMax = computeEffectiveHpMax(baseMax, exh);
  const cap = effectiveMax > 0 ? effectiveMax : curStart + heal;
  const nextCurrent = Math.min(cap, curStart + heal);
  return {
    healed: nextCurrent - curStart,
    requested: heal,
    effectiveMax,
    cappedByExhaustion: exh >= 4 && baseMax > 0 && curStart + heal > effectiveMax,
    nextCurrent,
    revivedFromZero: curStart === 0 && nextCurrent > 0
  };
}

function applyDeathSaveRoll(deathSaves, rolled) {
  const s0 = Math.min(3, Math.max(0, Math.round(toNum(deathSaves?.successes, 0))));
  const f0 = Math.min(3, Math.max(0, Math.round(toNum(deathSaves?.failures, 0))));
  const r = Math.round(toNum(rolled, 1));
  if (r === 20) {
    return { successes: 0, failures: 0, regainedHp: 1, outcome: 'Nat 20 — Regain 1 HP!' };
  }
  if (r === 1) {
    const failures = Math.min(3, f0 + 2);
    return { successes: s0, failures, regainedHp: 0, outcome: failures >= 3 ? 'Nat 1 — 3 Failures!' : 'Nat 1 — +2 Failures' };
  }
  if (r >= 10) {
    const successes = Math.min(3, s0 + 1);
    return { successes, failures: f0, regainedHp: 0, outcome: successes >= 3 ? 'Stabilized (3 Successes)' : '+1 Success' };
  }
  const failures = Math.min(3, f0 + 1);
  return { successes: s0, failures, regainedHp: 0, outcome: failures >= 3 ? '3 Failures!' : '+1 Failure' };
}

function doubleDamageDice(formula) {
  const s = String(formula ?? '').trim().replace(/\s+/g, '');
  if (!s) return null;
  return s.replace(/(\d*)d(\d+)/gi, (_, cnt, sides) => {
    const n = cnt === '' ? 1 : Number(cnt);
    return `${n * 2}d${sides}`;
  });
}

function getRollStatusHints(status, rollKind, abilityKey = null) {
  const st = isPlainObject(status) ? status : createDefaultStatus();
  const exh = Math.min(6, Math.max(0, Math.round(toNum(st.exhaustion, 0))));
  const conds = new Set(Array.isArray(st.conditions) ? st.conditions.map(c => String(c).toLowerCase()) : []);
  const dis = [];
  const adv = [];
  const autoFail = [];

  if (rollKind === 'ability' || rollKind === 'init') {
    if (exh >= 1) dis.push(`Exhaustion ${exh}`);
    if (conds.has('poisoned')) dis.push('Poisoned');
    if (conds.has('frightened')) dis.push('Frightened');
  } else if (rollKind === 'attack') {
    if (exh >= 3) dis.push(`Exhaustion ${exh}`);
    if (conds.has('blinded')) dis.push('Blinded');
    if (conds.has('frightened')) dis.push('Frightened');
    if (conds.has('poisoned')) dis.push('Poisoned');
    if (conds.has('prone')) dis.push('Prone');
    if (conds.has('restrained')) dis.push('Restrained');
    if (conds.has('invisible')) adv.push('Invisible');
  } else if (rollKind === 'save') {
    if (exh >= 3) dis.push(`Exhaustion ${exh}`);
    if (abilityKey === 'dex' && conds.has('restrained')) dis.push('Restrained');
    if (abilityKey === 'str' || abilityKey === 'dex') {
      ['paralyzed', 'petrified', 'stunned', 'unconscious'].forEach(c => {
        if (conds.has(c)) autoFail.push(c.charAt(0).toUpperCase() + c.slice(1));
      });
    }
  }

  const hints = [];
  if (autoFail.length) hints.push(`Auto-fail (${autoFail.join(', ')})`);
  if (dis.length) hints.push(`Disadv: ${dis.join(', ')}`);
  if (adv.length) hints.push(`Adv: ${adv.join(', ')}`);
  return hints;
}


function normalizeCompanionEntry(raw, fallbackIdx = 0) {
  const src = isPlainObject(raw) ? raw : {};
  const srcAb = isPlainObject(src.abilities) ? src.abilities : {};
  const abilities = {};
  ABILITIES.forEach(a => {
    abilities[a.key] = Math.min(30, Math.max(1, Math.round(toNum(srcAb[a.key], 10))));
  });
  const hpMax = Math.max(0, Math.round(toNum(src.hpMax, 1)));
  const hpCurrent = Math.max(0, Math.round(toNum(src.hpCurrent, hpMax)));
  const kind = COMPANION_KINDS.includes(src.kind) ? src.kind : 'Companion';
  const id = String(src.id || '').trim() || `cmp_${fallbackIdx + 1}`;
  return {
    ...deepClone(src),
    id,
    name: String(src.name ?? ''),
    kind,
    creatureType: String(src.creatureType ?? ''),
    ac: Math.max(0, Math.round(toNum(src.ac, 10))),
    hpCurrent,
    hpMax,
    speed: String(src.speed ?? '30 ft'),
    abilities,
    senses: String(src.senses ?? ''),
    skills: String(src.skills ?? ''),
    traits: String(src.traits ?? '')
  };
}

function makeUniqueCompanionId(existingList) {
  const used = new Set((existingList || []).map(c => c.id));
  let n = 1;
  while (used.has(`cmp_${n}`)) n++;
  return `cmp_${n}`;
}


function createDefaultStatus() {
  return {
    exhaustion: 0,
    conditions: [],
    concentration: ''
  };
}

function computeStatusEffects(status) {
  const st = isPlainObject(status) ? status : createDefaultStatus();
  const exhaustion = Math.min(6, Math.max(0, Math.round(toNum(st.exhaustion, 0))));
  const condList = Array.isArray(st.conditions) ? st.conditions.filter(Boolean) : [];
  const concentration = String(st.concentration ?? '').trim();

  const conditionItems = condList.map(id => {
    const def = CONDITIONS.find(c => c.id === id);
    return def
      ? { id: def.id, name: def.name, summary: def.summary, zeroSpeed: def.zeroSpeed }
      : { id: String(id), name: String(id), summary: 'Custom / unrecognized condition.', zeroSpeed: false };
  });

  let speedHint = null;
  if (exhaustion >= 5 || conditionItems.some(c => c.zeroSpeed)) {
    speedHint = 'zero';
  } else if (exhaustion >= 2) {
    speedHint = 'half';
  }
  const hpMaxHint = exhaustion >= 4 ? 'half' : null;
  const exhaustionLines = EXHAUSTION_EFFECTS.slice(0, exhaustion);
  const isActive = exhaustion > 0 || conditionItems.length > 0 || concentration.length > 0;

  return {
    exhaustion,
    concentration,
    conditionItems,
    exhaustionLines,
    speedHint,
    hpMaxHint,
    isActive
  };
}


function parseBonusString(raw) {
  const s = String(raw ?? '').trim().replace(/\u2212/g, '-');
  if (!s || /^auto$/i.test(s)) return null;
  if (!/^[+-]?\d+$/.test(s)) return null;
  return Number(s);
}

function extractDamageFormula(raw) {
  const s = String(raw ?? '').trim().replace(/\u2212/g, '-');
  if (!s) return null;
  // Handle repeated parenthesized expressions such as "3 × (1d4+1) force"
  const rep = s.match(/^(\d+)\s*[×x*]\s*\(([^)]+)\)/i);
  if (rep) {
    const n = Math.min(20, Math.max(1, Number(rep[1])));
    const inner = rep[2].replace(/\s+/g, '');
    if (inner && /^[+-]?(?:\d*d\d+(?:k[hl]?\d+)?|\d+)(?:[+-](?:\d*d\d+(?:k[hl]?\d+)?|\d+))*$/i.test(inner)) {
      const parts = [];
      for (let i = 0; i < n; i++) parts.push(inner.startsWith('+') ? inner.slice(1) : inner);
      return parts.join('+');
    }
  }
  // Extract leading dice expression (e.g. "1d8+4 piercing", "2d10 fire", "1d6 + 2 + 1d4")
  const lead = s.match(/^([+-]?\d*d\d+(?:k[hl]?\d+)?(?:\s*[+-]\s*(?:\d*d\d+(?:k[hl]?\d+)?|\d+))*)/i);
  if (lead) return lead[1].replace(/\s+/g, '');
  return null;
}

function rollDiceFormula(rawFormula, opts = {}) {
  const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;
  const requestedMode = opts.mode === 'adv' || opts.mode === 'dis' ? opts.mode : 'normal';
  const label = String(opts.label || '').trim();
  const cleaned = String(rawFormula ?? '').replace(/\s+/g, '').replace(/\u2212/g, '-');
  if (!cleaned) {
    throw new Error('Enter a dice formula such as 1d20+5 or 2d6+3.');
  }

  const tokenRe = /([+-]?)(?:(\d*)d(\d+)(?:k([hl]?)(\d+))?|(\d+))/gi;
  const rawTokens = [];
  let lastIndex = 0;
  let match;
  while ((match = tokenRe.exec(cleaned)) !== null) {
    if (match.index !== lastIndex) {
      throw new Error(`Invalid dice syntax near "${cleaned.slice(lastIndex, match.index + 6)}".`);
    }
    lastIndex = tokenRe.lastIndex;
    const sign = match[1] === '-' ? -1 : 1;
    if (match[3] !== undefined) {
      const count = match[2] === '' ? 1 : Number(match[2]);
      const sides = Number(match[3]);
      const keepDir = match[4] ? (match[4].toLowerCase() === 'l' ? 'l' : 'h') : (match[5] ? 'h' : null);
      const keepCount = match[5] !== undefined ? Number(match[5]) : null;
      if (count < 1 || count > 100) throw new Error(`Dice count must be between 1 and 100 (got ${count}).`);
      if (sides < 2 || sides > 1000) throw new Error(`Die sides must be between 2 and 1000 (got d${sides}).`);
      if (keepCount !== null && (keepCount < 1 || keepCount > count)) {
        throw new Error(`Keep count must be between 1 and ${count}.`);
      }
      rawTokens.push({ kind: 'dice', sign, count, sides, keepDir, keepCount });
    } else {
      rawTokens.push({ kind: 'mod', value: sign * Number(match[6]) });
    }
  }
  if (lastIndex !== cleaned.length || rawTokens.length === 0) {
    throw new Error(`Invalid dice formula "${rawFormula}".`);
  }

  // Apply advantage / disadvantage strictly to a single 1d20 term without explicit keep
  const diceTerms = rawTokens.filter(t => t.kind === 'dice');
  const singleD20 =
    diceTerms.length === 1 &&
    diceTerms[0].sign === 1 &&
    diceTerms[0].count === 1 &&
    diceTerms[0].sides === 20 &&
    diceTerms[0].keepCount === null;
  const appliedMode = singleD20 ? requestedMode : 'normal';

  let total = 0;
  let crit = null;
  const terms = rawTokens.map(tok => {
    if (tok.kind === 'mod') {
      total += tok.value;
      return { kind: 'mod', value: tok.value };
    }
    const rollCount = appliedMode !== 'normal' && singleD20 ? 2 : tok.count;
    const keepDir = appliedMode === 'adv' ? 'h' : appliedMode === 'dis' ? 'l' : tok.keepDir;
    const keepCount = appliedMode !== 'normal' && singleD20 ? 1 : tok.keepCount;

    const rolls = [];
    for (let i = 0; i < rollCount; i++) {
      rolls.push(Math.floor(rng() * tok.sides) + 1);
    }

    let kept = rolls;
    let dropped = [];
    if (keepCount !== null && keepCount < rolls.length) {
      const indexed = rolls.map((v, i) => ({ v, i }));
      indexed.sort((a, b) => (keepDir === 'l' ? a.v - b.v : b.v - a.v));
      const keepSet = new Set(indexed.slice(0, keepCount).map(x => x.i));
      kept = rolls.filter((_, i) => keepSet.has(i));
      dropped = rolls.filter((_, i) => !keepSet.has(i));
    }

    const subtotal = kept.reduce((acc, v) => acc + v, 0);
    total += tok.sign * subtotal;

    if (singleD20 && kept.length === 1) {
      if (kept[0] === 20) crit = 'nat20';
      else if (kept[0] === 1) crit = 'nat1';
    }

    return {
      kind: 'dice',
      sign: tok.sign,
      count: rollCount,
      sides: tok.sides,
      keepDir,
      keepCount,
      kept,
      dropped,
      subtotal
    };
  });

  const now = new Date();
  return {
    formula: cleaned,
    label: label || cleaned,
    mode: requestedMode,
    appliedMode,
    terms,
    total,
    crit,
    timestamp: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  };
}


export {
  getModifierTargetLabel, normalizeModifierEntry, makeUniqueModId,
  formatModPartValue, applyModList, applySpeedModifiers,
  normalizeResourceEntry, makeUniqueResourceId, resetResourcesForRest,
  parseHitDicePool, formatHitDicePool, computeLongRestHitDiceRecovery,
  getXpProgress, computeTotalGp, applyDamageToHp, computeEffectiveHpMax,
  applyHealingToHp, applyDeathSaveRoll, doubleDamageDice, getRollStatusHints,
  normalizeCompanionEntry, makeUniqueCompanionId,
  createDefaultStatus, computeStatusEffects,
  parseBonusString, extractDamageFormula, rollDiceFormula
};
