import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as constants from '../src/js/constants.js';
import * as utils from '../src/js/utils.js';
import * as markdown from '../src/js/markdown.js';
import * as rules from '../src/js/rules.js';
import * as notes from '../src/js/notes.js';
import * as inventory from '../src/js/inventory.js';
import * as model from '../src/js/model.js';
import * as derived from '../src/js/derived.js';
import * as storage from '../src/js/storage.js';
import * as share from '../src/js/share.js';
import * as cloudHelpers from '../src/js/cloud-helpers.js';
import * as campaignHelpers from '../src/js/campaign-helpers.js';
import * as referenceImport from '../src/js/reference-import.js';

const api = {
  ...constants,
  ...utils,
  ...markdown,
  ...rules,
  ...notes,
  ...inventory,
  ...model,
  ...derived,
  ...storage,
  ...share,
  ...cloudHelpers,
  ...campaignHelpers,
  ...referenceImport
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const srcHtmlPath = path.join(rootDir, 'src', 'index.html');
const html = fs.readFileSync(srcHtmlPath, 'utf8');
const htmlWithoutScript = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');

const partyHtml = fs.readFileSync(path.join(rootDir, 'src', 'party.html'), 'utf8');
const partyHtmlWithoutScript = partyHtml.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
const serverHtml = fs.readFileSync(path.join(rootDir, 'src', 'server.html'), 'utf8');
const serverHtmlWithoutScript = serverHtml.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
const serverGuideHtml = fs.readFileSync(path.join(rootDir, 'src', 'server-guide.html'), 'utf8');
const serverGuideHtmlWithoutScript = serverGuideHtml.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');

function listJsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listJsFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
  }
  return out.sort();
}

const jsFiles = listJsFiles(path.join(rootDir, 'src', 'js'));
const script = jsFiles.map(f => fs.readFileSync(f, 'utf8')).join('\n');

