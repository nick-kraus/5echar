import { ABILITIES, COMPANION_KINDS, FORBIDDEN_KEYS, INVENTORY_CATEGORIES } from './constants.js';
import { isPlainObject, toNum, toNullableNum, clampInt } from './utils.js';
import { normalizeWeight } from './inventory.js';
import { normalizeCompanionEntry } from './rules.js';

const MAX_SOURCE_IMPORT_BYTES = 1024 * 1024;
const MAX_SOURCE_ENTRY_DEPTH = 12;

const SPELL_SCHOOL_MAP = {
  A: 'Abjuration',
  C: 'Conjuration',
  D: 'Divination',
  E: 'Enchantment',
  V: 'Evocation',
  I: 'Illusion',
  N: 'Necromancy',
  T: 'Transmutation'
};

const SIZE_MAP = {
  T: 'Tiny',
  S: 'Small',
  M: 'Medium',
  L: 'Large',
  H: 'Huge',
  G: 'Gargantuan'
};

const DMG_TYPE_MAP = {
  A: 'acid',
  B: 'bludgeoning',
  C: 'cold',
  F: 'fire',
  O: 'force',
  L: 'lightning',
  N: 'necrotic',
  P: 'piercing',
  I: 'poison',
  Y: 'psychic',
  R: 'radiant',
  S: 'slashing',
  T: 'thunder'
};

const WEAPON_PROPERTY_MAP = {
  A: 'ammunition',
  F: 'finesse',
  H: 'heavy',
  L: 'light',
  LD: 'loading',
  R: 'reach',
  S: 'special',
  T: 'thrown',
  '2H': 'two-handed',
  V: 'versatile'
};

const ITEM_TYPE_LABEL_MAP = {
  M: 'Melee Weapon',
  R: 'Ranged Weapon',
  AF: 'Ammunition',
  LA: 'Light Armor',
  MA: 'Medium Armor',
  HA: 'Heavy Armor',
  S: 'Shield',
  P: 'Potion',
  SC: 'Scroll',
  WD: 'Wand',
  RD: 'Rod',
  RG: 'Ring',
  ST: 'Staff',
  G: 'Adventuring Gear',
  A: 'Ammunition',
  AT: "Artisan's Tools",
  T: 'Tool',
  INS: 'Instrument',
  GS: 'Gaming Set',
  TAH: 'Tack & Harness',
  TG: 'Trade Good',
  MNT: 'Mount',
  VEH: 'Vehicle',
  EXP: 'Explosive',
  FD: 'Food & Drink',
  $: 'Treasure',
  $A: 'Art Object',
  $C: 'Currency',
  $G: 'Gemstone'
};

const ATK_TAG_MAP = {
  mw: '*Melee Weapon Attack:*',
  rw: '*Ranged Weapon Attack:*',
  'mw,rw': '*Melee or Ranged Weapon Attack:*',
  'rw,mw': '*Melee or Ranged Weapon Attack:*',
  ms: '*Melee Spell Attack:*',
  rs: '*Ranged Spell Attack:*',
  'ms,rs': '*Melee or Ranged Spell Attack:*',
  'rs,ms': '*Melee or Ranged Spell Attack:*',
  m: '*Melee Attack:*',
  r: '*Ranged Attack:*',
  'm,r': '*Melee or Ranged Attack:*',
  'r,m': '*Melee or Ranged Attack:*',
  aw: '*Area Attack:*',
  as: '*Area Attack:*'
};

const ABILITY_LABEL_MAP = Object.fromEntries(ABILITIES.map(a => [a.key, a.name]));

const WRAPPER_KIND_MAP = [
  ['spell', 'spell'],
  ['item', 'item'],
  ['baseitem', 'item'],
  ['variant', 'item'],
  ['monster', 'creature']
];

const PLURAL_WRAPPER_MAP = [
  ['results', ''],
  ['spells', 'spell'],
  ['items', 'item'],
  ['magicitems', 'item'],
  ['weapons', 'item'],
  ['armor', 'item'],
  ['creatures', 'creature'],
  ['monsters', 'creature']
];

const FULL_ABILITY_KEYS = {
  str: 'strength',
  dex: 'dexterity',
  con: 'constitution',
  int: 'intelligence',
  wis: 'wisdom',
  cha: 'charisma'
};

const KNOWN_ITEM_CODES = new Set(Object.keys(ITEM_TYPE_LABEL_MAP));

function parseOpen5eBool(val) {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') return /^(?:yes|true|1)$/i.test(val.trim());
  return val === 1;
}

function formatGoldCost(val) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return '';
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return '';
    if (/\d\s*(?:cp|sp|ep|gp|pp)\b/i.test(trimmed)) {
      return trimmed.replace(/(\d)\s*(cp|sp|ep|gp|pp)\b/gi, '$1 $2').replace(/\s+/g, ' ').toLowerCase();
    }
  }
  const n = toNullableNum(val);
  return n !== null && n > 0 ? formatCopperValue(Math.round(n * 100)) : '';
}

function parseOpen5eWeight(val) {
  if (val === null || val === undefined || typeof val === 'boolean') return null;
  if (typeof val === 'number') return val > 0 ? normalizeWeight(val) : null;
  const s = String(val).replace(/\s*(?:lbs?\.?|pounds?)\s*$/i, '').trim();
  if (!s) return null;
  const frac = s.match(/^(\d+)\s*\/\s*(\d+)$/);
  const n = frac ? (Number(frac[2]) ? Number(frac[1]) / Number(frac[2]) : null) : toNullableNum(s);
  return n !== null && n > 0 ? normalizeWeight(n) : null;
}

function formatOpen5eCr(raw) {
  const val = raw.challenge_rating_text ?? raw.challenge_rating ?? raw.cr;
  if (val === null || val === undefined || val === '') return '';
  if (typeof val === 'number') {
    if (val === 0.125) return '1/8';
    if (val === 0.25) return '1/4';
    if (val === 0.5) return '1/2';
    return String(val);
  }
  return String(val).trim();
}

function stripSourceCodeSuffix(raw) {
  if (raw && typeof raw === 'object' && typeof raw.uid === 'string') {
    return raw.uid.split('|')[0].trim();
  }
  return String(raw ?? '').split('|')[0].trim();
}

function stripForbiddenKeysDeep(value, depth = 0) {
  if (depth > MAX_SOURCE_ENTRY_DEPTH) return null;
  if (Array.isArray(value)) {
    return value.map(item => stripForbiddenKeysDeep(item, depth + 1));
  }
  if (!isPlainObject(value)) return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(k)) continue;
    out[k] = stripForbiddenKeysDeep(v, depth + 1);
  }
  return out;
}

function formatCopperValue(copper) {
  const n = toNullableNum(copper);
  if (n === null || n <= 0) return '';
  const cp = Math.round(n);
  if (cp >= 100) {
    const gp = cp / 100;
    return cp % 100 === 0 ? `${gp} gp` : `${Math.round(gp * 100) / 100} gp`;
  }
  if (cp >= 10 && cp % 10 === 0) return `${cp / 10} sp`;
  return `${cp} cp`;
}

