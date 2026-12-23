import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { FORMAT_ID } from '../src/js/constants.js';
import { BASE85_ALPHABET, encodeBase85 } from './base85.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const srcDir = path.join(repoRoot, 'src');
const samplesDir = path.join(repoRoot, 'samples');
const distDir = path.join(repoRoot, 'dist');
const assetsDir = path.join(distDir, 'assets');
const distSamplesDir = path.join(distDir, 'samples');

function shortHash(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 8);
}

function escapeInlineScript(text) {
  return String(text)
    .replace(/<\/script/gi, '<\\/script')
    .replace(/<!--/g, '<\\!--');
}

function minifyHtml(html) {
  const preserved = [];
  const token = idx => `\u0000PRESERVE_${idx}\u0000`;
  let out = html.replace(/<(script|style|pre|code|textarea)\b[^>]*>[\s\S]*?<\/\1>/gi, match => {
    const idx = preserved.length;
    preserved.push(match);
    return token(idx);
  });
  out = out.replace(/<!--[\s\S]*?-->/g, '');
  out = out.replace(/>\s*\r?\n\s*</g, '><');
  out = out.replace(/[ \t\r\n]{2,}/g, ' ');
  out = out.trim();
  out = out.replace(/\u0000PRESERVE_(\d+)\u0000/g, (_, idx) => preserved[Number(idx)]);
  return out;
}

function fmtBytes(n) {
  return `${(n / 1024).toFixed(1)} KB`;
}

function reportFile(label, buf) {
  const gz = zlib.gzipSync(buf, { level: 9 }).length;
  console.log(`  ${label.padEnd(32)} ${fmtBytes(buf.length).padStart(9)} raw  | ${fmtBytes(gz).padStart(8)} gzip`);
}

const ESBUILD_OPTS = { bundle: true, minify: true, write: false, logLevel: 'silent' };

