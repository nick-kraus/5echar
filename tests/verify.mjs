import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const indexPath = path.resolve(__dirname, '..', 'index.html');
const html = fs.readFileSync(indexPath, 'utf8');

let passed = 0;
async function test(name, fn) {
  await fn();
  console.log(`PASS: ${name}`);
  passed++;
}

// Extract main script block
const scriptMatch = html.match(/<script>\s*([\s\S]*?)<\/script>/);
assert.ok(scriptMatch, 'Main <script> block must exist in index.html');
const script = scriptMatch[1];
const htmlWithoutScript = html.replace(/<script>[\s\S]*?<\/script>/, '');

// Instrument pure functions without touching the DOM
const instrumented =
  'return ' +
  script.trim().replace(
    '// Initialize\n      buildCreateAbilitiesGrid();\n      buildStaticSheetLists();\n      applyLayoutMode();\n      bindEvents();\n      showStartScreen(false);',
    `return {
      FORMAT_ID,
      SCHEMA_VERSION,
      LAYOUT_MAP,
      createDefaultCharacter,
      normalizeCharacter,
      parseAndLoadJsonText,
      serializeEnvelope,
      computeDerived,
      ensureReadWritePermission,
      writeToHandle
    };`
  );

const api = new Function('document', 'window', instrumented)({}, {});