function titleCaseSourceWord(str) {
  const s = String(str ?? '').trim();
  if (!s) return '';
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function formatSourceNumberWithUnit(num, unit) {
  const n = toNullableNum(num);
  const u = String(unit ?? '').trim();
  if (n === null) return u;
  if (!u) return String(n);
  const singularUnits = new Set(['action', 'bonus action', 'reaction', 'round', 'minute', 'hour', 'day', 'turn', 'foot', 'mile', 'week', 'month', 'year']);
  if (n === 1) return `1 ${u}`;
  if (u === 'foot') return `${n} feet`;
  if (u === 'feet') return `${n} feet`;
  if (singularUnits.has(u)) return `${n} ${u}s`;
  return `${n} ${u}`;
}

function formatSourceInlineTags(input) {
  let text = String(input ?? '');
  if (!text.includes('{@')) return text;

  const tagRe = /\{@([a-zA-Z0-9]+)(?: ([^{}]*))?\}/g;
  for (let pass = 0; pass < 8; pass++) {
    let changed = false;
    text = text.replace(tagRe, (_, rawTag, rawBody = '') => {
      changed = true;
      const tag = rawTag.toLowerCase();
      const body = String(rawBody).trim();
      const parts = body ? body.split('|').map(p => p.trim()) : [];

      if (tag === 'h') return '*Hit:* ';
      if (tag === 'hom') return '*Hit or Miss:* ';
      if (tag === 'm') return '*Miss:* ';
      if (tag === 'hityourspellattack') return 'your spell attack modifier';

      if (tag === 'damage' || tag === 'dice' || tag === 'd20') {
        const expr = parts[1] || parts[0] || '';
        return expr ? `\`${expr}\`` : '';
      }
      if (tag === 'scaledamage' || tag === 'scaledice') {
        const expr = parts[2] || parts[0] || '';
        return expr ? `\`${expr}\`` : '';
      }
      if (tag === 'hit') {
        const val = parts[0] || '';
        if (!val) return '';
        return /^[+-]/.test(val) ? val : `+${val}`;
      }
      if (tag === 'dc') {
        return parts[0] ? `DC ${parts[0]}` : 'DC';
      }
      if (tag === 'recharge') {
        const num = parts[0];
        if (!num || num === '6') return '(Recharge 6)';
        return `(Recharge ${num}\u20136)`;
      }
      if (tag === 'chance') {
        return parts[1] || (parts[0] ? `${parts[0]}%` : '');
      }
      if (tag === 'atk') {
        const key = body.toLowerCase().replace(/\s+/g, '');
        return ATK_TAG_MAP[key] || '*Attack:*';
      }
      if (tag === 'b' || tag === 'bold') return body ? `**${body}**` : '';
      if (tag === 'i' || tag === 'italic') return body ? `*${body}*` : '';
      if (tag === 's' || tag === 'strike') return body ? `~~${body}~~` : '';
      if (tag === 'spell' || tag === 'condition') {
        const label = parts[2] || parts[0] || '';
        return label ? `*${label}*` : '';
      }
      if (tag === 'link') {
        return parts[0] || '';
      }
      return parts[2] || parts[0] || '';
    });
    if (!changed || !text.includes('{@')) break;
  }
  return text.replace(/[ \t]{2,}/g, ' ').replace(/\*Hit:\* {2,}/g, '*Hit:* ');
}

function formatTableCellValue(cell) {
  if (cell === null || cell === undefined) return '';
  if (typeof cell === 'string' || typeof cell === 'number') return formatSourceInlineTags(String(cell));
  if (isPlainObject(cell)) {
    if (isPlainObject(cell.roll)) {
      if (cell.roll.exact !== undefined) return `\`${cell.roll.exact}\``;
      if (cell.roll.min !== undefined && cell.roll.max !== undefined) return `\`${cell.roll.min}\u2013${cell.roll.max}\``;
    }
    if (Array.isArray(cell.entries)) return renderSourceEntries(cell.entries, 2);
    if (cell.entry !== undefined) return formatSourceInlineTags(String(cell.entry));
  }
  return '';
}

function renderSourceTable(tableObj, depth) {
  const lines = [];
  if (tableObj.caption) lines.push(`**${formatSourceInlineTags(tableObj.caption)}**`);
  const labels = Array.isArray(tableObj.colLabels)
    ? tableObj.colLabels.map(lbl => formatSourceInlineTags(String(lbl ?? '')).trim())
    : [];
  const rows = Array.isArray(tableObj.rows) ? tableObj.rows : [];
  rows.forEach(row => {
    if (!Array.isArray(row)) return;
    const cells = row.map(c => formatTableCellValue(c).trim());
    if (cells.every(c => !c)) return;
    if (labels.length === cells.length && labels.some(Boolean)) {
      const pairs = cells.map((val, idx) => (labels[idx] ? `**${labels[idx]}:** ${val}` : val)).filter(Boolean);
      lines.push(`- ${pairs.join(' | ')}`);
    } else {
      lines.push(`- ${cells.filter(Boolean).join(' | ')}`);
    }
  });
  return depth <= MAX_SOURCE_ENTRY_DEPTH ? lines.join('\n') : '';
}

function renderSourceSpellcasting(block, depth) {
  if (!isPlainObject(block) || depth > MAX_SOURCE_ENTRY_DEPTH) return '';
  const chunks = [];
  const title = block.name ? `**${formatSourceInlineTags(block.name)}.** ` : '';
  const headerText = Array.isArray(block.headerEntries) ? renderSourceEntries(block.headerEntries, depth + 1) : '';
  if (title || headerText) chunks.push(`${title}${headerText}`.trim());

  const bullets = [];
  if (Array.isArray(block.will) && block.will.length) {
    bullets.push(`- *At will:* ${block.will.map(s => formatSourceInlineTags(s)).join(', ')}`);
  }
  if (isPlainObject(block.daily)) {
    for (const [key, list] of Object.entries(block.daily)) {
      if (!Array.isArray(list) || !list.length) continue;
      const each = key.endsWith('e') ? ' each' : '';
      const count = key.replace(/e$/i, '');
      bullets.push(`- *${count}/day${each}:* ${list.map(s => formatSourceInlineTags(s)).join(', ')}`);
    }
  }
  if (isPlainObject(block.spells)) {
    const levels = Object.keys(block.spells).sort((a, b) => Number(a) - Number(b));
    levels.forEach(lvlKey => {
      const grp = block.spells[lvlKey];
      if (!isPlainObject(grp) || !Array.isArray(grp.spells) || !grp.spells.length) return;
      const lvlNum = Number(lvlKey);
      const label = lvlNum === 0
        ? 'Cantrips (at will)'
        : `${lvlNum}${lvlNum === 1 ? 'st' : lvlNum === 2 ? 'nd' : lvlNum === 3 ? 'rd' : 'th'} level (${grp.slots || 0} slot${grp.slots === 1 ? '' : 's'})`;
      bullets.push(`- *${label}:* ${grp.spells.map(s => formatSourceInlineTags(s)).join(', ')}`);
    });
  }
  if (bullets.length) chunks.push(bullets.join('\n'));
  if (Array.isArray(block.footerEntries) && block.footerEntries.length) {
    chunks.push(renderSourceEntries(block.footerEntries, depth + 1));
  }
  return chunks.filter(Boolean).join('\n\n');
}

function renderSourceEntries(entries, depth = 0) {
  if (depth > MAX_SOURCE_ENTRY_DEPTH) return '';
  if (typeof entries === 'string') return formatSourceInlineTags(entries).trim();
  if (!Array.isArray(entries)) {
    return isPlainObject(entries) ? renderSourceEntries([entries], depth + 1) : '';
  }

  const blocks = [];
  for (const node of entries) {
    if (typeof node === 'string') {
      const cleaned = formatSourceInlineTags(node).trim();
      if (cleaned) blocks.push(cleaned);
      continue;
    }
    if (!isPlainObject(node)) continue;
    const type = String(node.type || 'entries').toLowerCase();

    if (type === 'list' && Array.isArray(node.items)) {
      const lines = [];
      for (const item of node.items) {
        if (typeof item === 'string') {
          lines.push(`- ${formatSourceInlineTags(item).trim()}`);
        } else if (isPlainObject(item)) {
          const itemHead = item.name ? `**${formatSourceInlineTags(item.name).replace(/\.$/, '')}.** ` : '';
          const body = item.entry !== undefined
            ? renderSourceEntries([item.entry], depth + 1)
            : renderSourceEntries(item.entries, depth + 1);
          if (itemHead || body) lines.push(`- ${itemHead}${body.replace(/\n+/g, ' ')}`.trim());
        }
      }
      if (lines.length) blocks.push(lines.join('\n'));
      continue;
    }

    if (type === 'table') {
      const tbl = renderSourceTable(node, depth + 1);
      if (tbl) blocks.push(tbl);
      continue;
    }

    if (type === 'quote' || type === 'inset' || type === 'insetreadaloud') {
      const inner = [];
      if (node.name) inner.push(`**${formatSourceInlineTags(node.name)}**`);
      if (Array.isArray(node.entries)) {
        const rendered = renderSourceEntries(node.entries, depth + 1);
        if (rendered) inner.push(rendered);
      }
      if (node.by) inner.push(`*${formatSourceInlineTags(node.by)}*`);
      const quoted = inner.join('\n\n')
        .split('\n')
        .map(line => (line.trim() ? `> ${line}` : '>'))
        .join('\n');
      if (quoted) blocks.push(quoted);
      continue;
    }

    if (type === 'spellcasting') {
      const sc = renderSourceSpellcasting(node, depth + 1);
      if (sc) blocks.push(sc);
      continue;
    }

    if (type === 'abilitydc' || type === 'abilityattackmod') {
      const attrs = Array.isArray(node.attributes) ? node.attributes.map(a => String(a).toUpperCase()).join(' / ') : '';
      const prefix = type === 'abilitydc' ? 'save DC' : 'attack modifier';
      if (node.name || attrs) {
        blocks.push(`**${formatSourceInlineTags(node.name || 'Spell')} ${prefix}:** 8 + proficiency bonus + ${attrs} modifier`);
      }
      continue;
    }

    if (type === 'bonus' || type === 'bonusspeed') {
      const val = toNullableNum(node.value);
      if (val !== null) blocks.push(`${val >= 0 ? `+${val}` : val}${type === 'bonusspeed' ? ' ft' : ''}`);
      continue;
    }

    const head = node.name ? `**${formatSourceInlineTags(node.name).replace(/\.$/, '')}.** ` : '';
    const sub = Array.isArray(node.entries)
      ? renderSourceEntries(node.entries, depth + 1)
      : (node.entry !== undefined ? renderSourceEntries([node.entry], depth + 1) : '');
    if (head || sub) blocks.push(`${head}${sub}`.trim());
  }

  return blocks.join('\n\n');
}

function formatSourceCastingTime(timeArr) {
  if (!Array.isArray(timeArr) || !timeArr.length) return '';
  return timeArr.filter(isPlainObject).map(t => {
    const unitRaw = String(t.unit || '').trim().toLowerCase();
    const unit = unitRaw === 'bonus' ? 'bonus action' : unitRaw;
    const base = unit === 'special' ? 'Special' : formatSourceNumberWithUnit(t.number ?? 1, unit);
    const cond = t.condition ? ` (${formatSourceInlineTags(t.condition)})` : '';
    return `${base}${cond}`.trim();
  }).filter(Boolean).join(' or ');
}

function formatSourceSpellRange(rangeObj) {
  if (!isPlainObject(rangeObj)) return typeof rangeObj === 'string' ? formatSourceInlineTags(rangeObj) : '';
  const type = String(rangeObj.type || '').toLowerCase();
  if (type === 'special') return 'Special';
  const dist = isPlainObject(rangeObj.distance) ? rangeObj.distance : {};
  const dType = String(dist.type || '').toLowerCase();
  const amount = toNullableNum(dist.amount);

  if (type === 'point' || !type) {
    if (dType === 'touch' || dType === 'self' || dType === 'sight' || dType === 'unlimited') {
      return titleCaseSourceWord(dType);
    }
    if (dType === 'plane') return 'Unlimited (same plane)';
    if (amount !== null) {
      return formatSourceNumberWithUnit(amount, dType || 'feet');
    }
    return titleCaseSourceWord(dType);
  }

  const unitLabel = dType === 'feet' || dType === 'foot' ? 'foot' : (dType === 'miles' || dType === 'mile' ? 'mile' : dType);
  const shape = type === 'radius' ? `${unitLabel}-radius sphere` : `${unitLabel} ${type}`;
  if (amount !== null && unitLabel) return `Self (${amount}-${shape})`;
  return `Self (${type})`;
}

function detectMaterialCostFromText(text) {
  const s = String(text ?? '');
  const materialConsumed = /which the spell consumes|consumed by the spell/i.test(s);
  const match = s.match(/\b(\d[\d,]*(?:\.\d+)?\s*(?:cp|sp|ep|gp|pp))\b/i);
  const materialCost = match
    ? match[1].replace(/\s*(cp|sp|ep|gp|pp)$/i, ' $1').replace(/\s+/g, ' ').toLowerCase()
    : '';
  return { materialCost, materialConsumed };
}

function formatSourceSpellComponents(compObj) {
  if (!isPlainObject(compObj)) {
    return { components: '', materialCost: '', materialConsumed: false, materialConsumeOptional: false };
  }
  const parts = [];
  let materialCost = '';
  let materialConsumed = false;
  let materialConsumeOptional = false;
  if (compObj.v) parts.push('V');
  if (compObj.s) parts.push('S');
  if (compObj.m) {
    if (typeof compObj.m === 'string') {
      const mText = formatSourceInlineTags(compObj.m).trim();
      parts.push(mText ? `M (${mText})` : 'M');
      const det = detectMaterialCostFromText(mText);
      materialCost = det.materialCost;
      materialConsumed = det.materialConsumed;
    } else if (isPlainObject(compObj.m)) {
      const mText = formatSourceInlineTags(compObj.m.text || '').trim();
      parts.push(mText ? `M (${mText})` : 'M');
      const det = mText ? detectMaterialCostFromText(mText) : { materialCost: '', materialConsumed: false };
      if (compObj.m.cost !== undefined && compObj.m.cost !== null) {
        materialCost = formatCopperValue(compObj.m.cost);
      } else {
        materialCost = det.materialCost;
      }
      if (compObj.m.consume === true) {
        materialConsumed = true;
      } else if (compObj.m.consume === 'optional') {
        materialConsumeOptional = true;
      } else if (compObj.m.consume === undefined) {
        materialConsumed = det.materialConsumed;
      }
    } else {
      parts.push('M');
    }
  }
  if (compObj.r) parts.push('R');
  return { components: parts.join(', '), materialCost, materialConsumed, materialConsumeOptional };
}

function formatSourceSpellDuration(durArr) {
  if (!Array.isArray(durArr) || !durArr.length) return { duration: '', concentration: false };
  let concentration = false;
  const labels = durArr.filter(isPlainObject).map(d => {
    if (d.concentration) concentration = true;
    const type = String(d.type || '').toLowerCase();
    if (type === 'instant') return 'Instantaneous';
    if (type === 'special') return 'Special';
    if (type === 'permanent') {
      const ends = Array.isArray(d.ends) ? d.ends : [];
      if (ends.includes('dispel') && ends.includes('trigger')) return 'Until dispelled or triggered';
      if (ends.includes('dispel')) return 'Until dispelled';
      return 'Permanent';
    }
    if (type === 'timed' && isPlainObject(d.duration)) {
      const span = formatSourceNumberWithUnit(d.duration.amount ?? 1, String(d.duration.type || 'minute').toLowerCase());
      const upTo = d.duration.upTo || d.concentration;
      if (d.concentration) return `Concentration, up to ${span}`;
      return upTo ? `Up to ${span}` : span;
    }
    return titleCaseSourceWord(type);
  }).filter(Boolean);
  return { duration: labels.join(' or '), concentration };
}

function isOpen5eSpell(raw) {
  return raw.casting_time !== undefined
    || typeof raw.desc === 'string'
    || raw.level_int !== undefined
    || raw.spell_level !== undefined
    || isPlainObject(raw.school)
    || typeof raw.components === 'string'
    || raw.verbal !== undefined
    || raw.range_text !== undefined
    || typeof raw.duration === 'string';
}

function normalizeOpen5eSpell(raw) {
  let level = toNullableNum(raw.level_int) ?? toNullableNum(raw.spell_level) ?? toNullableNum(raw.level);
  if (level === null && typeof raw.level === 'string') {
    level = /cantrip/i.test(raw.level) ? 0 : toNullableNum(raw.level.match(/\d+/)?.[0]);
  }
  level = clampInt(level, 0, 0, 9);

  const rawSchool = String(isPlainObject(raw.school) ? (raw.school.name || '') : (raw.school || '')).trim();
  const school = SPELL_SCHOOL_MAP[rawSchool.toUpperCase()] || titleCaseSourceWord(rawSchool);

  let castingTime = String(raw.casting_time || '').trim().replace(/-/g, ' ').replace(/^(\d+)([a-zA-Z])/, '$1 $2');
  if (/^(?:action|bonus action|reaction)$/i.test(castingTime)) castingTime = `1 ${castingTime.toLowerCase()}`;
  const cond = String(raw.reaction_condition || '').trim();
  if (cond && !castingTime.toLowerCase().includes(cond.toLowerCase())) castingTime = `${castingTime} (${cond})`.trim();

  let range = String(raw.range_text || '').trim();
  if (!range) {
    if (typeof raw.range === 'string') range = raw.range.trim();
    else {
      const rNum = toNullableNum(raw.range);
      if (rNum !== null) range = rNum === 0 ? 'Self' : formatSourceNumberWithUnit(rNum, raw.range_unit || 'feet');
    }
  }
  if (/^self$/i.test(range) && raw.shape_type && raw.shape_size) {
    const u = String(raw.shape_size_unit || 'foot').toLowerCase();
    const unitLabel = u === 'feet' || u === 'foot' ? 'foot' : (u === 'miles' || u === 'mile' ? 'mile' : u);
    range = `Self (${raw.shape_size}-${unitLabel} ${raw.shape_type})`;
  }

  const compStr = typeof raw.components === 'string'
    ? raw.components
    : (Array.isArray(raw.components) ? raw.components.join(', ') : '');
  const hasV = raw.verbal !== undefined ? parseOpen5eBool(raw.verbal)
    : (raw.requires_verbal_components !== undefined ? parseOpen5eBool(raw.requires_verbal_components) : /\bV\b/i.test(compStr));
  const hasS = raw.somatic !== undefined ? parseOpen5eBool(raw.somatic)
    : (raw.requires_somatic_components !== undefined ? parseOpen5eBool(raw.requires_somatic_components) : /\bS\b/i.test(compStr));
  const mText = String(raw.material_specified || (typeof raw.material === 'string' ? raw.material : '')).trim();
  const hasM = Boolean(mText) || (typeof raw.material === 'boolean' ? raw.material
    : (raw.requires_material_components !== undefined ? parseOpen5eBool(raw.requires_material_components) : /\bM\b/i.test(compStr)));
  const compParts = [];
  if (hasV) compParts.push('V');
  if (hasS) compParts.push('S');
  if (hasM) compParts.push(mText ? `M (${mText})` : 'M');

  const det = detectMaterialCostFromText(mText);
  const materialCost = formatGoldCost(raw.material_cost) || det.materialCost;
  const materialConsumed = parseOpen5eBool(raw.material_consumed) || det.materialConsumed;

  const ritual = parseOpen5eBool(raw.can_be_cast_as_ritual) || parseOpen5eBool(raw.ritual);
  const concentration = parseOpen5eBool(raw.requires_concentration) || parseOpen5eBool(raw.concentration);
  let duration = String(raw.duration || '').trim();
  if (/^instantaneous$/i.test(duration)) duration = 'Instantaneous';
  if (concentration && duration && !/^concentration\b/i.test(duration)) {
    duration = /^up to\b/i.test(duration)
      ? `Concentration, ${duration.charAt(0).toLowerCase()}${duration.slice(1)}`
      : `Concentration, up to ${duration}`;
  }

  const descParts = [];
  const mainBody = String(raw.desc || '').trim();
  if (mainBody) descParts.push(mainBody);
  const higher = String(raw.higher_level || '').trim();
  if (higher) descParts.push(`*At Higher Levels:* ${higher}`);

  return {
    kind: 'spell',
    level,
    warnings: [],
    materialConsumeOptional: false,
    entry: {
      name: String(raw.name || '').trim(),
      prepared: false,
      school,
      castingTime,
      range,
      components: compParts.join(', '),
      duration,
      ritual,
      concentration,
      materialCost,
      materialConsumed,
      description: descParts.join('\n\n')
    }
  };
}

function normalizeSourceSpell(raw) {
  if (isOpen5eSpell(raw)) return normalizeOpen5eSpell(raw);
  const warnings = [];
  if (raw._copy) warnings.push('This entry uses inheritance metadata (_copy); review fields before saving.');
  const level = clampInt(raw.level, 0, 0, 9);
  const rawSchool = String(raw.school || '').trim();
  const school = SPELL_SCHOOL_MAP[rawSchool.toUpperCase()] || titleCaseSourceWord(rawSchool);
  const { components, materialCost, materialConsumed, materialConsumeOptional } = formatSourceSpellComponents(raw.components);
  const { duration, concentration } = formatSourceSpellDuration(raw.duration);

  const descParts = [];
  const mainBody = renderSourceEntries(raw.entries);
  if (mainBody) descParts.push(mainBody);
  if (Array.isArray(raw.entriesHigherLevel) && raw.entriesHigherLevel.length) {
    raw.entriesHigherLevel.forEach(node => {
      if (!isPlainObject(node)) {
        const rendered = renderSourceEntries([node]);
        if (rendered) descParts.push(rendered);
        return;
      }
      const isHigher = /^at higher levels$/i.test(String(node.name || '').trim());
      const sub = renderSourceEntries(node.entries);
      if (sub) descParts.push(isHigher ? `*At Higher Levels:* ${sub}` : renderSourceEntries([node]));
    });
  }

  return {
    kind: 'spell',
    level,
    warnings,
    materialConsumeOptional: Boolean(materialConsumeOptional),
    entry: {
      name: String(raw.name || '').trim(),
      prepared: false,
      school,
      castingTime: formatSourceCastingTime(raw.time),
      range: formatSourceSpellRange(raw.range),
      components,
      duration,
      ritual: Boolean(raw.meta?.ritual),
      concentration,
      materialCost,
      materialConsumed: Boolean(materialConsumed),
      description: descParts.join('\n\n')
    }
  };
}

function formatWeaponProperties(propArr) {
  if (!Array.isArray(propArr)) return [];
  return propArr.map(p => {
    const code = stripSourceCodeSuffix(p).toUpperCase();
    return WEAPON_PROPERTY_MAP[code] || code.toLowerCase();
  }).filter(Boolean);
}

function formatItemTypeLabel(raw) {
  const code = stripSourceCodeSuffix(raw.type).toUpperCase();
  if (code && ITEM_TYPE_LABEL_MAP[code]) return ITEM_TYPE_LABEL_MAP[code];
  if (raw.wondrous) return 'Wondrous Item';
  if (raw.staff) return 'Staff';
  if (raw.weapon) return 'Weapon';
  if (raw.armor) return 'Armor';
  if (raw.poison) return 'Poison';
  return code ? titleCaseSourceWord(code.toLowerCase()) : '';
}

function inferInventoryCategory(raw) {
  const code = stripSourceCodeSuffix(raw.type).toUpperCase();
  if (code === 'M' || code === 'R' || code === 'AF') return 'Weapon';
  if (code === 'LA' || code === 'MA' || code === 'HA' || code === 'S') return 'Armor';
  if (code === 'P' || code === 'SC' || code === 'FD' || code === 'EXP') return 'Consumable';
  if (code === 'WD' || code === 'RD' || code === 'RG' || code === 'ST') return 'Magic Item';
  if (code === '$' || code === '$A' || code === '$C' || code === '$G') return 'Treasure';
  if (code === 'G' && raw.containerCapacity) return 'Container';
  if (raw.containerCapacity) return 'Container';
  if (raw.weapon || raw.dmg1) return 'Weapon';
  if (raw.armor || raw.ac) return 'Armor';
  if (raw.poison) return 'Consumable';
  const rarity = String(raw.rarity || '').trim().toLowerCase();
  if (raw.wondrous || raw.staff || (rarity && rarity !== 'none' && rarity !== 'unknown' && rarity !== 'varies')) {
    return 'Magic Item';
  }
  return 'Gear';
}

function formatAttunementRequirement(raw) {
  const req = raw.reqAttune;
  if (!req) return { required: false, note: '' };
  if (req === true) return { required: true, note: 'requires attunement' };
  if (typeof req === 'string') {
    const clean = formatSourceInlineTags(req).trim();
    if (!clean || clean.toLowerCase() === 'false') return { required: false, note: '' };
    if (clean.toLowerCase() === 'optional') return { required: true, note: 'attunement optional' };
    return { required: true, note: `requires attunement ${clean}`.replace(/\s+/g, ' ').trim() };
  }
  return { required: false, note: '' };
}

function buildWeaponAttackFromItem(raw) {
  if (!isPlainObject(raw) || !raw.dmg1) return null;
  const dmgType = DMG_TYPE_MAP[stripSourceCodeSuffix(raw.dmgType).toUpperCase()] || '';
  const bonusStr = typeof raw.bonusWeapon === 'string' && /^[+-]\d+$/.test(raw.bonusWeapon.trim())
    ? raw.bonusWeapon.trim()
    : '';
  const primaryDice = `${String(raw.dmg1).trim()}${bonusStr}`;
  const versatile = raw.dmg2 ? ` (${String(raw.dmg2).trim()}${bonusStr} versatile)` : '';
  const damageType = `${primaryDice}${dmgType ? ` ${dmgType}` : ''}${versatile}`.trim();
  return {
    name: String(raw.name || '').trim(),
    atkBonus: '',
    damageType
  };
}

function isOpen5eItem(raw) {
  return typeof raw.desc === 'string'
    || raw.cost !== undefined
    || raw.damage_dice !== undefined
    || raw.ac_base !== undefined
    || raw.base_ac !== undefined
    || raw.ac_display !== undefined
    || raw.ac_string !== undefined
    || raw.requires_attunement !== undefined
    || isPlainObject(raw.rarity)
    || isPlainObject(raw.category)
    || isPlainObject(raw.weapon)
    || isPlainObject(raw.armor)
    || typeof raw.category === 'string';
}

function formatOpen5eAttunement(raw) {
  const req = raw.requires_attunement;
  if (req === true) {
    const detail = String(raw.attunement_detail || '').trim();
    return { required: true, note: detail ? `requires attunement ${detail}` : 'requires attunement' };
  }
  if (typeof req === 'string') {
    const s = req.trim();
    if (!s || /^(?:no|false)$/i.test(s)) return { required: false, note: '' };
    if (/^(?:yes|true)$/i.test(s)) return { required: true, note: 'requires attunement' };
    return { required: true, note: /^requires attunement/i.test(s) ? s : `requires attunement ${s}` };
  }
  return { required: false, note: '' };
}

function buildOpen5eWeaponAttack(raw, weap) {
  if (!weap || !weap.damage_dice) return null;
  const dmgType = String(isPlainObject(weap.damage_type) ? (weap.damage_type.name || '') : (weap.damage_type || '')).trim().toLowerCase();
  let versatile = '';
  for (const p of (Array.isArray(weap.properties) ? weap.properties : [])) {
    if (typeof p === 'string') {
      const m = p.match(/versatile\s*\(([^)]+)\)/i);
      if (m) versatile = ` (${m[1].trim()} versatile)`;
    } else if (isPlainObject(p) && /versatile/i.test(String(p.property?.name || p.name || '')) && p.detail) {
      versatile = ` (${String(p.detail).trim()} versatile)`;
    }
  }
  return {
    name: String(raw.name || '').trim(),
    atkBonus: '',
    damageType: `${String(weap.damage_dice).trim()}${dmgType ? ` ${dmgType}` : ''}${versatile}`.trim()
  };
}

