import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { handleRequest } from '../src/worker.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationSql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '0001_init.sql'), 'utf8');

function createMockD1() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(migrationSql);

  return {
    prepare(sql) {
      let args = [];
      const stmt = {
        bind(...params) {
          args = params;
          return stmt;
        },
        async first() {
          const row = db.prepare(sql).get(...args);
          return row === undefined ? null : row;
        },
        async all() {
          const results = db.prepare(sql).all(...args);
          return { results, success: true };
        },
        async run() {
          const info = db.prepare(sql).run(...args);
          return { success: true, meta: { changes: Number(info.changes || 0) } };
        }
      };
      return stmt;
    }
  };
}

function makeEnv(extra = {}) {
  return {
    DB: createMockD1(),
    ALLOWED_ORIGINS: 'https://nick-kraus.github.io,http://localhost:8000',
    ...extra
  };
}

async function req(env, method, pathName, { token = '', body = undefined, origin = 'https://nick-kraus.github.io' } = {}) {
  const headers = new Headers();
  if (origin) headers.set('Origin', origin);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  let rawBody;
  if (body !== undefined) {
    headers.set('Content-Type', 'application/json');
    rawBody = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await handleRequest(new Request(`https://sync.example.workers.dev${pathName}`, {
    method,
    headers,
    body: rawBody
  }), env);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, json, text };
}

function sampleEnvelope(name, playerName, hpCur = 30, hpMax = 40) {
  return {
    format: 'dnd5e-character-sheet',
    schemaVersion: 12,
    appVersion: '1.12.0',
    savedAt: '2026-12-20T00:00:00.000Z',
    character: {
      name,
      playerName,
      classes: [{ name: 'Fighter', level: 4 }],
      abilities: { str: 16, dex: 12, con: 14, int: 10, wis: 10, cha: 10 },
      combat: { ac: 17, hpCurrent: hpCur, hpMax, hpTemp: 0, speed: '30 ft' },
      skills: { perception: 1 },
      status: { exhaustion: 0, conditions: ['Poisoned'], concentration: '' },
      spellcasting: { className: '', ability: 'int', cantrips: [], levels: {} }
    }
  };
}

test('health, setup, double-setup rejection, DM login, and CORS preflight', async () => {
  const env = makeEnv();

  const preflight = await req(env, 'OPTIONS', '/api/health', { origin: 'https://nick-kraus.github.io' });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), 'https://nick-kraus.github.io');

  const blockedCors = await req(env, 'GET', '/api/health', { origin: 'https://evil.example' });
  assert.equal(blockedCors.status, 200);
  assert.equal(blockedCors.headers.get('Access-Control-Allow-Origin'), null);

  const h1 = await req(env, 'GET', '/api/health');
  assert.equal(h1.status, 200);
  assert.deepEqual(h1.json, { ok: true, initialized: false, apiVersion: 1 });

  const shortPass = await req(env, 'POST', '/api/setup', { body: { passphrase: 'short' } });
  assert.equal(shortPass.status, 400);

  const setup = await req(env, 'POST', '/api/setup', { body: { passphrase: 'correct-horse-battery' } });
  assert.equal(setup.status, 201);
  assert.equal(setup.json.role, 'dm');
  assert.ok(setup.json.token.length > 20);

  const h2 = await req(env, 'GET', '/api/health');
  assert.equal(h2.json.initialized, true);

  const dupSetup = await req(env, 'POST', '/api/setup', { body: { passphrase: 'another-long-password' } });
  assert.equal(dupSetup.status, 409);

  const badLogin = await req(env, 'POST', '/api/auth/dm', { body: { passphrase: 'wrong-password' } });
  assert.equal(badLogin.status, 401);

  const goodLogin = await req(env, 'POST', '/api/auth/dm', { body: { passphrase: 'correct-horse-battery' } });
  assert.equal(goodLogin.status, 200);
  assert.equal(goodLogin.json.role, 'dm');
});

