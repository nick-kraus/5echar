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

const KNOWN_ITEM_CODES = new Set(Object.keys(ITEM_TYPE_LABEL_MAP));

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
  const materialCost = match ? match[1].replace(/\s+/g, ' ').toLowerCase() : '';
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

function normalizeSourceSpell(raw) {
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

function normalizeSourceItem(raw) {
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

function formatCreatureSpeed(speedObj) {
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
      const hover = mode === 'fly' && speedObj.canHover ? ' (hover)' : '';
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

function normalizeSourceCreature(raw) {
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
  ) {
    return 'creature';
  }
  if (
    (raw.level !== undefined && raw.school !== undefined)
    || (Array.isArray(raw.time) && isPlainObject(raw.range) && isPlainObject(raw.components))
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