function inferOpen5eItemCategory(weap, arm, catLabel, rarity) {
  if (weap || /\b(?:weapons?|ammunition)\b/i.test(catLabel)) return 'Weapon';
  if (arm || /\b(?:armor|shields?)\b/i.test(catLabel)) return 'Armor';
  if (/\b(?:potions?|scrolls?|poisons?|food|drink|consumables?|explosives?)\b/i.test(catLabel)) return 'Consumable';
  if (/\b(?:containers?|packs?|pouch(?:es)?|chests?|quivers?)\b/i.test(catLabel)) return 'Container';
  if (/\b(?:treasure|gems?|art objects?|trade goods?)\b/i.test(catLabel)) return 'Treasure';
  if (/\b(?:wondrous|rings?|rods?|staff|staves|wands?)\b/i.test(catLabel) || (rarity && !/^(none|unknown|varies)$/i.test(rarity))) return 'Magic Item';
  return 'Gear';
}

function normalizeOpen5eItem(raw) {
  const catLabel = String(isPlainObject(raw.category) ? (raw.category.name || '') : (raw.category || raw.type || '')).trim();
  const rarity = String(isPlainObject(raw.rarity) ? (raw.rarity.name || '') : (raw.rarity || '')).trim();
  const weap = isPlainObject(raw.weapon) ? raw.weapon : (raw.damage_dice ? raw : null);
  const arm = isPlainObject(raw.armor)
    ? raw.armor
    : ((raw.ac_base !== undefined || raw.base_ac !== undefined || raw.ac_display !== undefined || raw.ac_string !== undefined) ? raw : null);
  const category = inferOpen5eItemCategory(weap, arm, catLabel, rarity);
  const attune = formatOpen5eAttunement(raw);
  const weaponAttack = buildOpen5eWeaponAttack(raw, weap);

  const metaBits = [];
  if (catLabel) metaBits.push(catLabel);
  if (rarity && rarity.toLowerCase() !== 'none') metaBits.push(rarity);
  if (attune.note) metaBits.push(`(${attune.note})`);

  const statBits = [];
  if (weaponAttack) statBits.push(`Damage: ${weaponAttack.damageType}`);
  if (weap && Array.isArray(weap.properties) && weap.properties.length) {
    const props = weap.properties.map(p => {
      if (typeof p === 'string') return p.trim();
      const name = String(p?.property?.name || p?.name || '').trim();
      return name ? (p.detail ? `${name} (${p.detail})` : name) : '';
    }).filter(Boolean);
    if (props.length) statBits.push(`Properties: ${props.join(', ')}`);
  }
  const wRange = weap ? toNullableNum(weap.range) : null;
  if (wRange !== null && wRange > 0) {
    const wLong = toNullableNum(weap.long_range);
    statBits.push(`Range: ${wLong !== null && wLong > 0 ? `${wRange}/${wLong}` : wRange} ft`);
  }
  if (arm) {
    const acVal = arm.ac_display ?? arm.ac_string ?? arm.ac_base ?? arm.base_ac;
    if (acVal !== undefined && acVal !== null && acVal !== '') statBits.push(`AC ${acVal}`);
    const strReq = toNullableNum(arm.strength_score_required ?? arm.strength_requirement);
    if (strReq !== null && strReq > 0) statBits.push(`STR ${strReq}`);
    if (arm.grants_stealth_disadvantage || arm.stealth_disadvantage) statBits.push('Stealth Disadvantage');
  }

  const noteBlocks = [];
  if (metaBits.length) noteBlocks.push(`*${metaBits.join(', ')}*`);
  if (statBits.length) noteBlocks.push(statBits.join(' | '));
  const body = String(raw.desc || '').trim();
  if (body) noteBlocks.push(body);

  return {
    kind: 'item',
    warnings: [],
    requiresAttunement: attune.required,
    attunementNote: attune.note,
    weaponAttack,
    entry: {
      name: String(raw.name || '').trim(),
      quantity: 1,
      weight: parseOpen5eWeight(raw.weight),
      category: INVENTORY_CATEGORIES.includes(category) ? category : 'Gear',
      equipped: false,
      attuned: false,
      value: formatGoldCost(raw.cost),
      notes: noteBlocks.join('\n\n')
    }
  };
}

