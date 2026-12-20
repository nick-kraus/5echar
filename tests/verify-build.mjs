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
  assert.ok(fs.existsSync(path.join(distDir, '5echar.html')), 'Missing dist/5echar.html');
  assert.ok(fs.existsSync(path.join(distDir, 'samples', 'lyra-vance.5echar')), 'Missing dist/samples/lyra-vance.5echar');
  const assets = fs.readdirSync(assetsDir);
  assert.ok(assets.some(f => /^app\.[0-9a-f]{8}\.js$/.test(f)), 'Missing hashed app.<hash>.js');
  assert.ok(assets.some(f => /^styles\.[0-9a-f]{8}\.css$/.test(f)), 'Missing hashed styles.<hash>.css');
});

test('dist/index.html references hashed assets and omits embeddedSampleData', () => {
  const indexHtml = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
  const cssMatch = indexHtml.match(/href="\.\/assets\/(styles\.[0-9a-f]{8}\.css)"/);
  const jsMatch = indexHtml.match(/src="\.\/assets\/(app\.[0-9a-f]{8}\.js)"/);
  assert.ok(cssMatch, 'dist/index.html missing hashed stylesheet link');
  assert.ok(jsMatch, 'dist/index.html missing hashed module script');
  assert.ok(fs.existsSync(path.join(assetsDir, cssMatch[1])));
  assert.ok(fs.existsSync(path.join(assetsDir, jsMatch[1])));
  assert.ok(!indexHtml.includes('id="embeddedSampleData"'), 'dist/index.html should lazy-load sample instead of embedding it');
  assert.ok(!indexHtml.includes('data-offline-bundle="1"'));
  assert.ok(indexHtml.includes('id="partyView"'), 'Hosted dist/index.html should include DM Party View');
  assert.ok(indexHtml.includes('id="campaignModalBackdrop"'), 'Hosted dist/index.html should include Campaign Server modal');
  assert.ok(indexHtml.includes('id="btnPartyView"'), 'Hosted dist/index.html should include Party button');
  assert.equal(isValidOfflineHtml(indexHtml), false, 'dist/index.html must not pass offline single-file check');
  const externalRefs = [
    ...indexHtml.matchAll(/<(?:script|link|img|iframe|source|audio|video)\b[^>]*\b(?:src|href)="(https?:\/\/[^"]+)"/gi)
  ].map(m => m[1]);
  assert.deepEqual(externalRefs, []);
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
  assert.ok(!innerHtml.includes('id="campaignModalBackdrop"'), 'Offline dist/5echar.html must strip Campaign modal');
  assert.ok(!innerHtml.includes('id="btnPartyView"'), 'Offline dist/5echar.html must strip Party button');
  assert.ok(!innerHtml.includes('id="localBinderDropzone"'), 'Offline dist/5echar.html must strip Local Binder UI');
  assert.ok(!innerHtml.includes('5echar-campaign-v1'), 'Offline dist/5echar.html must strip campaign IndexedDB code');

  const sampleMatch = innerHtml.match(/<script type="application\/json" id="embeddedSampleData">([\s\S]*?)<\/script>/);
  assert.ok(sampleMatch, 'Missing embeddedSampleData in inner HTML');
  const embedded = JSON.parse(sampleMatch[1].replace(/<\\\/script/gi, '</script').replace(/<\\!--/g, '<!--'));
  const diskSample = JSON.parse(fs.readFileSync(path.join(repoRoot, 'samples', 'lyra-vance.5echar'), 'utf8'));
  assert.deepEqual(embedded, diskSample);
});

test('dist/samples/lyra-vance.5echar matches source sample', () => {
  const distSample = JSON.parse(fs.readFileSync(path.join(distDir, 'samples', 'lyra-vance.5echar'), 'utf8'));
  const srcSample = JSON.parse(fs.readFileSync(path.join(repoRoot, 'samples', 'lyra-vance.5echar'), 'utf8'));
  assert.deepEqual(distSample, srcSample);
});

console.log(`\nAll ${passed} build verification tests passed.`);