const mainCss = fs.readFileSync(path.join(rootDir, 'src', 'styles', 'main.css'), 'utf8');
const cssImports = [...mainCss.matchAll(/@import\s+['"](.+?)['"]/g)].map(m => m[1]);
const cssFiles = cssImports.map(rel => path.resolve(rootDir, 'src', 'styles', rel));
const style = cssFiles.map(f => fs.readFileSync(f, 'utf8')).join('\n');

let passed = 0;
async function test(name, fn) {
  await fn();
  console.log(`PASS: ${name}`);
  passed++;
}

await test('Zero external http(s) URLs (offline single-file guarantee)', () => {
  for (const [pageName, pageHtml] of [
    ['index.html', html],
    ['party.html', partyHtml],
    ['server.html', serverHtml],
    ['server-guide.html', serverGuideHtml]
  ]) {
    const externalRefs = [
      ...pageHtml.matchAll(/<(?:script|link|img|iframe|source|audio|video)\b[^>]*\b(?:src|href)="(https?:\/\/[^"]+)"/gi)
    ].map(m => m[1]);
    assert.deepEqual(externalRefs, [], `External asset URLs found in ${pageName}`);
  }
  // Verify inline brand icons and GitHub repo link exist
  assert.ok(html.includes('<symbol id="ico-dropbox"'));
  assert.ok(html.includes('<symbol id="ico-gdrive"'));
  assert.ok(html.includes('<symbol id="ico-github"'));
  assert.ok(html.includes('href="https://github.com/nick-kraus/5echar"'));
});

await test('No persistent character database APIs used (localStorage, document.cookie); only tab-scoped sessionStorage + IndexedDB handle', () => {
  const codeOnly = script.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  for (const token of ['localStorage', 'document.cookie']) {
    assert.ok(!codeOnly.includes(token), `Found forbidden persistent storage API: ${token}`);
  }
  assert.ok(codeOnly.includes('sessionStorage'), 'Tab-scoped sessionStorage expected for refresh survival');
  assert.ok(codeOnly.includes('indexedDB'), 'IndexedDB expected strictly for FileSystemFileHandle persistence');
});

// 2. DOM integrity checks (scoped per HTML page)
await test('All static $("id") references exist in their corresponding HTML markup', () => {
  const pageChecks = [
    {
      label: 'index.html',
      markup: htmlWithoutScript,
      files: jsFiles.filter(f => !f.includes(`${path.sep}pages${path.sep}`)),
      optionalIds: new Set()
    },
    {
      label: 'party.html',
      markup: partyHtmlWithoutScript,
      files: [path.join(rootDir, 'src', 'js', 'pages', 'party-page.js')],
      optionalIds: new Set()
    },
    {
      label: 'server.html',
      markup: serverHtmlWithoutScript,
      files: [path.join(rootDir, 'src', 'js', 'pages', 'server-page.js')],
      optionalIds: new Set()
    }
  ];
  for (const check of pageChecks) {
    const ids = new Set([...check.markup.matchAll(/id="([^"]+)"/g)].map(m => m[1]));
    const pageScript = check.files.map(f => fs.readFileSync(f, 'utf8')).join('\n');
    const dollarRefs = [...pageScript.matchAll(/\$\('([^']+)'\)/g)].map(m => m[1]);
    const missing = [...new Set(dollarRefs.filter(id => !ids.has(id) && !check.optionalIds.has(id)))];
    assert.deepEqual(missing, [], `Missing DOM IDs in ${check.label}: ${missing.join(', ')}`);
  }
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

// 3. D&D 5e (2014) math checks (including multiclass total level & summary)
await test('Ability modifiers, multiclass total level, PB scaling, saves, skills, expertise, passive, initiative', () => {
  const c = api.createDefaultCharacter();
  c.classes = [
    { name: 'Fighter', level: 3 },
    { name: 'Wizard', level: 2 }
  ];
  c.abilities = { str: 8, dex: 16, con: 14, int: 10, wis: 15, cha: 12 };
  c.savingThrows.dex = true;
  c.skills.perception = 2; // Expertise
  c.skills.stealth = 1;    // Proficient
  c.skills.athletics = 0;  // None

  let d = api.computeDerived(c);
  assert.equal(d.totalLevel, 5);
  assert.equal(d.classSummary, 'Fighter 3 / Wizard 2');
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
  c.classes = [{ name: 'Paladin', level: 1 }];
  assert.equal(api.computeDerived(c).pb, 2);
  assert.equal(api.computeDerived(c).classSummary, 'Paladin 1');
  c.classes = [{ name: 'Paladin', level: 6 }, { name: 'Sorcerer', level: 3 }];
  assert.equal(api.computeDerived(c).totalLevel, 9);
  assert.equal(api.computeDerived(c).pb, 4);
  c.classes = [{ name: 'Paladin', level: 6 }, { name: 'Sorcerer', level: 7 }];
  assert.equal(api.computeDerived(c).pb, 5);
  c.classes = [{ name: 'Paladin', level: 6 }, { name: 'Sorcerer', level: 11 }];
  assert.equal(api.computeDerived(c).pb, 6);

  // Explicit 0 overrides must be honored (not treated as falsy/null)
  c.proficiencyBonusOverride = 0;
  c.combat.initiativeOverride = 0;
  c.spellcasting.saveDcOverride = 0;
  c.spellcasting.attackBonusOverride = 0;
  d = api.computeDerived(c);
  assert.equal(d.pb, 0);
  assert.equal(d.initiative, 0);
  assert.equal(d.spellSaveDc, 0);
  assert.equal(d.spellAttackBonus, 0);

  // Auto spellcasting stats (level 5 -> PB +3, INT 16 -> +3 => DC 14, Atk +6)
  c.classes = [{ name: 'Wizard', level: 5 }];
  c.proficiencyBonusOverride = null;
  c.spellcasting.saveDcOverride = null;
  c.spellcasting.attackBonusOverride = null;
  c.abilities.int = 16;
  c.spellcasting.ability = 'int';
  d = api.computeDerived(c);
  assert.equal(d.spellSaveDc, 14);
  assert.equal(d.spellAttackBonus, 6);
});

// 4. Versioned JSON round-trip & backward/forward compatibility
await test('Canonical JSON round-trip omits derived fields and records ISO-8601 savedAt', () => {
  const c = api.createDefaultCharacter();
  c.name = 'Theren';
  c.classes = [{ name: 'Rogue', level: 4 }];
  c.skills.perception = 2;
  const saved = api.serializeEnvelope(c, null);

  assert.equal(saved.format, 'dnd5e-character-sheet');
  assert.equal(saved.schemaVersion, api.SCHEMA_VERSION);
  assert.ok(!Number.isNaN(Date.parse(saved.savedAt)));
  assert.ok(!('passivePerception' in saved.character));
  assert.ok(!('abilityMods' in saved.character));
  assert.ok(!('totalLevel' in saved.character));

  const reloaded = api.parseAndLoadJsonText(JSON.stringify(saved));
  assert.equal(reloaded.isFutureVersion, false);
  assert.equal(reloaded.migratedFrom, null);
  assert.equal(reloaded.character.name, 'Theren');
  assert.deepEqual(reloaded.character.classes, [{ name: 'Rogue', level: 4 }]);
  assert.equal(reloaded.character.skills.perception, 2);
});

await test('Backward migration: v1 chains cleanly through v2–v11 to v12', () => {
  const v1 = api.parseAndLoadJsonText(JSON.stringify({
    format: 'dnd5e-character-sheet',
    schemaVersion: 1,
    character: {
      name: 'Legacy Hero',
      className: 'Cleric',
      level: 7,
      abilities: { wis: 18 },
      customLegacyField: 'keep-me'
    }
  }));
  assert.equal(v1.migratedFrom, 1);
  assert.equal(v1.isFutureVersion, false);
  assert.deepEqual(v1.character.classes, [{ name: 'Cleric', level: 7 }]);
  assert.equal(v1.character.abilities.wis, 18);
  assert.equal(v1.character.abilities.dex, 10);
  assert.equal(v1.character.attacks.length, 3);
  assert.equal(v1.character.details.age, '');
  assert.equal(v1.character.spellcasting.ability, 'int');
  assert.equal(v1.character.spellcasting.preparedMaxOverride, null);
  assert.deepEqual(v1.character.spellcasting.pactMagic, { slotLevel: 1, slotsTotal: 0, slotsExpended: 0 });
  assert.deepEqual(v1.character.savingThrowOverrides, {});
  assert.deepEqual(v1.character.skillOverrides, {});
  assert.deepEqual(v1.character.status, { exhaustion: 0, conditions: [], concentration: '' });
  assert.deepEqual(v1.character.resources, []);
  assert.deepEqual(v1.character.companions, []);
  assert.deepEqual(v1.character.notes, []);
  assert.deepEqual(v1.character.modifiers, []);
  assert.deepEqual(v1.character.inventory, {
    trackEncumbrance: false,
    variantEncumbrance: false,
    countCoinWeight: false,
    items: []
  });

  const resaved = api.serializeEnvelope(v1.character, v1.preservedEnvelope);
  assert.equal(resaved.schemaVersion, 12);
  assert.deepEqual(resaved.character.classes, [{ name: 'Cleric', level: 7 }]);
  assert.ok(!('className' in resaved.character));
  assert.ok(!('level' in resaved.character));
  assert.equal(resaved.character.customLegacyField, 'keep-me');
});

await test('Backward migration: v2 upgrades cleanly through v3–v11 to v12', () => {
  const v2 = api.parseAndLoadJsonText(JSON.stringify({
    format: 'dnd5e-character-sheet',
    schemaVersion: 2,
    character: {
      name: 'V2 Hero',
      classes: [{ name: 'Wizard', level: 4 }]
    }
  }));
  assert.equal(v2.migratedFrom, 2);
  assert.deepEqual(v2.character.classes, [{ name: 'Wizard', level: 4 }]);
  assert.equal(v2.character.details.organizationName, '');
  assert.deepEqual(v2.character.spellcasting.cantrips, []);

  const resaved = api.serializeEnvelope(v2.character, v2.preservedEnvelope);
  assert.equal(resaved.schemaVersion, 12);
  assert.ok('details' in resaved.character);
  assert.ok('spellcasting' in resaved.character);
  assert.ok('savingThrowOverrides' in resaved.character);
  assert.ok('skillOverrides' in resaved.character);
  assert.ok('status' in resaved.character);
  assert.deepEqual(resaved.character.resources, []);
  assert.deepEqual(resaved.character.companions, []);
  assert.deepEqual(resaved.character.notes, []);
  assert.deepEqual(resaved.character.modifiers, []);
});

await test('Backward migration: v3 upgrades cleanly through v4–v11 to v12', () => {
  const v3 = api.parseAndLoadJsonText(JSON.stringify({
    format: 'dnd5e-character-sheet',
    schemaVersion: 3,
    character: {
      name: 'V3 Hero',
      classes: [{ name: 'Bard', level: 3 }],
      details: { age: '29' }
    }
  }));
  assert.equal(v3.migratedFrom, 3);
  assert.equal(v3.character.details.age, '29');
  assert.equal(v3.character.spellcasting.levels['1'].slotsTotal, 0);

  const resaved = api.serializeEnvelope(v3.character, v3.preservedEnvelope);
  assert.equal(resaved.schemaVersion, 12);
  assert.ok('spellcasting' in resaved.character);
  assert.ok('status' in resaved.character);
  assert.deepEqual(resaved.character.resources, []);
  assert.deepEqual(resaved.character.companions, []);
  assert.deepEqual(resaved.character.notes, []);
  assert.deepEqual(resaved.character.modifiers, []);
});

await test('Backward migration: v4 upgrades cleanly through v5–v11 to v12', () => {
  const v4 = api.parseAndLoadJsonText(JSON.stringify({
    format: 'dnd5e-character-sheet',
    schemaVersion: 4,
    character: {
      name: 'V4 Hero',
      classes: [{ name: 'Rogue', level: 5 }],
      abilities: { dex: 18, wis: 12 },
      skills: { perception: 1 }
    }
  }));
  assert.equal(v4.migratedFrom, 4);
  assert.deepEqual(v4.character.savingThrowOverrides, {});
  assert.deepEqual(v4.character.skillOverrides, {});

  const resaved = api.serializeEnvelope(v4.character, v4.preservedEnvelope);
  assert.equal(resaved.schemaVersion, 12);
  assert.deepEqual(resaved.character.savingThrowOverrides, {});
  assert.deepEqual(resaved.character.skillOverrides, {});
  assert.deepEqual(resaved.character.status, { exhaustion: 0, conditions: [], concentration: '' });
  assert.deepEqual(resaved.character.resources, []);
  assert.deepEqual(resaved.character.companions, []);
  assert.deepEqual(resaved.character.notes, []);
  assert.deepEqual(resaved.character.modifiers, []);
});

await test('Backward migration: v5 upgrades cleanly through v6–v11 to v12', () => {
  const v5 = api.parseAndLoadJsonText(JSON.stringify({
    format: 'dnd5e-character-sheet',
    schemaVersion: 5,
    character: {
      name: 'V5 Hero',
      savingThrowOverrides: { dex: 7 },
      skillOverrides: { stealth: 11 }
    }
  }));
  assert.equal(v5.migratedFrom, 5);
  assert.equal(v5.character.savingThrowOverrides.dex, 7);
  assert.equal(v5.character.skillOverrides.stealth, 11);
  assert.deepEqual(v5.character.status, { exhaustion: 0, conditions: [], concentration: '' });

  const resaved = api.serializeEnvelope(v5.character, v5.preservedEnvelope);
  assert.equal(resaved.schemaVersion, 12);
  assert.deepEqual(resaved.character.status, { exhaustion: 0, conditions: [], concentration: '' });
  assert.deepEqual(resaved.character.resources, []);
  assert.deepEqual(resaved.character.companions, []);
  assert.deepEqual(resaved.character.notes, []);
  assert.deepEqual(resaved.character.modifiers, []);
});

await test('Backward migration: v6 upgrades cleanly through v7–v11 to v12', () => {
  const v6 = api.parseAndLoadJsonText(JSON.stringify({
    format: 'dnd5e-character-sheet',
    schemaVersion: 6,
    character: {
      name: 'V6 Hero',
      status: { exhaustion: 1, conditions: ['prone'], concentration: 'Bless' }
    }
  }));
  assert.equal(v6.migratedFrom, 6);
  assert.equal(v6.character.status.exhaustion, 1);
  assert.deepEqual(v6.character.resources, []);

  const resaved = api.serializeEnvelope(v6.character, v6.preservedEnvelope);
  assert.equal(resaved.schemaVersion, 12);
  assert.deepEqual(resaved.character.resources, []);
  assert.deepEqual(resaved.character.companions, []);
  assert.deepEqual(resaved.character.notes, []);
  assert.deepEqual(resaved.character.modifiers, []);
});

await test('Backward migration: v7 upgrades cleanly through v8–v11 to v12 adding companions, spell metadata, notes, modifiers, and inventory', () => {
  const v7 = api.parseAndLoadJsonText(JSON.stringify({
    format: 'dnd5e-character-sheet',
    schemaVersion: 7,
    character: {
      name: 'V7 Druid',
      resources: [{ id: 'r1', name: 'Wild Shape', current: 2, max: 2, resetOn: 'short', display: 'pips' }]
    }
  }));
  assert.equal(v7.migratedFrom, 7);
  assert.equal(v7.character.resources.length, 1);
  assert.deepEqual(v7.character.companions, []);
  assert.equal(v7.character.spellcasting.preparedMaxOverride, null);
  assert.deepEqual(v7.character.spellcasting.pactMagic, { slotLevel: 1, slotsTotal: 0, slotsExpended: 0 });
  assert.deepEqual(v7.character.notes, []);
  assert.deepEqual(v7.character.modifiers, []);

  const resaved = api.serializeEnvelope(v7.character, v7.preservedEnvelope);
  assert.equal(resaved.schemaVersion, 12);
  assert.deepEqual(resaved.character.companions, []);
  assert.deepEqual(resaved.character.notes, []);
  assert.deepEqual(resaved.character.modifiers, []);
});

await test('Backward migration: v8 upgrades cleanly through v9–v11 to v12', () => {
  const v8 = api.parseAndLoadJsonText(JSON.stringify({
    format: 'dnd5e-character-sheet',
    schemaVersion: 8,
    character: {
      name: 'V8 Warlock',
      spellcasting: {
        className: 'Warlock',
        ability: 'cha',
        levels: {
          '1': { slotsTotal: 0, slotsExpended: 0, spells: [{ name: 'Hex', prepared: true }] }
        }
      }
    }
  }));
  assert.equal(v8.migratedFrom, 8);
  assert.equal(v8.character.spellcasting.preparedMaxOverride, null);
  assert.deepEqual(v8.character.spellcasting.pactMagic, { slotLevel: 1, slotsTotal: 0, slotsExpended: 0 });
  assert.equal(v8.character.spellcasting.levels['1'].spells[0].ritual, false);
  assert.equal(v8.character.spellcasting.levels['1'].spells[0].concentration, false);
  assert.equal(v8.character.spellcasting.levels['1'].spells[0].materialCost, '');
  assert.deepEqual(v8.character.notes, []);
  assert.deepEqual(v8.character.modifiers, []);

  const resaved = api.serializeEnvelope(v8.character, v8.preservedEnvelope);
  assert.equal(resaved.schemaVersion, 12);
  assert.equal(resaved.character.spellcasting.preparedMaxOverride, null);
  assert.deepEqual(resaved.character.spellcasting.pactMagic, { slotLevel: 1, slotsTotal: 0, slotsExpended: 0 });
  assert.deepEqual(resaved.character.notes, []);
  assert.deepEqual(resaved.character.modifiers, []);
});

await test('Backward migration: v9 upgrades cleanly through v10–v11 to v12', () => {
  const v9 = api.parseAndLoadJsonText(JSON.stringify({
    format: 'dnd5e-character-sheet',
    schemaVersion: 9,
    character: {
      name: 'V9 Sage',
      notes: undefined
    }
  }));
  assert.equal(v9.migratedFrom, 9);
  assert.deepEqual(v9.character.notes, []);
  assert.deepEqual(v9.character.modifiers, []);

  const resaved = api.serializeEnvelope(v9.character, v9.preservedEnvelope);
  assert.equal(resaved.schemaVersion, 12);
  assert.deepEqual(resaved.character.notes, []);
  assert.deepEqual(resaved.character.modifiers, []);
});

await test('Backward migration: v10 upgrades cleanly through v11 to v12', () => {
  const v10 = api.parseAndLoadJsonText(JSON.stringify({
    format: 'dnd5e-character-sheet',
    schemaVersion: 10,
    character: {
      name: 'V10 Paladin',
      notes: [{ id: 'n1', title: 'Session 1', tag: 'Session', date: '', body: 'Hello' }]
    }
  }));
  assert.equal(v10.migratedFrom, 10);
  assert.equal(v10.character.notes.length, 1);
  assert.deepEqual(v10.character.modifiers, []);

  const resaved = api.serializeEnvelope(v10.character, v10.preservedEnvelope);
  assert.equal(resaved.schemaVersion, 12);
  assert.deepEqual(resaved.character.modifiers, []);
});

await test('Backward migration: v11 upgrades cleanly to v12 adding inventory object', () => {
  const v11 = api.parseAndLoadJsonText(JSON.stringify({
    format: 'dnd5e-character-sheet',
    schemaVersion: 11,
    character: {
      name: 'V11 Fighter',
      modifiers: [{ id: 'mod_1', label: 'Defense', enabled: true, target: 'ac', mode: 'add', value: 1 }]
    }
  }));
  assert.equal(v11.migratedFrom, 11);
  assert.equal(v11.character.modifiers.length, 1);
  assert.deepEqual(v11.character.inventory, {
    trackEncumbrance: false,
    variantEncumbrance: false,
    countCoinWeight: false,
    items: []
  });

  const resaved = api.serializeEnvelope(v11.character, v11.preservedEnvelope);
  assert.equal(resaved.schemaVersion, 12);
  assert.deepEqual(resaved.character.inventory.items, []);
});

await test('Partial v12 JSON backfills missing defaults safely', () => {
  const partial = api.parseAndLoadJsonText(JSON.stringify({
    format: 'dnd5e-character-sheet',
    schemaVersion: 12,
    character: { name: 'Partial Hero', abilities: { str: 18 } }
  }));
  assert.deepEqual(partial.character.modifiers, []);
  assert.deepEqual(partial.character.inventory, {
    trackEncumbrance: false,
    variantEncumbrance: false,
    countCoinWeight: false,
    items: []
  });
  assert.equal(partial.character.name, 'Partial Hero');
  assert.deepEqual(partial.character.classes, [{ name: '', level: 1 }]);
  assert.equal(partial.character.abilities.str, 18);
  assert.equal(partial.character.abilities.dex, 10);
  assert.equal(partial.character.attacks.length, 3);
  assert.equal(partial.character.details.treasure, '');
  assert.equal(partial.character.spellcasting.levels['9'].slotsTotal, 0);
  assert.equal(partial.character.spellcasting.preparedMaxOverride, null);
  assert.deepEqual(partial.character.spellcasting.pactMagic, { slotLevel: 1, slotsTotal: 0, slotsExpended: 0 });
  assert.deepEqual(partial.character.savingThrowOverrides, {});
  assert.deepEqual(partial.character.skillOverrides, {});
  assert.deepEqual(partial.character.status, { exhaustion: 0, conditions: [], concentration: '' });
  assert.deepEqual(partial.character.resources, []);
  assert.deepEqual(partial.character.companions, []);
  assert.deepEqual(partial.character.notes, []);
});

await test('Feature I: Notes normalize, filter by tag/query, generate unique IDs, and preserve unknown keys', () => {
  const loaded = api.parseAndLoadJsonText(JSON.stringify({
    format: 'dnd5e-character-sheet',
    schemaVersion: 10,
    character: {
      name: 'Chronicler',
      notes: [
        { id: 'note_1', title: 'Session 1', tag: ' Session ', date: '2026-12-19', body: 'Met **Maeve** in Phandalin.', futureNoteKey: 'keep-note' },
        { title: 'Goblin Ambush', tag: 'Quest', date: '', body: 'Track the cart east.' }
      ]
    }
  }));

  assert.equal(loaded.character.notes.length, 2);
  assert.equal(loaded.character.notes[0].tag, 'Session');
  assert.equal(loaded.character.notes[0].futureNoteKey, 'keep-note');
  assert.equal(loaded.character.notes[1].id, 'note_2');
  assert.equal(api.makeUniqueNoteId(loaded.character.notes), 'note_3');

  const [n1, n2] = loaded.character.notes;
  assert.equal(api.matchesNoteFilter(n1, { tag: 'all', query: '' }), true);
  assert.equal(api.matchesNoteFilter(n1, { tag: 'session', query: '' }), true);
  assert.equal(api.matchesNoteFilter(n2, { tag: 'session', query: '' }), false);
  assert.equal(api.matchesNoteFilter(n1, { tag: 'all', query: 'phandalin' }), true);
  assert.equal(api.matchesNoteFilter(n2, { tag: 'all', query: 'cart' }), true);
  assert.equal(api.matchesNoteFilter(n2, { tag: 'all', query: 'phandalin' }), false);

  // Fuzzy matching: typos, transpositions, multi-word AND, short-token strictness, and relevance ranking
  assert.equal(api.matchesNoteFilter(n1, { tag: 'all', query: 'phandlin' }), true, 'Missing letter matches');
  assert.equal(api.matchesNoteFilter(n1, { tag: 'all', query: 'phadnalin' }), true, 'Transposed letters match');
  assert.equal(api.matchesNoteFilter(n1, { tag: 'all', query: 'phu' }), true, 'Short fuzzy prefix matches longer word (phu -> phandalin)');
  assert.equal(api.matchesNoteFilter(n1, { tag: 'all', query: 'phund' }), true, 'Mid-typing fuzzy prefix matches (phund -> phandalin)');
  assert.equal(api.matchesNoteFilter(n1, { tag: 'all', query: 'maev' }), true, '1-typo on 4-char token matches');
  assert.equal(api.matchesNoteFilter(n1, { tag: 'all', query: 'maev phandlin' }), true, 'Multi-word fuzzy AND matches');
  assert.equal(api.matchesNoteFilter(n1, { tag: 'all', query: 'phandlin dragon' }), false, 'Missing required token fails');
  assert.equal(api.matchesNoteFilter(n1, { tag: 'all', query: 'xyz' }), false, 'Non-matching short tokens still fail');
  const titleMatch = api.scoreNoteMatch(
    { title: 'Phandalin Watch', tag: '', date: '', body: '' },
    { tag: 'all', query: 'phandalin' }
  );
  const bodyFuzzyMatch = api.scoreNoteMatch(
    { title: 'Other Note', tag: '', date: '', body: 'Met Phandalin guard.' },
    { tag: 'all', query: 'phandlin' }
  );
  const prefixFuzzyMatch = api.scoreNoteMatch(
    { title: 'Other Note', tag: '', date: '', body: 'Met Phandalin guard.' },
    { tag: 'all', query: 'phu' }
  );
  assert.ok(titleMatch > bodyFuzzyMatch, 'Exact title match ranks above fuzzy body match');
  assert.ok(bodyFuzzyMatch > prefixFuzzyMatch, 'Fuzzy full-word match ranks above short fuzzy prefix match');

  // Wikilink lookup (exact case-insensitive + fuzzy fallback)
  assert.equal(api.findNoteByWikilink(loaded.character.notes, 'session 1')?.id, 'note_1');
  assert.equal(api.findNoteByWikilink(loaded.character.notes, 'gobln ambush')?.id, 'note_2');
  assert.equal(api.findNoteByWikilink(loaded.character.notes, 'nonexistent dragon'), null);

  // Markdown export & pure PKZIP folder builder
  const exported = api.serializeNoteToMarkdown(n1, { frontmatter: true });
  assert.ok(exported.startsWith('---\ntitle: "Session 1"'));
  assert.ok(exported.includes('tag: "Session"'));
  assert.ok(exported.includes('date: "2026-12-19"'));
  assert.ok(exported.endsWith('Met **Maeve** in Phandalin.\n'));

  const copyMd = api.serializeNoteToMarkdown(n1, { frontmatter: false });
  assert.ok(copyMd.startsWith('# Session 1\n*Session · 2026-12-19*'));
  assert.equal(api.makeNoteSlug('Session 1 — Road to Phandalin!'), 'session-1-road-to-phandalin.md');

  // IEEE 802.3 CRC-32 standard test vector
  assert.equal(api.crc32Bytes(new TextEncoder().encode('123456789')), 0xCBF43926);

  const dupNote = { id: 'note_3', title: 'Session 1', tag: 'Session', date: '2026-12-20', body: 'Second log.' };
  const zip = api.buildNotesZip('Lyra Vance', [n1, n2, dupNote], new Date('2026-12-19T12:00:00Z'));
  assert.equal(zip.fileName, 'lyra-vance-notes.zip');
  assert.deepEqual(zip.fileNames, [
    'lyra-vance-notes/session-1.md',
    'lyra-vance-notes/goblin-ambush.md',
    'lyra-vance-notes/session-1-2.md'
  ]);
  assert.equal(zip.bytes[0], 0x50);
  assert.equal(zip.bytes[1], 0x4b);
  assert.equal(zip.bytes[2], 0x03);
  assert.equal(zip.bytes[3], 0x04);
  const eocdOffset = zip.bytes.length - 22;
  assert.equal(zip.bytes[eocdOffset], 0x50);
  assert.equal(zip.bytes[eocdOffset + 1], 0x4b);
  assert.equal(zip.bytes[eocdOffset + 2], 0x05);
  assert.equal(zip.bytes[eocdOffset + 3], 0x06);
  const zipText = new TextDecoder().decode(zip.bytes);
  assert.ok(zipText.includes('lyra-vance-notes/session-1-2.md'));
  assert.ok(zipText.includes('title: "Session 1"'));
  assert.ok(zipText.includes('Second log.'));

  // Interactive checklists & wikilinks in Markdown renderer (XSS-safe)
  const taskMd = '- [ ] Find map\n- [x] Meet **Maeve**\nSee [[Session 1|First Log]] & [[<script>]]';
  const taskHtml = api.renderMarkdown(taskMd, true);
  assert.ok(taskHtml.includes('class="md-task-cb" data-task-line="0"'));
  assert.ok(taskHtml.includes('class="md-task-cb" data-task-line="1" checked'));
  assert.ok(taskHtml.includes('class="md-wikilink" data-wikilink="Session 1"'));
  assert.ok(taskHtml.includes('>First Log</button>'));
  assert.ok(!taskHtml.includes('<script>'));
  assert.equal(api.toggleMarkdownTaskLine(taskMd, 0), '- [x] Find map\n- [x] Meet **Maeve**\nSee [[Session 1|First Log]] & [[<script>]]');
  assert.equal(api.toggleMarkdownTaskLine(taskMd, 1), '- [ ] Find map\n- [ ] Meet **Maeve**\nSee [[Session 1|First Log]] & [[<script>]]');

  const resaved = api.serializeEnvelope(loaded.character, loaded.preservedEnvelope);
  assert.equal(resaved.character.notes[0].futureNoteKey, 'keep-note');
});

await test('Feature F: Spell flags, prepared limits, filters, cast slots, Pact Magic, and unknown-key preservation', () => {
  const loaded = api.parseAndLoadJsonText(JSON.stringify({
    format: 'dnd5e-character-sheet',
    schemaVersion: 9,
    character: {
      name: 'Arcane Tester',
      classes: [{ name: 'Wizard', level: 2 }, { name: 'Cleric', level: 3 }, { name: 'Paladin', level: 1 }],
      abilities: { int: 16, wis: 14, cha: 16 },
      spellcasting: {
        futureSpellSetting: 'preserve-me',
        pactMagic: { slotLevel: 12, slotsTotal: 2, slotsExpended: 5, futurePact: 'keep' },
        cantrips: [{ name: 'Light', ritual: false, concentration: false, futureCantrip: 'ok' }],
        levels: {
          '1': {
            slotsTotal: 4,
            slotsExpended: 1,
            futureLvlMeta: 'lvl-meta',
            spells: [
              { name: 'Shield', prepared: true, school: 'Abjuration', ritual: false, concentration: false, materialCost: '', futureSpellKey: 'sp-1' },
              { name: 'Detect Magic', prepared: true, school: 'Divination', ritual: true, concentration: true, materialCost: '' },
              { name: 'Identify', prepared: false, school: 'Divination', ritual: true, concentration: false, materialCost: '100 gp pearl' }
            ]
          },
          '2': { slotsTotal: 2, slotsExpended: 2, spells: [] }
        }
      }
    }
  }));

  const sc = loaded.character.spellcasting;
  assert.equal(sc.pactMagic.slotLevel, 9, 'Clamps Pact slot level max to 9');
  assert.equal(sc.pactMagic.slotsExpended, 2, 'Clamps Pact expended to total');
  assert.equal(sc.pactMagic.futurePact, 'keep');
  assert.equal(sc.futureSpellSetting, 'preserve-me');
  assert.equal(sc.levels['1'].futureLvlMeta, 'lvl-meta');
  assert.equal(sc.levels['1'].spells[0].futureSpellKey, 'sp-1');
  assert.equal(sc.cantrips[0].futureCantrip, 'ok');

  // Multiclass prepared summary: Wizard 2 (+3 INT = 5) + Cleric 3 (+2 WIS = 5) + Paladin 1 (excluded < 2) = 10
  let prep = api.computePreparedSummary(loaded.character);
  assert.equal(prep.count, 2);
  assert.equal(prep.autoMax, 10);
  assert.equal(prep.limit, 10);
  assert.equal(prep.isOverLimit, false);

  // Explicit 0 override must be honored
  loaded.character.spellcasting.preparedMaxOverride = 0;
  prep = api.computePreparedSummary(loaded.character);
  assert.equal(prep.override, 0);
  assert.equal(prep.limit, 0);
  assert.equal(prep.isOverLimit, true);

  // Non-prepared caster returns autoMax = null
  const bard = api.createDefaultCharacter();
  bard.classes = [{ name: 'Bard', level: 4 }];
  assert.equal(api.computePreparedSummary(bard).autoMax, null);
  assert.equal(api.computePreparedSummary(bard).limit, null);

  // Filters
  const [shield, detect, identify] = sc.levels['1'].spells;
  assert.equal(api.matchesSpellFilter(shield, 1, { mode: 'prepared', query: '' }), true);
  assert.equal(api.matchesSpellFilter(identify, 1, { mode: 'prepared', query: '' }), false);
  assert.equal(api.matchesSpellFilter(detect, 1, { mode: 'ritual', query: '' }), true);
  assert.equal(api.matchesSpellFilter(shield, 1, { mode: 'ritual', query: '' }), false);
  assert.equal(api.matchesSpellFilter(detect, 1, { mode: 'concentration', query: '' }), true);
  assert.equal(api.matchesSpellFilter(identify, 1, { mode: 'all', query: 'pearl' }), true);
  assert.equal(api.matchesSpellFilter(shield, 1, { mode: 'all', query: 'abjur' }), true);
  assert.equal(api.matchesSpellFilter(shield, 1, { mode: 'all', query: 'abjuraton' }), true, 'Fuzzy spell search handles typo');
  assert.equal(api.matchesSpellFilter(sc.cantrips[0], 0, { mode: 'prepared', query: '' }), false);

  // Cast slot options (standard + upcast + Pact Magic)
  assert.deepEqual(api.getAvailableCastSlots(sc, 0), []);
  const lv1Opts = api.getAvailableCastSlots(sc, 1);
  assert.equal(lv1Opts.length, 3);
  assert.equal(lv1Opts[0].kind, 'standard');
  assert.equal(lv1Opts[0].level, 1);
  assert.equal(lv1Opts[0].remaining, 3);
  assert.equal(lv1Opts[1].level, 2);
  assert.equal(lv1Opts[1].remaining, 0);
  assert.ok(lv1Opts[1].label.includes('upcast'));
  assert.equal(lv1Opts[2].kind, 'pact');
  assert.equal(lv1Opts[2].level, 9);

  // Pact slot below spell level is excluded
  sc.pactMagic.slotLevel = 2;
  assert.equal(api.getAvailableCastSlots(sc, 3).length, 0);

  // Round-trip preserves unknown keys
  const resaved = api.serializeEnvelope(loaded.character, loaded.preservedEnvelope);
  assert.equal(resaved.character.spellcasting.futureSpellSetting, 'preserve-me');
  assert.equal(resaved.character.spellcasting.pactMagic.futurePact, 'keep');
  assert.equal(resaved.character.spellcasting.levels['1'].futureLvlMeta, 'lvl-meta');
  assert.equal(resaved.character.spellcasting.levels['1'].spells[0].futureSpellKey, 'sp-1');
  assert.equal(resaved.character.spellcasting.cantrips[0].futureCantrip, 'ok');
});

await test('Companions normalize abilities, clamp values, and preserve unknown keys', () => {
  const loaded = api.parseAndLoadJsonText(JSON.stringify({
    format: 'dnd5e-character-sheet',
    schemaVersion: 8,
    character: {
      name: 'Druid Test',
      companions: [
        {
          id: 'c1',
          name: 'Timber',
          kind: 'Wild Shape',
          abilities: { str: 50, dex: 0, wis: 13 },
          hpMax: 34,
          hpCurrent: 20,
          futureMeta: 'keep-companion-meta'
        }
      ]
    }
  }));
  const comp = loaded.character.companions[0];
  assert.equal(comp.abilities.str, 30, 'Clamps ability score max to 30');
  assert.equal(comp.abilities.dex, 1, 'Clamps ability score min to 1');
  assert.equal(comp.abilities.int, 10, 'Backfills missing abilities');
  assert.equal(comp.futureMeta, 'keep-companion-meta');

  const resaved = api.serializeEnvelope(loaded.character, loaded.preservedEnvelope);
  assert.equal(resaved.character.companions[0].futureMeta, 'keep-companion-meta');
});

await test('Class resources normalize, clamp, reset by rest type, and preserve unknown fields', () => {
  assert.ok(api.RESOURCE_PRESETS.length >= 10);
  const loaded = api.parseAndLoadJsonText(JSON.stringify({
    format: 'dnd5e-character-sheet',
    schemaVersion: 7,
    character: {
      name: 'Monk Test',
      resources: [
        { id: 'r1', name: 'Ki Points', current: 99, max: 5, resetOn: 'short', display: 'counter', extraTag: 'keep-me' },
        { id: 'r2', name: 'Rage', current: 0, max: 3, resetOn: 'long', display: 'pips' },
        { id: 'r3', name: 'Wand Charges', current: 1, max: 7, resetOn: 'dawn', display: 'pips' },
        { id: 'r4', name: 'Inspiration Die', current: 0, max: 1, resetOn: 'manual', display: 'pips' }
      ]
    }
  }));
  assert.equal(loaded.character.resources[0].current, 5, 'Clamps current to max');
  assert.equal(loaded.character.resources[0].extraTag, 'keep-me');

  // Spend 2 Ki, then short rest restores only short-rest resources
  loaded.character.resources[0].current = 3;
  assert.equal(api.resetResourcesForRest(loaded.character, 'short'), 1);
  assert.equal(loaded.character.resources[0].current, 5);
  assert.equal(loaded.character.resources[1].current, 0, 'Long-rest resource stays spent on short rest');
  assert.equal(loaded.character.resources[2].current, 1, 'Dawn resource stays spent on short rest');

  // Long rest restores short + long, leaves dawn & manual untouched
  assert.equal(api.resetResourcesForRest(loaded.character, 'long'), 1);
  assert.equal(loaded.character.resources[1].current, 3);
  assert.equal(loaded.character.resources[2].current, 1);
  assert.equal(loaded.character.resources[3].current, 0);

  // Restore all resets everything
  assert.equal(api.resetResourcesForRest(loaded.character, 'all'), 2);
  assert.equal(loaded.character.resources[2].current, 7);
  assert.equal(loaded.character.resources[3].current, 1);

  const resaved = api.serializeEnvelope(loaded.character, loaded.preservedEnvelope);
  assert.equal(resaved.character.resources[0].extraTag, 'keep-me');
});

await test('Hit Dice parser and Long Rest recovery handle single-class, multiclass, and min-1 rule', () => {
  // Single class
  assert.deepEqual(api.parseHitDicePool('5d8'), [{ count: 5, sides: 8 }]);
  // Multiclass merges duplicates and sorts largest die first
  assert.deepEqual(api.parseHitDicePool('2d6 + 3d10 + 1d6'), [
    { count: 3, sides: 10 },
    { count: 3, sides: 6 }
  ]);
  assert.equal(api.formatHitDicePool([{ count: 2, sides: 6 }, { count: 3, sides: 10 }]), '3d10 + 2d6');

  // Level 5 multiclass (3d10 + 2d6) recovers floor(5/2) = 2 dice, largest first
  const rec = api.computeLongRestHitDiceRecovery('3d10 + 2d6', '2d10 + 1d6');
  assert.equal(rec.totalCount, 5);
  assert.equal(rec.cap, 2);
  assert.equal(rec.regainedCount, 2);
  assert.equal(rec.nextStr, '3d10 + 2d6');

  // Level 1 character always recovers at least 1 Hit Die
  const rec1 = api.computeLongRestHitDiceRecovery('1d8', '0d8');
  assert.equal(rec1.cap, 1);
  assert.equal(rec1.regainedCount, 1);
  assert.equal(rec1.nextStr, '1d8');

  // Partial recovery when more spent than cap
  const recPartial = api.computeLongRestHitDiceRecovery('3d10 + 2d6', '0d10 + 0d6');
  assert.equal(recPartial.cap, 2);
  assert.equal(recPartial.regainedCount, 2);
  assert.equal(recPartial.nextStr, '2d10');

  // Empty pool returns unchanged
  const empty = api.computeLongRestHitDiceRecovery('', '');
  assert.equal(empty.totalCount, 0);
  assert.equal(empty.regainedCount, 0);
});

await test('HP damage/heal helper absorbs Temp HP, computes conc DC, caps healing at Exh 4+, and flags 0 HP', () => {
  // 12 dmg with 5 Temp HP -> 5 absorbed, 7 from HP, DC = max(10, floor(12/2)) = 10
  const d1 = api.applyDamageToHp(34, 5, 12);
  assert.equal(d1.absorbedByTemp, 5);
  assert.equal(d1.nextTemp, 0);
  assert.equal(d1.nextCurrent, 27);
  assert.equal(d1.concDc, 10);
  assert.equal(d1.droppedToZero, false);

  // 26 dmg -> conc DC = 13, drops to 0 HP
  const d2 = api.applyDamageToHp(10, 0, 26);
  assert.equal(d2.nextCurrent, 0);
  assert.equal(d2.concDc, 13);
  assert.equal(d2.droppedToZero, true);

  // Healing caps at HP Max normally and halves cap at Exhaustion 4+
  const h1 = api.applyHealingToHp(34, 40, 20, 0);
  assert.equal(h1.nextCurrent, 40);
  assert.equal(h1.healed, 6);
  assert.equal(h1.cappedByExhaustion, false);

  const h2 = api.applyHealingToHp(0, 40, 30, 4);
  assert.equal(h2.effectiveMax, 20);
  assert.equal(h2.nextCurrent, 20);
  assert.equal(h2.cappedByExhaustion, true);
  assert.equal(h2.revivedFromZero, true);

  assert.equal(api.computeEffectiveHpMax(40, 0), 40);
  assert.equal(api.computeEffectiveHpMax(40, 3), 40);
  assert.equal(api.computeEffectiveHpMax(40, 4), 20);
  assert.equal(api.computeEffectiveHpMax(40, 5), 20);
  assert.equal(api.computeEffectiveHpMax(1, 4), 1);
  assert.equal(api.computeEffectiveHpMax(0, 4), 0);
});

await test('Death save roller follows 5e (2014) Nat 1, fail, success, and Nat 20 rules', () => {
  assert.equal(api.applyDeathSaveRoll({ successes: 0, failures: 0 }, 1).failures, 2);
  assert.equal(api.applyDeathSaveRoll({ successes: 0, failures: 2 }, 1).failures, 3);
  assert.equal(api.applyDeathSaveRoll({ successes: 0, failures: 0 }, 9).failures, 1);
  assert.equal(api.applyDeathSaveRoll({ successes: 0, failures: 0 }, 10).successes, 1);
  const nat20 = api.applyDeathSaveRoll({ successes: 2, failures: 2 }, 20);
  assert.equal(nat20.successes, 0);
  assert.equal(nat20.failures, 0);
  assert.equal(nat20.regainedHp, 1);
});

await test('Crit damage doubles dice only, status roll hints match 5e rules, XP and GP totals calculate cleanly', () => {
  assert.equal(api.doubleDamageDice('1d8+4'), '2d8+4');
  assert.equal(api.doubleDamageDice('2d10'), '4d10');
  assert.equal(api.doubleDamageDice('1d8 + 1d4 - 2'), '2d8+2d4-2');

  const hCheck = api.getRollStatusHints({ exhaustion: 1, conditions: ['poisoned'], concentration: '' }, 'ability', 'str');
  assert.ok(hCheck.some(s => s.includes('Exhaustion 1') && s.includes('Poisoned')));

  const hSave = api.getRollStatusHints({ exhaustion: 0, conditions: ['paralyzed'], concentration: '' }, 'save', 'dex');
  assert.ok(hSave.some(s => s.includes('Auto-fail') && s.includes('Paralyzed')));

  const hAtk = api.getRollStatusHints({ exhaustion: 3, conditions: ['invisible'], concentration: '' }, 'attack');
  assert.ok(hAtk.some(s => s.includes('Exhaustion 3')) && hAtk.some(s => s.includes('Invisible')));

  // XP threshold checks (5e 2014 PHB)
  const xp5 = api.getXpProgress(6500, 5);
  assert.equal(xp5.nextThreshold, 14000);
  assert.equal(xp5.remaining, 7500);
  assert.equal(xp5.readyToLevel, false);
  assert.equal(api.getXpProgress(14000, 5).readyToLevel, true);
  assert.equal(api.getXpProgress(400000, 20).nextThreshold, null);

  // Sample Lyra wealth: 15 cp + 40 sp + 5 ep + 125 gp + 2 pp = 0.15 + 4 + 2.5 + 125 + 20 = 151.65 gp
  assert.equal(api.computeTotalGp({ cp: 15, sp: 40, ep: 5, gp: 125, pp: 2 }), 151.65);
});

await test('Status effects compute cumulative exhaustion, condition hints, and preserve unknown fields', () => {
  assert.equal(api.CONDITIONS.length, 14);
  const idle = api.computeStatusEffects({ exhaustion: 0, conditions: [], concentration: '' });
  assert.equal(idle.isActive, false);
  assert.equal(idle.speedHint, null);
  assert.equal(idle.hpMaxHint, null);

  const exh2 = api.computeStatusEffects({ exhaustion: 2, conditions: ['poisoned'], concentration: 'Detect Magic' });
  assert.equal(exh2.isActive, true);
  assert.equal(exh2.exhaustionLines.length, 2);
  assert.equal(exh2.speedHint, 'half');
  assert.equal(exh2.hpMaxHint, null);
  assert.equal(exh2.conditionItems.length, 1);
  assert.equal(exh2.concentration, 'Detect Magic');

  const exh4 = api.computeStatusEffects({ exhaustion: 4, conditions: ['grappled'], concentration: '' });
  assert.equal(exh4.hpMaxHint, 'half');
  assert.equal(exh4.speedHint, 'zero', 'Grappled reduces speed to 0');

  const exh5 = api.computeStatusEffects({ exhaustion: 5, conditions: [], concentration: '' });
  assert.equal(exh5.speedHint, 'zero', 'Exhaustion 5 reduces speed to 0');

  // Round-trip preserves custom condition & unknown status keys
  const loaded = api.parseAndLoadJsonText(JSON.stringify({
    format: 'dnd5e-character-sheet',
    schemaVersion: 6,
    character: {
      name: 'Status Test',
      status: {
        exhaustion: 9,
        conditions: ['Prone', 'prone', 'custom_hex'],
        concentration: 'Hex',
        futureNote: 'keep-status-meta'
      }
    }
  }));
  assert.equal(loaded.character.status.exhaustion, 6, 'Clamps exhaustion to 6');
  assert.deepEqual(loaded.character.status.conditions, ['prone', 'custom_hex'], 'Normalizes case and dedupes');
  const resaved = api.serializeEnvelope(loaded.character, loaded.preservedEnvelope);
  assert.equal(resaved.character.status.futureNote, 'keep-status-meta');
  assert.deepEqual(resaved.character.status.conditions, ['prone', 'custom_hex']);
});

await test('Saving throw and skill overrides (including 0) update totals, passive perception, and preserve unknown keys', () => {
  const c = api.createDefaultCharacter();
  c.abilities.dex = 16; // +3
  c.abilities.wis = 12; // +1
  c.skills.perception = 1; // auto +3 (PB +2)
  c.savingThrowOverrides = { dex: 0, customSave: 'keep-save' };
  c.skillOverrides = { perception: 9, stealth: 0, customSkill: 'keep-skill' };

  const d = api.computeDerived(c);
  assert.equal(d.autoSavingThrows.dex, 3);
  assert.equal(d.savingThrows.dex, 0, '0 override must take effect');
  assert.equal(d.autoSkills.perception, 3);
  assert.equal(d.skills.perception, 9);
  assert.equal(d.passivePerception, 19, 'Passive perception must reflect perception override');
  assert.equal(d.skills.stealth, 0, '0 skill override must take effect');

  const saved = api.serializeEnvelope(c, null);
  assert.equal(saved.character.savingThrowOverrides.dex, 0);
  assert.equal(saved.character.savingThrowOverrides.customSave, 'keep-save');
  assert.equal(saved.character.skillOverrides.perception, 9);
  assert.equal(saved.character.skillOverrides.stealth, 0);
  assert.equal(saved.character.skillOverrides.customSkill, 'keep-skill');
});

await test('Forward compatibility: newer schemaVersion and unknown fields survive round-trip', () => {
  const future = {
    format: 'dnd5e-character-sheet',
    schemaVersion: 99,
    appVersion: '9.0.0',
    futureRootKey: { nested: [1, 2, 3] },
    character: {
      name: 'Future Hero',
      classes: [{ name: 'Fighter', level: 3, subclass: 'Battle Master', hitDie: 10 }],
      futureCharacterField: 'keep-me',
      abilities: { str: 14, futureStat: 7 },
      combat: {
        ac: 15,
        futureCombatFlag: true,
        deathSaves: { successes: 1, failures: 0, customRule: 'xyz' }
      },
      attacks: [{ name: 'Sunblade', atkBonus: '+8', damageType: '1d8+5 radiant', mastery: 'Topple' }],
      currency: { gp: 42, gems: 3 },
      personality: { traits: 'Bold', secret: 'Shh' },
      details: { age: '32', homeland: 'Waterdeep' },
      spellcasting: {
        className: 'Wizard',
        ability: 'int',
        pactSlots: 2,
        cantrips: [{ name: 'Light', source: 'PHB' }],
        levels: {
          '1': { slotsTotal: 4, slotsExpended: 1, note: 'upcast', spells: [{ name: 'Shield', prepared: true, concentration: false }] }
        }
      }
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
  assert.equal(resaved.character.classes[0].subclass, 'Battle Master');
  assert.equal(resaved.character.classes[0].hitDie, 10);
  assert.equal(resaved.character.details.age, '32');
  assert.equal(resaved.character.details.homeland, 'Waterdeep');
  assert.equal(resaved.character.spellcasting.pactSlots, 2);
  assert.equal(resaved.character.spellcasting.cantrips[0].source, 'PHB');
  assert.equal(resaved.character.spellcasting.levels['1'].note, 'upcast');
  assert.equal(resaved.character.spellcasting.levels['1'].spells[0].concentration, false);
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
await test('Sample character (samples/lyra-vance.5echar) loads cleanly and covers key features', () => {
  const samplePath = path.resolve(__dirname, '..', 'samples', 'lyra-vance.5echar');
  const raw = fs.readFileSync(samplePath, 'utf8');
  const loaded = api.parseAndLoadJsonText(raw);
  assert.equal(loaded.isFutureVersion, false);
  assert.equal(loaded.migratedFrom, null);
  assert.equal(loaded.originalSchemaVersion, api.SCHEMA_VERSION);

  const c = loaded.character;
  assert.equal(c.name, 'Lyra Vance');
  assert.equal(c.inspiration, true);
  assert.ok(c.attacks.length >= 5, 'Sample includes dynamic 4th & 5th attack rows');
  assert.equal(c.combat.deathSaves.successes, 2);
  assert.equal(c.combat.deathSaves.failures, 1);

  const d = api.computeDerived(c);
  assert.deepEqual(c.classes, [
    { name: 'Fighter', level: 2 },
    { name: 'Wizard', level: 5 },
    { name: 'Warlock', level: 2 }
  ]);
  assert.equal(d.totalLevel, 9);
  assert.equal(d.classSummary, 'Fighter 2 / Wizard 5 / Warlock 2');
  assert.equal(d.abilityMods.str, -1, 'Negative ability modifier covered');
  assert.equal(d.pb, 4, 'Auto PB for level 9');
  assert.equal(c.combat.ac, 18, 'Base AC before Ring of Protection');
  assert.equal(d.ac, 19, 'Effective AC includes Ring of Protection (+1)');
  assert.equal(d.acModified, true);
  assert.equal(c.modifiers.length, 4, 'Sample includes 3 enabled + 1 disabled modifiers');
  assert.equal(c.modifiers.filter(m => m.enabled).length, 3);
  assert.equal(d.savingThrows.dex, 4, 'DEX save includes Ring of Protection (+1 allSaves)');
  assert.equal(d.saveModified.dex, true);
  assert.equal(d.skills.investigation, 12, 'Expertise covered (INT +4 + 2×PB +4)');
  assert.equal(d.skills.perception, 6, 'Perception override covered');
  assert.equal(d.passivePerception, 16, 'Passive Perception reflects override (10 + 6)');
  assert.equal(d.initiative, 5, 'Initiative override covered');
  assert.equal(d.spellSaveDc, 16, 'Spell Save DC (8 + PB +4 + INT +4)');
  assert.equal(d.spellAttackBonus, 9, 'Spell Attack includes Wand of the War Mage (+1)');
  assert.equal(d.spellAtkModified, true);
  assert.ok(d.breakdowns.ac.text.includes('Ring of Protection'));
  assert.ok(d.breakdowns.spellAttackBonus.text.includes('Wand of the War Mage +1'));
  assert.equal(api.getXpProgress(c.xp, d.totalLevel).readyToLevel, true, 'XP ready-to-level badge covered');

  // Active status, concentration & exhaustion covered
  assert.equal(c.status.exhaustion, 1);
  assert.ok(c.status.conditions.includes('poisoned'));
  assert.equal(c.status.concentration, 'Fly');

  // Resources cover both display modes and short/long/dawn resets
  const resDisplays = new Set(c.resources.map(r => r.display));
  const resResets = new Set(c.resources.map(r => r.resetOn));
  assert.ok(resDisplays.has('pips') && resDisplays.has('counter'));
  assert.ok(resResets.has('short') && resResets.has('long') && resResets.has('dawn'));

  // Spellcasting covers cantrips, levels 1–3, exact prep limit, and Pact Magic
  assert.equal(c.spellcasting.cantrips.length, 4);
  assert.equal(c.spellcasting.levels['1'].slotsTotal, 4);
  assert.equal(c.spellcasting.levels['1'].slotsExpended, 1);
  assert.equal(c.spellcasting.levels['2'].slotsTotal, 3);
  assert.equal(c.spellcasting.levels['3'].slotsTotal, 2);
  assert.equal(c.spellcasting.pactMagic.slotsTotal, 2);
  assert.equal(c.spellcasting.pactMagic.slotsExpended, 1);
  const prep = api.computePreparedSummary(c, d);
  assert.equal(prep.count, 9);
  assert.equal(prep.limit, 9);
  assert.equal(prep.isOverLimit, false);

  // Confirm sample spells include full SRD descriptions and omit non-SRD content
  const allSampleSpells = [
    ...c.spellcasting.cantrips,
    ...Object.values(c.spellcasting.levels).flatMap(lvl => lvl.spells)
  ];
  const spellNames = allSampleSpells.map(s => s.name);
  assert.ok(!spellNames.some(n => /booming blade|absorb elements|leomund/i.test(n)), 'No non-SRD spells in sample');
  assert.ok(!/battle master|war magic/i.test(c.featuresAndTraits), 'No non-SRD subclass names in sample');
  assert.ok(!spellNames.some(n => /\(R\)/.test(n)), 'Sample uses structured ritual flag instead of (R) suffix');
  const findFam = c.spellcasting.levels['1'].spells.find(s => s.name === 'Find Familiar');
  const detectMag = c.spellcasting.levels['1'].spells.find(s => s.name === 'Detect Magic');
  const arcaneLock = c.spellcasting.levels['2'].spells.find(s => s.name === 'Arcane Lock');
  const tinyHut = c.spellcasting.levels['3'].spells.find(s => s.name === 'Tiny Hut');
  assert.ok(findFam && findFam.ritual === true && findFam.materialCost.includes('10 gp'));
  assert.ok(detectMag && detectMag.ritual === true && detectMag.concentration === true);
  assert.ok(arcaneLock && arcaneLock.materialCost.includes('25 gp'));
  assert.ok(tinyHut && tinyHut.ritual === true);
  for (const sp of allSampleSpells) {
    assert.ok(sp.school && sp.castingTime && sp.range && sp.description, `Complete details for ${sp.name}`);
  }

  // Companions & Notes showcase + embedded artwork
  assert.equal(c.companions.length, 2);
  assert.equal(c.notes.length, 4);
  assert.equal(new Set(c.notes.map(n => n.tag)).size, 4);
  assert.ok(c.details.portrait.startsWith('data:image/'), 'Sample includes embedded portrait image');
  assert.ok(c.details.organizationSymbol.startsWith('data:image/'), 'Sample includes embedded organization symbol');

  const resaved = api.serializeEnvelope(c, loaded.preservedEnvelope);
  assert.equal(resaved.schemaVersion, api.SCHEMA_VERSION);
  assert.deepEqual(resaved.character, c, 'Sample round-trips with zero drift');
});

// 7. Markdown rendering & XSS safety checks
await test('Markdown renderer supports headings, emphasis, lists, quotes, code, links, and escapes XSS', () => {
  const md = [
    '### Feats',
    '- **Alert** — +5 *initiative*, ~~old~~, ***crit***',
    '• Legacy bullet with `1d8+*mod*` and sleight_of_hand',
    '1. First step',
    '2. Second step',
    '> Wise quote',
    '---',
    '[Docs](https://example.com/a_b) and [Bad](javascript:alert(1))',
    '<script>alert("xss")</script>'
  ].join('\n');

  const out = api.renderMarkdown(md);
  assert.ok(out.includes('<h3>Feats</h3>'));
  assert.ok(out.includes('<strong>Alert</strong>'));
  assert.ok(api.renderMarkdown('**no damage from *magic missile***').includes('<strong>no damage from <em>magic missile</em></strong>'));
  assert.ok(out.includes('<em>initiative</em>'));
  assert.ok(out.includes('<del>old</del>'));
  assert.ok(out.includes('<strong><em>crit</em></strong>'));
  assert.ok(out.includes('<code>1d8+*mod*</code>'));
  assert.ok(out.includes('sleight_of_hand'), 'Underscores inside identifiers stay untouched');
  assert.ok(out.includes('<ul><li>') && out.includes('Legacy bullet'));
  assert.ok(out.includes('<ol><li>First step</li><li>Second step</li></ol>'));
  assert.ok(out.includes('<blockquote>Wise quote</blockquote>'));
  assert.ok(out.includes('<hr>'));
  assert.ok(out.includes('<a href="https://example.com/a_b" target="_blank" rel="noopener noreferrer">Docs</a>'));
  assert.ok(!out.includes('href="javascript:'), 'Blocks javascript: URLs');
  assert.ok(!out.includes('<script>') && out.includes('&lt;script&gt;'), 'Escapes raw HTML tags');
  assert.equal(api.renderMarkdown('   \n  '), '');

  // Optional data-src-line tracking for click-to-line editing
  const withLines = api.renderMarkdown('### Title\n- One\n- Two', true);
  assert.ok(withLines.includes('data-src-line="0"'));
  assert.ok(withLines.includes('data-src-line="1"'));
  assert.ok(withLines.includes('data-src-line="2"'));

  // Obsidian-style single-line Live Preview rendering
  assert.ok(api.renderMarkdownLine('## Arcana').includes('md-l-h2'));
  assert.ok(api.renderMarkdownLine('- **Shield**').includes('md-l-bullet') && api.renderMarkdownLine('- **Shield**').includes('<strong>Shield</strong>'));
  assert.ok(api.renderMarkdownLine('2. Step').includes('md-l-num') && api.renderMarkdownLine('2. Step').includes('2.'));
  assert.ok(api.renderMarkdownLine('> Quote').includes('md-l-quote'));
  assert.equal(api.renderMarkdownLine('---'), '<hr>');
  assert.ok(api.renderMarkdownLine('   ').includes('md-l-blank'));
  assert.ok(!api.renderMarkdownLine('<img onerror=alert(1)>').includes('<img'));
});

await test('Undo/Redo history manager tracks edits, deduplicates, caps depth, handles saved state', () => {
  const h = api.createHistoryManager(3);
  const c0 = api.createDefaultCharacter();
  c0.name = 'Lyra';
  h.reset(c0, true);
  assert.equal(h.canUndo(), false);
  assert.equal(h.canRedo(), false);
  assert.equal(h.isAtSaved(), true);
  assert.equal(h.commit(c0), false, 'No-op commit when state is unchanged');

  const c1 = structuredClone(c0);
  c1.name = 'Lyra Vance';
  assert.equal(h.commit(c1), true);
  assert.equal(h.canUndo(), true);
  assert.equal(h.canRedo(), false);
  assert.equal(h.isAtSaved(), false);

  const c2 = structuredClone(c1);
  c2.combat.hpCurrent = 12;
  h.commit(c2);

  // Undo step 1 -> c1
  const u1 = h.undo();
  assert.equal(u1.name, 'Lyra Vance');
  assert.equal(u1.combat.hpCurrent, 0);
  assert.equal(h.isAtSaved(), false);
  assert.equal(h.canRedo(), true);

  // Undo step 2 -> c0 (back to saved snapshot)
  const u2 = h.undo();
  assert.equal(u2.name, 'Lyra');
  assert.equal(h.isAtSaved(), true);
  assert.equal(h.canUndo(), false);
  assert.equal(h.undo(), null);

  // Redo -> c1
  const r1 = h.redo();
  assert.equal(r1.name, 'Lyra Vance');
  assert.equal(h.isAtSaved(), false);

  // Branching commit clears redo stack
  const c3 = structuredClone(r1);
  c3.xp = 900;
  h.commit(c3);
  assert.equal(h.canRedo(), false);
  assert.equal(h.redo(), null);

  // Mark saved tracks new baseline
  h.markSaved(c3);
  assert.equal(h.isAtSaved(), true);

  // Respects maxSteps cap (3)
  const c4 = structuredClone(c3); c4.xp = 1000; h.commit(c4);
  const c5 = structuredClone(c4); c5.xp = 1100; h.commit(c5);
  const c6 = structuredClone(c5); c6.xp = 1200; h.commit(c6);
  assert.deepEqual(h.depth(), { past: 3, future: 0 });
  assert.equal(h.undo().xp, 1100);
  assert.equal(h.undo().xp, 1000);
  assert.equal(h.undo().xp, 900);
  assert.equal(h.canUndo(), false);

  // Unsaved initial state (e.g. newly created or migrated) stays dirty
  h.reset(c0, false);
  assert.equal(h.isAtSaved(), false);
  assert.equal(h.canUndo(), false);

  // Clear wipes all history
  h.clear();
  assert.equal(h.canUndo(), false);
  assert.equal(h.canRedo(), false);
  assert.equal(h.isAtSaved(), false);
});

await test('Undo/Redo keyboard guard respects active text inputs and editable elements', () => {
  assert.equal(api.isTextEditingElement(null), false);
  assert.equal(api.isTextEditingElement({ tagName: 'BUTTON' }), false);
  assert.equal(api.isTextEditingElement({ tagName: 'SELECT' }), false);
  assert.equal(api.isTextEditingElement({ tagName: 'BODY' }), false);
  assert.equal(api.isTextEditingElement({ tagName: 'INPUT', type: 'checkbox' }), false);
  assert.equal(api.isTextEditingElement({ tagName: 'INPUT', type: 'text' }), true);
  assert.equal(api.isTextEditingElement({ tagName: 'INPUT', type: 'number' }), true);
  assert.equal(api.isTextEditingElement({ tagName: 'TEXTAREA' }), true);
  assert.equal(api.isTextEditingElement({ tagName: 'DIV', isContentEditable: true }), true);
});

await test('Dice formula parser handles modifiers, multi-dice, kh/kl, adv/dis, crits, and rejects bad input', () => {
  const seqRng = vals => {
    let i = 0;
    return () => vals[i++ % vals.length];
  };

  // Single 1d20+5 normal roll (nat 20)
  const nat20 = api.rollDiceFormula('1d20+5', { rng: seqRng([0.99]) });
  assert.equal(nat20.total, 25);
  assert.equal(nat20.crit, 'nat20');
  assert.equal(nat20.appliedMode, 'normal');

  // Single 1d20-1 normal roll (nat 1)
  const nat1 = api.rollDiceFormula('d20 - 1', { rng: seqRng([0.0]) });
  assert.equal(nat1.total, 0);
  assert.equal(nat1.crit, 'nat1');

  // Advantage keeps higher of two d20 rolls (4 vs 17 -> keeps 17)
  const adv = api.rollDiceFormula('1d20+3', { mode: 'adv', rng: seqRng([3 / 20, 16 / 20]) });
  assert.equal(adv.appliedMode, 'adv');
  assert.deepEqual(adv.terms[0].kept, [17]);
  assert.deepEqual(adv.terms[0].dropped, [4]);
  assert.equal(adv.total, 20);

  // Disadvantage keeps lower of two d20 rolls (19 vs 6 -> keeps 6)
  const dis = api.rollDiceFormula('1d20+2', { mode: 'dis', rng: seqRng([18 / 20, 5 / 20]) });
  assert.equal(dis.appliedMode, 'dis');
  assert.deepEqual(dis.terms[0].kept, [6]);
  assert.deepEqual(dis.terms[0].dropped, [19]);
  assert.equal(dis.total, 8);

  // Advantage is ignored on non-d20 damage formulas
  const dmg = api.rollDiceFormula('2d6+3', { mode: 'adv', rng: seqRng([0.0, 0.99]) });
  assert.equal(dmg.appliedMode, 'normal');
  assert.deepEqual(dmg.terms[0].kept, [1, 6]);
  assert.equal(dmg.total, 10);

  // Keep highest 4d6kh3: rolls [2, 6, 4, 5] -> drops 2, sums 15
  const stat = api.rollDiceFormula('4d6kh3', { rng: seqRng([1 / 6, 5 / 6, 3 / 6, 4 / 6]) });
  assert.deepEqual(stat.terms[0].dropped, [2]);
  assert.equal(stat.total, 15);

  // Multi-group + negative mod: 1d8+1d4-2 -> [5] + [3] - 2 = 6
  const multi = api.rollDiceFormula('1d8 + 1d4 - 2', { rng: seqRng([4 / 8, 2 / 4]) });
  assert.equal(multi.total, 6);

  // Invalid inputs throw cleanly
  assert.throws(() => api.rollDiceFormula(''));
  assert.throws(() => api.rollDiceFormula('2d6+foo'));
  assert.throws(() => api.rollDiceFormula('101d6'));
  assert.throws(() => api.rollDiceFormula('2d1'));
  assert.throws(() => api.rollDiceFormula('2d6kh3'));

  // Attack bonus & damage formula extraction (matching sample Lyra rows)
  assert.equal(api.parseBonusString('+7'), 7);
  assert.equal(api.parseBonusString('-1'), -1);
  assert.equal(api.parseBonusString('Auto'), null);
  assert.equal(api.parseBonusString(''), null);
  assert.equal(api.extractDamageFormula('1d8+4 piercing'), '1d8+4');
  assert.equal(api.extractDamageFormula('2d10 fire'), '2d10');
  assert.equal(api.extractDamageFormula('3 × (1d4+1) force'), '1d4+1+1d4+1+1d4+1');
  assert.equal(api.extractDamageFormula('Special'), null);
});

await test('Sample file samples/lyra-vance.5echar parses cleanly at current schemaVersion', () => {
  const raw = fs.readFileSync(path.resolve(__dirname, '..', 'samples', 'lyra-vance.5echar'), 'utf8');
  const loaded = api.parseAndLoadJsonText(raw);
  assert.equal(loaded.originalSchemaVersion, api.SCHEMA_VERSION);
  assert.equal(loaded.migratedFrom, null);
  assert.equal(loaded.character.name, 'Lyra Vance');
});

await test('File pickers accept .5echar (with legacy .json fallback) and avoid user-facing JSON labels', () => {
  assert.ok(htmlWithoutScript.includes('accept=".5echar,.json,application/json,text/plain"'));
  assert.ok(script.includes("`${slugify(state.character.name)}.5echar`"));
  assert.ok(script.includes("'.5echar', '.json'"));
  const visibleMarkup = htmlWithoutScript
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<section class="guide-section" id="guideSecImport">[\s\S]*?<\/section>/gi, '')
    .replace(/accept="[^"]*"/g, '');
  assert.ok(!visibleMarkup.includes('Load JSON'));
  assert.ok(!visibleMarkup.includes('.json'));
  assert.ok(!/>\s*[^<]*\bJSON\b[^<]*</i.test(visibleMarkup));
});

await test('Share link encoding/decoding compresses sample character cleanly, strips images, and handles invalid links', async () => {
  const sampleRaw = fs.readFileSync(path.resolve(__dirname, '..', 'samples', 'lyra-vance.5echar'), 'utf8');
  const env = JSON.parse(sampleRaw);
  env.character.details.portrait = 'data:image/jpeg;base64,' + 'A'.repeat(2000);
  env.character.details.organizationSymbol = 'data:image/png;base64,' + 'B'.repeat(500);

  // Image stripping leaves original untouched
  const stripped = api.stripImagesForShare(env);
  assert.equal(stripped.removedImages, true);
  assert.equal(stripped.envelope.character.details.portrait, '');
  assert.equal(stripped.envelope.character.details.organizationSymbol, '');
  assert.ok(env.character.details.portrait.length > 1000, 'Must not mutate original envelope');

  // Round-trip compression using native deflate-raw CompressionStream
  const payload = JSON.stringify(stripped.envelope);
  const enc = await api.encodeShareFragment(payload);
  assert.ok(enc.fragment.startsWith('#s='));
  assert.equal(enc.compressed, true);
  assert.ok(enc.length < payload.length, `Expected compressed link (${enc.length}) to be smaller than raw (${payload.length})`);

  const decoded = await api.decodeShareFragment(enc.fragment);
  assert.deepEqual(JSON.parse(decoded), stripped.envelope);

  // Uncompressed fallback (#u=) decodes cleanly too
  const uBytes = new TextEncoder().encode('{"hello":"world"}');
  const uHash = `#u=${api.bytesToBase64Url(uBytes)}`;
  assert.equal(await api.decodeShareFragment(uHash), '{"hello":"world"}');

  // Non-share hash returns null; corrupted compressed hash rejects cleanly
  assert.equal(await api.decodeShareFragment('#other'), null);
  assert.equal(await api.decodeShareFragment(''), null);
  await assert.rejects(() => api.decodeShareFragment('#s=NOT_VALID_DEFLATE_DATA!!!'));

  // Share base URL falls back to GitHub Pages when opened from file://
  assert.equal(api.PUBLIC_SHARE_URL, 'https://nick-kraus.github.io/5echar/');
  assert.equal(
    api.getShareBaseUrl({ protocol: 'file:', origin: 'null', pathname: '/C:/sheet/index.html', search: '' }),
    'https://nick-kraus.github.io/5echar/'
  );
  assert.equal(
    api.getShareBaseUrl({ protocol: 'https:', origin: 'https://example.com', pathname: '/sheet/', search: '' }),
    'https://example.com/sheet/'
  );

  // Rich HTML + Markdown + plain payloads escape special characters cleanly
  const payloads = api.buildShareLinkPayloads(
    { name: 'Lyra <Vance> [Test]' },
    'Fighter 3 / Wizard 2',
    'https://nick-kraus.github.io/5echar/#s=abc'
  );
  assert.equal(payloads.label, 'Lyra <Vance> [Test] — Fighter 3 / Wizard 2 (5echar)');
  assert.equal(payloads.plain, 'https://nick-kraus.github.io/5echar/#s=abc');
  assert.ok(payloads.html.includes('href="https://nick-kraus.github.io/5echar/#s=abc"'));
  assert.ok(payloads.html.includes('Lyra &lt;Vance&gt; [Test]'), 'Escapes HTML in rich link label');
  assert.equal(payloads.markdown, '[Lyra <Vance> Test — Fighter 3 / Wizard 2 (5echar)](https://nick-kraus.github.io/5echar/#s=abc)');
});

await test('Refresh session snapshot round-trips state, active tab, dirty flag, and rejects invalid data', () => {
  const c = api.createDefaultCharacter();
  c.name = 'Refresh Hero';
  c.combat.hpCurrent = 22;
  const snap = api.buildSessionSnapshot({
    tabId: 'tab_test_1',
    character: c,
    preservedEnvelope: null,
    isDirty: true,
    activePage: 4,
    fileName: 'refresh-hero.5echar',
    hasHandle: true,
    fileLastModified: 1700000000000,
    dropboxPath: '/refresh-hero.5echar',
    gdriveFileId: 'gd_file_1'
  });
  assert.equal(snap.tabId, 'tab_test_1');
  assert.equal(snap.activePage, 4);
  assert.equal(snap.isDirty, true);
  assert.equal(snap.hasHandle, false);
  assert.equal(snap.fileLastModified, 1700000000000);
  assert.equal(snap.dropboxPath, '/refresh-hero.5echar');
  assert.equal(snap.gdriveFileId, '');

  const localSnap = api.buildSessionSnapshot({
    tabId: 'tab_test_local',
    character: c,
    preservedEnvelope: null,
    isDirty: false,
    activePage: 1,
    fileName: 'local.5echar',
    hasHandle: true,
    fileLastModified: 1700000000000,
    dropboxPath: '',
    gdriveFileId: ''
  });
  assert.equal(localSnap.hasHandle, true);

  const gdriveSnap = api.buildSessionSnapshot({
    tabId: 'tab_test_gd',
    character: c,
    preservedEnvelope: null,
    isDirty: false,
    activePage: 2,
    fileName: 'gd.5echar',
    hasHandle: true,
    fileLastModified: 1700000000000,
    dropboxPath: '',
    gdriveFileId: 'gd_file_1'
  });
  assert.equal(gdriveSnap.gdriveFileId, 'gd_file_1');
  assert.equal(gdriveSnap.hasHandle, false);

  const parsed = api.parseSessionSnapshot(JSON.stringify(snap));
  assert.deepEqual(parsed, snap);
  assert.equal(JSON.parse(parsed.rawEnvelope).character.name, 'Refresh Hero');

  assert.equal(api.parseSessionSnapshot(''), null);
  assert.equal(api.parseSessionSnapshot('not json'), null);
  assert.equal(api.parseSessionSnapshot('{}'), null);
});

await test('Offline HTML download validates single-file markup, fetches ./5echar.html on HTTP(S), and skips fetch offline', async () => {
  assert.equal(api.OFFLINE_APP_FILENAME, '5echar.html');
  assert.equal(api.isValidOfflineHtml(html), false, 'Multi-file src/index.html should be rejected');
  assert.equal(api.isValidOfflineHtml(''), false);
  assert.equal(api.isValidOfflineHtml('<!DOCTYPE html><html></html>'), false);
  assert.equal(api.isValidOfflineHtml('Not HTML at all ' + 'x'.repeat(1200)), false);
  assert.equal(api.isValidOfflineHtml('<!DOCTYPE html><html><body>' + 'error '.repeat(300) + '</body></html>'), false);
  assert.equal(api.isValidOfflineHtml('<!DOCTYPE html><html><body>' + api.FORMAT_ID + ' ' + 'x'.repeat(1200) + '</body>'), false);
  assert.equal(api.isValidOfflineHtml('<!DOCTYPE html><html><script src="./app.js"></script><body>' + api.FORMAT_ID + ' ' + 'x'.repeat(1200) + '</body></html>'), false);
  assert.equal(api.isValidOfflineHtml('<!DOCTYPE html><html><link rel="stylesheet" href="./s.css"><body>' + api.FORMAT_ID + ' ' + 'x'.repeat(1200) + '</body></html>'), false);

  const networkHtml = '<!DOCTYPE html><html><body>' + api.FORMAT_ID + ' network ' + 'x'.repeat(1200) + '</body></html>';
  const snapshotHtml = '<!DOCTYPE html><html><body>' + api.FORMAT_ID + ' snapshot ' + 'y'.repeat(1200) + '</body></html>';
  assert.equal(api.isValidOfflineHtml(networkHtml), true);

  const calls = [];
  const netResult = await api.resolveOfflineAppHtml({
    locationObj: { protocol: 'https:', href: 'https://nick-kraus.github.io/5echar/#s=abc123' },
    fetchFn: async (url, opts) => {
      calls.push({ url, opts });
      return { ok: true, text: async () => networkHtml };
    },
    fallbackHtml: snapshotHtml,
    isOfflineBundle: false
  });
  assert.deepEqual(calls, [{ url: 'https://nick-kraus.github.io/5echar/5echar.html', opts: { cache: 'no-cache' } }]);
  assert.deepEqual(netResult, { html: networkHtml, source: 'network' });

  const rejectFallback = await api.resolveOfflineAppHtml({
    locationObj: { protocol: 'https:', href: 'https://nick-kraus.github.io/5echar/' },
    fetchFn: async () => { throw new Error('offline'); },
    fallbackHtml: snapshotHtml,
    isOfflineBundle: false,
    retryDelaysMs: [0, 0]
  });
  assert.deepEqual(rejectFallback, { html: snapshotHtml, source: 'snapshot' });

  const notOkFallback = await api.resolveOfflineAppHtml({
    locationObj: { protocol: 'https:', href: 'https://nick-kraus.github.io/5echar/' },
    fetchFn: async () => ({ ok: false, text: async () => networkHtml }),
    fallbackHtml: snapshotHtml,
    isOfflineBundle: false
  });
  assert.deepEqual(notOkFallback, { html: snapshotHtml, source: 'snapshot' });

  const badBodyFallback = await api.resolveOfflineAppHtml({
    locationObj: { protocol: 'https:', href: 'https://nick-kraus.github.io/5echar/' },
    fetchFn: async () => ({ ok: true, text: async () => '<html><body>404</body></html>' }),
    fallbackHtml: snapshotHtml,
    isOfflineBundle: false
  });
  assert.deepEqual(badBodyFallback, { html: snapshotHtml, source: 'snapshot' });

  let fileFetchCalled = false;
  const fileResult = await api.resolveOfflineAppHtml({
    locationObj: { protocol: 'file:', href: 'file:///C:/sheet/5echar.html#s=ignored' },
    fetchFn: async () => { fileFetchCalled = true; return { ok: true, text: async () => networkHtml }; },
    fallbackHtml: snapshotHtml,
    isOfflineBundle: false
  });
  assert.equal(fileFetchCalled, false);
  assert.deepEqual(fileResult, { html: snapshotHtml, source: 'snapshot' });

  let bundleFetchCalled = false;
  const bundleResult = await api.resolveOfflineAppHtml({
    locationObj: { protocol: 'https:', href: 'https://example.com/5echar.html' },
    fetchFn: async () => { bundleFetchCalled = true; return { ok: true, text: async () => networkHtml }; },
    fallbackHtml: snapshotHtml,
    isOfflineBundle: true
  });
  assert.equal(bundleFetchCalled, false);
  assert.deepEqual(bundleResult, { html: snapshotHtml, source: 'snapshot' });

  assert.ok(htmlWithoutScript.includes('id="btnDownloadAppHtml"'));
  assert.ok(htmlWithoutScript.includes('<div class="menu-wrap" id="fileMenuWrap">'));
});

await test('fetchTextWithRetry and resolveOfflineAppHtml retry transient failures only', async () => {
  let attempts503 = 0;
  const recovered503 = await api.fetchTextWithRetry('./samples/lyra-vance.5echar', {
    fetchFn: async () => {
      attempts503++;
      if (attempts503 === 1) return { ok: false, status: 503, text: async () => 'unavailable' };
      return { ok: true, status: 200, text: async () => '{"ok":true}' };
    },
    fetchOptions: { cache: 'default' },
    retryDelaysMs: [0, 0]
  });
  assert.equal(attempts503, 2);
  assert.equal(recovered503, '{"ok":true}');

  let attemptsNet = 0;
  const recoveredNet = await api.fetchTextWithRetry('./samples/lyra-vance.5echar', {
    fetchFn: async () => {
      attemptsNet++;
      if (attemptsNet === 1) throw new TypeError('Failed to fetch');
      return { ok: true, status: 200, text: async () => 'recovered' };
    },
    retryDelaysMs: [0, 0]
  });
  assert.equal(attemptsNet, 2);
  assert.equal(recoveredNet, 'recovered');

  let attempts404 = 0;
  await assert.rejects(
    () => api.fetchTextWithRetry('./missing.5echar', {
      fetchFn: async () => {
        attempts404++;
        return { ok: false, status: 404, text: async () => 'not found' };
      },
      retryDelaysMs: [0, 0]
    }),
    /HTTP 404/
  );
  assert.equal(attempts404, 1);

  let attemptsAbort = 0;
  await assert.rejects(
    () => api.fetchTextWithRetry('./aborted.5echar', {
      fetchFn: async () => {
        attemptsAbort++;
        const err = new Error('aborted');
        err.name = 'AbortError';
        throw err;
      },
      retryDelaysMs: [0, 0]
    }),
    err => err.name === 'AbortError'
  );
  assert.equal(attemptsAbort, 1);

  let attemptsExhaust = 0;
  await assert.rejects(
    () => api.fetchTextWithRetry('./down.5echar', {
      fetchFn: async () => {
        attemptsExhaust++;
        return { ok: false, status: 503, text: async () => 'still down' };
      },
      retryDelaysMs: [0, 0]
    }),
    /HTTP 503/
  );
  assert.equal(attemptsExhaust, 3);

  const networkHtml = '<!DOCTYPE html><html><body>' + api.FORMAT_ID + ' retry ' + 'x'.repeat(1200) + '</body></html>';
  const snapshotHtml = '<!DOCTYPE html><html><body>' + api.FORMAT_ID + ' snapshot ' + 'y'.repeat(1200) + '</body></html>';
  let offlineAttempts = 0;
  const offlineRecovered = await api.resolveOfflineAppHtml({
    locationObj: { protocol: 'https:', href: 'https://nick-kraus.github.io/5echar/' },
    fetchFn: async () => {
      offlineAttempts++;
      if (offlineAttempts === 1) return { ok: false, status: 503, text: async () => 'unavailable' };
      return { ok: true, status: 200, text: async () => networkHtml };
    },
    fallbackHtml: snapshotHtml,
    isOfflineBundle: false,
    retryDelaysMs: [0, 0]
  });
  assert.equal(offlineAttempts, 2);
  assert.deepEqual(offlineRecovered, { html: networkHtml, source: 'network' });
});

await test('In-app Guide page is accessible from menu, non-printing, and free of banned prose or em-dashes', () => {
  assert.ok(htmlWithoutScript.includes('id="btnOpenGuide"'));
  assert.match(htmlWithoutScript, /<main class="guide-screen hidden no-print" id="guideView"/);
  const guideMatch = htmlWithoutScript.match(/<main class="guide-screen hidden no-print" id="guideView"[\s\S]*?<\/main>/);
  assert.ok(guideMatch, '#guideView <main> block must exist');
  const guideHtml = guideMatch[0];
  for (const id of ['guideSecFiles', 'guideSecAuto', 'guideSecDice', 'guideSecMarkdown', 'guideSecImport', 'guideSecShortcuts']) {
    assert.ok(guideHtml.includes(`id="${id}"`), `Missing guide section #${id}`);
  }
  assert.ok(!/href="#guideSec/i.test(guideHtml), 'Guide jump controls must not mutate location.hash');

  const guideText = guideHtml
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ');

  const bannedPhrases = [
    'delve', 'leverage', 'utilize', 'facilitate', 'foster', 'underscore', 'showcase',
    'embark', 'navigate', 'harness', 'elevate', 'streamline', 'revolutionize',
    'crucial', 'vital', 'pivotal', 'seamless', 'robust', 'comprehensive', 'intricate',
    'meticulous', 'nuanced', 'testament', 'game-changing', 'cutting-edge',
    'tapestry', 'landscape', 'realm', 'paradigm', 'synergy', 'beacon', 'symphony',
    'furthermore', 'moreover', 'additionally', 'consequently', 'that being said',
    'at the end of the day'
  ];
  for (const phrase of bannedPhrases) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\b${escaped}\\b`, 'i');
    assert.ok(!re.test(guideText), `Banned word/phrase found in #guideView: "${phrase}"`);
  }
  const guideTextWithoutImport = guideHtml
    .replace(/<section class="guide-section" id="guideSecImport">[\s\S]*?<\/section>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ');
  assert.ok(!/\bjson\b/i.test(guideTextWithoutImport), 'Guide prose outside #guideSecImport must not mention JSON');
  assert.ok(!guideText.includes('.json'), 'Guide prose must not mention .json');
  assert.ok(!guideText.includes('—'), 'Guide prose must avoid em-dash crutches');
});

await test('Campaign Server guide page and sync-server README follow human prose rules and stay offline-safe', () => {
  const sgPath = path.join(rootDir, 'src', 'server-guide.html');
  assert.ok(fs.existsSync(sgPath), 'Missing src/server-guide.html');
  const sgHtml = fs.readFileSync(sgPath, 'utf8');

  for (const id of ['secOverview', 'secDeploy', 'secRoles', 'secSecurity', 'secLimits', 'secOps']) {
    assert.ok(sgHtml.includes(`id="${id}"`), `Missing server guide section #${id}`);
  }
  const externalRefs = [
    ...sgHtml.matchAll(/<(?:script|link|img|iframe|source|audio|video)\b[^>]*\b(?:src|href)="(https?:\/\/[^"]+)"/gi)
  ].map(m => m[1]);
  assert.deepEqual(externalRefs, [], 'server-guide.html must not load external assets');

  const sgText = sgHtml
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ');
  const readmeText = fs.readFileSync(path.join(rootDir, 'sync-server', 'README.md'), 'utf8');

  const bannedPhrases = [
    'delve', 'leverage', 'utilize', 'facilitate', 'foster', 'underscore', 'showcase',
    'embark', 'navigate', 'harness', 'elevate', 'streamline', 'revolutionize',
    'crucial', 'vital', 'pivotal', 'seamless', 'robust', 'comprehensive', 'intricate',
    'meticulous', 'nuanced', 'testament', 'game-changing', 'cutting-edge',
    'tapestry', 'landscape', 'realm', 'paradigm', 'synergy', 'beacon', 'symphony',
    'furthermore', 'moreover', 'additionally', 'consequently', 'that being said',
    'at the end of the day'
  ];
  for (const [label, text] of [['server-guide.html', sgText], ['sync-server/README.md', readmeText]]) {
    for (const phrase of bannedPhrases) {
      const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      assert.ok(!new RegExp(`\\b${escaped}\\b`, 'i').test(text), `Banned phrase "${phrase}" in ${label}`);
    }
    assert.ok(!text.includes('—'), `${label} must not contain em-dashes`);
  }
  assert.ok(!/\bjson\b/i.test(sgText), 'server-guide.html must not mention JSON');
  assert.ok(!/\.json(?!c)\b/i.test(sgText), 'server-guide.html must not mention .json files');
});

await test('Feature H: Global Modifiers normalize, apply speed math, cascade ability sets, respect overrides, and round-trip', () => {
  const norm = api.normalizeModifierEntry({
    label: 'Ring of Protection',
    target: 'ac',
    mode: 'invalid',
    value: '2.6',
    extraFlag: 'keep-me'
  }, 3);
  assert.equal(norm.id, 'mod_4');
  assert.equal(norm.enabled, true);
  assert.equal(norm.mode, 'add');
  assert.equal(norm.value, 3);
  assert.equal(norm.extraFlag, 'keep-me');

  const neg = api.normalizeModifierEntry({ label: 'Curse', target: 'allSaves', mode: 'add', value: -2, enabled: false });
  assert.equal(neg.enabled, false);
  assert.equal(neg.value, -2);

  // Speed helper
  assert.equal(api.applySpeedModifiers('30 ft', [{ label: 'Longstrider', mode: 'add', value: 10 }]).value, '40 ft');
  assert.equal(api.applySpeedModifiers('30 ft, fly 60 ft', [{ label: 'Mobile', mode: 'add', value: 10 }]).value, '40 ft, fly 60 ft');
  assert.equal(api.applySpeedModifiers('30 ft', [{ label: 'Heavy', mode: 'add', value: -50 }]).value, '0 ft');
  assert.equal(api.applySpeedModifiers('30 ft', [{ label: 'Set', mode: 'set', value: 45 }, { label: 'Haste', mode: 'add', value: 5 }]).value, '50 ft');
  assert.equal(api.applySpeedModifiers('varies', [{ label: 'Boots', mode: 'add', value: 10 }]).modified, false);

  // Order of operations: ability:int set 19 cascades to mod, saves, skills, spell DC, spell atk, and prepared limit
  const c = api.createDefaultCharacter();
  c.classes = [{ name: 'Wizard', level: 5 }]; // auto PB +3
  c.abilities.int = 10;
  c.abilities.dex = 14;
  c.savingThrows.int = true;
  c.skills.arcana = 1;
  c.skills.investigation = 2;
  c.skills.perception = 1;
  c.combat.ac = 12;
  c.combat.hpMax = 30;
  c.combat.speed = '30 ft';
  c.spellcasting.ability = 'int';
  c.modifiers = [
    { id: 'm1', label: 'Headband of Intellect', enabled: true, target: 'ability:int', mode: 'set', value: 19 },
    { id: 'm2', label: 'Alert', enabled: true, target: 'init', mode: 'add', value: 5 },
    { id: 'm3', label: 'Stone of Good Luck', enabled: true, target: 'allSaves', mode: 'add', value: 1 },
    { id: 'm4', label: 'Stone of Good Luck', enabled: true, target: 'allSkills', mode: 'add', value: 1 },
    { id: 'm5', label: 'Cloak', enabled: true, target: 'save:int', mode: 'add', value: 2 },
    { id: 'm6', label: 'Lens', enabled: true, target: 'skill:perception', mode: 'add', value: 3 },
    { id: 'm7', label: 'Ioun Stone', enabled: true, target: 'pb', mode: 'add', value: 1 },
    { id: 'm8', label: 'Amulet', enabled: true, target: 'hpMax', mode: 'add', value: 10 },
    { id: 'm9', label: 'Wand', enabled: true, target: 'spellAtk', mode: 'add', value: 2 },
    { id: 'm10', label: 'Rod', enabled: true, target: 'spellDC', mode: 'add', value: 1 },
    { id: 'm11', label: 'Disabled Buff', enabled: false, target: 'ac', mode: 'add', value: 10 }
  ];

  const d = api.computeDerived(c);
  assert.equal(d.effectiveAbilities.int, 19);
  assert.equal(d.baseAbilities.int, 10);
  assert.equal(d.abilityMods.int, 4);
  assert.equal(d.pb, 4); // 3 base + 1 Ioun Stone
  assert.equal(d.initiative, 7); // +2 DEX + 5 Alert
  assert.equal(d.savingThrows.int, 11); // +4 INT + 4 PB + 1 allSaves + 2 save:int
  assert.equal(d.skills.arcana, 9); // +4 INT + 4 PB + 1 allSkills
  assert.equal(d.skills.investigation, 13); // +4 INT + 8 Exp + 1 allSkills
  assert.equal(d.skills.perception, 8); // +0 WIS + 4 PB + 1 allSkills + 3 skill:perception
  assert.equal(d.passivePerception, 18);
  assert.equal(d.hpMax, 40);
  assert.equal(d.ac, 12); // Disabled +10 AC ignored
  assert.equal(d.acModified, false);
  assert.equal(d.spellSaveDc, 17); // 8 + 4 PB + 4 INT + 1 Rod
  assert.equal(d.spellAttackBonus, 10); // 4 PB + 4 INT + 2 Wand
  assert.equal(api.computePreparedSummary(c, d).autoMax, 9); // Wizard 5 + INT 4

  // Manual override takes priority while keeping auto breakdown text
  c.savingThrowOverrides.int = 99;
  const dOv = api.computeDerived(c);
  assert.equal(dOv.savingThrows.int, 99);
  assert.equal(dOv.autoSavingThrows.int, 11);
  assert.equal(dOv.breakdowns.savingThrows.int.overridden, true);
  assert.ok(dOv.breakdowns.savingThrows.int.text.includes('auto +11'));

  // Round-trip preserves modifiers & unknown keys
  c.modifiers[0].customSource = 'DM gift';
  const saved = api.serializeEnvelope(c);
  assert.equal(saved.schemaVersion, 12);
  assert.equal(saved.character.modifiers.length, 11);
  assert.equal(saved.character.modifiers[0].customSource, 'DM gift');
  assert.ok(api.MODIFIER_TARGETS.length >= 30);

  // Keyboard shortcut 'M' wired, documented, and hinted
  assert.ok(htmlWithoutScript.includes('id="modifiersStrip"') && htmlWithoutScript.includes('title="Manage global modifiers (M)"'));
  assert.ok(htmlWithoutScript.includes('<kbd>M</kbd>'));
  assert.ok(script.includes("key === 'm'") && script.includes('setModifiersModalOpen(!isOpen)'));
});

await test('Feature G: Structured Equipment, Attunement, optional weights, and encumbrance', () => {
  // Optional weight normalization
  assert.equal(api.normalizeWeight(null), null);
  assert.equal(api.normalizeWeight(undefined), null);
  assert.equal(api.normalizeWeight(''), null);
  assert.equal(api.normalizeWeight(true), null);
  assert.equal(api.normalizeWeight(false), null);
  assert.equal(api.normalizeWeight(-3), 0);
  assert.equal(api.normalizeWeight('0.556'), 0.56);
  assert.equal(api.normalizeWeight(0), 0);
  assert.equal(api.formatWeight(null), '—');
  assert.equal(api.formatWeight(1.5), '1.5');

  const inv = api.normalizeInventory({
    trackEncumbrance: false,
    variantEncumbrance: false,
    countCoinWeight: false,
    customInvMeta: 'keep-inv',
    items: [
      { id: 'item_1', name: 'Chain Mail', quantity: 1, weight: 55, category: 'Armor', equipped: true, attuned: false, value: '75 gp', notes: 'Heavy armor', customItemTag: 'forge' },
      { id: 'item_2', name: 'Mystery Ring', quantity: 1, weight: '', category: 'Magic Item', equipped: true, attuned: true, value: 'Rare', notes: '' },
      { id: 'item_3', name: 'Wand of Sparks', quantity: 1, weight: null, category: 'Magic Item', equipped: true, attuned: true, value: '', notes: '3 charges' },
      { id: 'item_4', name: 'Cloak of Bats', quantity: 1, weight: false, category: 'InvalidCat', equipped: false, attuned: true, value: '', notes: '' },
      { id: 'item_5', name: 'Amulet of Proof', quantity: 1, weight: undefined, category: 'Magic Item', equipped: false, attuned: true, value: '', notes: '' },
      { id: 'item_6', name: 'Healing Potion', quantity: 2, weight: 0.5, category: 'Consumable', equipped: false, attuned: false, value: '50 gp', notes: '2d4+2' }
    ]
  });
  assert.equal(inv.items[1].weight, null);
  assert.equal(inv.items[2].weight, null);
  assert.equal(inv.items[3].weight, null);
  assert.equal(inv.items[3].category, 'Gear');
  assert.equal(inv.items[4].weight, null);
  assert.equal(api.makeUniqueItemId(inv.items), 'item_7');

  const curr = { cp: 50, sp: 50, ep: 0, gp: 100, pp: 0 }; // 200 coins = 4 lb
  // Encumbrance OFF -> no warning even if over STR * 5, weight sums still count known weights cleanly
  const offSummary = api.computeInventorySummary(inv, curr, 10);
  assert.equal(offSummary.itemCount, 6);
  assert.equal(offSummary.totalQuantity, 7);
  assert.equal(offSummary.equippedCount, 3);
  assert.equal(offSummary.attunedCount, 4);
  assert.equal(offSummary.attunementOverLimit, true);
  assert.equal(offSummary.itemWeight, 56);
  assert.equal(offSummary.unweightedCount, 4);
  assert.equal(offSummary.coinWeight, 0);
  assert.equal(offSummary.totalWeight, 56);
  assert.equal(offSummary.carryCapacity, 150);
  assert.equal(offSummary.pushDragLift, 300);
  assert.equal(offSummary.encumbranceStatus, 'none');

  // Encumbrance ON (standard) at STR 10: 56 / 150 -> none
  inv.trackEncumbrance = true;
  assert.equal(api.computeInventorySummary(inv, curr, 10).encumbranceStatus, 'none');

  // Variant Encumbrance ON at STR 10: 56 > 50 -> encumbered
  inv.variantEncumbrance = true;
  const varEnc = api.computeInventorySummary(inv, curr, 10);
  assert.equal(varEnc.encumbranceStatus, 'encumbered');
  assert.ok(varEnc.encumbranceLabel.includes('-10 ft'));

  // Coin Weight ON + heavier item -> heavily encumbered (100 < 104 <= 150)
  inv.countCoinWeight = true;
  inv.items.push({ id: 'item_7', name: 'Anvil', quantity: 1, weight: 44, category: 'Other', equipped: false, attuned: false, value: '', notes: '' });
  const heavy = api.computeInventorySummary(inv, curr, 10);
  assert.equal(heavy.coinCount, 200);
  assert.equal(heavy.coinWeight, 4);
  assert.equal(heavy.totalWeight, 104);
  assert.equal(heavy.encumbranceStatus, 'heavily_encumbered');

  // Over capacity (> STR * 15 = 150)
  inv.items[inv.items.length - 1].weight = 100;
  assert.equal(api.computeInventorySummary(inv, curr, 10).encumbranceStatus, 'over_capacity');

  // Filters
  assert.equal(api.filterInventoryItems(inv.items, { filter: 'attuned' }).length, 4);
  assert.equal(api.filterInventoryItems(inv.items, { filter: 'equipped' }).length, 3);
  assert.equal(api.filterInventoryItems(inv.items, { category: 'Consumable' }).length, 1);
  assert.equal(api.filterInventoryItems(inv.items, { query: 'charges' }).length, 1);

  // Printable detection & markdown summary
  assert.equal(api.hasPrintableInventory(api.createDefaultInventory()), false);
  assert.equal(api.hasPrintableInventory({ trackEncumbrance: true, items: [] }), true);
  assert.equal(api.hasPrintableInventory(inv), true);
  const mdLines = api.formatInventorySummaryLines(inv.items);
  assert.ok(mdLines.includes('- **Chain Mail** *(equipped)*'));
  assert.ok(mdLines.includes('- **Healing Potion** ×2'));

  // Session snapshot supports activePage 6
  const c = api.createDefaultCharacter();
  c.inventory = inv;
  const snap = api.buildSessionSnapshot({
    tabId: 't1', character: c, preservedEnvelope: null, isDirty: false, activePage: 6, fileName: 'hero.5echar'
  });
  const parsedSnap = api.parseSessionSnapshot(JSON.stringify(snap));
  assert.equal(parsedSnap.activePage, 6);

  // serializeEnvelope preserves unknown keys on inventory and items
  const saved = api.serializeEnvelope(c, { format: api.FORMAT_ID, schemaVersion: api.SCHEMA_VERSION, character: { inventory: { customInvMeta: 'keep-inv' } } });
  assert.equal(saved.schemaVersion, api.SCHEMA_VERSION);
  assert.equal(saved.character.inventory.customInvMeta, 'keep-inv');
  assert.equal(saved.character.inventory.items[0].customItemTag, 'forge');
  assert.equal(saved.character.inventory.items[1].weight, null);

  // Equipment tab HTML & CSS wiring
  assert.ok(htmlWithoutScript.includes('data-page="6"'));
  assert.ok(htmlWithoutScript.includes('id="page6View"'));
  assert.ok(htmlWithoutScript.includes('id="toggleTrackEncumbrance"'));
});

await test('Dropbox PKCE helpers encode ASCII args, build valid URLs, normalize paths, and expose UI cleanly', () => {
  assert.equal(api.DROPBOX_APP_KEY, '6w86mlx0ik1le1k');

  const encoded = api.encodeDropboxApiArg({ path: '/Élodie — Hero.5echar', mode: 'overwrite' });
  assert.ok(!/[^\x00-\x7F]/.test(encoded), 'Dropbox-API-Arg header value must be strictly ASCII');
  assert.deepEqual(JSON.parse(encoded), { path: '/Élodie — Hero.5echar', mode: 'overwrite' });

  assert.equal(api.normalizeDropboxPath('Lyra Vance'), '/Lyra Vance.5echar');
  assert.equal(api.normalizeDropboxPath('/nested/Lyra.5echar'), '/nested-Lyra.5echar');
  assert.equal(api.normalizeDropboxPath('legacy.json'), '/legacy.json');
  assert.equal(api.normalizeDropboxPath('', 'Fallback Hero'), '/fallback-hero.5echar');

  assert.equal(api.isDropboxSupportedOrigin({ protocol: 'https:', hostname: 'nick-kraus.github.io' }), true);
  assert.equal(api.isDropboxSupportedOrigin({ protocol: 'http:', hostname: 'localhost' }), true);
  assert.equal(api.isDropboxSupportedOrigin({ protocol: 'http:', hostname: '127.0.0.1' }), true);
  assert.equal(api.isDropboxSupportedOrigin({ protocol: 'file:', hostname: '' }), false);
  assert.equal(api.isDropboxSupportedOrigin({ protocol: 'http:', hostname: 'example.com' }), false);

  assert.equal(
    api.getDropboxRedirectUri({ origin: 'https://nick-kraus.github.io', pathname: '/5echar/index.html' }),
    'https://nick-kraus.github.io/5echar/'
  );
  assert.equal(
    api.getDropboxRedirectUri({ origin: 'http://localhost:8000', pathname: '/' }),
    'http://localhost:8000/'
  );

  const authUrl = api.buildDropboxAuthorizeUrl({
    redirectUri: 'http://localhost:8000/',
    codeChallenge: 'challenge123',
    state: 'state456'
  });
  const parsedUrl = new URL(authUrl);
  assert.equal(parsedUrl.origin + parsedUrl.pathname, 'https://www.dropbox.com/oauth2/authorize');
  assert.equal(parsedUrl.searchParams.get('client_id'), '6w86mlx0ik1le1k');
  assert.equal(parsedUrl.searchParams.get('response_type'), 'code');
  assert.equal(parsedUrl.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(parsedUrl.searchParams.get('code_challenge'), 'challenge123');
  assert.equal(parsedUrl.searchParams.get('token_access_type'), 'offline');
  assert.equal(parsedUrl.searchParams.get('state'), 'state456');
  assert.equal(parsedUrl.searchParams.get('client_secret'), null);

  const stored = api.parseDropboxAuthStorage(JSON.stringify({
    accessToken: 'tok_a',
    refreshToken: 'tok_r',
    expiresAt: 12345,
    accountName: 'Jane',
    accountEmail: 'jane@example.com'
  }));
  assert.deepEqual(stored, {
    accessToken: 'tok_a',
    refreshToken: 'tok_r',
    expiresAt: 12345,
    accountName: 'Jane',
    accountEmail: 'jane@example.com'
  });
  assert.equal(api.parseDropboxAuthStorage('bad json'), null);
  assert.equal(api.parseDropboxAuthStorage('{}'), null);

  assert.ok(htmlWithoutScript.includes('id="btnOpenDropbox"'));
  assert.ok(htmlWithoutScript.includes('id="btnStartDropbox"'));
  assert.match(htmlWithoutScript, /<div class="dropbox-modal-backdrop hidden no-print" id="dropboxModalBackdrop"/);
  assert.ok(script.includes('DROPBOX_AUTH_DB_NAME') && script.includes('async function hydrateDropboxAuth()'));
  assert.ok(fs.existsSync(path.resolve(__dirname, '..', 'scripts', 'dev-server.mjs')));
});

await test('Google Drive helpers build multipart bodies, normalize filenames, validate tokens, and expose UI cleanly', () => {
  assert.equal(api.GDRIVE_CLIENT_ID, '486014507845-h8bs43pn1qhp2klmopp2qsmku4a14ue0.apps.googleusercontent.com');
  assert.equal(api.GDRIVE_SCOPE, 'https://www.googleapis.com/auth/drive.file');

  assert.equal(api.normalizeGDriveFileName('Lyra Vance'), 'Lyra Vance.5echar');
  assert.equal(api.normalizeGDriveFileName('folder/Lyra.5echar'), 'folder-Lyra.5echar');
  assert.equal(api.normalizeGDriveFileName('legacy.json'), 'legacy.json');
  assert.equal(api.normalizeGDriveFileName('', 'Sample Hero'), 'sample-hero.5echar');

  const mp = api.buildGDriveMultipartBody(
    { name: 'lyra.5echar', mimeType: 'application/json', parents: ['folder_1'] },
    '{"ok":true}',
    'test_boundary'
  );
  assert.equal(mp.contentType, 'multipart/related; boundary=test_boundary');
  assert.ok(mp.body.includes('--test_boundary\r\n'));
  assert.ok(mp.body.includes('"parents":["folder_1"]'));
  assert.ok(mp.body.includes('{"ok":true}'));
  assert.ok(mp.body.endsWith('--test_boundary--'));

  const stored = api.parseGDriveAuthStorage(JSON.stringify({
    accessToken: 'gd_tok',
    expiresAt: 1000000,
    accountName: 'Jane',
    accountEmail: 'jane@gmail.com',
    folderId: 'f_123'
  }));
  assert.deepEqual(stored, {
    accessToken: 'gd_tok',
    expiresAt: 1000000,
    accountName: 'Jane',
    accountEmail: 'jane@gmail.com',
    folderId: 'f_123'
  });
  assert.equal(api.isGDriveTokenValid(stored, 900000), true);
  assert.equal(api.isGDriveTokenValid(stored, 950000), false, '60s expiry buffer enforced');
  assert.equal(api.isGDriveTokenValid(stored, 1100000), false);
  assert.equal(api.parseGDriveAuthStorage('bad json'), null);
  assert.equal(api.parseGDriveAuthStorage('{}'), null);

  assert.ok(htmlWithoutScript.includes('id="btnOpenGDrive"'));
  assert.ok(htmlWithoutScript.includes('id="btnStartGDrive"'));
  assert.match(htmlWithoutScript, /<div class="dropbox-modal-backdrop hidden no-print" id="gdriveModalBackdrop"/);
  assert.ok(script.includes('GDRIVE_AUTH_DB_NAME') && script.includes('async function hydrateGDriveAuth()'));
});

await test('Static lint guards: balanced CSS comments/braces, defined CSS vars, unique IDs and function names', () => {
  assert.ok(cssFiles.length >= 6, 'Expected modular CSS files under src/styles/');
  assert.ok(style.length > 50000, 'Expected non-empty concatenated CSS');

  // 1. Balanced CSS comments (no stray */ or unclosed /*)
  let inComment = false;
  const badComments = [];
  style.split('\n').forEach((line, i) => {
    let pos = 0;
    while (pos < line.length) {
      if (!inComment) {
        const open = line.indexOf('/*', pos);
        const close = line.indexOf('*/', pos);
        if (close !== -1 && (open === -1 || close < open)) {
          badComments.push(`stray */ at style line ${i + 1}`);
          pos = close + 2;
        } else if (open !== -1) {
          inComment = true;
          pos = open + 2;
        } else {
          break;
        }
      } else {
        const close = line.indexOf('*/', pos);
        if (close !== -1) {
          inComment = false;
          pos = close + 2;
        } else {
          break;
        }
      }
    }
  });
  assert.equal(inComment, false, 'Unclosed CSS comment in <style>');
  assert.deepEqual(badComments, []);

  // 2. Balanced CSS braces (ignoring comments)
  const styleNoComments = style.replace(/\/\*[\s\S]*?\*\//g, '');
  let braceDepth = 0;
  for (const ch of styleNoComments) {
    if (ch === '{') braceDepth++;
    else if (ch === '}') {
      braceDepth--;
      assert.ok(braceDepth >= 0, 'Unexpected closing } in <style>');
    }
  }
  assert.equal(braceDepth, 0, 'Unclosed { in <style>');

  // 3. All referenced CSS custom properties var(--...) are defined
  const definedVars = new Set([...styleNoComments.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)].map(m => m[1]));
  const usedVars = [...styleNoComments.matchAll(/var\((--[a-zA-Z0-9-]+)/g)].map(m => m[1]);
  const undefinedVars = [...new Set(usedVars.filter(v => !definedVars.has(v)))];
  assert.deepEqual(undefinedVars, [], `Undefined CSS variables: ${undefinedVars.join(', ')}`);

  // 4. Zero duplicate HTML id attributes within each page
  for (const [pageName, pageMarkup] of [
    ['index.html', htmlWithoutScript],
    ['party.html', partyHtmlWithoutScript],
    ['server.html', serverHtmlWithoutScript],
    ['server-guide.html', serverGuideHtmlWithoutScript]
  ]) {
    const bodyNoStyle = pageMarkup.replace(/<style>[\s\S]*?<\/style>/, '');
    const idCounts = new Map();
    for (const m of bodyNoStyle.matchAll(/\bid="([^"]+)"/g)) {
      idCounts.set(m[1], (idCounts.get(m[1]) || 0) + 1);
    }
    const dupIds = [...idCounts.entries()].filter(([, c]) => c > 1).map(([id]) => id);
    assert.deepEqual(dupIds, [], `Duplicate HTML IDs in ${pageName}: ${dupIds.join(', ')}`);
  }

  // 5. Zero duplicate top-level JS function declarations across shared/app modules (pages are isolated entrypoints)
  const fnCounts = new Map();
  for (const f of jsFiles.filter(f => !f.includes(`${path.sep}pages${path.sep}`))) {
    const content = fs.readFileSync(f, 'utf8');
    for (const m of content.matchAll(/^(?:export\s+)?(?:async\s+)?function\s+([a-zA-Z0-9_$]+)\s*\(/gm)) {
      fnCounts.set(m[1], (fnCounts.get(m[1]) || 0) + 1);
    }
  }
  const dupFns = [...fnCounts.entries()].filter(([, c]) => c > 1).map(([name]) => name);
  assert.deepEqual(dupFns, [], `Duplicate top-level JS functions: ${dupFns.join(', ')}`);
});

await test('Batch 1 QA regressions: PB cap, Death Save exhaustion hint, Undo notice wiring, guards', () => {
  // Multiclass total level > 20 caps automatic Proficiency Bonus at +6
  const epic = api.createDefaultCharacter();
  epic.classes = [
    { name: 'Fighter', level: 20 },
    { name: 'Wizard', level: 20 },
    { name: 'Warlock', level: 20 }
  ];
  assert.equal(api.computeDerived(epic).totalLevel, 60);
  assert.equal(api.computeDerived(epic).pb, 6);

  // Exhaustion level 3+ applies disadvantage to saving throws (including Death Saves)
  const exhHints = api.getRollStatusHints({ exhaustion: 3, conditions: [] }, 'save', null);
  assert.ok(exhHints.some(h => h.includes('Disadv: Exhaustion 3')), `Unexpected hints: ${JSON.stringify(exhHints)}`);

  // Static wiring guards
  assert.ok(script.includes("label: 'Undo'") && script.includes('onClick: performUndo'));
  assert.ok(!script.includes('actionLabel:'), 'Stray actionLabel key passed to showNotice');
  assert.ok(script.includes('Roll ${fmtMod(conMod)}'));
  assert.ok(!script.includes("Roll +${fmtMod(conMod).replace('+', '')}"));
  assert.ok(script.includes("if (!state.character || state.guideOpen || isTextEditingElement(document.activeElement)) return;"));
  assert.ok(script.includes('CSS.escape(String(note.id))'));
  assert.ok(script.includes("state.currentDropboxPath = '';") && script.includes("state.currentGDriveFileId = '';"));
  // Create form resets cloud/local/campaign links via clearLinkedSource()
  const createBlock = script.match(/\$\('createCharacterForm'\)\.addEventListener\('submit'[\s\S]{0,1600}/);
  assert.ok(createBlock && createBlock[0].includes('clearLinkedSource()'), 'createCharacterForm must call clearLinkedSource()');
});

await test('Batch 3 QA regressions: booleans, notes zip, prototype safety, share decode, cloud hardening, session exclusivity', async () => {
  // 1. Boolean guards
  assert.equal(api.toNullableNum(false), null);
  assert.equal(api.toNullableNum(true), null);
  assert.equal(api.toNum(true, 5), 5);
  assert.equal(api.toNum(false, 7), 7);

  // 2. Notes .zip slug & YAML frontmatter escaping
  assert.equal(api.makeNoteSlug('CON'), 'note-con.md');
  assert.equal(api.makeNoteSlug('nul'), 'note-nul.md');
  assert.equal(api.makeNoteSlug('LPT1'), 'note-lpt1.md');
  const longSlug = api.makeNoteSlug(`${'a'.repeat(59)} bbbb`);
  assert.ok(!longSlug.endsWith('-.md'), `Unexpected trailing hyphen: ${longSlug}`);
  const md = api.serializeNoteToMarkdown({ title: 'Test', tag: 'a\ninjected: true', date: '2026\r---', body: 'hi' }, { frontmatter: true });
  assert.ok(md.includes('tag: "a\\ninjected: true"'));
  assert.ok(md.includes('date: "2026\\r---"'));

  // 3. normalizeCharacter filters garbage array items & ignores __proto__ keys
  const dirty = JSON.parse('{"classes":[null,"bad",{"name":"Wizard","level":3}],"attacks":[null,123,{"name":"Dagger"}],"resources":[null,{"name":"Ki","max":3}],"companions":[null,{"name":"Owl"}],"notes":[null,{"title":"N"}],"modifiers":[null,{"label":"Ring","target":"ac","value":1}],"savingThrowOverrides":{"__proto__":{"polluted":true},"str":5},"skillOverrides":{"__proto__":{"polluted":true},"arcana":9}}');
  const norm = api.normalizeCharacter(dirty);
  assert.equal(norm.classes.length, 1);
  assert.equal(norm.attacks.length, 1);
  assert.equal(norm.resources.length, 1);
  assert.equal(norm.companions.length, 1);
  assert.equal(norm.notes.length, 1);
  assert.equal(norm.modifiers.length, 1);
  assert.equal(Object.getPrototypeOf(norm.savingThrowOverrides), Object.prototype);
  assert.equal(Object.getPrototypeOf(norm.skillOverrides), Object.prototype);
  assert.equal(norm.savingThrowOverrides.polluted, undefined);
  assert.equal(norm.skillOverrides.polluted, undefined);

  // 4. serializeEnvelope tolerates null items in raw arrays
  const raw = api.createDefaultCharacter();
  raw.classes = [null, { name: 'Fighter', level: 2 }];
  raw.attacks = [null, { name: 'Sword', atkBonus: '+5', damageType: '1d8+3' }];
  raw.spellcasting.cantrips = [null, { name: 'Light' }];
  raw.spellcasting.levels['1'].spells = [null, { name: 'Shield', prepared: true }];
  const env = api.serializeEnvelope(raw, null);
  assert.equal(env.character.classes.length, 1);
  assert.equal(env.character.attacks.length, 1);
  assert.equal(env.character.spellcasting.cantrips.length, 1);
  assert.equal(env.character.spellcasting.levels['1'].spells.length, 1);

  // 5. Corrupt share links reject cleanly without unhandled rejections
  let unhandled = null;
  const onUnhandled = err => { unhandled = err; };
  process.on('unhandledRejection', onUnhandled);
  try {
    await assert.rejects(() => api.decodeShareFragment('#s=AAAA'));
    await assert.rejects(() => api.decodeShareFragment('#u=___'));
    await new Promise(r => setTimeout(r, 30));
    assert.equal(unhandled, null, `Unexpected unhandled rejection: ${unhandled}`);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }

  // 6. normalizeDropboxPath strips leading dots
  assert.equal(api.normalizeDropboxPath('/.5echar', 'Lyra'), '/lyra.5echar');
  assert.equal(api.normalizeDropboxPath('/....5echar', 'Lyra'), '/lyra.5echar');
  assert.equal(api.normalizeDropboxPath('/.hidden.5echar', 'Lyra'), '/hidden.5echar');

  // 7. Google Drive multipart avoids boundary collisions
  const poisonJson = JSON.stringify({ notes: '--5echar_gdrive_boundary fake delimiter' });
  const mp = api.buildGDriveMultipartBody({ name: 'test.5echar' }, poisonJson, '5echar_gdrive_boundary');
  const chosenBoundary = mp.contentType.split('boundary=')[1];
  assert.notEqual(chosenBoundary, '5echar_gdrive_boundary');
  assert.equal(mp.body.split(`--${chosenBoundary}`).length - 1, 3);

  // 8. buildSessionSnapshot enforces mutual exclusivity
  const c = api.createDefaultCharacter();
  const s1 = api.buildSessionSnapshot({ character: c, dropboxPath: '/a.5echar', gdriveFileId: 'gd1', hasHandle: true });
  assert.equal(s1.dropboxPath, '/a.5echar');
  assert.equal(s1.gdriveFileId, '');
  assert.equal(s1.hasHandle, false);
  const s2 = api.buildSessionSnapshot({ character: c, dropboxPath: '', gdriveFileId: 'gd1', hasHandle: true });
  assert.equal(s2.gdriveFileId, 'gd1');
  assert.equal(s2.hasHandle, false);
  const s3 = api.buildSessionSnapshot({
    character: c,
    campaignCharId: 'chr_42',
    campaignId: 'cmp_7',
    campaignVersion: 3,
    readOnly: true,
    dropboxPath: '/a.5echar',
    gdriveFileId: 'gd1',
    hasHandle: true
  });
  assert.equal(s3.campaignCharId, 'chr_42');
  assert.equal(s3.campaignId, 'cmp_7');
  assert.equal(s3.campaignVersion, 3);
  assert.equal(s3.readOnly, true);
  assert.equal(s3.dropboxPath, '');
  assert.equal(s3.gdriveFileId, '');
  assert.equal(s3.hasHandle, false);
  const parsedS3 = api.parseSessionSnapshot(JSON.stringify(s3));
  assert.equal(parsedS3.campaignCharId, 'chr_42');
  assert.equal(parsedS3.campaignId, 'cmp_7');
  assert.equal(parsedS3.campaignVersion, 3);
  assert.equal(parsedS3.readOnly, true);
  const parsedLegacy = api.parseSessionSnapshot(JSON.stringify({ rawEnvelope: '{}' }));
  assert.equal(parsedLegacy.campaignCharId, '');
  assert.equal(parsedLegacy.campaignId, '');
  assert.equal(parsedLegacy.campaignVersion, 0);
  assert.equal(parsedLegacy.readOnly, false);
});

await test('Campaign helpers: URL normalization, #server= invites, token-free #party-tab= links, summaries, sorting, and offline markers', () => {
  assert.equal(api.normalizeServerUrl('https://my-sync.workers.dev/'), 'https://my-sync.workers.dev');
  assert.equal(api.normalizeServerUrl('my-sync.workers.dev'), 'https://my-sync.workers.dev');
  assert.equal(api.normalizeServerUrl('http://localhost:8787/'), 'http://localhost:8787');
  assert.equal(api.normalizeServerUrl('http://127.0.0.1:8787'), 'http://127.0.0.1:8787');
  assert.equal(api.normalizeServerUrl('http://insecure.example.com'), '');
  assert.equal(api.normalizeServerUrl('javascript:alert(1)'), '');

  const frag = api.encodeServerInviteFragment({
    url: 'https://my-sync.workers.dev/',
    token: 'tok_abc123',
    campaignId: 'cmp_1',
    charId: 'chr_9'
  });
  assert.ok(frag.startsWith('#server='));
  const decoded = api.decodeServerInviteFragment(frag);
  assert.deepEqual(decoded, {
    url: 'https://my-sync.workers.dev',
    token: 'tok_abc123',
    campaignId: 'cmp_1',
    charId: 'chr_9'
  });
  assert.equal(api.decodeServerInviteFragment('#s=something'), null);
  assert.equal(api.decodeServerInviteFragment('#server=%%%'), null);

  assert.equal(api.resolveAppPageUrl('https://nick-kraus.github.io/5echar/party.html?mode=server', 'server.html'), 'https://nick-kraus.github.io/5echar/server.html');
  assert.equal(api.resolveAppPageUrl('http://localhost:8000/server.html#overview', ''), 'http://localhost:8000/');
  assert.equal(api.resolveAppPageUrl('file:///C:/sheet/5echar.html', 'party.html'), `${api.PUBLIC_SHARE_URL}party.html`);

  const inviteUrl = api.buildServerInviteUrl({ url: 'https://my-sync.workers.dev', token: 't1', campaignId: 'c1' }, 'file:///C:/sheet/5echar.html');
  assert.ok(inviteUrl.startsWith(api.PUBLIC_SHARE_URL + 'party.html#server='));
  const directCharUrl = api.buildServerInviteUrl({ url: 'https://my-sync.workers.dev', token: 't1', campaignId: 'c1', charId: 'chr_9' }, 'file:///C:/sheet/5echar.html');
  assert.ok(directCharUrl.startsWith(api.PUBLIC_SHARE_URL + '#server='));

  const signupFrag = api.encodeServerSignupFragment({ url: 'https://my-sync.workers.dev/', code: 'amber-falcon-river-torch' });
  assert.ok(signupFrag.startsWith('#signup='));
  assert.deepEqual(api.decodeServerSignupFragment(signupFrag), { url: 'https://my-sync.workers.dev', code: 'amber-falcon-river-torch' });
  assert.equal(api.decodeServerSignupFragment('#server=abc'), null);
  assert.equal(api.decodeServerSignupFragment('#signup=%%%'), null);
  assert.ok(api.buildServerSignupUrl({ url: 'https://my-sync.workers.dev', code: 'amber-falcon-river-torch' }, 'http://localhost:8000/').startsWith('http://localhost:8000/server.html#signup='));

  const resetFrag = api.encodePasswordResetFragment({ url: 'https://my-sync.workers.dev/', token: 'rst_123', username: 'dm_alice' });
  assert.ok(resetFrag.startsWith('#reset='));
  assert.deepEqual(api.decodePasswordResetFragment(resetFrag), { url: 'https://my-sync.workers.dev', token: 'rst_123', username: 'dm_alice' });
  assert.equal(api.decodePasswordResetFragment('#signup=abc'), null);
  assert.equal(api.decodePasswordResetFragment('#reset=%%%'), null);
  assert.ok(api.buildPasswordResetUrl({ url: 'https://my-sync.workers.dev', token: 'rst_123' }, 'http://localhost:8000/').startsWith('http://localhost:8000/server.html#reset='));

  // Token-free party tab launch fragments
  const srvFrag = api.encodePartyTabFragment({
    mode: 'server',
    campaignId: 'cmp:1/a',
    charId: 'chr 9',
    token: 'SECRET_MUST_NOT_APPEAR'
  });
  assert.ok(srvFrag.startsWith('#party-tab=server:'));
  assert.ok(!srvFrag.includes('SECRET_MUST_NOT_APPEAR'));
  assert.ok(!srvFrag.includes('#server='));
  assert.deepEqual(api.decodePartyTabFragment(srvFrag), {
    mode: 'server',
    campaignId: 'cmp:1/a',
    charId: 'chr 9'
  });
  const srvTabUrl = api.buildSameOriginPartyTabUrl(
    { mode: 'server', campaignId: 'cmp_1', charId: 'chr_9', token: 'SECRET_MUST_NOT_APPEAR' },
    'http://localhost:8000/party.html?mode=server&c=cmp_1#old'
  );
  assert.equal(srvTabUrl, 'http://localhost:8000/#party-tab=server:cmp_1:chr_9');
  assert.ok(!srvTabUrl.includes('SECRET_MUST_NOT_APPEAR'));

  const locFrag = api.encodePartyTabFragment({ mode: 'local', handoffId: 'h_abc:123' });
  assert.ok(locFrag.startsWith('#party-tab=local:'));
  assert.deepEqual(api.decodePartyTabFragment(locFrag), { mode: 'local', handoffId: 'h_abc:123' });
  const locTabUrl = api.buildSameOriginPartyTabUrl({ mode: 'local', handoffId: 'h_1' }, 'file:///C:/sheet/5echar.html');
  assert.equal(locTabUrl, `${api.PUBLIC_SHARE_URL}#party-tab=local:h_1`);

  assert.throws(() => api.encodePartyTabFragment({ mode: 'server', campaignId: 'cmp_1' }));
  assert.throws(() => api.encodePartyTabFragment({ mode: 'local', handoffId: '   ' }));
  assert.throws(() => api.encodePartyTabFragment({ mode: 'other', handoffId: 'h_1' }));
  assert.equal(api.decodePartyTabFragment('#server=abc'), null);
  assert.equal(api.decodePartyTabFragment('#party-tab='), null);
  assert.equal(api.decodePartyTabFragment('#party-tab=server:onlyone'), null);
  assert.equal(api.decodePartyTabFragment('#party-tab=server::chr'), null);
  assert.equal(api.decodePartyTabFragment('#party-tab=local:'), null);
  assert.equal(api.decodePartyTabFragment('#party-tab=local:a:b'), null);
  assert.equal(api.decodePartyTabFragment('#party-tab=local:%E0%A4%A'), null);
  assert.equal(api.decodePartyTabFragment('#party-tab=unknown:id'), null);

  assert.equal(api.parseCampaignAuthStorage({ serverUrl: 'http://bad.example', token: 't', role: 'dm' }), null);
  assert.equal(api.parseCampaignAuthStorage({ serverUrl: 'https://ok.workers.dev', token: 't', role: 'superadmin' }), null);
  assert.equal(api.isCampaignManagerRole('admin'), true);
  assert.equal(api.isCampaignManagerRole('dm'), true);
  assert.equal(api.isCampaignManagerRole('player'), false);
  assert.equal(api.isCampaignManagerRole('viewer'), false);
  assert.equal(api.isCampaignManagerRole('join'), false);
  assert.deepEqual(
    api.parseCampaignAuthStorage({ serverUrl: 'https://ok.workers.dev/', token: 't', role: 'admin', userId: 'usr_1', username: 'admin', displayName: 'Boss' }),
    { serverUrl: 'https://ok.workers.dev', token: 't', role: 'admin', userId: 'usr_1', username: 'admin', displayName: 'Boss', campaignId: '', characterId: '', label: '' }
  );
  assert.deepEqual(
    api.parseCampaignAuthStorage({ serverUrl: 'https://ok.workers.dev/', token: 't', role: 'join', campaignId: 'cmp_1' }),
    { serverUrl: 'https://ok.workers.dev', token: 't', role: 'join', userId: '', username: '', displayName: '', campaignId: 'cmp_1', characterId: '', label: '' }
  );

  const hero = api.createDefaultCharacter();
  hero.name = 'Lyra';
  hero.playerName = 'Alice';
  hero.classes = [{ name: 'Wizard', level: 5 }];
  hero.combat.hpCurrent = 24;
  hero.combat.hpMax = 32;
  hero.combat.ac = 15;
  hero.details.portrait = 'data:image/jpeg;base64,' + 'A'.repeat(50000); // over 45 KB -> stripped from summary
  hero.status.concentration = 'Fly';
  const sum = api.buildCharacterPartySummary(hero, api.computeDerived(hero));
  assert.equal(sum.name, 'Lyra');
  assert.equal(sum.classSummary, 'Wizard 5');
  assert.equal(sum.hpCurrent, 24);
  assert.equal(sum.ac, 15);
  assert.equal(sum.concentration, 'Fly');
  assert.equal(sum.portrait, '');

  const sortedByHp = api.sortPartySummaries([
    { name: 'B', summary: { name: 'B', hpCurrent: 10 } },
    { name: 'A', summary: { name: 'A', hpCurrent: 40 } },
    { name: 'C', summary: { name: 'C', hpCurrent: 25 } }
  ], 'hp', 'desc');
  assert.deepEqual(sortedByHp.map(x => x.name), ['A', 'C', 'B']);

  // Static online-only HTML marker pairs & multi-page structure
  for (const [scope, minCount] of [['campaign', 5], ['cloud', 5], ['sample', 1]]) {
    const starts = (html.match(new RegExp(`<!--\\s*online-only:${scope}:start\\s*-->`, 'g')) || []).length;
    const ends = (html.match(new RegExp(`<!--\\s*online-only:${scope}:end\\s*-->`, 'g')) || []).length;
    assert.equal(starts, ends, `Mismatched online-only:${scope} start/end markers`);
    assert.ok(starts >= minCount, `Expected at least ${minCount} online-only:${scope} blocks, got ${starts}`);
  }
  assert.ok(htmlWithoutScript.includes('id="partySwitcherBar"'));
  assert.ok(htmlWithoutScript.includes('id="readOnlySheetBanner"'));
  assert.ok(htmlWithoutScript.includes('id="conflictModalBackdrop"'));
  assert.ok(htmlWithoutScript.includes('href="./party.html"'));
  assert.ok(htmlWithoutScript.includes('href="./server.html"'));
  assert.ok(htmlWithoutScript.includes('href="./server-guide.html"'));
  assert.ok(!htmlWithoutScript.includes('id="partyView"'));
  assert.ok(!htmlWithoutScript.includes('id="campaignModalBackdrop"'));
  assert.ok(partyHtmlWithoutScript.includes('id="partyView"'));
  assert.ok(partyHtmlWithoutScript.includes('id="localBinderDropzone"'));
  assert.ok(serverHtmlWithoutScript.includes('id="campaignConnectPane"'));
  assert.ok(serverHtmlWithoutScript.includes('id="paneOverview"'));
  assert.ok(serverHtmlWithoutScript.includes('id="paneUsers"'));
  assert.ok(serverHtmlWithoutScript.includes('id="paneCampaigns"'));
  assert.ok(serverHtmlWithoutScript.includes('id="btnDownloadAllSheetsZip"'));
  assert.ok(serverHtmlWithoutScript.includes('id="btnDownloadCampaignZip"'));
  assert.ok(partyHtmlWithoutScript.includes('id="btnDownloadCampaignZip"'));

  // Campaign & server-wide .zip backup builders
  assert.equal(api.makeSafeArchiveSlug('CON', 'campaign'), 'campaign-con');
  assert.equal(api.makeSafeArchiveSlug('nul', 'character'), 'character-nul');
  assert.equal(api.makeSafeArchiveSlug('', 'fallback'), 'fallback');
  assert.ok(!api.makeSafeArchiveSlug(`${'a'.repeat(59)} bbbb`, 'campaign').endsWith('-'));
  assert.equal(api.formatBackupDateStamp(new Date(2026, 11, 5, 12, 0, 0)), '2026-12-05');

  const fixedNow = new Date(2026, 11, 21, 10, 0, 0);
  const srvZip = api.buildCampaignSheetsZip({
    scope: 'server',
    campaigns: [
      {
        name: 'Lost Mine',
        characters: [
          { name: 'Lyra Vance', payload: { format: api.FORMAT_ID, character: { name: 'Lyra Vance' } } },
          { name: 'Lyra Vance', payload: { format: api.FORMAT_ID, character: { name: 'Lyra Vance 2' } } }
        ]
      },
      {
        name: 'Lost Mine',
        characters: [
          { name: 'Thorin', payload: { format: api.FORMAT_ID, character: { name: 'Thorin' } } }
        ]
      },
      { name: 'Empty Campaign', characters: [] }
    ],
    now: fixedNow
  });
  assert.equal(srvZip.fileName, '5echar-server-backup-2026-12-21.zip');
  assert.equal(srvZip.count, 3);
  assert.deepEqual(srvZip.fileNames, [
    '5echar-server-backup-2026-12-21/lost-mine/lyra-vance.5echar',
    '5echar-server-backup-2026-12-21/lost-mine/lyra-vance-2.5echar',
    '5echar-server-backup-2026-12-21/lost-mine-2/thorin.5echar'
  ]);
  assert.equal(srvZip.bytes[0], 0x50);
  assert.equal(srvZip.bytes[1], 0x4b);
  assert.equal(srvZip.bytes[2], 0x03);
  assert.equal(srvZip.bytes[3], 0x04);
  const srvEocd = srvZip.bytes.length - 22;
  assert.equal(srvZip.bytes[srvEocd], 0x50);
  assert.equal(srvZip.bytes[srvEocd + 1], 0x4b);
  assert.equal(srvZip.bytes[srvEocd + 2], 0x05);
  assert.equal(srvZip.bytes[srvEocd + 3], 0x06);
  const srvZipText = new TextDecoder().decode(srvZip.bytes);
  assert.ok(srvZipText.includes('"name": "Lyra Vance 2"'));
  assert.ok(srvZipText.includes('"name": "Thorin"'));

  const cmpZip = api.buildCampaignSheetsZip({
    scope: 'campaign',
    label: 'Friday Group',
    campaigns: [
      {
        name: 'Friday Group',
        characters: [
          { name: 'Vex', payload: '{"format":"dnd5e-character-sheet","character":{"name":"Vex"}}' },
          { name: 'Vex', payload: { format: api.FORMAT_ID, character: { name: 'Vex Copy' } } }
        ]
      }
    ],
    now: fixedNow
  });
  assert.equal(cmpZip.fileName, 'friday-group-2026-12-21.zip');
  assert.deepEqual(cmpZip.fileNames, [
    'friday-group-2026-12-21/vex.5echar',
    'friday-group-2026-12-21/vex-2.5echar'
  ]);
  assert.equal(cmpZip.count, 2);
  const cmpZipText = new TextDecoder().decode(cmpZip.bytes);
  assert.ok(cmpZipText.includes('"name":"Vex"'));
  assert.ok(cmpZipText.includes('"name": "Vex Copy"'));
});

await test('Extra party sample files under samples/party/ parse cleanly at current schemaVersion', () => {
  const partyDir = path.join(rootDir, 'samples', 'party');
  const files = fs.readdirSync(partyDir).filter(f => f.endsWith('.5echar')).sort();
  assert.ok(files.length >= 3, `Expected at least 3 party sample files, found ${files.length}`);

  const summaries = [];
  for (const f of files) {
    const raw = fs.readFileSync(path.join(partyDir, f), 'utf8');
    const loaded = api.parseAndLoadJsonText(raw);
    assert.equal(loaded.migratedFrom, null, `${f} should not require migration`);
    assert.equal(loaded.isFutureVersion, false, `${f} should not be a future schema version`);
    assert.equal(loaded.originalSchemaVersion, api.SCHEMA_VERSION, `${f} should match current SCHEMA_VERSION`);
    const sum = api.buildCharacterPartySummary(loaded.character, api.computeDerived(loaded.character));
    assert.ok(sum.name && sum.name !== 'Unnamed Character', `${f} should have a character name`);
    summaries.push(sum);
  }

  const names = new Set(summaries.map(s => s.name));
  assert.equal(names.size, summaries.length, 'Party sample character names should be distinct');
  assert.ok(summaries.some(s => s.spellSaveDc === null), 'Expected at least one non-caster sample');
  assert.ok(summaries.some(s => s.hpCurrent === 0), 'Expected at least one 0 HP sample');
  assert.ok(summaries.some(s => Boolean(s.concentration)), 'Expected at least one concentrating sample');
});

await test('Phase 0 bug regressions: omitted spellcasting, Dropbox state shadowing, inventory taskLine', () => {
  const char = api.createDefaultCharacter({ name: 'No Spells Field' });
  delete char.spellcasting;
  const d = api.computeDerived(char);
  assert.equal(d.breakdowns.spellSaveDc.overridden, false);
  assert.equal(d.breakdowns.spellAttackBonus.overridden, false);
  const cloudSrc = fs.readFileSync(path.join(rootDir, 'src', 'js', 'ui', 'cloud.js'), 'utf8');
  const startDbx = cloudSrc.slice(cloudSrc.indexOf('async function startDropboxOAuth()'), cloudSrc.indexOf('async function disconnectDropbox()'));
  assert.ok(!startDbx.includes('const state ='), 'startDropboxOAuth must not shadow imported state');
  const invSrc = fs.readFileSync(path.join(rootDir, 'src', 'js', 'ui', 'inventory-ui.js'), 'utf8');
  const mdEditorSrc = fs.readFileSync(path.join(rootDir, 'src', 'js', 'ui', 'markdown-editor.js'), 'utf8');
  assert.ok(invSrc.includes('createClickToEditMarkdown(') && !invSrc.includes('cb.dataset.taskIndex'));
  assert.ok(mdEditorSrc.includes('cb.dataset.taskLine') && !mdEditorSrc.includes('cb.dataset.taskIndex'));
});

await test('Wave 1 security and bug regressions: image sanitization, Party View escaping, and syncPrintMirrors import', () => {
  const validPng = 'data:image/png;base64,iVBORw0KGgo=';
  const validJpg = 'data:image/jpeg;base64,/9j/4AAQ=';
  const validWebp = 'data:image/webp;base64,UklGRg==';
  const validGif = 'data:image/gif;base64,R0lGODlh';
  for (const url of [validPng, validJpg, validWebp, validGif]) {
    assert.equal(api.sanitizeImageDataUrl(url), url);
  }
  for (const bad of [
    'https://evil.example/tracker.png',
    'javascript:alert(1)',
    'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
    'data:image/png,not-base64'
  ]) {
    assert.equal(api.sanitizeImageDataUrl(bad), '');
  }

  const char = api.createDefaultCharacter({ name: 'Portrait Test' });
  char.details.portrait = 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=';
  assert.equal(api.buildCharacterPartySummary(char, api.computeDerived(char)).portrait, '');
  char.details.portrait = 'https://evil.example/tracker.png';
  assert.equal(api.buildCharacterPartySummary(char, api.computeDerived(char)).portrait, '');
  char.details.portrait = validPng;
  assert.equal(api.buildCharacterPartySummary(char, api.computeDerived(char)).portrait, validPng);

  const mainSrc = fs.readFileSync(path.join(rootDir, 'src', 'js', 'main.js'), 'utf8');
  const mdImport = mainSrc.match(/import\s+\{[^}]*\bsyncPrintMirrors\b[^}]*\}\s+from\s+'\.\/ui\/markdown-editor\.js';/);
  assert.ok(mdImport, 'main.js must import syncPrintMirrors from ./ui/markdown-editor.js');

  const partySrc = fs.readFileSync(path.join(rootDir, 'src', 'js', 'pages', 'party-page.js'), 'utf8');
  assert.ok(!partySrc.includes('${s.hpCurrent'), 'party-page.js must not interpolate raw s.hpCurrent into innerHTML');
  assert.ok(!partySrc.includes('${s.hpMax'), 'party-page.js must not interpolate raw s.hpMax into innerHTML');
  assert.ok(!partySrc.includes('${s.ac'), 'party-page.js must not interpolate raw s.ac into innerHTML');
  assert.ok(!partySrc.includes('${fmtMod('), 'party-page.js must not interpolate raw fmtMod() into innerHTML');
  assert.ok(partySrc.includes('sanitizeImageDataUrl(s.portrait)'), 'party-page.js must sanitize portrait data URLs');
});

await test('Wave 2 polish: multi-type damage parsing, wasAtZero, print cascade, reduced-motion, and undoable notices', () => {
  assert.equal(api.extractDamageFormula('1d8+4 slashing + 2d6 fire'), '1d8+4+2d6');
  assert.equal(api.extractDamageFormula('1d4+1 bludgeoning, +1d6 thunder'), '1d4+1+1d6');
  assert.equal(api.extractDamageFormula('1d8+4 slashing (1d10+4 versatile)'), '1d8+4');
  assert.equal(api.extractDamageFormula('1d6+3 piercing / 1d8+3 versatile'), '1d6+3');
  assert.equal(api.extractDamageFormula('1d8+4 slashing, 5 ft reach'), '1d8+4');
  assert.equal(api.doubleDamageDice(api.extractDamageFormula('1d8+4 slashing + 2d6 fire')), '2d8+4+4d6');

  assert.equal(api.applyDamageToHp(0, 0, 5).wasAtZero, true);
  assert.equal(api.applyDamageToHp(5, 0, 5).wasAtZero, false);

  assert.ok(cssImports[cssImports.length - 1].endsWith('print.css'), 'main.css must import print.css last');
  const tokensCss = fs.readFileSync(path.join(rootDir, 'src', 'styles', 'tokens.css'), 'utf8');
  assert.ok(tokensCss.includes('prefers-reduced-motion'), 'tokens.css must include prefers-reduced-motion');
  assert.ok(tokensCss.includes('input[type="password"]') && tokensCss.includes('select'), 'tokens.css must style password inputs and selects');
  const compCss = fs.readFileSync(path.join(rootDir, 'src', 'styles', 'companions-notes.css'), 'utf8');
  assert.ok(compCss.includes('.guide-screen p code'), 'companions-notes.css must hold offline guide code wrapping rule');
  assert.ok(!script.includes('(Undo available)'), 'All undoable notices should use clickable Undo buttons via showUndoableNotice');
});

await test('Wave 3 structure: config consistency, shared helpers, cycle breaks, and Docker settings', () => {
  const wranglerRaw = fs.readFileSync(path.join(rootDir, 'wrangler.jsonc'), 'utf8')
    .replace(/^\s*\/\/.*$/gm, '');
  const wranglerCfg = JSON.parse(wranglerRaw);
  const cfCfg = fs.readFileSync(path.join(rootDir, 'sync-server', 'cloudflare.config.ts'), 'utf8');
  const httpSrc = fs.readFileSync(path.join(rootDir, 'sync-server', 'src', 'http.js'), 'utf8');

  assert.ok(cfCfg.includes(`name: "${wranglerCfg.name}"`), 'cloudflare.config.ts name must match wrangler.jsonc');
  assert.ok(cfCfg.includes(`compatibilityDate: "${wranglerCfg.compatibility_date}"`), 'cloudflare.config.ts compatibilityDate must match wrangler.jsonc');
  assert.ok(cfCfg.includes(`name: "${wranglerCfg.d1_databases[0].database_name}"`), 'cloudflare.config.ts D1 database_name must match wrangler.jsonc');
  assert.ok(cfCfg.includes(`"${wranglerCfg.vars.ALLOWED_ORIGINS}"`), 'cloudflare.config.ts ALLOWED_ORIGINS must match wrangler.jsonc');
  assert.ok(httpSrc.includes(`'${wranglerCfg.vars.ALLOWED_ORIGINS}'`), 'sync-server/src/http.js DEFAULT_ALLOWED_ORIGINS must match wrangler.jsonc');

  assert.equal(api.isSafeAppOrigin('https://example.com'), true);
  assert.equal(api.isSafeAppOrigin('http://localhost:8000'), true);
  assert.equal(api.isSafeAppOrigin('http://127.0.0.1:8000'), true);
  assert.equal(api.isSafeAppOrigin('http://evil.example'), false);
  assert.equal(api.isSafeAppOrigin('file:///tmp/5echar.html'), false);
  assert.equal(api.buildPartyDashboardUrl(''), './party.html?mode=server');
  assert.equal(api.buildPartyDashboardUrl('cmp 1'), './party.html?mode=server&c=cmp%201');
  const cmps = [{ id: 'a' }, { id: 'b' }];
  assert.equal(api.pickDefaultCampaignId(cmps, 'b', 'a'), 'b');
  assert.equal(api.pickDefaultCampaignId(cmps, 'missing', 'b'), 'b');
  assert.equal(api.pickDefaultCampaignId(cmps, 'missing', 'gone'), 'a');
  assert.equal(api.formatCampaignAccountLabel({ username: 'dm', role: 'dm', serverUrl: 'https://s.example' }), 'dm (DM) · https://s.example');
  assert.equal(api.formatCampaignAccountLabel({ username: '', role: 'player', serverUrl: 'https://s.example' }), 'PLAYER · https://s.example');

  for (const rel of ['companions.js', 'inventory-ui.js', 'notes-ui.js']) {
    const src = fs.readFileSync(path.join(rootDir, 'src', 'js', 'ui', rel), 'utf8');
    assert.ok(src.includes('./markdown-editor.js'), `${rel} should import ./markdown-editor.js`);
    assert.ok(!src.includes('./sheet.js'), `${rel} must not import ./sheet.js`);
  }

  const dockerignore = fs.readFileSync(path.join(rootDir, '.dockerignore'), 'utf8');
  const dockerfile = fs.readFileSync(path.join(rootDir, 'Dockerfile'), 'utf8');
  assert.ok(dockerignore.includes('**/node_modules'), '.dockerignore must exclude **/node_modules');
  assert.ok(dockerfile.includes('HOST=0.0.0.0'), 'Dockerfile must set HOST=0.0.0.0');
});

await test('Cloudflare click-to-deploy config, CI guard, and CTA links', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const deployScript = pkg.scripts?.deploy || '';
  const deployIdx = deployScript.indexOf('wrangler@4 deploy');
  const migrateIdx = deployScript.indexOf('wrangler@4 d1 migrations apply DB --remote --force');
  assert.ok(deployIdx >= 0, 'package.json deploy script must run wrangler@4 deploy');
  assert.ok(migrateIdx > deployIdx, 'package.json deploy script must apply DB migrations after wrangler deploy so auto-provisioned D1 exists');
  assert.ok(!deployScript.includes('5echar-sync-db'), 'package.json deploy script must target binding DB, not physical database name');

  const bindingNames = (pkg.cloudflare?.bindings || []).map(b => b.name);
  assert.ok(bindingNames.includes('ALLOWED_ORIGINS'), 'package.json cloudflare.bindings must document ALLOWED_ORIGINS');
  assert.ok(bindingNames.includes('DB'), 'package.json cloudflare.bindings must document DB');

  const workflow = fs.readFileSync(path.join(rootDir, '.github', 'workflows', 'deploy.yml'), 'utf8');
  assert.ok(
    workflow.includes("github.repository == 'nick-kraus/5echar'"),
    'deploy.yml must guard GitHub Pages deployment to nick-kraus/5echar'
  );

  const deployUrl = 'https://deploy.workers.cloudflare.com/?url=https://github.com/nick-kraus/5echar';
  for (const rel of ['src/server.html', 'src/server-guide.html', 'README.md', 'sync-server/README.md']) {
    const content = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    assert.ok(content.includes(deployUrl), `${rel} must include the Deploy to Cloudflare URL`);
  }

  for (const rel of ['src/server.html', 'src/server-guide.html']) {
    const content = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    const anchors = [...content.matchAll(/<a\b[^>]*href="https:\/\/deploy\.workers\.cloudflare\.com\/[^"]*"[^>]*>/gi)].map(m => m[0]);
    assert.ok(anchors.length >= 1, `${rel} must include at least one Deploy to Cloudflare anchor`);
    for (const tag of anchors) {
      assert.ok(/rel="noopener noreferrer"/i.test(tag), `${rel} Deploy to Cloudflare link must use rel="noopener noreferrer": ${tag}`);
    }
  }
});

await test('Server check retry helpers classify transient errors and format transparent messages', () => {
  assert.deepEqual(api.SERVER_CHECK_RETRY_DELAYS_MS, [30000, 30000, 60000]);

  assert.equal(api.isRetryableServerCheckError(new TypeError('Failed to fetch')), true);
  assert.equal(api.isRetryableServerCheckError(new Error('Request to campaign server timed out.')), true);
  assert.equal(api.isRetryableServerCheckError({ message: 'Bad Gateway', status: 502 }), true);
  assert.equal(api.isRetryableServerCheckError({ message: 'Service Unavailable', status: 503 }), true);
  assert.equal(api.isRetryableServerCheckError({ message: 'SSL Handshake Failed', status: 525 }), true);
  assert.equal(api.isRetryableServerCheckError({ message: 'Bad Request', status: 400 }), false);
  assert.equal(api.isRetryableServerCheckError({ message: 'Not Found', status: 404 }), false);

  const secMsg = api.formatServerCheckError(new TypeError('Failed to fetch'), { retryIndex: 1, maxRetries: 3, retryDelaySec: 30 });
  assert.ok(secMsg.includes('Failed to fetch'));
  assert.ok(secMsg.includes('30 seconds'));
  assert.ok(secMsg.includes('retry 1 of 3'));
  assert.ok(secMsg.includes('Check Server'));

  const minMsg = api.formatServerCheckError(new TypeError('Failed to fetch'), { retryIndex: 3, maxRetries: 3, retryDelaySec: 60 });
  assert.ok(minMsg.includes('1 minute'));
  assert.ok(minMsg.includes('retry 3 of 3'));

  const oneSecMsg = api.formatServerCheckError(new Error('Timeout'), { retryIndex: 1, maxRetries: 2, retryDelaySec: 1 });
  assert.ok(oneSecMsg.includes('1 second'));

  const exhaustedMsg = api.formatServerCheckError(new TypeError('Failed to fetch'), { retryIndex: 4, maxRetries: 3 });
  assert.ok(exhaustedMsg.includes('3 automatic retries'));
  assert.ok(exhaustedMsg.includes('ALLOWED_ORIGINS'));

  assert.equal(
    api.formatServerCheckError({ message: 'Server returned HTTP 404', status: 404 }),
    'Could not reach server: Server returned HTTP 404'
  );
});

await test('Structured source-data import: SRD spells, items, creatures, tags, duplicates, and safety guards', () => {
  // 1. SRD 5.1 Irresistible Dance spell fixture
  const danceJson = JSON.stringify({
    name: 'Irresistible Dance',
    source: 'SRD',
    level: 6,
    school: 'E',
    time: [{ number: 1, unit: 'action' }],
    range: { type: 'point', distance: { type: 'feet', amount: 30 } },
    components: { v: true },
    duration: [{ type: 'timed', duration: { type: 'minute', amount: 1 }, concentration: true }],
    entries: [
      "Choose one creature that you can see within range. The target begins a comic dance in place for the duration. Creatures that can't be {@condition charmed} are immune to this spell.",
      'A dancing creature must use all its movement to dance without leaving its space and has disadvantage on Dexterity saving throws and attack rolls. As an action, a dancing creature makes a Wisdom saving throw to regain control of itself. On a successful save, the spell ends.'
    ],
    savingThrow: ['wisdom'],
    classes: { fromClassList: [{ name: 'Bard', source: 'SRD' }, { name: 'Wizard', source: 'SRD' }] }
  });
  const danceRes = api.parseSourceDataInput(danceJson);
  assert.equal(danceRes.records.length, 1);
  assert.equal(danceRes.records[0].kind, 'spell');
  assert.equal(danceRes.records[0].level, 6);
  assert.equal(danceRes.records[0].entry.school, 'Enchantment');
  assert.equal(danceRes.records[0].entry.castingTime, '1 action');
  assert.equal(danceRes.records[0].entry.range, '30 feet');
  assert.equal(danceRes.records[0].entry.components, 'V');
  assert.equal(danceRes.records[0].entry.duration, 'Concentration, up to 1 minute');
  assert.equal(danceRes.records[0].entry.concentration, true);
  assert.equal(danceRes.records[0].entry.ritual, false);
  assert.ok(danceRes.records[0].entry.description.includes('*charmed*'));
  assert.ok(!danceRes.records[0].entry.description.includes('{@'));

  // 2. SRD spell edge cases: cantrip, ritual + area range, reaction condition, costly consumed material, higher-level scaling, nested blocks
  const spellBatch = api.parseSourceDataInput('```json\n' + JSON.stringify({
    spell: [
      {
        name: 'Fire Bolt',
        source: 'SRD',
        level: 0,
        school: 'V',
        time: [{ number: 1, unit: 'action' }],
        range: { type: 'point', distance: { type: 'feet', amount: 120 } },
        components: { v: true, s: true },
        duration: [{ type: 'instant' }],
        entries: ['Make a ranged spell attack dealing {@damage 1d10} fire damage.']
      },
      {
        name: 'Detect Magic',
        source: 'SRD',
        level: 1,
        school: 'D',
        meta: { ritual: true },
        time: [{ number: 1, unit: 'action' }],
        range: { type: 'radius', distance: { type: 'feet', amount: 30 } },
        components: { v: true, s: true },
        duration: [{ type: 'timed', duration: { type: 'minute', amount: 10 }, concentration: true }],
        entries: ['Sense magic within 30 feet.']
      },
      {
        name: 'Shield',
        source: 'SRD',
        level: 1,
        school: 'A',
        time: [{ number: 1, unit: 'reaction', condition: 'which you take when you are hit by an attack' }],
        range: { type: 'point', distance: { type: 'self' } },
        components: { v: true, s: true },
        duration: [{ type: 'timed', duration: { type: 'round', amount: 1 } }],
        entries: ['Gain +5 AC until your next turn.']
      },
      {
        name: 'Revivify',
        source: 'SRD',
        level: 3,
        school: 'N',
        time: [{ number: 1, unit: 'action' }],
        range: { type: 'point', distance: { type: 'touch' } },
        components: { v: true, s: true, m: { text: 'diamonds worth 300 gp, which the spell consumes', cost: 30000, consume: true } },
        duration: [{ type: 'instant' }],
        entries: ['Return a recently dead creature to life.']
      },
      {
        name: 'Fireball',
        source: 'SRD',
        level: 3,
        school: 'V',
        time: [{ number: 1, unit: 'action' }],
        range: { type: 'point', distance: { type: 'feet', amount: 150 } },
        components: { v: true, s: true, m: 'a tiny ball of bat guano and sulfur' },
        duration: [{ type: 'instant' }],
        entries: [
          'A bright streak flashes to a point within range ({@dc 15}, {@b {@damage 8d6}} fire).',
          { type: 'list', items: ['Ignites unattended objects', { type: 'item', name: 'Cover', entry: 'Spreads around corners.' }] },
          { type: 'inset', name: 'Note', entries: ['Works in open air.'] },
          { type: 'table', caption: 'Roll Table', colLabels: ['d4', 'Effect'], rows: [[{ type: 'cell', roll: { exact: 1 } }, 'Flare']] }
        ],
        entriesHigherLevel: [
          { type: 'entries', name: 'At Higher Levels', entries: ['Damage increases by {@scaledamage 8d6|3-9|1d6} per slot level above 3rd.'] }
        ]
      }
    ]
  }) + '\n```');
  assert.equal(spellBatch.records.length, 5);
  assert.equal(spellBatch.records[0].level, 0);
  assert.ok(spellBatch.records[0].entry.description.includes('`1d10`'));
  assert.equal(spellBatch.records[1].entry.ritual, true);
  assert.equal(spellBatch.records[1].entry.range, 'Self (30-foot-radius sphere)');
  assert.ok(spellBatch.records[2].entry.castingTime.includes('reaction'));
  assert.ok(spellBatch.records[2].entry.castingTime.includes('hit by an attack'));
  assert.equal(spellBatch.records[3].entry.materialCost, '300 gp');
  assert.equal(spellBatch.records[3].entry.materialConsumed, true);
  assert.equal(spellBatch.records[3].materialConsumeOptional, false);
  assert.equal(spellBatch.records[4].entry.materialConsumed, false);

  // 2b. Reusable costly, consumed without GP cost, optional consume, and model round-trip
  const matVariants = api.parseSourceDataInput(JSON.stringify({
    spell: [
      {
        name: 'Identify',
        source: 'SRD',
        level: 1,
        school: 'D',
        meta: { ritual: true },
        time: [{ number: 1, unit: 'minute' }],
        range: { type: 'point', distance: { type: 'touch' } },
        components: { v: true, s: true, m: { text: 'a pearl worth at least 100 gp and an owl feather', cost: 10000 } },
        duration: [{ type: 'instant' }],
        entries: ['Learn the magical properties of one object.']
      },
      {
        name: 'Protection from Evil and Good',
        source: 'SRD',
        level: 1,
        school: 'A',
        time: [{ number: 1, unit: 'action' }],
        range: { type: 'point', distance: { type: 'touch' } },
        components: { v: true, s: true, m: { text: 'holy water or powdered silver and iron, which the spell consumes', consume: true } },
        duration: [{ type: 'timed', duration: { type: 'minute', amount: 10 }, concentration: true }],
        entries: ['Protect one willing creature.']
      },
      {
        name: 'Optional Consume Sample',
        source: 'SRD',
        level: 2,
        school: 'T',
        time: [{ number: 1, unit: 'action' }],
        range: { type: 'point', distance: { type: 'touch' } },
        components: { v: true, s: true, m: { text: 'optional component', cost: 5000, consume: 'optional' } },
        duration: [{ type: 'instant' }],
        entries: ['Test optional consumption.']
      }
    ]
  }));
  assert.equal(matVariants.records[0].entry.materialCost, '100 gp');
  assert.equal(matVariants.records[0].entry.materialConsumed, false);
  assert.equal(matVariants.records[0].materialConsumeOptional, false);
  assert.equal(matVariants.records[1].entry.materialCost, '');
  assert.equal(matVariants.records[1].entry.materialConsumed, true);
  assert.equal(matVariants.records[2].entry.materialCost, '50 gp');
  assert.equal(matVariants.records[2].entry.materialConsumed, false);
  assert.equal(matVariants.records[2].materialConsumeOptional, true);

  const legacySpellChar = api.parseAndLoadJsonText(JSON.stringify({
    format: api.FORMAT_ID,
    schemaVersion: api.SCHEMA_VERSION,
    character: {
      name: 'Material Roundtrip',
      spellcasting: {
        levels: {
          1: {
            slotsTotal: 2,
            slotsExpended: 0,
            spells: [
              { name: 'Identify', materialCost: '100 gp' },
              { name: 'Protection from Evil and Good', materialConsumed: true }
            ]
          }
        }
      }
    }
  }));
  assert.equal(legacySpellChar.character.spellcasting.levels['1'].spells[0].materialConsumed, false);
  assert.equal(legacySpellChar.character.spellcasting.levels['1'].spells[1].materialConsumed, true);
  const resavedMat = api.serializeEnvelope(legacySpellChar.character, legacySpellChar.preservedEnvelope);
  assert.equal(resavedMat.character.spellcasting.levels['1'].spells[0].materialConsumed, false);
  assert.equal(resavedMat.character.spellcasting.levels['1'].spells[1].materialConsumed, true);

  assert.ok(spellBatch.records[4].entry.description.includes('DC 15'));
  assert.ok(spellBatch.records[4].entry.description.includes('**`8d6`**'));
  assert.ok(spellBatch.records[4].entry.description.includes('- **Cover.** Spreads around corners.'));
  assert.ok(spellBatch.records[4].entry.description.includes('> **Note**'));
  assert.ok(spellBatch.records[4].entry.description.includes('**Roll Table**'));
  assert.ok(spellBatch.records[4].entry.description.includes('*At Higher Levels:* Damage increases by `1d6`'));

  // 3. SRD Items: standalone weapon +1, standalone Flame Tongue attunement, wondrous item, armor, consumable
  const plusOneRes = api.parseSourceDataInput(JSON.stringify({
    name: 'Longsword, +1',
    source: 'SRD',
    type: 'M|SRD',
    weaponCategory: 'martial',
    rarity: 'uncommon',
    weight: 3,
    dmg1: '1d8',
    dmg2: '1d10',
    dmgType: 'S',
    property: ['V|SRD'],
    bonusWeapon: '+1',
    entries: ['You have a +1 bonus to attack and damage rolls made with this magic weapon.']
  }));
  assert.equal(plusOneRes.records[0].kind, 'item');
  assert.equal(plusOneRes.records[0].entry.category, 'Weapon');
  assert.equal(plusOneRes.records[0].entry.weight, 3);
  assert.equal(plusOneRes.records[0].entry.attuned, false);
  assert.equal(plusOneRes.records[0].requiresAttunement, false);
  assert.deepEqual(plusOneRes.records[0].weaponAttack, {
    name: 'Longsword, +1',
    atkBonus: '',
    damageType: '1d8+1 slashing (1d10+1 versatile)'
  });
  assert.equal(api.extractDamageFormula(plusOneRes.records[0].weaponAttack.damageType), '1d8+1');

  const flameRes = api.parseSourceDataInput(JSON.stringify({
    name: 'Flame Tongue',
    source: 'SRD',
    type: 'M|SRD',
    weaponCategory: 'martial',
    rarity: 'rare',
    reqAttune: true,
    weight: 3,
    dmg1: '1d8',
    dmg2: '1d10',
    dmgType: 'S',
    property: ['V|SRD'],
    entries: ['While the sword is ablaze, it deals an extra {@damage 2d6} fire damage to any target it hits.']
  }));
  assert.equal(flameRes.records[0].kind, 'item');
  assert.equal(flameRes.records[0].entry.category, 'Weapon');
  assert.equal(flameRes.records[0].entry.weight, 3);
  assert.equal(flameRes.records[0].entry.attuned, false);
  assert.equal(flameRes.records[0].requiresAttunement, true);
  assert.deepEqual(flameRes.records[0].weaponAttack, {
    name: 'Flame Tongue',
    atkBonus: '',
    damageType: '1d8 slashing (1d10 versatile)'
  });
  assert.equal(api.extractDamageFormula(flameRes.records[0].weaponAttack.damageType), '1d8');

  const itemsBatch = api.parseSourceDataInput(JSON.stringify({
    item: [
      { name: 'Bag of Holding', source: 'SRD', wondrous: true, rarity: 'uncommon', weight: 15, entries: ['Holds up to 500 lb.'] },
      { name: 'Chain Mail', source: 'SRD', type: 'HA', ac: 16, weight: 55, value: 7500 },
      { name: 'Potion of Healing', source: 'SRD', type: 'P', rarity: 'common', weight: 0.5, value: 5000, entries: ['Regain {@dice 2d4 + 2} HP.'] }
    ]
  }));
  assert.deepEqual(itemsBatch.records.map(r => r.entry.category), ['Magic Item', 'Armor', 'Consumable']);
  assert.equal(itemsBatch.records[1].entry.value, '75 gp');
  assert.ok(itemsBatch.records[2].entry.notes.includes('`2d4 + 2`'));

  // 4. SRD Creatures: Wolf, Owl, Archmage
  const creaturesBatch = api.parseSourceDataInput(JSON.stringify({
    monster: [
      {
        name: 'Wolf',
        source: 'SRD',
        size: ['M'],
        type: 'beast',
        ac: [{ ac: 13, from: ['natural armor'] }],
        hp: { average: 11, formula: '2d8 + 2' },
        speed: { walk: 40 },
        str: 12, dex: 15, con: 12, int: 3, wis: 12, cha: 6,
        skill: { perception: '+3', stealth: '+4' },
        passive: 13,
        cr: '1/4',
        trait: [{ name: 'Pack Tactics', entries: ['Advantage when an ally is adjacent.'] }],
        action: [{ name: 'Bite', entries: ['{@atk mw} {@hit 4} to hit, reach 5 ft. {@h}7 ({@damage 2d4 + 2}) piercing damage.'] }]
      },
      {
        name: 'Owl',
        source: 'SRD',
        size: ['T'],
        type: 'beast',
        ac: [11],
        hp: { average: 1, formula: '1d4 - 1' },
        speed: { walk: 5, fly: 60 },
        str: 3, dex: 13, con: 8, int: 2, wis: 12, cha: 7,
        senses: ['darkvision 120 ft.'],
        passive: 13,
        cr: '0'
      },
      {
        name: 'Archmage',
        source: 'SRD',
        size: ['M'],
        type: { type: 'humanoid', tags: ['any race'] },
        ac: [{ ac: 12, from: ['15 with {@spell mage armor}'] }],
        hp: { average: 99, formula: '18d8 + 18' },
        speed: { walk: 30, fly: { number: 30, condition: '(hover)' } },
        str: 10, dex: 14, con: 12, int: 20, wis: 15, cha: 16,
        save: { int: '+9', wis: '+6' },
        resist: [{ resist: ['bludgeoning', 'piercing', 'slashing'], note: 'from nonmagical attacks' }],
        conditionImmune: ['charmed'],
        cr: '12',
        spellcasting: [{
          name: 'Spellcasting',
          headerEntries: ['Spell save {@dc 17}, {@hit 9} to hit.'],
          spells: { '0': { spells: ['{@spell fire bolt}'] }, '3': { slots: 3, spells: ['{@spell fireball}'] } }
        }]
      }
    ]
  }));
  const [wolf, owl, archmage] = creaturesBatch.records.map(r => r.entry);
  assert.equal(wolf.creatureType, 'Medium beast (CR 1/4)');
  assert.equal(wolf.ac, 13);
  assert.equal(wolf.hpMax, 11);
  assert.equal(wolf.speed, '40 ft');
  assert.equal(wolf.skills, 'Perception +3, Stealth +4');
  assert.equal(wolf.senses, 'Passive Perception 13');
  assert.ok(wolf.traits.includes('*Melee Weapon Attack:* +4 to hit'));
  assert.ok(wolf.traits.includes('*Hit:* 7 (`2d4 + 2`)'));
  assert.equal(owl.speed, '5 ft, fly 60 ft');
  assert.equal(owl.senses, 'darkvision 120 ft., Passive Perception 13');
  assert.equal(archmage.creatureType, 'Medium humanoid (any race) (CR 12)');
  assert.equal(archmage.speed, '30 ft, fly 30 ft (hover)');
  assert.ok(archmage.traits.includes('bludgeoning, piercing, slashing from nonmagical attacks'));
  assert.ok(archmage.traits.includes('**Condition Immunities:** charmed'));
  assert.ok(archmage.traits.includes('3rd level (3 slots)'));
  assert.ok(archmage.traits.includes('*fireball*'));

  // 4b. Standalone unwrapped Wild Shape creature (Dire Wolf, CR 1 SRD 5.1)
  const direWolfStandalone = api.parseSourceDataInput(JSON.stringify({
    name: 'Dire Wolf',
    source: 'SRD',
    size: ['L'],
    type: 'beast',
    ac: [{ ac: 14, from: ['natural armor'] }],
    hp: { average: 37, formula: '5d10 + 10' },
    speed: { walk: 50 },
    str: 17, dex: 15, con: 15, int: 3, wis: 12, cha: 7,
    skill: { perception: '+3', stealth: '+4' },
    passive: 13,
    cr: '1',
    trait: [
      { name: 'Keen Hearing and Smell', entries: ['The wolf has advantage on Wisdom (Perception) checks that rely on hearing or smell.'] },
      { name: 'Pack Tactics', entries: ["The wolf has advantage on an attack roll against a creature if at least one of the wolf's allies is within 5 ft. of the creature and the ally isn't incapacitated."] }
    ],
    action: [
      { name: 'Bite', entries: ['{@atk mw} {@hit 5} to hit, reach 5 ft., one target. {@h}10 ({@damage 2d6 + 3}) piercing damage. If the target is a creature, it must succeed on a {@dc 13} Strength saving throw or be knocked prone.'] }
    ]
  }));
  assert.equal(direWolfStandalone.records.length, 1);
  assert.equal(direWolfStandalone.records[0].kind, 'creature');
  const dw = direWolfStandalone.records[0].entry;
  assert.equal(dw.creatureType, 'Large beast (CR 1)');
  assert.equal(dw.ac, 14);
  assert.equal(dw.hpMax, 37);
  assert.equal(dw.speed, '50 ft');
  assert.equal(dw.abilities.str, 17);
  assert.equal(dw.skills, 'Perception +3, Stealth +4');
  assert.ok(dw.traits.includes('*Melee Weapon Attack:* +5 to hit'));
  assert.ok(dw.traits.includes('*Hit:* 10 (`2d6 + 3`)'));
  assert.ok(dw.traits.includes('DC 13'));

  // 5. _copy warning, duplicates, security guards, XSS escaping, and repo naming hygiene
  const copyRes = api.parseSourceDataInput(JSON.stringify({ name: 'Copy Test', level: 1, school: 'A', _copy: { name: 'Shield', source: 'SRD' } }));
  assert.ok(copyRes.records[0].warnings.some(w => w.includes('_copy')));

  const char = api.createDefaultCharacter({ name: 'Tester' });
  char.spellcasting.levels['3'].spells.push({ name: 'Fireball' });
  char.inventory.items.push({ id: 'item_1', name: 'Bag of Holding' });
  char.companions.push(api.normalizeCompanionEntry({ id: 'cmp_1', name: 'Wolf' }));
  assert.deepEqual(api.findDuplicateSpell(char, 'fireball', 3), { level: 3, index: 0, sameLevel: true });
  assert.deepEqual(api.findDuplicateSpell(char, 'fireball', 4), { level: 3, index: 0, sameLevel: false });
  assert.equal(api.findDuplicateItem(char, 'bag of holding').index, 0);
  assert.equal(api.findDuplicateCompanion(char, 'wolf').index, 0);

  assert.throws(() => api.parseSourceDataInput(''), /Paste structured/);
  assert.throws(() => api.parseSourceDataInput('{bad'), /Could not read source data/);
  assert.throws(() => api.parseSourceDataInput(JSON.stringify({ name: 'Big', level: 1, school: 'A', entries: ['x'.repeat(api.MAX_SOURCE_IMPORT_BYTES + 100)] })), /1 MB/);
  assert.throws(() => api.parseSourceDataInput(JSON.stringify({ name: 'Human', ability: [{ str: 1 }] })), /unsupported entry type/);

  const protoInput = '{"name":"Safe","level":1,"school":"A","__proto__":{"polluted":true},"entries":["<script>alert(1)</script>"]}';
  const protoRes = api.parseSourceDataInput(protoInput);
  assert.equal(({}).polluted, undefined);
  assert.ok(!api.renderMarkdown(protoRes.records[0].entry.description).includes('<script>'));

  const forbiddenName = ['5e', 'tools'].join('');
  const forbiddenDot = ['5e', '.tools'].join('');
  const filesToScan = [
    ...jsFiles,
    srcHtmlPath,
    path.join(rootDir, 'README.md'),
    path.join(rootDir, 'tests', 'verify.mjs')
  ];
  for (const filePath of filesToScan) {
    const content = fs.readFileSync(filePath, 'utf8').toLowerCase();
    assert.ok(!content.includes(forbiddenName) && !content.includes(forbiddenDot), `External reference site name found in ${path.relative(rootDir, filePath)}`);
  }
});

await test('Open5e v2 and v1 SRD source-data import: spells, items, weapons, armor, creatures, and paginated results', () => {
  // 1. Verify README and #guideSecImport Open5e Fireball samples parse cleanly
  const readmeSrc = fs.readFileSync(path.join(rootDir, 'README.md'), 'utf8');
  const readmeMatch = readmeSrc.match(/^[ \t]*```json\s*\r?\n([\s\S]*?)\r?\n[ \t]*```/m);
  assert.ok(readmeMatch, 'README.md must contain a JSON example block');
  const readmeFireball = api.parseSourceDataInput(readmeMatch[1]);
  assert.equal(readmeFireball.records.length, 1);
  assert.equal(readmeFireball.records[0].kind, 'spell');
  assert.equal(readmeFireball.records[0].level, 3);
  assert.equal(readmeFireball.records[0].entry.name, 'Fireball');
  assert.equal(readmeFireball.records[0].entry.school, 'Evocation');
  assert.equal(readmeFireball.records[0].entry.castingTime, '1 action');
  assert.equal(readmeFireball.records[0].entry.range, '150 feet');
  assert.equal(readmeFireball.records[0].entry.components, 'V, S, M (A tiny ball of bat guano and sulfur.)');
  assert.equal(readmeFireball.records[0].entry.duration, 'Instantaneous');
  assert.equal(readmeFireball.records[0].entry.concentration, false);
  assert.equal(readmeFireball.records[0].entry.ritual, false);
  assert.ok(readmeFireball.records[0].entry.description.includes('*At Higher Levels:*'));

  const guideMatch = html.match(/<section class="guide-section" id="guideSecImport">[\s\S]*?<pre class="guide-pre"><code>([\s\S]*?)<\/code><\/pre>/);
  assert.ok(guideMatch, '#guideSecImport must contain a pre/code example block');
  const guideFireball = api.parseSourceDataInput(guideMatch[1]);
  assert.deepEqual(guideFireball.records[0], readmeFireball.records[0]);

  // 2. Open5e v2 paginated spells response
  const v2Spells = api.parseSourceDataInput(JSON.stringify({
    count: 6,
    next: null,
    previous: null,
    results: [
      {
        key: 'srd_fire-bolt',
        name: 'Fire Bolt',
        level: 0,
        school: { name: 'Evocation', key: 'evocation' },
        casting_time: 'action',
        range_text: '120 feet',
        verbal: true,
        somatic: true,
        material: false,
        material_specified: '',
        duration: 'instantaneous',
        concentration: false,
        ritual: false,
        desc: 'You hurl a mote of fire at a creature or object within range.'
      },
      {
        key: 'srd_identify',
        name: 'Identify',
        level: 1,
        school: { name: 'Divination', key: 'divination' },
        casting_time: '1minute',
        range_text: 'Touch',
        verbal: true,
        somatic: true,
        material: true,
        material_specified: 'A pearl worth at least 100gp and an owl feather.',
        material_cost: '100.00',
        material_consumed: false,
        duration: 'instantaneous',
        concentration: false,
        ritual: true,
        desc: 'You choose one object that you must touch throughout the casting of the spell.'
      },
      {
        key: 'srd_revivify',
        name: 'Revivify',
        level: 3,
        school: { name: 'Conjuration', key: 'conjuration' },
        casting_time: 'action',
        range_text: 'Touch',
        verbal: true,
        somatic: true,
        material: true,
        material_specified: 'Diamonds worth 300gp, which the spell consumes.',
        material_cost: null,
        material_consumed: false,
        duration: 'instantaneous',
        concentration: false,
        ritual: false,
        desc: 'You touch a creature that has died within the last minute.'
      },
      {
        key: 'srd_protection-from-evil-and-good',
        name: 'Protection from Evil and Good',
        level: 1,
        school: { name: 'Abjuration', key: 'abjuration' },
        casting_time: 'action',
        range_text: 'Touch',
        verbal: true,
        somatic: true,
        material: true,
        material_specified: 'Holy water or powdered silver and iron, which the spell consumes.',
        material_cost: null,
        material_consumed: false,
        duration: '10 minutes',
        concentration: true,
        ritual: false,
        desc: 'Until the spell ends, one willing creature you touch is protected.'
      },
      {
        key: 'srd_shield',
        name: 'Shield',
        level: 1,
        school: { name: 'Abjuration', key: 'abjuration' },
        casting_time: 'reaction',
        reaction_condition: 'which you take when you are hit by an attack or targeted by the magic missile spell',
        range_text: 'Self',
        verbal: true,
        somatic: true,
        material: false,
        duration: '1 round',
        concentration: false,
        ritual: false,
        desc: 'An invisible barrier of magical force appears and protects you.'
      },
      {
        key: 'srd_misty-step',
        name: 'Misty Step',
        level: 2,
        school: { name: 'Conjuration', key: 'conjuration' },
        casting_time: 'bonus-action',
        range_text: 'Self',
        verbal: true,
        somatic: false,
        material: false,
        duration: 'instantaneous',
        concentration: false,
        ritual: false,
        desc: 'Briefly surrounded by silvery mist, you teleport up to 30 feet.'
      }
    ]
  }));
  assert.equal(v2Spells.records.length, 6);
  const [fbCantrip, idSpell, revSpell, protSpell, shieldSpell, mistySpell] = v2Spells.records;
  assert.equal(fbCantrip.level, 0);
  assert.equal(idSpell.entry.castingTime, '1 minute');
  assert.equal(idSpell.entry.ritual, true);
  assert.equal(idSpell.entry.materialCost, '100 gp');
  assert.equal(idSpell.entry.materialConsumed, false);
  assert.equal(revSpell.entry.materialCost, '300 gp');
  assert.equal(revSpell.entry.materialConsumed, true);
  assert.equal(protSpell.entry.materialCost, '');
  assert.equal(protSpell.entry.materialConsumed, true);
  assert.equal(protSpell.entry.duration, 'Concentration, up to 10 minutes');
  assert.ok(shieldSpell.entry.castingTime.startsWith('1 reaction (which you take'));
  assert.equal(mistySpell.entry.castingTime, '1 bonus action');

  // 3. Open5e v1 spells (string "no" / "yes" flags must not coerce wrongly)
  const v1Spells = api.parseSourceDataInput(JSON.stringify([
    {
      name: 'Revivify',
      level: '3rd-level',
      level_int: 3,
      school: 'Conjuration',
      casting_time: '1 action',
      range: 'Touch',
      components: 'V, S, M',
      material: 'Diamonds worth 300gp, which the spell consumes.',
      ritual: 'no',
      concentration: 'no',
      duration: 'Instantaneous',
      desc: 'You touch a creature that has died within the last minute.'
    },
    {
      name: 'Detect Magic',
      level: '1st-level',
      level_int: 1,
      school: 'Divination',
      casting_time: '1 action',
      range: 'Self',
      components: 'V, S',
      ritual: 'yes',
      concentration: 'yes',
      duration: 'Up to 10 minutes',
      desc: 'For the duration, you sense the presence of magic within 30 feet of you.'
    }
  ]));
  assert.equal(v1Spells.records[0].level, 3);
  assert.equal(v1Spells.records[0].entry.ritual, false);
  assert.equal(v1Spells.records[0].entry.concentration, false);
  assert.equal(v1Spells.records[0].entry.materialCost, '300 gp');
  assert.equal(v1Spells.records[0].entry.materialConsumed, true);
  assert.equal(v1Spells.records[1].entry.ritual, true);
  assert.equal(v1Spells.records[1].entry.concentration, true);
  assert.equal(v1Spells.records[1].entry.duration, 'Concentration, up to 10 minutes');

  // Standalone unwrapped Open5e v1 spell auto-detection
  const v1RevivifyStandalone = api.parseSourceDataInput(JSON.stringify({
    name: 'Revivify',
    level: '3rd-level',
    level_int: 3,
    school: 'Conjuration',
    casting_time: '1 action',
    range: 'Touch',
    components: 'V, S, M',
    material: 'Diamonds worth 300gp, which the spell consumes.',
    ritual: 'no',
    concentration: 'no',
    duration: 'Instantaneous',
    desc: 'You touch a creature that has died within the last minute.'
  }));
  assert.equal(v1RevivifyStandalone.records[0].kind, 'spell');
  assert.equal(v1RevivifyStandalone.records[0].level, 3);
  assert.equal(v1RevivifyStandalone.records[0].entry.materialConsumed, true);

  // 4. Open5e v2 and v1 items, magic items, standalone weapons, and standalone armor
  const v2Abacus = api.parseSourceDataInput(JSON.stringify({
    name: 'Abacus',
    desc: 'An abacus.',
    category: { name: 'Adventuring Gear', key: 'adventuring-gear' },
    weapon: null,
    armor: null,
    size: { name: 'Tiny', key: 'tiny' },
    weight: '2.000',
    cost: '2.00'
  }));
  assert.equal(v2Abacus.records[0].kind, 'item');
  assert.equal(v2Abacus.records[0].entry.category, 'Gear');
  assert.equal(v2Abacus.records[0].entry.weight, 2);
  assert.equal(v2Abacus.records[0].entry.value, '2 gp');

  const v2ItemLongsword = api.parseSourceDataInput(JSON.stringify({
    name: 'Longsword',
    desc: 'A longsword',
    category: { name: 'Weapon', key: 'weapon' },
    weapon: {
      damage_dice: '1d8',
      damage_type: { name: 'Slashing', key: 'slashing' },
      properties: [{ property: { name: 'Versatile' }, detail: '1d10' }]
    },
    weight: '3.000',
    cost: '15.00'
  }));
  assert.equal(v2ItemLongsword.records[0].kind, 'item');
  assert.equal(v2ItemLongsword.records[0].entry.category, 'Weapon');
  assert.equal(v2ItemLongsword.records[0].entry.weight, 3);
  assert.equal(v2ItemLongsword.records[0].entry.value, '15 gp');
  assert.equal(v2ItemLongsword.records[0].weaponAttack.damageType, '1d8 slashing (1d10 versatile)');

  const v2WeaponStandalone = api.parseSourceDataInput(JSON.stringify({
    name: 'Longsword',
    damage_dice: '1d8',
    damage_type: { name: 'Slashing', key: 'slashing' },
    properties: [{ property: { name: 'Versatile' }, detail: '1d10' }]
  }));
  assert.equal(v2WeaponStandalone.records[0].kind, 'item');
  assert.equal(v2WeaponStandalone.records[0].entry.category, 'Weapon');
  assert.equal(v2WeaponStandalone.records[0].weaponAttack.damageType, '1d8 slashing (1d10 versatile)');

  const v2ArmorStandalone = api.parseSourceDataInput(JSON.stringify({
    name: 'Chain Mail',
    category: 'heavy',
    ac_base: 16,
    ac_display: '16',
    grants_stealth_disadvantage: true,
    strength_score_required: 13
  }));
  assert.equal(v2ArmorStandalone.records[0].kind, 'item');
  assert.equal(v2ArmorStandalone.records[0].entry.category, 'Armor');
  assert.ok(v2ArmorStandalone.records[0].entry.notes.includes('AC 16'));
  assert.ok(v2ArmorStandalone.records[0].entry.notes.includes('STR 13'));
  assert.ok(v2ArmorStandalone.records[0].entry.notes.includes('Stealth Disadvantage'));

  const v2MagicItems = api.parseSourceDataInput(JSON.stringify({
    magicitems: [
      {
        name: 'Flame Tongue (Greatsword)',
        desc: 'Deals an extra 2d6 fire damage while ablaze.',
        category: { name: 'Weapon', key: 'weapon' },
        rarity: { name: 'Rare', key: 'rare' },
        weapon: { damage_dice: '2d6', damage_type: { name: 'Slashing' }, properties: [{ property: { name: 'Two-Handed' }, detail: null }] },
        weight: '0.000',
        cost: null,
        requires_attunement: true
      },
      {
        name: 'Adamantine Armor (Breastplate)',
        desc: 'Any critical hit against you becomes a normal hit.',
        category: { name: 'Armor', key: 'armor' },
        rarity: { name: 'Uncommon', key: 'uncommon' },
        armor: { ac_base: 14, ac_display: '14 + Dex modifier (max 2)' },
        weight: '20.000',
        cost: null,
        requires_attunement: false
      },
      {
        name: 'Potion of Healing',
        desc: 'Regain 2d4 + 2 hit points.',
        category: { name: 'Potion', key: 'potion' },
        rarity: { name: 'Common', key: 'common' },
        weight: '0.500',
        cost: '50.00',
        requires_attunement: false
      }
    ]
  }));
  assert.deepEqual(v2MagicItems.records.map(r => r.entry.category), ['Weapon', 'Armor', 'Consumable']);
  assert.equal(v2MagicItems.records[0].requiresAttunement, true);
  assert.equal(v2MagicItems.records[0].entry.weight, null);
  assert.equal(v2MagicItems.records[0].weaponAttack.damageType, '2d6 slashing');
  assert.equal(v2MagicItems.records[1].entry.weight, 20);
  assert.equal(v2MagicItems.records[2].entry.weight, 0.5);
  assert.equal(v2MagicItems.records[2].entry.value, '50 gp');

  const v1Gear = api.parseSourceDataInput(JSON.stringify([
    { name: 'Longsword', category: 'Martial Melee Weapons', cost: '15 gp', damage_dice: '1d8', damage_type: 'slashing', weight: '3 lb.', properties: ['versatile (1d10)'] },
    { name: 'Chain mail', category: 'Heavy Armor', base_ac: 16, ac_string: '16', strength_requirement: 13, cost: '75 gp', weight: '', stealth_disadvantage: true },
    { name: 'Bag of Holding', type: 'Wondrous item', rarity: 'uncommon', requires_attunement: '', desc: 'Holds up to 500 pounds.' }
  ]));
  assert.deepEqual(v1Gear.records.map(r => r.entry.category), ['Weapon', 'Armor', 'Magic Item']);
  assert.equal(v1Gear.records[0].entry.weight, 3);
  assert.equal(v1Gear.records[0].entry.value, '15 gp');
  assert.equal(v1Gear.records[0].weaponAttack.damageType, '1d8 slashing (1d10 versatile)');
  assert.equal(v1Gear.records[1].entry.weight, null);
  assert.equal(v1Gear.records[1].entry.value, '75 gp');
  assert.equal(v1Gear.records[2].requiresAttunement, false);

  // Standalone unwrapped Open5e v1 item auto-detection (weapon, armor, magic item)
  const v1LongswordStandalone = api.parseSourceDataInput(JSON.stringify({
    name: 'Longsword',
    category: 'Martial Melee Weapons',
    cost: '15 gp',
    damage_dice: '1d8',
    damage_type: 'slashing',
    weight: '3 lb.',
    properties: ['versatile (1d10)']
  }));
  assert.equal(v1LongswordStandalone.records[0].kind, 'item');
  assert.equal(v1LongswordStandalone.records[0].entry.category, 'Weapon');
  const v1ChainStandalone = api.parseSourceDataInput(JSON.stringify({
    name: 'Chain mail',
    category: 'Heavy Armor',
    base_ac: 16,
    ac_string: '16',
    strength_requirement: 13,
    cost: '75 gp',
    weight: '',
    stealth_disadvantage: true
  }));
  assert.equal(v1ChainStandalone.records[0].kind, 'item');
  assert.equal(v1ChainStandalone.records[0].entry.category, 'Armor');
  const v1BagStandalone = api.parseSourceDataInput(JSON.stringify({
    name: 'Bag of Holding',
    type: 'Wondrous item',
    rarity: 'uncommon',
    requires_attunement: '',
    desc: 'Holds up to 500 pounds.'
  }));
  assert.equal(v1BagStandalone.records[0].kind, 'item');
  assert.equal(v1BagStandalone.records[0].entry.category, 'Magic Item');

  // 5. Open5e v2 and v1 creatures / monsters
  const v2Creatures = api.parseSourceDataInput(JSON.stringify({
    creatures: [
      {
        name: 'Wolf',
        type: { name: 'Beast', key: 'beast' },
        size: { name: 'Medium', key: 'medium' },
        challenge_rating: 0.25,
        speed: { walk: 40, unit: 'feet' },
        speed_all: { unit: 'feet', walk: 40, crawl: 20, hover: false, fly: 0, burrow: 0, climb: 20, swim: 20 },
        armor_class: 13,
        armor_detail: 'natural armor',
        hit_points: 11,
        hit_dice: '2d8+2',
        ability_scores: { strength: 12, dexterity: 15, constitution: 12, intelligence: 3, wisdom: 12, charisma: 6 },
        saving_throws: {},
        skill_bonuses: { perception: 3, stealth: 4 },
        passive_perception: 13,
        traits: [{ name: 'Pack Tactics', desc: 'Advantage when an ally is within 5 ft.' }],
        actions: [{ name: 'Bite', desc: 'Melee Weapon Attack: +4 to hit.', action_type: 'ACTION', order_in_statblock: 0 }]
      },
      {
        name: 'Owl',
        type: { name: 'Beast', key: 'beast' },
        size: { name: 'Tiny', key: 'tiny' },
        challenge_rating: 0,
        speed: { walk: 5, fly: 60, unit: 'feet' },
        armor_class: 11,
        hit_points: 1,
        ability_scores: { strength: 3, dexterity: 13, constitution: 8, intelligence: 2, wisdom: 12, charisma: 7 },
        darkvision_range: 120,
        passive_perception: 13
      },
      {
        name: 'Archmage',
        type: { name: 'Humanoid', key: 'humanoid' },
        size: { name: 'Medium', key: 'medium' },
        challenge_rating: 12,
        speed: { walk: 30, unit: 'feet' },
        armor_class: 12,
        armor_detail: '15 with _mage armor_',
        hit_points: 99,
        hit_dice: '18d8+18',
        ability_scores: { strength: 10, dexterity: 14, constitution: 12, intelligence: 20, wisdom: 15, charisma: 16 },
        saving_throws: { intelligence: 9, wisdom: 6 },
        skill_bonuses: { arcana: 13, history: 13 },
        passive_perception: 12,
        languages: { as_string: 'any six languages', data: [] },
        resistances_and_immunities: { damage_resistances_display: 'damage from spells' },
        traits: [{ name: 'Magic Resistance', desc: 'Advantage on saves against spells.' }]
      },
      {
        name: 'Adult Red Dragon',
        type: { name: 'Dragon', key: 'dragon' },
        size: { name: 'Huge', key: 'huge' },
        challenge_rating: 17,
        speed: { walk: 40, climb: 40, fly: 80, unit: 'feet' },
        armor_class: 19,
        hit_points: 256,
        ability_scores: { strength: 27, dexterity: 10, constitution: 25, intelligence: 16, wisdom: 13, charisma: 21 },
        actions: [
          { name: 'Wing Attack', desc: 'Beats its wings.', action_type: 'LEGENDARY_ACTION', order_in_statblock: 2, legendary_action_cost: 2 },
          { name: 'Tail', desc: 'Melee Weapon Attack: +14 to hit.', action_type: 'ACTION', order_in_statblock: 3 }
        ]
      }
    ]
  }));
  const [v2Wolf, v2Owl, v2Archmage, v2Dragon] = v2Creatures.records.map(r => r.entry);
  assert.equal(v2Wolf.creatureType, 'Medium beast (CR 1/4)');
  assert.equal(v2Wolf.ac, 13);
  assert.equal(v2Wolf.hpMax, 11);
  assert.equal(v2Wolf.speed, '40 ft');
  assert.equal(v2Wolf.skills, 'Perception +3, Stealth +4');
  assert.equal(v2Wolf.senses, 'Passive Perception 13');
  assert.ok(v2Wolf.traits.includes('**Pack Tactics.**'));
  assert.ok(v2Wolf.traits.includes('### Actions'));
  assert.equal(v2Owl.creatureType, 'Tiny beast (CR 0)');
  assert.equal(v2Owl.speed, '5 ft, fly 60 ft');
  assert.equal(v2Owl.senses, 'darkvision 120 ft., Passive Perception 13');
  assert.ok(v2Archmage.traits.includes('**Saving Throws:** INT +9, WIS +6'));
  assert.ok(v2Archmage.traits.includes('**Damage Resistances:** damage from spells'));
  assert.ok(v2Archmage.traits.includes('**Languages:** any six languages'));
  assert.ok(v2Dragon.traits.includes('### Actions'));
  assert.ok(v2Dragon.traits.includes('### Legendary Actions'));
  assert.ok(v2Dragon.traits.includes('**Wing Attack (Costs 2 Actions).**'));

  // Standalone unwrapped and paginated Open5e v2 creature auto-detection (no wrapper hint)
  const v2WolfObj = {
    name: 'Wolf',
    type: { name: 'Beast', key: 'beast' },
    size: { name: 'Medium', key: 'medium' },
    challenge_rating: 0.25,
    speed: { walk: 40, unit: 'feet' },
    armor_class: 13,
    armor_detail: 'natural armor',
    hit_points: 11,
    hit_dice: '2d8+2',
    ability_scores: { strength: 12, dexterity: 15, constitution: 12, intelligence: 3, wisdom: 12, charisma: 6 },
    saving_throws: {},
    skill_bonuses: { perception: 3, stealth: 4 },
    passive_perception: 13,
    traits: [{ name: 'Pack Tactics', desc: 'Advantage when an ally is within 5 ft.' }],
    actions: [{ name: 'Bite', desc: 'Melee Weapon Attack: +4 to hit.', action_type: 'ACTION', order_in_statblock: 0 }]
  };
  const v2WolfStandalone = api.parseSourceDataInput(JSON.stringify(v2WolfObj));
  assert.equal(v2WolfStandalone.records[0].kind, 'creature');
  assert.equal(v2WolfStandalone.records[0].entry.creatureType, 'Medium beast (CR 1/4)');
  const v2CreaturesPaginated = api.parseSourceDataInput(JSON.stringify({ count: 1, next: null, previous: null, results: [v2WolfObj] }));
  assert.equal(v2CreaturesPaginated.records.length, 1);
  assert.equal(v2CreaturesPaginated.records[0].kind, 'creature');
  assert.equal(v2CreaturesPaginated.records[0].entry.name, 'Wolf');

  const v1Wolf = api.parseSourceDataInput(JSON.stringify({
    name: 'Dire Wolf',
    size: 'Large',
    type: 'Beast',
    armor_class: 14,
    armor_desc: 'natural armor',
    hit_points: 37,
    hit_dice: '5d10+10',
    speed: { walk: 50 },
    strength: 17,
    dexterity: 15,
    constitution: 15,
    intelligence: 3,
    wisdom: 12,
    charisma: 7,
    skills: { perception: 3, stealth: 4 },
    senses: 'passive Perception 13',
    challenge_rating: '1',
    special_abilities: [{ name: 'Pack Tactics', desc: 'Advantage when an ally is adjacent.' }],
    actions: [{ name: 'Bite', desc: 'Melee Weapon Attack: +5 to hit.' }]
  }));
  assert.equal(v1Wolf.records[0].kind, 'creature');
  assert.equal(v1Wolf.records[0].entry.creatureType, 'Large beast (CR 1)');
  assert.equal(v1Wolf.records[0].entry.abilities.str, 17);
  assert.equal(v1Wolf.records[0].entry.skills, 'Perception +3, Stealth +4');
  assert.equal(v1Wolf.records[0].entry.senses, 'passive Perception 13');
  assert.ok(v1Wolf.records[0].entry.traits.includes('**Pack Tactics.**'));
  assert.ok(v1Wolf.records[0].entry.traits.includes('**Bite.**'));
});

await test('3x3 cross-format SRD 5.1 import matrix: standalone auto-detection and .5echar round-trip', () => {
  const cases = [
    // Structured 5e JSON (spell, item, Wild Shape creature)
    {
      label: 'Structured spell (Identify)',
      expectedKind: 'spell',
      payload: {
        name: 'Identify',
        source: 'SRD',
        level: 1,
        school: 'D',
        meta: { ritual: true },
        time: [{ number: 1, unit: 'minute' }],
        range: { type: 'point', distance: { type: 'touch' } },
        components: { v: true, s: true, m: { text: 'a pearl worth at least 100 gp and an owl feather', cost: 10000 } },
        duration: [{ type: 'instant' }],
        entries: ['Choose one object that you must touch throughout the casting of the spell.']
      }
    },
    {
      label: 'Structured item (Bag of Holding)',
      expectedKind: 'item',
      payload: {
        name: 'Bag of Holding',
        source: 'SRD',
        wondrous: true,
        rarity: 'uncommon',
        weight: 15,
        entries: ['This bag can hold up to 500 pounds, not exceeding a volume of 64 cubic feet.']
      }
    },
    {
      label: 'Structured creature (Dire Wolf - Wild Shape)',
      expectedKind: 'creature',
      role: 'Wild Shape',
      payload: {
        name: 'Dire Wolf',
        source: 'SRD',
        size: ['L'],
        type: 'beast',
        ac: [{ ac: 14, from: ['natural armor'] }],
        hp: { average: 37, formula: '5d10 + 10' },
        speed: { walk: 50 },
        str: 17, dex: 15, con: 15, int: 3, wis: 12, cha: 7,
        skill: { perception: '+3', stealth: '+4' },
        passive: 13,
        cr: '1',
        trait: [{ name: 'Pack Tactics', entries: ["Advantage if at least one of the wolf's allies is within 5 ft."] }],
        action: [{ name: 'Bite', entries: ['{@atk mw} {@hit 5} to hit, reach 5 ft. {@h}10 ({@damage 2d6 + 3}) piercing damage.'] }]
      }
    },
    // Open5e v1 JSON (spell, item, Familiar creature)
    {
      label: 'Open5e v1 spell (Revivify)',
      expectedKind: 'spell',
      payload: {
        name: 'Revivify',
        level: '3rd-level',
        level_int: 3,
        school: 'Conjuration',
        casting_time: '1 action',
        range: 'Touch',
        components: 'V, S, M',
        material: 'Diamonds worth 300gp, which the spell consumes.',
        ritual: 'no',
        concentration: 'no',
        duration: 'Instantaneous',
        desc: 'You touch a creature that has died within the last minute.'
      }
    },
    {
      label: 'Open5e v1 item (Longsword)',
      expectedKind: 'item',
      payload: {
        name: 'Longsword',
        category: 'Martial Melee Weapons',
        cost: '15 gp',
        damage_dice: '1d8',
        damage_type: 'slashing',
        weight: '3 lb.',
        properties: ['versatile (1d10)']
      }
    },
    {
      label: 'Open5e v1 creature (Owl - Familiar)',
      expectedKind: 'creature',
      role: 'Familiar',
      payload: {
        name: 'Owl',
        size: 'Tiny',
        type: 'Beast',
        armor_class: 11,
        hit_points: 1,
        hit_dice: '1d4-1',
        speed: { walk: 5, fly: 60 },
        strength: 3, dexterity: 13, constitution: 8, intelligence: 2, wisdom: 12, charisma: 7,
        skills: { perception: 3, stealth: 3 },
        senses: 'darkvision 120 ft., passive Perception 13',
        challenge_rating: '0',
        special_abilities: [{ name: 'Flyby', desc: "The owl doesn't provoke opportunity attacks when it flies out of an enemy's reach." }]
      }
    },
    // Open5e v2 JSON (spell, item, Companion creature)
    {
      label: 'Open5e v2 spell (Fireball)',
      expectedKind: 'spell',
      payload: {
        key: 'srd_fireball',
        name: 'Fireball',
        level: 3,
        school: { name: 'Evocation', key: 'evocation' },
        casting_time: 'action',
        range_text: '150 feet',
        verbal: true,
        somatic: true,
        material: true,
        material_specified: 'A tiny ball of bat guano and sulfur.',
        duration: 'instantaneous',
        concentration: false,
        ritual: false,
        desc: 'A bright streak flashes from your pointing finger to a point you choose within range.',
        higher_level: 'When you cast this spell using a spell slot of 4th level or higher, the damage increases by 1d6 for each slot level above 3rd.'
      }
    },
    {
      label: 'Open5e v2 item (Potion of Healing)',
      expectedKind: 'item',
      payload: {
        name: 'Potion of Healing',
        desc: 'You regain hit points when you drink this potion.',
        category: { name: 'Potion', key: 'potion' },
        rarity: { name: 'Common', key: 'common' },
        weight: '0.500',
        cost: '50.00',
        requires_attunement: false
      }
    },
    {
      label: 'Open5e v2 creature (Wolf - Companion)',
      expectedKind: 'creature',
      role: 'Companion',
      payload: {
        name: 'Wolf',
        type: { name: 'Beast', key: 'beast' },
        size: { name: 'Medium', key: 'medium' },
        challenge_rating: 0.25,
        speed: { walk: 40, unit: 'feet' },
        armor_class: 13,
        armor_detail: 'natural armor',
        hit_points: 11,
        hit_dice: '2d8+2',
        ability_scores: { strength: 12, dexterity: 15, constitution: 12, intelligence: 3, wisdom: 12, charisma: 6 },
        skill_bonuses: { perception: 3, stealth: 4 },
        passive_perception: 13,
        traits: [{ name: 'Pack Tactics', desc: 'Advantage when an ally is within 5 ft.' }]
      }
    }
  ];

  const char = api.createDefaultCharacter({ name: 'Matrix Hero' });
  const expectedSpells = [];
  const expectedItems = [];
  const expectedCompanions = [];

  for (const tc of cases) {
    const parsed = api.parseSourceDataInput(JSON.stringify(tc.payload));
    assert.equal(parsed.records.length, 1, `${tc.label}: expected 1 parsed record`);
    const rec = parsed.records[0];
    assert.equal(rec.kind, tc.expectedKind, `${tc.label}: unexpected auto-detected kind`);
    if (rec.kind === 'spell') {
      char.spellcasting.levels[String(rec.level)].spells.push(rec.entry);
      expectedSpells.push({ level: String(rec.level), entry: rec.entry });
    } else if (rec.kind === 'item') {
      const item = { ...rec.entry, id: api.makeUniqueItemId(char.inventory.items) };
      char.inventory.items.push(item);
      expectedItems.push(item);
    } else {
      const comp = api.normalizeCompanionEntry({
        ...rec.entry,
        id: api.makeUniqueCompanionId(char.companions),
        kind: tc.role
      });
      char.companions.push(comp);
      expectedCompanions.push(comp);
    }
  }

  assert.equal(expectedSpells.length, 3);
  assert.equal(expectedItems.length, 3);
  assert.equal(expectedCompanions.length, 3);

  const savedJson = JSON.stringify(api.serializeEnvelope(char, null));
  const reloaded = api.parseAndLoadJsonText(savedJson).character;

  assert.deepEqual(reloaded.spellcasting.levels['1'].spells, [expectedSpells[0].entry]);
  assert.deepEqual(reloaded.spellcasting.levels['3'].spells, [expectedSpells[1].entry, expectedSpells[2].entry]);
  assert.equal(reloaded.spellcasting.levels['1'].spells[0].materialCost, '100 gp');
  assert.equal(reloaded.spellcasting.levels['1'].spells[0].materialConsumed, false);
  assert.equal(reloaded.spellcasting.levels['3'].spells[0].materialCost, '300 gp');
  assert.equal(reloaded.spellcasting.levels['3'].spells[0].materialConsumed, true);
  assert.deepEqual(reloaded.inventory.items, expectedItems);
  assert.deepEqual(reloaded.inventory.items.map(i => [i.name, i.weight, i.value]), [
    ['Bag of Holding', 15, ''],
    ['Longsword', 3, '15 gp'],
    ['Potion of Healing', 0.5, '50 gp']
  ]);
  assert.deepEqual(reloaded.companions, expectedCompanions);
  assert.deepEqual(reloaded.companions.map(c => [c.name, c.kind, c.ac, c.hpMax]), [
    ['Dire Wolf', 'Wild Shape', 14, 37],
    ['Owl', 'Familiar', 11, 1],
    ['Wolf', 'Companion', 13, 11]
  ]);
});

await test('Modal background scroll lock and overscroll containment', () => {
  const modalsCss = fs.readFileSync(path.join(rootDir, 'src', 'styles', 'modals.css'), 'utf8');
  assert.match(modalsCss, /body\.modal-open\s*\{[^}]*overflow:\s*hidden/);
  assert.match(modalsCss, /\.dropbox-modal-backdrop\s*\{[^}]*overscroll-behavior:\s*contain/);
  assert.match(modalsCss, /\.status-modal-body\s*\{[^}]*overscroll-behavior:\s*contain/);

  const coreSrc = fs.readFileSync(path.join(rootDir, 'src', 'js', 'ui', 'core.js'), 'utf8');
  const rememberBlock = coreSrc.slice(coreSrc.indexOf('function rememberAndFocusModal('), coreSrc.indexOf('function restoreModalFocus('));
  const restoreBlock = coreSrc.slice(coreSrc.indexOf('function restoreModalFocus('));
  assert.ok(rememberBlock.includes('syncModalScrollLock()'), 'rememberAndFocusModal must call syncModalScrollLock()');
  assert.ok(restoreBlock.includes('syncModalScrollLock()'), 'restoreModalFocus must call syncModalScrollLock()');
});

await test('Blank entry predicates identify untouched defaults and detect any user edit', () => {
  // Spell
  const blankSpell = { name: '', prepared: false, school: '', castingTime: '', range: '', components: '', duration: '', materialCost: '', materialConsumed: false, ritual: false, concentration: false, description: '' };
  assert.equal(api.isBlankSpellEntry(blankSpell), true);
  assert.equal(api.isBlankSpellEntry({ ...blankSpell, name: 'Light' }), false);
  assert.equal(api.isBlankSpellEntry({ ...blankSpell, prepared: true }), false);
  assert.equal(api.isBlankSpellEntry({ ...blankSpell, ritual: true }), false);
  assert.equal(api.isBlankSpellEntry({ ...blankSpell, materialConsumed: true }), false);
  assert.equal(api.isBlankSpellEntry({ ...blankSpell, description: 'Glows.' }), false);

  // Inventory item
  const blankItem = { id: 'item_1', name: '', quantity: 1, weight: null, category: 'Gear', equipped: false, attuned: false, value: '', notes: '' };
  assert.equal(api.isBlankInventoryItem(blankItem), true);
  assert.equal(api.isBlankInventoryItem({ ...blankItem, name: 'Rope' }), false);
  assert.equal(api.isBlankInventoryItem({ ...blankItem, quantity: 2 }), false);
  assert.equal(api.isBlankInventoryItem({ ...blankItem, weight: 5 }), false);
  assert.equal(api.isBlankInventoryItem({ ...blankItem, category: 'Weapon' }), false);
  assert.equal(api.isBlankInventoryItem({ ...blankItem, equipped: true }), false);
  assert.equal(api.isBlankInventoryItem({ ...blankItem, value: '1 gp' }), false);

  // Companion
  const blankComp = api.normalizeCompanionEntry({ id: 'cmp_1', name: '', kind: 'Companion', hpCurrent: 10, hpMax: 10 });
  assert.equal(api.isBlankCompanionEntry(blankComp), true);
  assert.equal(api.isBlankCompanionEntry({ ...blankComp, name: 'Owl' }), false);
  assert.equal(api.isBlankCompanionEntry({ ...blankComp, kind: 'Familiar' }), false);
  assert.equal(api.isBlankCompanionEntry({ ...blankComp, ac: 11 }), false);
  assert.equal(api.isBlankCompanionEntry({ ...blankComp, abilities: { ...blankComp.abilities, dex: 13 } }), false);
  assert.equal(api.isBlankCompanionEntry({ ...blankComp, traits: 'Keen Sight' }), false);

  // Note (ignores auto-populated date)
  const blankNote = { id: 'note_1', title: '', tag: '', date: '2026-12-23', body: '' };
  assert.equal(api.isBlankNoteEntry(blankNote), true);
  assert.equal(api.isBlankNoteEntry({ ...blankNote, title: 'Session 1' }), false);
  assert.equal(api.isBlankNoteEntry({ ...blankNote, tag: 'NPC' }), false);
  assert.equal(api.isBlankNoteEntry({ ...blankNote, body: 'Met Barthen.' }), false);

  // Attack
  assert.equal(api.isBlankAttackEntry({ name: '', atkBonus: '', damageType: '' }), true);
  assert.equal(api.isBlankAttackEntry({ name: 'Dagger', atkBonus: '', damageType: '' }), false);
  assert.equal(api.isBlankAttackEntry({ name: '', atkBonus: '+4', damageType: '' }), false);

  // Resource
  const blankRes = { id: 'res_1', name: '', current: 1, max: 1, resetOn: 'long', display: 'pips' };
  assert.equal(api.isBlankResourceEntry(blankRes), true);
  assert.equal(api.isBlankResourceEntry({ ...blankRes, name: 'Ki' }), false);
  assert.equal(api.isBlankResourceEntry({ ...blankRes, max: 2, current: 2 }), false);
  assert.equal(api.isBlankResourceEntry({ ...blankRes, resetOn: 'short' }), false);

  // Modifier
  const blankMod = { id: 'mod_1', label: '', enabled: true, target: 'ac', mode: 'add', value: 1 };
  assert.equal(api.isBlankModifierEntry(blankMod), true);
  assert.equal(api.isBlankModifierEntry({ ...blankMod, label: 'Ring' }), false);
  assert.equal(api.isBlankModifierEntry({ ...blankMod, target: 'init' }), false);
  assert.equal(api.isBlankModifierEntry({ ...blankMod, mode: 'set' }), false);
  assert.equal(api.isBlankModifierEntry({ ...blankMod, value: 2 }), false);

  // Class
  assert.equal(api.isBlankClassEntry({ name: '', level: 1 }), true);
  assert.equal(api.isBlankClassEntry({ name: 'Fighter', level: 1 }), false);
  assert.equal(api.isBlankClassEntry({ name: '', level: 2 }), false);
});

console.log(`\nAll ${passed} tests passed.`);