function normalizeSourceItem(raw) {
  if (isOpen5eItem(raw)) return normalizeOpen5eItem(raw);
  const warnings = [];
  if (raw._copy) warnings.push('This entry uses inheritance metadata (_copy); review fields before saving.');
  const category = inferInventoryCategory(raw);
  const weight = normalizeWeight(raw.weight);
  const value = formatCopperValue(raw.value);
  const attune = formatAttunementRequirement(raw);
  const weaponAttack = buildWeaponAttackFromItem(raw);

  const metaBits = [];
  const typeLabel = formatItemTypeLabel(raw);
  if (raw.weaponCategory) {
    metaBits.push(`${titleCaseSourceWord(raw.weaponCategory)} ${typeLabel || 'Weapon'}`.trim());
  } else if (typeLabel) {
    metaBits.push(typeLabel);
  }
  const rarity = String(raw.rarity || '').trim();
  if (rarity && rarity.toLowerCase() !== 'none') metaBits.push(rarity);
  if (attune.note) metaBits.push(`(${attune.note})`);

  const statBits = [];
  if (weaponAttack) statBits.push(`Damage: ${weaponAttack.damageType}`);
  const props = formatWeaponProperties(raw.property);
  if (props.length) statBits.push(`Properties: ${props.join(', ')}`);
  if (raw.range) statBits.push(`Range: ${String(raw.range).trim()} ft`);
  if (raw.ac !== undefined && raw.ac !== null && raw.ac !== '') statBits.push(`AC ${raw.ac}`);
  if (raw.bonusAc) statBits.push(`AC ${raw.bonusAc}`);
  if (raw.bonusSpellAttack) statBits.push(`Spell Attack ${raw.bonusSpellAttack}`);
  if (raw.bonusSpellSaveDc) statBits.push(`Spell DC ${raw.bonusSpellSaveDc}`);
  if (raw.charges !== undefined) {
    const rech = raw.recharge ? ` (recharge: ${raw.recharge})` : '';
    statBits.push(`${raw.charges} charges${rech}`);
  }

  const noteBlocks = [];
  if (metaBits.length) noteBlocks.push(`*${metaBits.join(', ')}*`);
  if (statBits.length) noteBlocks.push(statBits.join(' | '));
  const body = renderSourceEntries(raw.entries);
  if (body) noteBlocks.push(body);

  return {
    kind: 'item',
    warnings,
    requiresAttunement: attune.required,
    attunementNote: attune.note,
    weaponAttack,
    entry: {
      name: String(raw.name || '').trim(),
      quantity: 1,
      weight,
      category: INVENTORY_CATEGORIES.includes(category) ? category : 'Gear',
      equipped: false,
      attuned: false,
      value,
      notes: noteBlocks.join('\n\n')
    }
  };
}

