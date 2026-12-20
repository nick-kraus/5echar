import { INVENTORY_CATEGORIES } from './constants.js';
import { isPlainObject, toNum, toNullableNum, deepClone } from './utils.js';

function roundWeight(n) {
  return Math.round(n * 100) / 100;
}

function normalizeWeight(val) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return null;
  const n = toNullableNum(val);
  if (n === null) return null;
  return Math.max(0, roundWeight(n));
}

function createDefaultInventory() {
  return {
    trackEncumbrance: false,
    variantEncumbrance: false,
    countCoinWeight: false,
    items: []
  };
}

function normalizeInventoryItem(raw, idx = 0) {
  const src = isPlainObject(raw) ? raw : {};
  const idStr = typeof src.id === 'string' && src.id.trim() ? src.id.trim() : `item_${idx + 1}`;
  const category = INVENTORY_CATEGORIES.includes(src.category) ? src.category : 'Gear';
  return {
    ...(isPlainObject(raw) ? deepClone(raw) : {}),
    id: idStr,
    name: String(src.name ?? ''),
    quantity: Math.max(0, Math.round(toNum(src.quantity, 1))),
    weight: normalizeWeight(src.weight),
    category,
    equipped: Boolean(src.equipped),
    attuned: Boolean(src.attuned),
    value: String(src.value ?? ''),
    notes: String(src.notes ?? '')
  };
}

function normalizeInventory(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const rawItems = Array.isArray(src.items) ? src.items : [];
  return {
    ...(isPlainObject(raw) ? deepClone(raw) : {}),
    trackEncumbrance: Boolean(src.trackEncumbrance),
    variantEncumbrance: Boolean(src.variantEncumbrance),
    countCoinWeight: Boolean(src.countCoinWeight),
    items: rawItems.filter(isPlainObject).map((entry, idx) => normalizeInventoryItem(entry, idx))
  };
}

function makeUniqueItemId(items) {
  let maxId = 0;
  (Array.isArray(items) ? items : []).forEach(item => {
    const m = String(item?.id || '').match(/^item_(\d+)$/);
    if (m) maxId = Math.max(maxId, Number(m[1]));
  });
  return `item_${maxId + 1}`;
}

function formatWeight(w) {
  if (w === null || w === undefined || typeof w === 'boolean' || !Number.isFinite(Number(w))) return '—';
  return String(roundWeight(Math.max(0, Number(w))));
}

function computeInventorySummary(inventory, currency, strScore = 10) {
  const inv = normalizeInventory(inventory);
  const curr = isPlainObject(currency) ? currency : {};
  let totalQuantity = 0;
  let equippedCount = 0;
  let attunedCount = 0;
  let itemWeightRaw = 0;
  let unweightedCount = 0;

  inv.items.forEach(item => {
    totalQuantity += item.quantity;
    if (item.equipped) equippedCount++;
    if (item.attuned) attunedCount++;
    if (item.weight === null) {
      unweightedCount++;
    } else {
      itemWeightRaw += item.weight * item.quantity;
    }
  });

  const itemWeight = roundWeight(itemWeightRaw);
  const coinCount = ['cp', 'sp', 'ep', 'gp', 'pp'].reduce(
    (sum, k) => sum + Math.max(0, Math.round(toNum(curr[k], 0))),
    0
  );
  const coinWeight = inv.countCoinWeight ? roundWeight(coinCount / 50) : 0;
  const totalWeight = roundWeight(itemWeight + coinWeight);

  const str = Math.max(1, Math.round(toNum(strScore, 10)));
  const carryCapacity = str * 15;
  const pushDragLift = str * 30;
  const encumberedAt = str * 5;
  const heavilyEncumberedAt = str * 10;
  const pct = carryCapacity > 0 ? Math.min(100, Math.round((totalWeight / carryCapacity) * 1000) / 10) : 0;

  let encumbranceStatus = 'none';
  let encumbranceLabel = '';
  if (inv.trackEncumbrance) {
    if (totalWeight > carryCapacity) {
      encumbranceStatus = 'over_capacity';
      encumbranceLabel = 'Over Capacity (5 ft max speed)';
    } else if (inv.variantEncumbrance && totalWeight > heavilyEncumberedAt) {
      encumbranceStatus = 'heavily_encumbered';
      encumbranceLabel = 'Heavily Encumbered (-20 ft, disadv.)';
    } else if (inv.variantEncumbrance && totalWeight > encumberedAt) {
      encumbranceStatus = 'encumbered';
      encumbranceLabel = 'Encumbered (-10 ft speed)';
    }
  }

  return {
    itemCount: inv.items.length,
    totalQuantity,
    equippedCount,
    attunedCount,
    attunementOverLimit: attunedCount > 3,
    itemWeight,
    unweightedCount,
    coinCount,
    coinWeight,
    totalWeight,
    carryCapacity,
    pushDragLift,
    encumberedAt,
    heavilyEncumberedAt,
    pct,
    encumbranceStatus,
    encumbranceLabel
  };
}

function filterInventoryItems(items, { query = '', category = 'all', filter = 'all' } = {}) {
  const list = Array.isArray(items) ? items : [];
  const q = String(query || '').trim().toLowerCase();
  const cat = String(category || 'all');
  const mode = String(filter || 'all');
  return list.filter(item => {
    if (!item) return false;
    if (cat !== 'all' && item.category !== cat) return false;
    if (mode === 'equipped' && !item.equipped) return false;
    if (mode === 'attuned' && !item.attuned) return false;
    if (!q) return true;
    const hay = `${item.name || ''} ${item.category || ''} ${item.value || ''} ${item.notes || ''}`.toLowerCase();
    return hay.includes(q);
  });
}

function hasPrintableInventory(inventory) {
  if (!isPlainObject(inventory)) return false;
  const items = Array.isArray(inventory.items) ? inventory.items : [];
  return items.length > 0
    || Boolean(inventory.trackEncumbrance)
    || Boolean(inventory.variantEncumbrance)
    || Boolean(inventory.countCoinWeight);
}

function formatInventorySummaryLines(items) {
  const list = Array.isArray(items) ? items : [];
  return list
    .filter(item => item && String(item.name || '').trim())
    .map(item => {
      const name = String(item.name).trim();
      const qty = Math.max(0, Math.round(toNum(item.quantity, 1)));
      const qtySuffix = qty !== 1 ? ` ×${qty}` : '';
      const flags = [];
      if (item.equipped) flags.push('equipped');
      if (item.attuned) flags.push('attuned');
      const flagSuffix = flags.length ? ` *(${flags.join(', ')})*` : '';
      return `- **${name}**${qtySuffix}${flagSuffix}`;
    })
    .join('\n');
}

export {
  roundWeight, normalizeWeight, createDefaultInventory, normalizeInventoryItem,
  normalizeInventory, makeUniqueItemId, formatWeight, computeInventorySummary,
  filterInventoryItems, hasPrintableInventory, formatInventorySummaryLines
};
