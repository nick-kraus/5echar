import { isPlainObject, slugify, deepClone } from './utils.js';

function normalizeNoteEntry(raw, fallbackIdx = 0) {
  const src = isPlainObject(raw) ? raw : {};
  const id = String(src.id || '').trim() || `note_${fallbackIdx + 1}`;
  return {
    ...deepClone(src),
    id,
    title: String(src.title ?? ''),
    tag: String(src.tag ?? '').trim(),
    date: String(src.date ?? '').trim(),
    body: String(src.body ?? '')
  };
}

function makeUniqueNoteId(existingList) {
  const used = new Set((existingList || []).map(n => n.id));
  let i = 1;
  while (used.has(`note_${i}`)) i++;
  return `note_${i}`;
}

function editDistanceBounded(a, b, maxDist) {
  const al = a.length;
  const bl = b.length;
  if (Math.abs(al - bl) > maxDist) return maxDist + 1;
  if (al === 0) return bl;
  if (bl === 0) return al;
  let prev2 = null;
  let prev = new Array(bl + 1);
  for (let j = 0; j <= bl; j++) prev[j] = j;
  for (let i = 1; i <= al; i++) {
    const cur = new Array(bl + 1);
    cur[0] = i;
    let rowMin = cur[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= bl; j++) {
      const cb = b.charCodeAt(j - 1);
      const cost = ca === cb ? 0 : 1;
      let val = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (prev2 && i > 1 && j > 1 && ca === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === cb) {
        val = Math.min(val, prev2[j - 2] + 1);
      }
      cur[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[bl];
}

function fuzzyFieldTokenScore(text, token, weight) {
  if (!text) return 0;
  const idx = text.indexOf(token);
  if (idx >= 0) {
    const atWordStart = idx === 0 || !/[a-z0-9]/.test(text[idx - 1]);
    return weight * (atWordStart ? 10 : 7);
  }
  const tLen = token.length;
  if (tLen < 2) return 0;
  const words = text.split(/[^a-z0-9]+/);
  let bestScore = 0;
  const fullMaxDist = tLen >= 7 ? 2 : tLen >= 4 ? 1 : 0;

  for (const w of words) {
    if (!w) continue;

    // 1. Full-word fuzzy match (for 4+ char queries)
    if (fullMaxDist > 0) {
      const d = editDistanceBounded(token, w, fullMaxDist);
      if (d <= fullMaxDist) {
        const s = weight * (d === 1 ? 4 : 2);
        if (s > bestScore) bestScore = s;
        continue;
      }
    }

    // 2. Dynamic prefix fuzzy match while typing (e.g. "phu" -> "phandalin", "phund" -> "phandalin")
    if (w.length > tLen) {
      if (tLen <= 3) {
        if (w.length >= 5 && w[0] === token[0]) {
          const d = editDistanceBounded(token, w.slice(0, tLen), 1);
          if (d === 1) {
            const s = weight * 3;
            if (s > bestScore) bestScore = s;
          }
        }
      } else {
        const pMaxDist = tLen >= 7 ? 2 : 1;
        const prefixLens = [tLen];
        if (tLen >= 5) prefixLens.push(tLen - 1);
        if (w.length >= tLen + 1) prefixLens.push(tLen + 1);
        for (const pLen of prefixLens) {
          if (pLen <= 0 || pLen > w.length) continue;
          const d = editDistanceBounded(token, w.slice(0, pLen), pMaxDist);
          if (d <= pMaxDist) {
            const s = weight * (d === 1 ? 3 : 1.5);
            if (s > bestScore) bestScore = s;
            break;
          }
        }
      }
    }
  }
  return bestScore;
}

function scoreNoteMatch(note, filterState) {
  const activeTag = String(filterState?.tag || 'all').trim().toLowerCase();
  if (activeTag && activeTag !== 'all') {
    if (String(note?.tag || '').trim().toLowerCase() !== activeTag) return null;
  }
  const rawQuery = String(filterState?.query || '').trim().toLowerCase();
  if (!rawQuery) return 1;
  const tokens = rawQuery.split(/\s+/).filter(Boolean);
  if (!tokens.length) return 1;

  const fields = [
    [String(note?.title ?? '').toLowerCase(), 4],
    [String(note?.tag ?? '').toLowerCase(), 3],
    [String(note?.date ?? '').toLowerCase(), 2],
    [String(note?.body ?? '').toLowerCase(), 1]
  ];

  let total = 0;
  for (const tok of tokens) {
    let best = 0;
    for (const [text, weight] of fields) {
      const s = fuzzyFieldTokenScore(text, tok, weight);
      if (s > best) best = s;
    }
    if (best === 0) return null;
    total += best;
  }
  return total;
}

function matchesNoteFilter(note, filterState) {
  return scoreNoteMatch(note, filterState) !== null;
}

function findNoteByWikilink(notes, target) {
  const list = Array.isArray(notes) ? notes : [];
  const needle = String(target || '').trim().toLowerCase();
  if (!needle || !list.length) return null;
  const exact = list.find(n => String(n?.title || '').trim().toLowerCase() === needle);
  if (exact) return exact;
  const tokens = needle.split(/\s+/).filter(Boolean);
  let bestNote = null;
  let bestScore = 0;
  for (const n of list) {
    const title = String(n?.title || '').trim().toLowerCase();
    if (!title) continue;
    let total = 0;
    let matchedAll = true;
    for (const tok of tokens) {
      const s = fuzzyFieldTokenScore(title, tok, 1);
      if (s === 0) { matchedAll = false; break; }
      total += s;
    }
    if (matchedAll && total > bestScore) {
      bestScore = total;
      bestNote = n;
    }
  }
  return bestNote;
}

function crc32Bytes(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let b = 0; b < 8; b++) {
      crc = (crc & 1) ? ((crc >>> 1) ^ 0xedb88320) : (crc >>> 1);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZipBytes(entries, now = new Date()) {
  const encoder = new TextEncoder();
  const year = Math.max(1980, now.getFullYear());
  const dosTime = ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((now.getSeconds() >> 1) & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | (((now.getMonth() + 1) & 0x0f) << 5) | (now.getDate() & 0x1f);

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(String(entry.path || ''));
    const dataBytes = entry.content instanceof Uint8Array
      ? entry.content
      : encoder.encode(String(entry.content ?? ''));
    const crc = crc32Bytes(dataBytes);

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);

    localParts.push(local, dataBytes);
    centralParts.push(central);
    offset += local.length + dataBytes.length;
  }

  const centralOffset = offset;
  const centralSize = centralParts.reduce((sum, p) => sum + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, centralOffset, true);
  ev.setUint16(20, 0, true);

  const totalSize = centralOffset + centralSize + eocd.length;
  const out = new Uint8Array(totalSize);
  let cursor = 0;
  for (const p of localParts) { out.set(p, cursor); cursor += p.length; }
  for (const p of centralParts) { out.set(p, cursor); cursor += p.length; }
  out.set(eocd, cursor);
  return out;
}

function buildNotesZip(characterName, notes, now = new Date()) {
  const list = Array.isArray(notes) ? notes : [];
  const folder = `${slugify(characterName || 'character')}-notes`;
  const used = new Set();
  const fileNames = [];
  const entries = list.map(n => {
    const base = makeNoteSlug(n?.title).replace(/\.md$/i, '');
    let name = `${base}.md`;
    let counter = 2;
    while (used.has(name)) {
      name = `${base}-${counter}.md`;
      counter++;
    }
    used.add(name);
    const path = `${folder}/${name}`;
    fileNames.push(path);
    return { path, content: serializeNoteToMarkdown(n, { frontmatter: true }) };
  });
  return {
    fileName: `${folder}.zip`,
    folder,
    fileNames,
    bytes: buildZipBytes(entries, now)
  };
}

function serializeNoteToMarkdown(note, { frontmatter = true } = {}) {
  const title = String(note?.title ?? '').trim() || 'Untitled Note';
  const tag = String(note?.tag ?? '').trim();
  const date = String(note?.date ?? '').trim();
  const body = String(note?.body ?? '').replace(/\r\n?/g, '\n');

  if (frontmatter) {
    const escYaml = v => `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r/g, '\\r').replace(/\n/g, '\\n')}"`;
    const meta = ['---', `title: ${escYaml(title)}`];
    if (tag) meta.push(`tag: ${escYaml(tag)}`);
    if (date) meta.push(`date: ${escYaml(date)}`);
    meta.push('---', '');
    return body ? `${meta.join('\n')}\n${body}\n` : `${meta.join('\n')}\n`;
  }

  const header = [`# ${title}`];
  const parts = [tag, date].filter(Boolean);
  if (parts.length) header.push(`*${parts.join(' · ')}*`);
  return body ? `${header.join('\n')}\n\n${body}\n` : `${header.join('\n')}\n`;
}

function makeNoteSlug(title) {
  let base = String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  if (!base) base = 'note';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(base)) base = `note-${base}`;
  return `${base}.md`;
}


export {
  normalizeNoteEntry, makeUniqueNoteId, editDistanceBounded,
  fuzzyFieldTokenScore, scoreNoteMatch, matchesNoteFilter,
  findNoteByWikilink, crc32Bytes, buildZipBytes, buildNotesZip,
  serializeNoteToMarkdown, makeNoteSlug
};