function formatCreatureType(raw) {
  const sizes = Array.isArray(raw.size)
    ? raw.size.map(s => SIZE_MAP[String(s).toUpperCase()] || titleCaseSourceWord(s)).filter(Boolean)
    : [];
  let typeLabel = '';
  if (typeof raw.type === 'string') {
    typeLabel = raw.type.trim();
  } else if (isPlainObject(raw.type)) {
    const base = String(raw.type.type || '').trim();
    const tags = Array.isArray(raw.type.tags)
      ? raw.type.tags.map(t => (typeof t === 'string' ? t : (t?.tag || ''))).filter(Boolean)
      : [];
    typeLabel = tags.length ? `${base} (${tags.join(', ')})` : base;
  }
  const crVal = isPlainObject(raw.cr) ? String(raw.cr.cr || '').trim() : String(raw.cr ?? '').trim();
  const base = [sizes.join(' or '), typeLabel].filter(Boolean).join(' ');
  if (crVal) return base ? `${base} (CR ${crVal})` : `CR ${crVal}`;
  return base;
}

function extractCreatureAc(acList) {
  if (!Array.isArray(acList) || !acList.length) return { ac: 10, detail: '' };
  const first = acList[0];
  if (typeof first === 'number' || typeof first === 'string') {
    const num = Math.max(0, Math.round(toNum(first, 10)));
    return { ac: num, detail: acList.length > 1 ? String(acList.slice(1).map(x => (isPlainObject(x) ? `${x.ac}` : x)).join(', ')) : '' };
  }
  if (isPlainObject(first)) {
    const num = Math.max(0, Math.round(toNum(first.ac, 10)));
    const parts = [];
    if (Array.isArray(first.from) && first.from.length) {
      parts.push(first.from.map(f => formatSourceInlineTags(f)).join(', '));
    }
    if (first.condition) parts.push(formatSourceInlineTags(first.condition));
    return { ac: num, detail: parts.join(' ') };
  }
  return { ac: 10, detail: '' };
}

