import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { FORMAT_ID } from '../src/js/constants.js';
import { isValidOfflineHtml } from '../src/js/storage.js';
import { BASE85_ALPHABET, encodeBase85, decodeBase85 } from '../scripts/base85.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const distDir = path.join(repoRoot, 'dist');
const assetsDir = path.join(distDir, 'assets');

let passed = 0;
function test(name, fn) {
  fn();
  console.log(`PASS: ${name}`);
  passed++;
}

test('dist/ contains expected multi-file and standalone offline artifacts', () => {
  assert.ok(fs.existsSync(path.join(distDir, 'index.html')), 'Missing dist/index.html');
  assert.ok(fs.existsSync(path.join(distDir, 'party.html')), 'Missing dist/party.html');
  assert.ok(fs.existsSync(path.join(distDir, 'server.html')), 'Missing dist/server.html');
  assert.ok(fs.existsSync(path.join(distDir, 'server-guide.html')), 'Missing dist/server-guide.html');
  assert.ok(fs.existsSync(path.join(distDir, '5echar.html')), 'Missing dist/5echar.html');
  assert.ok(fs.existsSync(path.join(distDir, 'samples', 'lyra-vance.5echar')), 'Missing dist/samples/lyra-vance.5echar');
  const assets = fs.readdirSync(assetsDir);
  assert.ok(assets.some(f => /^app\.[0-9a-f]{8}\.js$/.test(f)), 'Missing hashed app.<hash>.js');
  assert.ok(assets.some(f => /^party\.[0-9a-f]{8}\.js$/.test(f)), 'Missing hashed party.<hash>.js');
  assert.ok(assets.some(f => /^server\.[0-9a-f]{8}\.js$/.test(f)), 'Missing hashed server.<hash>.js');
  assert.ok(assets.some(f => /^styles\.[0-9a-f]{8}\.css$/.test(f)), 'Missing hashed styles.<hash>.css');
});

test('dist/ hosted HTML pages reference hashed assets, omit embeddedSampleData, and stay offline-safe', () => {
  const indexHtml = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
  const cssMatch = indexHtml.match(/href="\.\/assets\/(styles\.[0-9a-f]{8}\.css)"/);
  const jsMatch = indexHtml.match(/src="\.\/assets\/(app\.[0-9a-f]{8}\.js)"/);
  assert.ok(cssMatch, 'dist/index.html missing hashed stylesheet link');
  assert.ok(jsMatch, 'dist/index.html missing hashed module script');
  assert.ok(fs.existsSync(path.join(assetsDir, cssMatch[1])));
  assert.ok(fs.existsSync(path.join(assetsDir, jsMatch[1])));
  assert.ok(!indexHtml.includes('id="embeddedSampleData"'), 'dist/index.html should lazy-load sample instead of embedding it');
  assert.ok(!indexHtml.includes('data-offline-bundle="1"'));
  assert.ok(!indexHtml.includes('id="partyView"'), 'Hosted dist/index.html should move #partyView to party.html');
  assert.ok(!indexHtml.includes('id="campaignModalBackdrop"'), 'Hosted dist/index.html should move server console to server.html');
  assert.ok(indexHtml.includes('id="btnPartyView"'), 'Hosted dist/index.html should include Party link');
  assert.ok(indexHtml.includes('id="btnStartSample"'), 'Hosted dist/index.html should include sample button');
  assert.ok(indexHtml.includes('id="btnOpenDropbox"'), 'Hosted dist/index.html should include Dropbox menu button');
  assert.ok(indexHtml.includes('id="btnOpenGDrive"'), 'Hosted dist/index.html should include Google Drive menu button');
  assert.ok(indexHtml.includes('id="dropboxModalBackdrop"'), 'Hosted dist/index.html should include Dropbox modal');
  assert.ok(indexHtml.includes('id="gdriveModalBackdrop"'), 'Hosted dist/index.html should include Google Drive modal');
  assert.ok(indexHtml.includes('href="./party.html"'), 'Hosted dist/index.html should link party.html');
  assert.ok(indexHtml.includes('href="./server.html"'), 'Hosted dist/index.html should link server.html');
  assert.ok(indexHtml.includes('href="./server-guide.html"'), 'Hosted dist/index.html should link server-guide.html');

  const partyHtml = fs.readFileSync(path.join(distDir, 'party.html'), 'utf8');
  const partyJsMatch = partyHtml.match(/src="\.\/assets\/(party\.[0-9a-f]{8}\.js)"/);
  assert.ok(partyJsMatch, 'dist/party.html missing hashed party.<hash>.js script');
  assert.ok(fs.existsSync(path.join(assetsDir, partyJsMatch[1])));
  assert.ok(partyHtml.includes(`./assets/${cssMatch[1]}`), 'dist/party.html should share hashed stylesheet');
  assert.ok(partyHtml.includes('id="partyView"'), 'dist/party.html should contain #partyView');
  assert.ok(partyHtml.includes('id="localBinderDropzone"'), 'dist/party.html should contain #localBinderDropzone');

  const serverHtml = fs.readFileSync(path.join(distDir, 'server.html'), 'utf8');
  const serverJsMatch = serverHtml.match(/src="\.\/assets\/(server\.[0-9a-f]{8}\.js)"/);
  assert.ok(serverJsMatch, 'dist/server.html missing hashed server.<hash>.js script');
  assert.ok(fs.existsSync(path.join(assetsDir, serverJsMatch[1])));
  assert.ok(serverHtml.includes(`./assets/${cssMatch[1]}`), 'dist/server.html should share hashed stylesheet');
  assert.ok(serverHtml.includes('id="campaignConnectPane"'), 'dist/server.html should contain #campaignConnectPane');
  assert.ok(serverHtml.includes('id="paneOverview"'), 'dist/server.html should contain #paneOverview');
  assert.ok(serverHtml.includes('id="paneUsers"'), 'dist/server.html should contain #paneUsers');
  assert.ok(serverHtml.includes('id="paneCampaigns"'), 'dist/server.html should contain #paneCampaigns');

  const sgHtml = fs.readFileSync(path.join(distDir, 'server-guide.html'), 'utf8');
  assert.ok(sgHtml.includes(`./assets/${cssMatch[1]}`), 'dist/server-guide.html should share hashed stylesheet');

  for (const [name, pageHtml] of [
    ['index.html', indexHtml],
    ['party.html', partyHtml],
    ['server.html', serverHtml],
    ['server-guide.html', sgHtml]
  ]) {
    const extRefs = [
      ...pageHtml.matchAll(/<(?:script|link|img|iframe|source|audio|video)\b[^>]*\b(?:src|href)="(https?:\/\/[^"]+)"/gi)
    ].map(m => m[1]);
    assert.deepEqual(extRefs, [], `dist/${name} must not load external assets`);
  }
  assert.equal(isValidOfflineHtml(indexHtml), false, 'dist/index.html must not pass offline single-file check');
});

