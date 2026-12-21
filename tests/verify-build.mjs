import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { FORMAT_ID } from '../src/js/constants.js';
import { isValidOfflineHtml } from '../src/js/storage.js';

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

test('dist/5echar.html is a valid, self-extracting gzip single-file offline bundle', () => {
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
  assert.ok(rawBytes < 220 * 1024, `Expected compressed dist/5echar.html < 220 KB raw, got ${(rawBytes / 1024).toFixed(1)} KB`);

  // Decompress embedded gzip+Base64 payload and verify inner single-file HTML
  const payloadMatch = offlineHtml.match(/<script type="text\/plain" id="offlinePayload">([A-Za-z0-9+/=]+)<\/script>/);
  assert.ok(payloadMatch, 'Missing offlinePayload gzip block in dist/5echar.html');
  const innerHtml = zlib.gunzipSync(Buffer.from(payloadMatch[1], 'base64')).toString('utf8');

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

  const sampleMatch = innerHtml.match(/<script type="application\/json" id="embeddedSampleData">([\s\S]*?)<\/script>/);
  assert.ok(sampleMatch, 'Missing embeddedSampleData in inner HTML');
  const embedded = JSON.parse(sampleMatch[1].replace(/<\\\/script/gi, '</script').replace(/<\\!--/g, '<!--'));
  const diskSample = JSON.parse(fs.readFileSync(path.join(repoRoot, 'samples', 'lyra-vance.5echar'), 'utf8'));
  assert.deepEqual(embedded, diskSample);
});

test('dist/samples/lyra-vance.5echar matches source sample and excludes samples/party/', () => {
  assert.deepEqual(fs.readdirSync(path.join(distDir, 'samples')), ['lyra-vance.5echar']);
  const distSample = JSON.parse(fs.readFileSync(path.join(distDir, 'samples', 'lyra-vance.5echar'), 'utf8'));
  const srcSample = JSON.parse(fs.readFileSync(path.join(repoRoot, 'samples', 'lyra-vance.5echar'), 'utf8'));
  assert.deepEqual(distSample, srcSample);
});

console.log(`\nAll ${passed} build verification tests passed.`);