function formatCreatureSpeed(speedObj, hoverFallback = false) {
  if (typeof speedObj === 'number') return `${speedObj} ft`;
  if (typeof speedObj === 'string') return formatSourceInlineTags(speedObj);
  if (!isPlainObject(speedObj)) return '30 ft';
  const parts = [];
  const modes = ['walk', 'burrow', 'climb', 'fly', 'swim'];
  modes.forEach(mode => {
    const val = speedObj[mode];
    if (val === undefined || val === null || val === false) return;
    const prefix = mode === 'walk' ? '' : `${mode} `;
    if (typeof val === 'number') {
      if (val <= 0) return;
      const hover = mode === 'fly' && (speedObj.canHover || speedObj.hover || hoverFallback) ? ' (hover)' : '';
      parts.push(`${prefix}${val} ft${hover}`);
    } else if (isPlainObject(val) && val.number !== undefined) {
      const cond = val.condition ? ` ${formatSourceInlineTags(val.condition)}` : '';
      parts.push(`${prefix}${val.number} ft${cond}`);
    }
  });
  return parts.join(', ') || '0 ft';
}

function formatCreatureResistList(arr) {
  if (!Array.isArray(arr) || !arr.length) return '';
  return arr.map(entry => {
    if (typeof entry === 'string') return formatSourceInlineTags(entry).trim();
    if (!isPlainObject(entry)) return '';
    const subKey = ['resist', 'immune', 'vulnerable'].find(k => Array.isArray(entry[k]));
    const inner = subKey ? entry[subKey].map(formatSourceInlineTags).join(', ') : '';
    const note = entry.note ? ` ${formatSourceInlineTags(entry.note)}` : '';
    return `${inner}${note}`.trim();
  }).filter(Boolean).join('; ');
}

function formatCreatureSenses(raw) {
  const parts = Array.isArray(raw.senses)
    ? raw.senses.map(s => formatSourceInlineTags(s).trim()).filter(Boolean)
    : [];
  const hasPassive = parts.some(p => /passive/i.test(p));
  if (!hasPassive && raw.passive !== undefined && raw.passive !== null && raw.passive !== '') {
    parts.push(`Passive Perception ${raw.passive}`);
  }
  return parts.join(', ');
}

function formatCreatureSkills(raw) {
  if (!isPlainObject(raw.skill)) return '';
  return Object.entries(raw.skill)
    .filter(([k, v]) => !FORBIDDEN_KEYS.has(k) && v !== undefined && v !== null)
    .map(([k, v]) => `${titleCaseSourceWord(k)} ${String(v).trim()}`)
    .join(', ');
}

function formatCreatureSection(label, list) {
  if (!Array.isArray(list) || !list.length) return '';
  const body = renderSourceEntries(list);
  if (!body) return '';
  return label ? `### ${label}\n\n${body}` : body;
}

function isOpen5eCreature(raw) {
  return raw.hit_points !== undefined
    || raw.armor_class !== undefined
    || raw.challenge_rating !== undefined
    || isPlainObject(raw.ability_scores)
    || (raw.strength !== undefined && raw.dexterity !== undefined);
}

function formatOpen5eFeatureList(label, list, intro = '') {
  if (!Array.isArray(list) || !list.length) return '';
  const sorted = [...list].filter(isPlainObject)
    .sort((a, b) => (toNullableNum(a.order_in_statblock) ?? 0) - (toNullableNum(b.order_in_statblock) ?? 0));
  const blocks = sorted.map(f => {
    let name = String(f.name || '').trim().replace(/\.$/, '');
    const cost = toNullableNum(f.legendary_action_cost);
    if (cost !== null && cost > 1 && !/costs?\s+\d+/i.test(name)) name = `${name} (Costs ${cost} Actions)`;
    const head = name ? `**${name}.** ` : '';
    return `${head}${String(f.desc || '').trim()}`.trim();
  }).filter(Boolean);
  if (!blocks.length) return '';
  const inner = intro ? `${intro.trim()}\n\n${blocks.join('\n\n')}` : blocks.join('\n\n');
  return label ? `### ${label}\n\n${inner}` : inner;
}

