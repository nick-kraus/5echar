import { PUBLIC_SHARE_URL, MAX_SHARE_DECOMPRESSED_BYTES } from './constants.js';
import { deepClone, escHtml, isPlainObject } from './utils.js';

function stripImagesForShare(envelope) {
  const cloned = deepClone(envelope);
  let removedImages = false;
  if (cloned && isPlainObject(cloned.character) && isPlainObject(cloned.character.details)) {
    if (cloned.character.details.portrait) {
      cloned.character.details.portrait = '';
      removedImages = true;
    }
    if (cloned.character.details.organizationSymbol) {
      cloned.character.details.organizationSymbol = '';
      removedImages = true;
    }
  }
  return { envelope: cloned, removedImages };
}

function bytesToBase64Url(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(str) {
  const clean = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = clean.length % 4 ? '='.repeat(4 - (clean.length % 4)) : '';
  const binary = atob(clean + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}


async function encodeShareFragment(rawText) {
  const inputBytes = new TextEncoder().encode(String(rawText ?? ''));
  if (typeof CompressionStream === 'function') {
    const cs = new CompressionStream('deflate-raw');
    const writer = cs.writable.getWriter();
    const writeDone = (async () => {
      await writer.write(inputBytes);
      await writer.close();
    })().catch(() => {});
    const outBuf = await new Response(cs.readable).arrayBuffer();
    await writeDone;
    const b64 = bytesToBase64Url(new Uint8Array(outBuf));
    return { fragment: `#s=${b64}`, compressed: true, length: b64.length + 3 };
  }
  const b64 = bytesToBase64Url(inputBytes);
  return { fragment: `#u=${b64}`, compressed: false, length: b64.length + 3 };
}

async function decodeShareFragment(hashStr) {
  const h = String(hashStr ?? '').trim();
  if (!h.startsWith('#s=') && !h.startsWith('#u=')) return null;
  const match = h.match(/^#([su])=([A-Za-z0-9\-_]+)$/);
  if (!match) {
    throw new Error('The link looks incomplete or damaged.');
  }
  const mode = match[1];
  const bytes = base64UrlToBytes(match[2]);
  if (mode === 'u') {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  }
  if (typeof DecompressionStream !== 'function') {
    throw new Error('This browser cannot open compressed share links. Ask for the .5echar file instead.');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  let writeErr = null;
  const writeDone = writer.write(bytes)
    .then(() => writer.close())
    .catch(err => { writeErr = err; });
  const reader = ds.readable.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_SHARE_DECOMPRESSED_BYTES) {
        await reader.cancel().catch(() => {});
        throw new Error('Share link payload is too large.');
      }
      chunks.push(value);
    }
  } finally {
    await writeDone;
  }
  if (writeErr && total === 0) {
    throw new Error('The link looks incomplete or damaged.');
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(merged);
}

function canShareCharacterFile() {
  try {
    if (typeof navigator === 'undefined' || typeof navigator.share !== 'function' || typeof File !== 'function') {
      return false;
    }
    if (typeof navigator.canShare !== 'function') return true;
    const probe = new File(['{}'], 'probe.5echar', { type: 'application/json' });
    return navigator.canShare({ files: [probe] });
  } catch {
    return false;
  }
}

function buildShareLinkPayloads(char, classSummary, fullUrl) {
  const name = String(char?.name || '').trim();
  const cls = String(classSummary || '').trim();
  const label = name
    ? (cls ? `${name} — ${cls} (5echar)` : `${name} (5echar)`)
    : 'D&D 5e Character (5echar)';
  const safeUrl = String(fullUrl ?? '');
  const mdLabel = label.replace(/[\[\]]/g, '');
  return {
    label,
    plain: safeUrl,
    html: `<a href="${escHtml(safeUrl)}">${escHtml(label)}</a>`,
    markdown: `[${mdLabel}](${safeUrl})`
  };
}

function getShareBaseUrl(loc = window.location, fallbackUrl = PUBLIC_SHARE_URL) {
  if (!loc || loc.protocol === 'file:' || loc.origin === 'null') {
    return fallbackUrl;
  }
  return `${loc.origin}${loc.pathname}${loc.search}`;
}


export {
  stripImagesForShare, bytesToBase64Url, base64UrlToBytes,
  encodeShareFragment, decodeShareFragment, canShareCharacterFile,
  buildShareLinkPayloads, getShareBaseUrl
};