test('campaign join flow, visibility modes (full/summary/none), viewer, optimistic locking, and revocation', async () => {
  const env = makeEnv();
  const setup = await req(env, 'POST', '/api/setup', { body: { passphrase: 'dm-secret-passphrase' } });
  const dmToken = setup.json.token;

  // Create campaign (default full visibility, allowPlayerCreate true)
  const cmpRes = await req(env, 'POST', '/api/campaigns', {
    token: dmToken,
    body: { name: 'Lost Mine', partyVisibility: 'full', allowPlayerCreate: true }
  });
  assert.equal(cmpRes.status, 201);
  const cmpId = cmpRes.json.campaign.id;

  // DM adds NPC / starter character
  const dmCharRes = await req(env, 'POST', `/api/campaigns/${cmpId}/characters`, {
    token: dmToken,
    body: { payload: sampleEnvelope('Thorin', 'DM', 25, 32) }
  });
  assert.equal(dmCharRes.status, 201);
  const thorinId = dmCharRes.json.character.id;

  // DM creates campaign join link
  const joinInv = await req(env, 'POST', `/api/campaigns/${cmpId}/invites`, {
    token: dmToken,
    body: { role: 'join', label: 'Party Join' }
  });
  assert.equal(joinInv.status, 201);
  const joinToken = joinInv.json.invite.token;

  // Player joins using join token with an already-made character -> receives scoped playerToken
  const joinRes = await req(env, 'POST', `/api/campaigns/${cmpId}/characters`, {
    token: joinToken,
    body: { payload: sampleEnvelope('Lyra', 'Alice', 38, 42) }
  });
  assert.equal(joinRes.status, 201);
  const lyraId = joinRes.json.character.id;
  const aliceToken = joinRes.json.playerToken;
  assert.ok(aliceToken && aliceToken !== joinToken);

  // Alice can see Thorin's full sheet when partyVisibility is 'full', read-only
  const aliceSeesThorin = await req(env, 'GET', `/api/characters/${thorinId}`, { token: aliceToken });
  assert.equal(aliceSeesThorin.status, 200);
  assert.equal(aliceSeesThorin.json.canEdit, false);

  // Alice cannot edit Thorin
  const aliceEditThorin = await req(env, 'PUT', `/api/characters/${thorinId}`, {
    token: aliceToken,
    body: { expectedVersion: 1, payload: sampleEnvelope('Thorin Hacked', 'Alice') }
  });
  assert.equal(aliceEditThorin.status, 403);

  // Alice updates her own character successfully (v1 -> v2)
  const aliceSave = await req(env, 'PUT', `/api/characters/${lyraId}`, {
    token: aliceToken,
    body: { expectedVersion: 1, payload: sampleEnvelope('Lyra', 'Alice', 20, 42) }
  });
  assert.equal(aliceSave.status, 200);
  assert.equal(aliceSave.json.version, 2);

  // Stale expectedVersion triggers 409 Conflict
  const staleSave = await req(env, 'PUT', `/api/characters/${lyraId}`, {
    token: aliceToken,
    body: { expectedVersion: 1, payload: sampleEnvelope('Lyra', 'Alice', 5, 42) }
  });
  assert.equal(staleSave.status, 409);
  assert.equal(staleSave.json.currentVersion, 2);

  // DM switches visibility to 'summary' -> Alice sees Thorin in list, cannot open full sheet
  await req(env, 'PATCH', `/api/campaigns/${cmpId}`, {
    token: dmToken,
    body: { partyVisibility: 'summary' }
  });
  const listSummary = await req(env, 'GET', `/api/campaigns/${cmpId}/characters`, { token: aliceToken });
  assert.equal(listSummary.json.characters.length, 2);
  const thorinEntry = listSummary.json.characters.find(c => c.id === thorinId);
  assert.equal(thorinEntry.canViewSheet, false);
  const blockedFull = await req(env, 'GET', `/api/characters/${thorinId}`, { token: aliceToken });
  assert.equal(blockedFull.status, 403);

  // DM switches visibility to 'none' -> Alice only sees her own sheet
  await req(env, 'PATCH', `/api/campaigns/${cmpId}`, {
    token: dmToken,
    body: { partyVisibility: 'none' }
  });
  const listNone = await req(env, 'GET', `/api/campaigns/${cmpId}/characters`, { token: aliceToken });
  assert.equal(listNone.json.characters.length, 1);
  assert.equal(listNone.json.characters[0].id, lyraId);

  // DM creates read-only viewer link
  const viewerInv = await req(env, 'POST', `/api/campaigns/${cmpId}/invites`, {
    token: dmToken,
    body: { role: 'viewer', label: 'Spectator' }
  });
  const viewerToken = viewerInv.json.invite.token;
  const viewerGet = await req(env, 'GET', `/api/characters/${lyraId}`, { token: viewerToken });
  assert.equal(viewerGet.status, 200);
  assert.equal(viewerGet.json.canEdit, false);
  const viewerPut = await req(env, 'PUT', `/api/characters/${lyraId}`, {
    token: viewerToken,
    body: { expectedVersion: 2, payload: sampleEnvelope('Lyra', 'Alice', 1, 42) }
  });
  assert.equal(viewerPut.status, 403);

  // Revoke join token -> immediately denied
  const revRes = await req(env, 'DELETE', `/api/invites/${joinInv.json.invite.id}`, { token: dmToken });
  assert.equal(revRes.status, 200);
  const afterRev = await req(env, 'GET', '/api/me', { token: joinToken });
  assert.equal(afterRev.status, 401);

  // Oversized payload > 1 MB rejected with 413
  const hugePayload = JSON.stringify({ payload: sampleEnvelope('Big', 'X'), pad: 'x'.repeat(1024 * 1024 + 100) });
  const tooBig = await req(env, 'POST', `/api/campaigns/${cmpId}/characters`, {
    token: dmToken,
    body: hugePayload
  });
  assert.equal(tooBig.status, 413);
});