function normalizeOpen5eCreature(raw) {
  const sizeName = titleCaseSourceWord(isPlainObject(raw.size) ? raw.size.name : raw.size);
  const typeRaw = String(isPlainObject(raw.type) ? (raw.type.name || '') : (raw.type || '')).trim().toLowerCase();
  const subtype = String(raw.subtype || '').trim();
  const typeLabel = subtype ? `${typeRaw} (${subtype})` : typeRaw;
  const cr = formatOpen5eCr(raw);
  const typeBase = [sizeName, typeLabel].filter(Boolean).join(' ');
  const creatureType = cr ? (typeBase ? `${typeBase} (CR ${cr})` : `CR ${cr}`) : typeBase;

  const ac = Math.max(0, Math.round(toNum(raw.armor_class, 10)));
  const acDetail = String(raw.armor_detail || raw.armor_desc || '').trim();
  const hpMax = Math.max(1, Math.round(toNum(raw.hit_points, 1)));
  const abilities = {};
  ABILITIES.forEach(a => {
    const full = FULL_ABILITY_KEYS[a.key];
    abilities[a.key] = clampInt(raw.ability_scores?.[full] ?? raw[full] ?? raw[a.key], 10, 1, 30);
  });

  const senseParts = [];
  if (typeof raw.senses === 'string' && raw.senses.trim()) {
    senseParts.push(raw.senses.trim());
  } else {
    [['blindsight_range', 'blindsight'], ['darkvision_range', 'darkvision'], ['tremorsense_range', 'tremorsense'], ['truesight_range', 'truesight']]
      .forEach(([k, label]) => {
        const n = toNullableNum(raw[k]);
        if (n !== null && n > 0) senseParts.push(`${label} ${n} ft.`);
      });
  }
  const passiveVal = raw.passive_perception ?? raw.passive;
  if (!senseParts.some(p => /passive/i.test(p)) && passiveVal !== undefined && passiveVal !== null && passiveVal !== '') {
    senseParts.push(`Passive Perception ${passiveVal}`);
  }

  const rawSkills = isPlainObject(raw.skill_bonuses) ? raw.skill_bonuses : (isPlainObject(raw.skills) ? raw.skills : null);
  const skills = rawSkills
    ? Object.entries(rawSkills)
        .filter(([k, v]) => !FORBIDDEN_KEYS.has(k) && v !== undefined && v !== null && v !== '')
        .map(([k, v]) => {
          const n = toNullableNum(v);
          return `${k.split('_').map(titleCaseSourceWord).join(' ')} ${n !== null ? (n >= 0 ? `+${n}` : n) : String(v).trim()}`;
        }).join(', ')
    : '';

  const metaLines = [];
  if (acDetail) metaLines.push(`**AC Notes:** ${acDetail}`);
  if (raw.hit_dice) metaLines.push(`**HP Formula:** \`${raw.hit_dice}\``);
  const savePairs = [];
  if (isPlainObject(raw.saving_throws)) {
    for (const [k, v] of Object.entries(raw.saving_throws)) {
      if (FORBIDDEN_KEYS.has(k) || v === null || v === undefined || v === '') continue;
      const shortKey = Object.entries(FULL_ABILITY_KEYS).find(([, full]) => full === k.toLowerCase())?.[0] || k;
      const n = toNullableNum(v);
      savePairs.push(`${shortKey.toUpperCase()} ${n !== null ? (n >= 0 ? `+${n}` : n) : String(v).trim()}`);
    }
  } else {
    ABILITIES.forEach(a => {
      const n = toNullableNum(raw[`${FULL_ABILITY_KEYS[a.key]}_save`]);
      if (n !== null) savePairs.push(`${a.key.toUpperCase()} ${n >= 0 ? `+${n}` : n}`);
    });
  }
  if (savePairs.length) metaLines.push(`**Saving Throws:** ${savePairs.join(', ')}`);

  const resObj = isPlainObject(raw.resistances_and_immunities) ? raw.resistances_and_immunities : {};
  [['damage_vulnerabilities', 'Damage Vulnerabilities'],
   ['damage_resistances', 'Damage Resistances'],
   ['damage_immunities', 'Damage Immunities'],
   ['condition_immunities', 'Condition Immunities']].forEach(([key, label]) => {
    const val = String(resObj[`${key}_display`] || '').trim()
      || (Array.isArray(resObj[key]) && resObj[key].length ? resObj[key].map(x => (isPlainObject(x) ? x.name : x)).filter(Boolean).join(', ') : '')
      || String(raw[key] || '').trim();
    if (val) metaLines.push(`**${label}:** ${val}`);
  });

  const langStr = isPlainObject(raw.languages)
    ? (String(raw.languages.as_string || '').trim() || (Array.isArray(raw.languages.data) ? raw.languages.data.map(l => (isPlainObject(l) ? l.name : l)).filter(Boolean).join(', ') : ''))
    : String(raw.languages || '').trim();
  if (langStr) metaLines.push(`**Languages:** ${langStr}`);

  const buckets = { ACTION: [], BONUS_ACTION: [], REACTION: [], LEGENDARY_ACTION: [] };
  if (Array.isArray(raw.actions)) {
    raw.actions.filter(isPlainObject).forEach(a => {
      const t = String(a.action_type || 'ACTION').toUpperCase();
      (buckets[t] || buckets.ACTION).push(a);
    });
  }
  if (Array.isArray(raw.bonus_actions)) buckets.BONUS_ACTION.push(...raw.bonus_actions);
  if (Array.isArray(raw.reactions)) buckets.REACTION.push(...raw.reactions);
  if (Array.isArray(raw.legendary_actions)) buckets.LEGENDARY_ACTION.push(...raw.legendary_actions);

  const traitBlocks = [];
  if (metaLines.length) traitBlocks.push(metaLines.join('\n'));
  const traitsText = formatOpen5eFeatureList('', Array.isArray(raw.traits) ? raw.traits : raw.special_abilities);
  if (traitsText) traitBlocks.push(traitsText);
  const actText = formatOpen5eFeatureList('Actions', buckets.ACTION);
  if (actText) traitBlocks.push(actText);
  const bonusText = formatOpen5eFeatureList('Bonus Actions', buckets.BONUS_ACTION);
  if (bonusText) traitBlocks.push(bonusText);
  const reactText = formatOpen5eFeatureList('Reactions', buckets.REACTION);
  if (reactText) traitBlocks.push(reactText);
  const legText = formatOpen5eFeatureList('Legendary Actions', buckets.LEGENDARY_ACTION, String(raw.legendary_desc || ''));
  if (legText) traitBlocks.push(legText);

  return {
    kind: 'creature',
    warnings: [],
    entry: normalizeCompanionEntry({
      name: String(raw.name || '').trim(),
      kind: COMPANION_KINDS.includes(raw.kind) ? raw.kind : 'Companion',
      creatureType,
      ac,
      hpCurrent: hpMax,
      hpMax,
      speed: formatCreatureSpeed(raw.speed, Boolean(raw.speed?.hover || raw.speed_all?.hover)),
      abilities,
      senses: senseParts.join(', '),
      skills,
      traits: traitBlocks.join('\n\n')
    })
  };
}

function normalizeSourceCreature(raw) {
  if (isOpen5eCreature(raw)) return normalizeOpen5eCreature(raw);
  const warnings = [];
  if (raw._copy) warnings.push('This entry uses inheritance metadata (_copy); review fields before saving.');
  const { ac, detail: acDetail } = extractCreatureAc(raw.ac);
  const hpObj = isPlainObject(raw.hp) ? raw.hp : {};
  const hpMax = Math.max(1, Math.round(toNum(hpObj.average, 1)));
  if (hpObj.average === undefined && hpObj.special) {
    warnings.push(`HP is listed as "${formatSourceInlineTags(hpObj.special)}"; defaulted to 1.`);
  }
  const abilities = {};
  ABILITIES.forEach(a => {
    abilities[a.key] = clampInt(raw[a.key], 10, 1, 30);
  });

  const metaLines = [];
  if (acDetail) metaLines.push(`**AC Notes:** ${acDetail}`);
  if (hpObj.formula) metaLines.push(`**HP Formula:** \`${hpObj.formula}\``);
  if (isPlainObject(raw.save)) {
    const saves = Object.entries(raw.save)
      .filter(([k]) => !FORBIDDEN_KEYS.has(k))
      .map(([k, v]) => `${k.toUpperCase()} ${String(v).trim()}`)
      .join(', ');
    if (saves) metaLines.push(`**Saving Throws:** ${saves}`);
  }
  const vuln = formatCreatureResistList(raw.vulnerable);
  if (vuln) metaLines.push(`**Damage Vulnerabilities:** ${vuln}`);
  const resist = formatCreatureResistList(raw.resist);
  if (resist) metaLines.push(`**Damage Resistances:** ${resist}`);
  const immune = formatCreatureResistList(raw.immune);
  if (immune) metaLines.push(`**Damage Immunities:** ${immune}`);
  const condImmune = Array.isArray(raw.conditionImmune)
    ? raw.conditionImmune.map(c => (typeof c === 'string' ? c : (c?.conditionImmune?.join?.(', ') || ''))).filter(Boolean).join(', ')
    : '';
  if (condImmune) metaLines.push(`**Condition Immunities:** ${condImmune}`);
  if (Array.isArray(raw.languages) && raw.languages.length) {
    metaLines.push(`**Languages:** ${raw.languages.map(formatSourceInlineTags).join(', ')}`);
  }

  const traitBlocks = [];
  if (metaLines.length) traitBlocks.push(metaLines.join('\n'));
  const passiveTraits = formatCreatureSection('', raw.trait);
  if (passiveTraits) traitBlocks.push(passiveTraits);
  if (Array.isArray(raw.spellcasting) && raw.spellcasting.length) {
    const scText = raw.spellcasting.map(b => renderSourceSpellcasting(b, 0)).filter(Boolean).join('\n\n');
    if (scText) traitBlocks.push(scText);
  }
  const actions = formatCreatureSection('Actions', raw.action);
  if (actions) traitBlocks.push(actions);
  const bonus = formatCreatureSection('Bonus Actions', raw.bonus);
  if (bonus) traitBlocks.push(bonus);
  const reactions = formatCreatureSection('Reactions', raw.reaction);
  if (reactions) traitBlocks.push(reactions);
  const legendary = formatCreatureSection('Legendary Actions', raw.legendary);
  if (legendary) traitBlocks.push(legendary);

  const normalized = normalizeCompanionEntry({
    name: String(raw.name || '').trim(),
    kind: COMPANION_KINDS.includes(raw.kind) ? raw.kind : 'Companion',
    creatureType: formatCreatureType(raw),
    ac,
    hpCurrent: hpMax,
    hpMax,
    speed: formatCreatureSpeed(raw.speed),
    abilities,
    senses: formatCreatureSenses(raw),
    skills: formatCreatureSkills(raw),
    traits: traitBlocks.join('\n\n')
  });

  return {
    kind: 'creature',
    warnings,
    entry: normalized
  };
}

