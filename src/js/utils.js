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

/* Minimal, zero-dependency, XSS-safe Markdown renderer (escapes HTML first) */

const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const toNum = (v, fallback = 0) => {
  if (v === '' || v === null || v === undefined || typeof v === 'boolean') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const toNullableNum = v => {
  if (v === '' || v === null || v === undefined || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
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

const $ = id => document.getElementById(id);

export {
  fmtMod, escHtml, deepClone,
  isPlainObject, toNum, toNullableNum, slugify,
  isTextEditingElement, $
};