async function build() {
  fs.rmSync(distDir, { recursive: true, force: true });
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.mkdirSync(distSamplesDir, { recursive: true });

  const srcHtml = fs.readFileSync(path.join(srcDir, 'index.html'), 'utf8');
  const samplePath = path.join(samplesDir, 'lyra-vance.5echar');
  const sampleMin = JSON.stringify(JSON.parse(fs.readFileSync(samplePath, 'utf8')));
  const offlineStubPath = path.join(repoRoot, 'scripts', 'campaign-offline-stub.js');
  const offlineCloudStubPath = path.join(repoRoot, 'scripts', 'cloud-offline-stub.js');

  const stripOnlineOnlyHtml = html =>
    html.replace(/<!--\s*online-only:(campaign|cloud|sample):start\s*-->[\s\S]*?<!--\s*online-only:\1:end\s*-->/g, '');

  const offlineStubsPlugin = {
    name: 'strip-online-only-offline',
    setup(buildApi) {
      buildApi.onResolve({ filter: /campaign\.js$/ }, args => {
        if (args.resolveDir.includes(`${path.sep}js`) || args.path.includes('ui/campaign.js')) {
          return { path: offlineStubPath };
        }
        return null;
      });
      buildApi.onResolve({ filter: /cloud\.js$/ }, args => {
        if (args.resolveDir.includes(`${path.sep}js`) || args.path.includes('ui/cloud.js')) {
          return { path: offlineCloudStubPath };
        }
        return null;
      });
    }
  };

  const replaceRequired = (html, target, replacement, label) => {
    const next = html.replace(target, replacement);
    if (next === html) throw new Error(`Expected ${label} not found while building HTML`);
    return next;
  };

  const mainCssRaw = fs.readFileSync(path.join(srcDir, 'styles', 'main.css'), 'utf8');
  const offlineMainCss = mainCssRaw.replace(/@import\s+['"]\.\/campaign\.css['"];?\s*/g, '');

  const buildEsm = (entryRelPath, outPrefix) => esbuild.build({
    entryPoints: [path.join(srcDir, entryRelPath)],
    ...ESBUILD_OPTS,
    format: 'esm',
    target: ['es2020']
  }).then(res => {
    const bytes = Buffer.from(res.outputFiles[0].contents);
    const fileName = `${outPrefix}.${shortHash(bytes)}.js`;
    return { fileName, bytes };
  });

  // Run all 6 independent esbuild targets concurrently
  const [cssRes, offlineCssRes, appBundle, partyBundle, serverBundle, jsIifeRes] = await Promise.all([
    esbuild.build({ entryPoints: [path.join(srcDir, 'styles', 'main.css')], ...ESBUILD_OPTS }),
    esbuild.build({
      stdin: {
        contents: offlineMainCss,
        resolveDir: path.join(srcDir, 'styles'),
        sourcefile: 'main-offline.css',
        loader: 'css'
      },
      ...ESBUILD_OPTS
    }),
    buildEsm('js/main.js', 'app'),
    buildEsm('js/pages/party-page.js', 'party'),
    buildEsm('js/pages/server-page.js', 'server'),
    esbuild.build({
      entryPoints: [path.join(srcDir, 'js', 'main.js')],
      ...ESBUILD_OPTS,
      format: 'iife',
      target: ['es2020'],
      plugins: [offlineStubsPlugin]
    })
  ]);

  const cssBytes = Buffer.from(cssRes.outputFiles[0].contents);
  const cssFileName = `styles.${shortHash(cssBytes)}.css`;
  fs.writeFileSync(path.join(assetsDir, cssFileName), cssBytes);
  fs.writeFileSync(path.join(assetsDir, appBundle.fileName), appBundle.bytes);
  fs.writeFileSync(path.join(assetsDir, partyBundle.fileName), partyBundle.bytes);
  fs.writeFileSync(path.join(assetsDir, serverBundle.fileName), serverBundle.bytes);

  const offlineCssBytes = Buffer.from(offlineCssRes.outputFiles[0].contents);

  const sampleBytes = Buffer.from(sampleMin, 'utf8');
  fs.writeFileSync(path.join(distSamplesDir, 'lyra-vance.5echar'), sampleBytes);

  const cssLinkRe = /<link\s+rel="stylesheet"\s+href="\.\/styles\/main\.css"\s*\/?>/;
  const jsTagRe = /<script\s+type="module"\s+src="\.\/js\/main\.js"><\/script>/;
  if (!cssLinkRe.test(srcHtml) || !jsTagRe.test(srcHtml)) {
    throw new Error('src/index.html is missing expected stylesheet or module script tags');
  }

  const buildHostedHtml = (srcName, replacements = []) => {
    let html = srcName === 'index.html' ? srcHtml : fs.readFileSync(path.join(srcDir, srcName), 'utf8');
    if (!cssLinkRe.test(html)) throw new Error(`src/${srcName} is missing expected stylesheet link`);
    html = replaceRequired(html, './styles/main.css', `./assets/${cssFileName}`, `${srcName} stylesheet link`);
    for (const [from, to] of replacements) {
      html = replaceRequired(html, from, to, `${srcName} asset "${from}"`);
    }
    const bytes = Buffer.from(minifyHtml(html), 'utf8');
    fs.writeFileSync(path.join(distDir, srcName), bytes);
    return bytes;
  };

  const distIndexBytes = buildHostedHtml('index.html', [['./js/main.js', `./assets/${appBundle.fileName}`]]);
  const distPartyBytes = buildHostedHtml('party.html', [['./js/pages/party-page.js', `./assets/${partyBundle.fileName}`]]);
  const distServerBytes = buildHostedHtml('server.html', [['./js/pages/server-page.js', `./assets/${serverBundle.fileName}`]]);
  const distServerGuideBytes = buildHostedHtml('server-guide.html');

  // Target 2: Standalone single-file offline HTML (strips hosted pages, campaign, cloud sync, and sample)
  const safeCss = offlineCssBytes.toString('utf8').replace(/<\/style/gi, '<\\/style');
  const safeJsIife = escapeInlineScript(Buffer.from(jsIifeRes.outputFiles[0].contents).toString('utf8'));

  let offlineHtml = minifyHtml(stripOnlineOnlyHtml(srcHtml));
  offlineHtml = replaceRequired(offlineHtml, '<html lang="en">', '<html lang="en" data-offline-bundle="1">', 'offline <html> tag');
  offlineHtml = replaceRequired(offlineHtml, cssLinkRe, () => `<style>${safeCss}</style>`, 'offline stylesheet link');
  offlineHtml = replaceRequired(
    offlineHtml,
    jsTagRe,
    () => `<script>${safeJsIife}</script>`,
    'offline module script tag'
  );
  const offlineInnerBytes = Buffer.from(offlineHtml, 'utf8');
  const offlineGzipB85 = encodeBase85(zlib.gzipSync(offlineInnerBytes, { level: 9 }));
  const bootScript =
    `(async()=>{try{` +
    `const t=document.getElementById('offlinePayload').textContent.trim();` +
    `if(typeof DecompressionStream!=='function')throw new Error('This browser does not support DecompressionStream.');` +
    `const A='${BASE85_ALPHABET}',M=new Int8Array(128).fill(-1);` +
    `for(let i=0;i<85;i++)M[A.charCodeAt(i)]=i;` +
    `const n=t.length,q=n/5|0,r=n%5;if(r===1)throw new Error('Invalid offline payload');` +
    `const u=new Uint8Array(q*4+(r?r-1:0));let o=0;` +
    `for(let i=0;i<q*5;i+=5){let v=0;for(let j=0;j<5;j++){const d=M[t.charCodeAt(i+j)];if(d<0)throw new Error('Invalid offline payload');v=v*85+d;}u[o++]=v>>>24;u[o++]=v>>>16;u[o++]=v>>>8;u[o++]=v;}` +
    `if(r){let v=0;for(let j=0;j<5;j++){const d=j<r?M[t.charCodeAt(q*5+j)]:84;if(d<0)throw new Error('Invalid offline payload');v=v*85+d;}for(let j=0;j<r-1;j++)u[o++]=v>>>(24-j*8);}` +
    `const h=await new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream('gzip'))).text();` +
    `window.__OFFLINE_BUNDLE_HTML__='<!DOCTYPE html>\\n'+document.documentElement.outerHTML;` +
    `document.open();document.write(h);document.close();` +
    `}catch(e){const m=document.getElementById('bootMsg');if(m)m.textContent='Unable to load offline 5echar: '+(e&&e.message||e);}})();`;
  const offlineShellHtml =
    `<!DOCTYPE html><html lang="en" data-offline-bundle="1" data-format="${FORMAT_ID}">` +
    `<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>D&amp;D 5e Character Sheet</title></head>` +
    `<body style="margin:0;background:#1a1917;color:#ede9e0;font:14px/1.4 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh">` +
    `<noscript>Enable JavaScript to open 5echar.</noscript>` +
    `<div id="bootMsg">Loading 5echar…</div>` +
    `<script type="text/plain" id="offlinePayload">${offlineGzipB85}</script>` +
    `<script>${bootScript}</script>` +
    `</body></html>`;
  const offlineBytes = Buffer.from(offlineShellHtml, 'utf8');
  fs.writeFileSync(path.join(distDir, '5echar.html'), offlineBytes);

  console.log('Build complete:');
  reportFile('dist/index.html', distIndexBytes);
  reportFile('dist/party.html', distPartyBytes);
  reportFile('dist/server.html', distServerBytes);
  reportFile('dist/server-guide.html', distServerGuideBytes);
  reportFile(`dist/assets/${cssFileName}`, cssBytes);
  reportFile(`dist/assets/${appBundle.fileName}`, appBundle.bytes);
  reportFile(`dist/assets/${partyBundle.fileName}`, partyBundle.bytes);
  reportFile(`dist/assets/${serverBundle.fileName}`, serverBundle.bytes);
  reportFile('dist/samples/lyra-vance.5echar', sampleBytes);
  reportFile('dist/5echar.html (offline)', offlineBytes);
  console.log(`  (uncompressed inner HTML: ${fmtBytes(offlineInnerBytes.length)})`);
}

build().catch(err => {
  console.error(err);
  process.exit(1);
});
