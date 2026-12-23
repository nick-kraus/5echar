// HTML-safe printable ASCII Base85 (excludes ", ', &, <, >, \, `, /, -)
const BASE85_ALPHABET = '!#$%()*+,.0123456789:;=?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[]^_abcdefghijklmnopqrstuvwxyz{|}~';

const DECODE_MAP = new Int8Array(128).fill(-1);
for (let i = 0; i < BASE85_ALPHABET.length; i++) {
  DECODE_MAP[BASE85_ALPHABET.charCodeAt(i)] = i;
}

function encodeBase85(bytes) {
  const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const len = input.length;
  const fullChunks = Math.floor(len / 4);
  const rem = len % 4;
  const out = new Array(fullChunks * 5 + (rem ? rem + 1 : 0));
  let o = 0;

  for (let i = 0; i < fullChunks * 4; i += 4) {
    let v = (input[i] * 16777216) + (input[i + 1] << 16) + (input[i + 2] << 8) + input[i + 3];
    for (let j = 4; j >= 0; j--) {
      out[o + j] = BASE85_ALPHABET[v % 85];
      v = Math.floor(v / 85);
    }
    o += 5;
  }

  if (rem) {
    const base = fullChunks * 4;
    const b0 = input[base] || 0;
    const b1 = rem > 1 ? input[base + 1] : 0;
    const b2 = rem > 2 ? input[base + 2] : 0;
    let v = (b0 * 16777216) + (b1 << 16) + (b2 << 8);
    const digits = new Array(5);
    for (let j = 4; j >= 0; j--) {
      digits[j] = BASE85_ALPHABET[v % 85];
      v = Math.floor(v / 85);
    }
    for (let j = 0; j < rem + 1; j++) {
      out[o++] = digits[j];
    }
  }

  return out.join('');
}

function decodeBase85(str) {
  if (typeof str !== 'string') throw new Error('Expected Base85 string');
  const len = str.length;
  const fullChunks = Math.floor(len / 5);
  const rem = len % 5;
  if (rem === 1) throw new Error('Invalid Base85 payload length');

  const out = new Uint8Array(fullChunks * 4 + (rem ? rem - 1 : 0));
  let o = 0;

  for (let i = 0; i < fullChunks * 5; i += 5) {
    let v = 0;
    for (let j = 0; j < 5; j++) {
      const code = str.charCodeAt(i + j);
      const d = code < 128 ? DECODE_MAP[code] : -1;
      if (d < 0) throw new Error(`Invalid Base85 character at index ${i + j}`);
      v = v * 85 + d;
    }
    if (v > 0xffffffff) throw new Error('Base85 chunk overflow');
    out[o++] = (v >>> 24) & 255;
    out[o++] = (v >>> 16) & 255;
    out[o++] = (v >>> 8) & 255;
    out[o++] = v & 255;
  }

  if (rem) {
    const base = fullChunks * 5;
    let v = 0;
    for (let j = 0; j < 5; j++) {
      let d = 84;
      if (j < rem) {
        const code = str.charCodeAt(base + j);
        d = code < 128 ? DECODE_MAP[code] : -1;
        if (d < 0) throw new Error(`Invalid Base85 character at index ${base + j}`);
      }
      v = v * 85 + d;
    }
    for (let j = 0; j < rem - 1; j++) {
      out[o++] = (v >>> (24 - j * 8)) & 255;
    }
  }

  return out;
}

export { BASE85_ALPHABET, encodeBase85, decodeBase85 };