test('Base85 encoder/decoder uses HTML-safe 85-char alphabet and round-trips edge cases', () => {
  assert.equal(BASE85_ALPHABET.length, 85);
  assert.equal(new Set(BASE85_ALPHABET).size, 85, 'Alphabet must have 85 unique characters');
  for (const bad of ['<', '>', '&', '"', "'", '`', '\\', '/', '-']) {
    assert.ok(!BASE85_ALPHABET.includes(bad), `Forbidden HTML/JS char in Base85 alphabet: ${bad}`);
  }
  const cases = [
    new Uint8Array([]),
    new Uint8Array([0]),
    new Uint8Array([255]),
    new Uint8Array([0, 1]),
    new Uint8Array([0, 128, 255]),
    new Uint8Array([0, 0, 0, 0]),
    new Uint8Array([255, 255, 255, 255]),
    new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0xab]),
    Uint8Array.from({ length: 256 }, (_, i) => i)
  ];
  for (const bytes of cases) {
    const enc = encodeBase85(bytes);
    assert.deepEqual(decodeBase85(enc), bytes);
  }
  assert.throws(() => decodeBase85('!'), /length/);
  assert.throws(() => decodeBase85('<!!!!'), /Invalid Base85/);
});

test('dist/5echar.html is a valid, self-extracting Base85 gzip single-file offline bundle', () => {
  const offlinePath = path.join(distDir, '5echar.html');
  const offlineHtml = fs.readFileSync(offlinePath, 'utf8');
  const rawBytes = Buffer.byteLength(offlineHtml, 'utf8');

  // Outer self-extracting shell checks
  assert.equal(isValidOfflineHtml(offlineHtml), true, 'dist/5echar.html failed isValidOfflineHtml');
  assert.ok(offlineHtml.includes('data-offline-bundle="1"'));
  assert.ok(offlineHtml.includes(FORMAT_ID));
  const outerMarkupOnly = offlineHtml.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  assert.ok(!/<script\b[^>]*\bsrc\s*=/i.test(outerMarkupOnly), 'dist/5echar.html must not contain <script src=>');
  assert.ok(!/<link\b[^>]*rel\s*=\s*["']stylesheet["']/i.test(outerMarkupOnly), 'dist/5echar.html must not contain <link rel="stylesheet">');
  const outerExternalRefs = [
    ...outerMarkupOnly.matchAll(/<(?:script|link|img|iframe|source|audio|video)\b[^>]*\b(?:src|href)="(https?:\/\/[^"]+)"/gi)
  ].map(m => m[1]);
  assert.deepEqual(outerExternalRefs, []);
  assert.ok(!/\blocalStorage\b|\bdocument\.cookie\b/.test(offlineHtml), 'Forbidden persistent storage API found in dist/5echar.html shell');
  assert.ok(rawBytes < 250 * 1024, `Expected compressed dist/5echar.html < 250 KB raw, got ${(rawBytes / 1024).toFixed(1)} KB`);

  // Extract Base85 payload, verify HTML-safety, and check embedded bootScript decoder matches scripts/base85.mjs
  const payloadMatch = offlineHtml.match(/<script type="text\/plain" id="offlinePayload">([^<]+)<\/script>/);
  assert.ok(payloadMatch, 'Missing offlinePayload Base85 block in dist/5echar.html');
  const payloadStr = payloadMatch[1];
  assert.ok(!/<\/script|<!--/i.test(payloadStr), 'offlinePayload must not contain HTML script/comment sequences');
  const gzBytes = decodeBase85(payloadStr);

  const bootDecoderMatch = offlineHtml.match(/(const A='[^']+',M=new Int8Array[\s\S]*?)const h=await new Response/);
  assert.ok(bootDecoderMatch, 'Missing Base85 decoder in bootScript');
  const inlineDecode = new Function('t', `${bootDecoderMatch[1]}return u;`);
  assert.deepEqual(inlineDecode(payloadStr), gzBytes, 'Embedded bootScript Base85 decoder must match scripts/base85.mjs');

  const innerHtml = zlib.gunzipSync(Buffer.from(gzBytes)).toString('utf8');

  assert.equal(isValidOfflineHtml(innerHtml), true, 'Decompressed inner HTML failed isValidOfflineHtml');
  assert.ok(innerHtml.includes('data-offline-bundle="1"'));
  assert.ok(innerHtml.includes(FORMAT_ID));
  const offlineMarkupOnly = innerHtml.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  assert.ok(!/<script\b[^>]*\bsrc\s*=/i.test(offlineMarkupOnly), 'Inner HTML must not contain <script src=>');
  assert.ok(!/<link\b[^>]*rel\s*=\s*["']stylesheet["']/i.test(offlineMarkupOnly), 'Inner HTML must not contain <link rel="stylesheet">');
  const externalRefs = [
    ...offlineMarkupOnly.matchAll(/<(?:script|link|img|iframe|source|audio|video)\b[^>]*\b(?:src|href)="(https?:\/\/[^"]+)"/gi)
  ].map(m => m[1]);
  assert.deepEqual(externalRefs, []);
  assert.ok(!/\blocalStorage\b|\bdocument\.cookie\b/.test(innerHtml), 'Forbidden persistent storage API found in inner HTML');

  // Sample omitted from offline bundle
  assert.ok(!innerHtml.includes('id="embeddedSampleData"'), 'Offline dist/5echar.html must omit embeddedSampleData');
  assert.ok(!innerHtml.includes('id="btnStartSample"'), 'Offline dist/5echar.html must omit #btnStartSample');

  // Campaign / server UI & code stripped from offline bundle
  assert.ok(!innerHtml.includes('id="partyView"'), 'Offline dist/5echar.html must strip #partyView');
  assert.ok(!innerHtml.includes('id="partySwitcherBar"'), 'Offline dist/5echar.html must strip #partySwitcherBar');
  assert.ok(!innerHtml.includes('id="conflictModalBackdrop"'), 'Offline dist/5echar.html must strip #conflictModalBackdrop');
  assert.ok(!innerHtml.includes('id="campaignModalBackdrop"'), 'Offline dist/5echar.html must strip Campaign modal');
  assert.ok(!innerHtml.includes('id="btnPartyView"'), 'Offline dist/5echar.html must strip Party link');
  assert.ok(!innerHtml.includes('id="localBinderDropzone"'), 'Offline dist/5echar.html must strip Local Binder UI');
  assert.ok(!innerHtml.includes('party.html'), 'Offline dist/5echar.html must strip links to party.html');
  assert.ok(!innerHtml.includes('server.html'), 'Offline dist/5echar.html must strip links to server.html');
  assert.ok(!innerHtml.includes('server-guide.html'), 'Offline dist/5echar.html must strip links to server-guide.html');
  assert.ok(!innerHtml.includes('5echar-campaign-v1'), 'Offline dist/5echar.html must strip campaign IndexedDB code');

  // Cloud sync (Dropbox + Google Drive) UI & code stripped from offline bundle
  for (const forbidden of [
    'id="dropboxModalBackdrop"', 'id="gdriveModalBackdrop"',
    'id="btnOpenDropbox"', 'id="btnOpenGDrive"',
    'id="btnStartDropbox"', 'id="btnStartGDrive"',
    'id="ico-dropbox"', 'id="ico-gdrive"',
    'api.dropboxapi.com', 'accounts.google.com', 'www.googleapis.com',
    '5echar-dropbox-auth-v1', '5echar-gdrive-auth-v1'
  ]) {
    assert.ok(!innerHtml.includes(forbidden), `Offline dist/5echar.html must strip ${forbidden}`);
  }
});

test('dist/samples/lyra-vance.5echar matches source sample and excludes samples/party/', () => {
  assert.deepEqual(fs.readdirSync(path.join(distDir, 'samples')), ['lyra-vance.5echar']);
  const distSample = JSON.parse(fs.readFileSync(path.join(distDir, 'samples', 'lyra-vance.5echar'), 'utf8'));
  const srcSample = JSON.parse(fs.readFileSync(path.join(repoRoot, 'samples', 'lyra-vance.5echar'), 'utf8'));
  assert.deepEqual(distSample, srcSample);
});

console.log(`\nAll ${passed} build verification tests passed.`);