// 1. Single-file & zero browser storage checks
await test('Zero external http(s) URLs (offline single-file guarantee)', () => {
  const externalRefs = [...html.matchAll(/(?:src|href)="(https?:\/\/[^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(externalRefs, []);
});

await test('No browser storage APIs used (localStorage, sessionStorage, indexedDB, cookie)', () => {
  const codeOnly = script.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  for (const token of ['localStorage', 'sessionStorage', 'indexedDB', 'document.cookie']) {
    assert.ok(!codeOnly.includes(token), `Found forbidden storage API: ${token}`);
  }
});

// 2. DOM integrity checks
await test('All static $("id") references exist in HTML markup', () => {
  const ids = new Set([...htmlWithoutScript.matchAll(/id="([^"]+)"/g)].map(m => m[1]));
  const dollarRefs = [...script.matchAll(/\$\('([^']+)'\)/g)].map(m => m[1]);
  const missing = [...new Set(dollarRefs.filter(id => !ids.has(id)))];
  assert.deepEqual(missing, []);
});

await test('All print-mirror targets exist in HTML markup', () => {
  const ids = new Set([...htmlWithoutScript.matchAll(/id="([^"]+)"/g)].map(m => m[1]));
  const mirrorFors = [...htmlWithoutScript.matchAll(/data-mirror-for="([^"]+)"/g)].map(m => m[1]);
  const missing = mirrorFors.filter(id => !ids.has(id));
  assert.deepEqual(missing, []);
});

await test('Every responsive layout mode places all 8 sections exactly once', () => {
  const ids = new Set([...htmlWithoutScript.matchAll(/id="([^"]+)"/g)].map(m => m[1]));
  const expected = [
    'secAttacks',
    'secCombat',
    'secCore',
    'secEquipment',
    'secFeatures',
    'secPassive',
    'secPersonality',
    'secProfs'
  ];
  for (const [mode, cols] of Object.entries(api.LAYOUT_MAP)) {
    const flat = cols.flat().sort();
    assert.deepEqual(flat, expected, `Section mismatch in layout mode "${mode}"`);
    for (const id of flat) {
      assert.ok(ids.has(id), `Missing section #${id} for mode "${mode}"`);
    }
  }
});

// 3. D&D 5e (2014) math checks
await test('Ability modifiers, proficiency bonus scaling, saves, skills, expertise, passive, initiative', () => {
  const c = api.createDefaultCharacter();
  c.level = 5;
  c.abilities = { str: 8, dex: 16, con: 14, int: 10, wis: 15, cha: 12 };
  c.savingThrows.dex = true;
  c.skills.perception = 2; // Expertise
  c.skills.stealth = 1;    // Proficient
  c.skills.athletics = 0;  // None

  let d = api.computeDerived(c);
  assert.equal(d.abilityMods.str, -1);
  assert.equal(d.abilityMods.dex, 3);
  assert.equal(d.abilityMods.wis, 2);
  assert.equal(d.pb, 3);
  assert.equal(d.savingThrows.dex, 6);
  assert.equal(d.savingThrows.str, -1);
  assert.equal(d.skills.perception, 8);
  assert.equal(d.skills.stealth, 6);
  assert.equal(d.skills.athletics, -1);
  assert.equal(d.passivePerception, 18);
  assert.equal(d.initiative, 3);

  // Level scaling 1..20
  c.level = 1;
  assert.equal(api.computeDerived(c).pb, 2);
  c.level = 9;
  assert.equal(api.computeDerived(c).pb, 4);
  c.level = 13;
  assert.equal(api.computeDerived(c).pb, 5);
  c.level = 17;
  assert.equal(api.computeDerived(c).pb, 6);

  // Explicit 0 overrides must be honored (not treated as falsy/null)
  c.proficiencyBonusOverride = 0;
  c.combat.initiativeOverride = 0;
  d = api.computeDerived(c);
  assert.equal(d.pb, 0);
  assert.equal(d.initiative, 0);
});

// 4. Versioned JSON round-trip & backward/forward compatibility
await test('Canonical JSON round-trip omits derived fields and records ISO-8601 savedAt', () => {
  const c = api.createDefaultCharacter();
  c.name = 'Theren';
  c.skills.perception = 2;
  const saved = api.serializeEnvelope(c, null);

  assert.equal(saved.format, 'dnd5e-character-sheet');
  assert.equal(saved.schemaVersion, api.SCHEMA_VERSION);
  assert.ok(!Number.isNaN(Date.parse(saved.savedAt)));
  assert.ok(!('passivePerception' in saved.character));
  assert.ok(!('abilityMods' in saved.character));

  const reloaded = api.parseAndLoadJsonText(JSON.stringify(saved));
  assert.equal(reloaded.isFutureVersion, false);
  assert.equal(reloaded.migratedFrom, null);
  assert.equal(reloaded.character.name, 'Theren');
  assert.equal(reloaded.character.skills.perception, 2);
});

await test('Partial v1 JSON backfills missing defaults safely', () => {
  const partial = api.parseAndLoadJsonText(JSON.stringify({
    format: 'dnd5e-character-sheet',
    schemaVersion: 1,
    character: { name: 'Partial Hero', abilities: { str: 18 } }
  }));
  assert.equal(partial.character.name, 'Partial Hero');
  assert.equal(partial.character.abilities.str, 18);
  assert.equal(partial.character.abilities.dex, 10);
  assert.equal(partial.character.attacks.length, 3);
});

await test('Forward compatibility: newer schemaVersion and unknown fields survive round-trip', () => {
  const future = {
    format: 'dnd5e-character-sheet',
    schemaVersion: 99,
    appVersion: '9.0.0',
    futureRootKey: { nested: [1, 2, 3] },
    character: {
      name: 'Future Hero',
      futureCharacterField: 'keep-me',
      abilities: { str: 14, futureStat: 7 },
      combat: {
        ac: 15,
        futureCombatFlag: true,
        deathSaves: { successes: 1, failures: 0, customRule: 'xyz' }
      },
      attacks: [{ name: 'Sunblade', atkBonus: '+8', damageType: '1d8+5 radiant', mastery: 'Topple' }],
      currency: { gp: 42, gems: 3 },
      personality: { traits: 'Bold', secret: 'Shh' }
    },
    extensions: { homebrew: { spellPoints: 12 } }
  };

  const loaded = api.parseAndLoadJsonText(JSON.stringify(future));
  assert.equal(loaded.isFutureVersion, true);
  assert.equal(loaded.originalSchemaVersion, 99);

  loaded.character.name = 'Future Hero Edited';
  const resaved = api.serializeEnvelope(loaded.character, loaded.preservedEnvelope);

  assert.equal(resaved.schemaVersion, 99);
  assert.equal(resaved.character.name, 'Future Hero Edited');
  assert.deepEqual(resaved.futureRootKey, { nested: [1, 2, 3] });
  assert.equal(resaved.character.futureCharacterField, 'keep-me');
  assert.equal(resaved.character.abilities.futureStat, 7);
  assert.equal(resaved.character.combat.futureCombatFlag, true);
  assert.equal(resaved.character.combat.deathSaves.customRule, 'xyz');
  assert.equal(resaved.character.attacks[0].mastery, 'Topple');
  assert.equal(resaved.character.currency.gems, 3);
  assert.equal(resaved.character.personality.secret, 'Shh');
  assert.equal(resaved.extensions.homebrew.spellPoints, 12);
});

await test('Rejects malformed JSON, wrong format, missing schemaVersion, missing character', () => {
  const invalidInputs = [
    '{bad json',
    JSON.stringify({ format: 'other-app', schemaVersion: 1, character: {} }),
    JSON.stringify({ format: 'dnd5e-character-sheet', character: {} }),
    JSON.stringify({ format: 'dnd5e-character-sheet', schemaVersion: 1 })
  ];
  for (const input of invalidInputs) {
    assert.throws(() => api.parseAndLoadJsonText(input));
  }
});

// 5. File System Access API helper checks
await test('FileSystemFileHandle permission request/denial and writable overwrite', async () => {
  let written = '';
  let closed = false;
  const grantedHandle = {
    queryPermission: async () => 'prompt',
    requestPermission: async () => 'granted',
    createWritable: async () => ({
      write: async txt => { written = txt; },
      close: async () => { closed = true; }
    })
  };
  assert.equal(await api.ensureReadWritePermission(grantedHandle), true);
  await api.writeToHandle(grantedHandle, '{"ok":true}');
  assert.equal(closed, true);
  assert.equal(written, '{"ok":true}');

  const deniedHandle = {
    queryPermission: async () => 'prompt',
    requestPermission: async () => 'denied'
  };
  assert.equal(await api.ensureReadWritePermission(deniedHandle), false);
});

// 6. Repo sample character JSON validation
await test('Sample character (samples/lyra-vance.json) loads cleanly and covers key features', () => {
  const samplePath = path.resolve(__dirname, '..', 'samples', 'lyra-vance.json');
  const raw = fs.readFileSync(samplePath, 'utf8');
  const loaded = api.parseAndLoadJsonText(raw);
  assert.equal(loaded.isFutureVersion, false);
  assert.equal(loaded.migratedFrom, null);
  assert.equal(loaded.originalSchemaVersion, api.SCHEMA_VERSION);

  const c = loaded.character;
  assert.equal(c.name, 'Lyra Vance');
  assert.equal(c.inspiration, true);
  assert.ok(c.attacks.length >= 4, 'Sample includes dynamic 4th attack row');
  assert.equal(c.combat.deathSaves.successes, 2);
  assert.equal(c.combat.deathSaves.failures, 1);

  const d = api.computeDerived(c);
  assert.equal(d.abilityMods.cha, -1, 'Negative ability modifier covered');
  assert.equal(d.pb, 3, 'Auto PB for level 5');
  assert.equal(d.skills.investigation, 9, 'Expertise covered (INT +3 + 2×PB +3)');
  assert.equal(d.passivePerception, 14, 'Passive Perception (WIS +1 + PB +3 + 10)');
  assert.equal(d.initiative, 6, 'Initiative override covered (Tactical Wit)');

  const resaved = api.serializeEnvelope(c, loaded.preservedEnvelope);
  assert.equal(resaved.schemaVersion, api.SCHEMA_VERSION);
  assert.deepEqual(resaved.character, c, 'Sample round-trips with zero drift');
});

console.log(`\nAll ${passed} tests passed.`);