function detectSourceRecordKind(raw, hintKind = '') {
  if (!isPlainObject(raw)) return '';
  if (hintKind === 'spell' || hintKind === 'item' || hintKind === 'creature') return hintKind;

  if (
    isPlainObject(raw.hp)
    || raw.cr !== undefined
    || (raw.str !== undefined && raw.dex !== undefined && raw.con !== undefined)
    || Array.isArray(raw.ac)
    || Array.isArray(raw.action)
    || isOpen5eCreature(raw)
  ) {
    return 'creature';
  }
  if (
    (raw.level !== undefined && raw.school !== undefined)
    || (Array.isArray(raw.time) && isPlainObject(raw.range) && isPlainObject(raw.components))
    || raw.casting_time !== undefined
    || raw.level_int !== undefined
    || raw.spell_level !== undefined
  ) {
    return 'spell';
  }
  const typeCode = stripSourceCodeSuffix(raw.type).toUpperCase();
  if (
    raw.rarity !== undefined
    || raw.dmg1 !== undefined
    || raw.weight !== undefined
    || raw.weaponCategory !== undefined
    || raw.reqAttune !== undefined
    || raw.wondrous
    || raw.containerCapacity
    || raw.cost !== undefined
    || raw.damage_dice !== undefined
    || raw.ac_base !== undefined
    || raw.base_ac !== undefined
    || raw.ac_display !== undefined
    || raw.ac_string !== undefined
    || raw.requires_attunement !== undefined
    || isPlainObject(raw.weapon)
    || isPlainObject(raw.armor)
    || (typeCode && KNOWN_ITEM_CODES.has(typeCode))
  ) {
    return 'item';
  }
  return '';
}

function stripOuterCodeFences(text) {
  let s = String(text ?? '').trim();
  const fence = s.match(/^```(?:json|jsonc|txt)?\s*\r?\n([\s\S]*?)\r?\n```$/i);
  if (fence) s = fence[1].trim();
  return s;
}

function parseSourceDataInput(rawText, { hintKind = '' } = {}) {
  const cleaned = stripOuterCodeFences(rawText);
  if (!cleaned) {
    throw new Error('Paste structured spell, item, or creature data first.');
  }
  const byteLen = new TextEncoder().encode(cleaned).length;
  if (byteLen > MAX_SOURCE_IMPORT_BYTES) {
    throw new Error('Input exceeds the 1 MB import limit.');
  }
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error('Could not read source data. Check that the full block (including outer braces) was copied cleanly.');
  }
  const safe = stripForbiddenKeysDeep(parsed);

  const candidates = [];
  if (Array.isArray(safe)) {
    safe.forEach(item => candidates.push({ raw: item, hint: hintKind }));
  } else if (isPlainObject(safe)) {
    let foundWrapper = false;
    for (const [key, mappedKind] of WRAPPER_KIND_MAP) {
      if (Array.isArray(safe[key])) {
        foundWrapper = true;
        safe[key].forEach(item => candidates.push({ raw: item, hint: mappedKind }));
      }
    }
    if (!foundWrapper && !safe.name) {
      for (const [key, mappedKind] of PLURAL_WRAPPER_MAP) {
        if (Array.isArray(safe[key])) {
          foundWrapper = true;
          safe[key].forEach(item => candidates.push({ raw: item, hint: mappedKind || hintKind }));
        }
      }
    }
    if (!foundWrapper) {
      candidates.push({ raw: safe, hint: hintKind });
    }
  } else {
    throw new Error('Expected a single object, a list of objects, or a grouped data object.');
  }

  const records = [];
  const skipped = [];
  candidates.forEach(({ raw, hint }, idx) => {
    if (!isPlainObject(raw)) {
      skipped.push(`Entry ${idx + 1}: not an object.`);
      return;
    }
    const name = String(raw.name || '').trim();
    if (!name) {
      skipped.push(`Entry ${idx + 1}: missing name.`);
      return;
    }
    const kind = detectSourceRecordKind(raw, hint);
    if (kind === 'spell') {
      records.push(normalizeSourceSpell(raw));
    } else if (kind === 'item') {
      records.push(normalizeSourceItem(raw));
    } else if (kind === 'creature') {
      records.push(normalizeSourceCreature(raw));
    } else {
      skipped.push(`"${name}": unsupported entry type (expected spell, item, or creature).`);
    }
  });

  if (records.length === 0) {
    const reason = skipped.length ? ` ${skipped[0]}` : '';
    throw new Error(`No supported spells, items, or creatures found.${reason}`);
  }
  return { records, skipped };
}

function findDuplicateSpell(character, name, level) {
  const target = String(name || '').trim().toLowerCase();
  if (!target || !character?.spellcasting) return null;
  const targetLvl = clampInt(level, 0, 0, 9);
  const checkLevel = lvl => {
    const list = lvl === 0
      ? character.spellcasting.cantrips
      : character.spellcasting.levels?.[String(lvl)]?.spells;
    if (!Array.isArray(list)) return null;
    const idx = list.findIndex(sp => String(sp?.name || '').trim().toLowerCase() === target);
    return idx >= 0 ? { level: lvl, index: idx, sameLevel: lvl === targetLvl } : null;
  };
  const same = checkLevel(targetLvl);
  if (same) return same;
  for (let lvl = 0; lvl <= 9; lvl++) {
    if (lvl === targetLvl) continue;
    const hit = checkLevel(lvl);
    if (hit) return hit;
  }
  return null;
}

function findDuplicateItem(character, name) {
  const target = String(name || '').trim().toLowerCase();
  const list = character?.inventory?.items;
  if (!target || !Array.isArray(list)) return null;
  const idx = list.findIndex(it => String(it?.name || '').trim().toLowerCase() === target);
  return idx >= 0 ? { index: idx, item: list[idx] } : null;
}

function findDuplicateCompanion(character, name) {
  const target = String(name || '').trim().toLowerCase();
  const list = character?.companions;
  if (!target || !Array.isArray(list)) return null;
  const idx = list.findIndex(c => String(c?.name || '').trim().toLowerCase() === target);
  return idx >= 0 ? { index: idx, companion: list[idx] } : null;
}

export {
  MAX_SOURCE_IMPORT_BYTES,
  stripSourceCodeSuffix,
  stripForbiddenKeysDeep,
  formatCopperValue,
  formatSourceInlineTags,
  renderSourceEntries,
  normalizeSourceSpell,
  buildWeaponAttackFromItem,
  normalizeSourceItem,
  normalizeSourceCreature,
  detectSourceRecordKind,
  parseSourceDataInput,
  findDuplicateSpell,
  findDuplicateItem,
  findDuplicateCompanion
};
