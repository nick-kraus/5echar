const fmtMod = n => (n >= 0 ? `+${n}` : `${n}`);
const escHtml = s =>
  String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));
const deepClone = obj => (obj === undefined ? undefined : JSON.parse(JSON.stringify(obj)));

const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const toNum = (v, fallback = 0) => {
  if (v === '' || v === null || v === undefined || typeof v === 'boolean') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const toNullableNum = v => toNum(v, null);
const clampInt = (v, fallback = 0, min = -Infinity, max = Infinity) =>
  Math.min(max, Math.max(min, Math.round(toNum(v, fallback))));
const makeUniqueId = (list, prefix, startAt = 1) => {
  const used = new Set((Array.isArray(list) ? list : []).map(item => String(item?.id || '')));
  let n = startAt;
  while (used.has(`${prefix}_${n}`)) n++;
  return `${prefix}_${n}`;
};
const triggerBlobDownload = (blob, fileName) => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
const slugify = str =>
  String(str || 'character')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'character';


function isTextEditingElement(el) {
  if (!el) return false;
  const tag = (el.tagName || '').toLowerCase();
  if (tag === 'textarea') return true;
  if (tag === 'input') {
    const type = (el.type || 'text').toLowerCase();
    return ['text', 'number', 'search', 'url', 'tel', 'email', 'password'].includes(type);
  }
  return Boolean(el.isContentEditable);
}

const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;
const sanitizeImageDataUrl = raw => {
  const s = String(raw || '').trim();
  return SAFE_IMAGE_DATA_URL_RE.test(s) ? s : '';
};

function isSafeAppOrigin(locOrUrl) {
  if (!locOrUrl) return false;
  let parsed = locOrUrl;
  if (typeof locOrUrl === 'string') {
    try { parsed = new URL(locOrUrl); } catch { return false; }
  }
  if (typeof parsed.protocol !== 'string') return false;
  if (parsed.protocol === 'https:') return true;
  return parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
}

const $ = id => document.getElementById(id);

export {
  fmtMod, escHtml, deepClone,
  isPlainObject, toNum, toNullableNum, clampInt, makeUniqueId,
  triggerBlobDownload, slugify, isTextEditingElement, sanitizeImageDataUrl,
  isSafeAppOrigin, $
};
