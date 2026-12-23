import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import * as workerModule from '../src/worker.js';
import { generateReadableSignupCode, generateRecoveryCode, normalizeSignupCode, RECOVERY_WORD_COUNT } from '../src/crypto.js';
import { SIGNUP_WORDS, SIGNUP_WORD_COUNT } from '../src/signup-words.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(__dirname, '..', 'migrations');
const migrationSqls = fs.readdirSync(migrationsDir)
  .filter(f => f.endsWith('.sql'))
  .sort()
  .map(f => fs.readFileSync(path.join(migrationsDir, f), 'utf8'));

function createMockD1({ migrations = migrationSqls } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  for (const sql of migrations) db.exec(sql);

  return {
    prepare(sql) {
      let args = [];
      const execRun = () => {
        const info = db.prepare(sql).run(...args);
        return { success: true, meta: { changes: Number(info.changes || 0) } };
      };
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
          return execRun();
        },
        _execRun: execRun
      };
      return stmt;
    },
    async batch(stmts) {
      db.exec('BEGIN');
      try {
        const out = stmts.map(s => s._execRun());
        db.exec('COMMIT');
        return out;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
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

async function req(env, method, pathName, { token = '', body = undefined, origin = 'https://nick-kraus.github.io', ip = '203.0.113.10' } = {}) {
  const headers = new Headers();
  if (origin) headers.set('Origin', origin);
  if (ip) headers.set('CF-Connecting-IP', ip);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  let rawBody;
  if (body !== undefined) {
    headers.set('Content-Type', 'application/json');
    rawBody = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await workerModule.default.fetch(new Request(`https://sync.example.workers.dev${pathName}`, {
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

test('worker entrypoint only exports default fetch handler', () => {
  assert.deepEqual(Object.keys(workerModule), ['default']);
  assert.equal(typeof workerModule.default?.fetch, 'function');
});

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

test('health, admin setup, login, logout, rate limiting, and CORS preflight', async () => {
  const env = makeEnv();

  const preflight = await req(env, 'OPTIONS', '/api/health', { origin: 'https://nick-kraus.github.io' });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), 'https://nick-kraus.github.io');

  const blockedCors = await req(env, 'GET', '/api/health', { origin: 'https://evil.example' });
  assert.equal(blockedCors.status, 200);
  assert.equal(blockedCors.headers.get('Access-Control-Allow-Origin'), null);

  const h1 = await req(env, 'GET', '/api/health');
  assert.equal(h1.status, 200);
  assert.deepEqual(h1.json, { ok: true, initialized: false, signupsEnabled: false, apiVersion: 2 });

  const shortPass = await req(env, 'POST', '/api/setup', { body: { username: 'admin', passphrase: 'short' } });
  assert.equal(shortPass.status, 400);

  const setup = await req(env, 'POST', '/api/setup', {
    body: { username: 'admin', displayName: 'Server Boss', passphrase: 'correct-horse-battery' }
  });
  assert.equal(setup.status, 201);
  assert.equal(setup.json.role, 'admin');
  assert.equal(setup.json.user.username, 'admin');
  assert.ok(setup.json.token.length > 20);

  const h2 = await req(env, 'GET', '/api/health');
  assert.equal(h2.json.initialized, true);
  assert.equal(h2.json.signupsEnabled, true);

  const dupSetup = await req(env, 'POST', '/api/setup', { body: { username: 'admin2', passphrase: 'another-long-password' } });
  assert.equal(dupSetup.status, 409);

  const badLogin = await req(env, 'POST', '/api/auth/login', { body: { username: 'admin', passphrase: 'wrong-password' } });
  assert.equal(badLogin.status, 401);

  const goodLogin = await req(env, 'POST', '/api/auth/login', { body: { username: 'ADMIN', passphrase: 'correct-horse-battery' } });
  assert.equal(goodLogin.status, 200);
  assert.equal(goodLogin.json.role, 'admin');
  const sessionTok = goodLogin.json.token;

  // Real server-side logout revokes the session token immediately
  const logoutRes = await req(env, 'POST', '/api/auth/logout', { token: sessionTok });
  assert.equal(logoutRes.status, 200);
  assert.equal((await req(env, 'GET', '/api/me', { token: sessionTok })).status, 401);

  // Rate limiting locks out after 10 failures
  for (let i = 0; i < 10; i++) {
    const r = await req(env, 'POST', '/api/auth/login', {
      ip: '198.51.100.55',
      body: { username: 'nobody', passphrase: 'wrong-password' }
    });
    assert.equal(r.status, 401);
  }
  const locked = await req(env, 'POST', '/api/auth/login', {
    ip: '198.51.100.55',
    body: { username: 'nobody', passphrase: 'wrong-password' }
  });
  assert.equal(locked.status, 429);
  assert.ok(locked.json.retryAfterSec > 0);
});

test('DM signup codes, cross-DM campaign isolation, quotas, and kill switch', async () => {
  const env = makeEnv();
  const setup = await req(env, 'POST', '/api/setup', {
    body: { username: 'admin', passphrase: 'admin-password-123' }
  });
  const adminToken = setup.json.token;

  // Validate curated word list entropy and format
  assert.equal(SIGNUP_WORDS.length, 1024);
  assert.equal(new Set(SIGNUP_WORDS).size, 1024);
  assert.ok(SIGNUP_WORDS.every(w => /^[a-z]{3,7}$/.test(w)));
  assert.ok(SIGNUP_WORD_COUNT * Math.log2(SIGNUP_WORDS.length) >= 40);
  const sampleCode = generateReadableSignupCode();
  const sampleWords = sampleCode.split('-');
  assert.equal(sampleWords.length, SIGNUP_WORD_COUNT);
  assert.ok(sampleWords.every(w => SIGNUP_WORDS.includes(w)));
  assert.equal(normalizeSignupCode(sampleCode.replace(/-/g, ' ').toUpperCase()), normalizeSignupCode(sampleCode));

  // Create a 2-use signup code and a single-use code to revoke
  const scRes = await req(env, 'POST', '/api/admin/signup-codes', {
    token: adminToken,
    body: { label: 'Friends', maxUses: 2 }
  });
  assert.equal(scRes.status, 201);
  const signupCode = scRes.json.signupCode.code;
  const scWords = signupCode.split('-');
  assert.equal(scWords.length, 4);
  assert.ok(scWords.every(w => SIGNUP_WORDS.includes(w)));
  assert.equal(scRes.json.signupCode.codeHint, `${scWords[0]}-…-${scWords[3]}`);

  const revCodeRes = await req(env, 'POST', '/api/admin/signup-codes', {
    token: adminToken,
    body: { label: 'Temp', maxUses: 1 }
  });
  await req(env, 'DELETE', `/api/admin/signup-codes/${revCodeRes.json.signupCode.id}`, { token: adminToken });
  const badCodeReg = await req(env, 'POST', '/api/auth/register', {
    body: { signupCode: revCodeRes.json.signupCode.code, username: 'blocked_user', passphrase: 'password-1234' }
  });
  assert.equal(badCodeReg.status, 403);

  // Register Alice (with lowercase/no-dash code normalization) and Bob (spaces & mixed case)
  const aliceReg = await req(env, 'POST', '/api/auth/register', {
    body: { signupCode: signupCode.toLowerCase().replace(/-/g, ''), username: 'dm_alice', displayName: 'Alice', passphrase: 'alice-password-123' }
  });
  assert.equal(aliceReg.status, 201);
  assert.equal(aliceReg.json.role, 'dm');
  const aliceToken = aliceReg.json.token;

  // Duplicate username does NOT consume the remaining use
  const dupUser = await req(env, 'POST', '/api/auth/register', {
    body: { signupCode, username: 'DM_ALICE', passphrase: 'another-password-123' }
  });
  assert.equal(dupUser.status, 409);

  const bobReg = await req(env, 'POST', '/api/auth/register', {
    body: { signupCode: signupCode.replace(/-/g, ' ').toUpperCase(), username: 'dm_bob', displayName: 'Bob', passphrase: 'bob-password-123' }
  });
  assert.equal(bobReg.status, 201);
  const bobToken = bobReg.json.token;

  // 3rd use of 2-use code fails
  const thirdReg = await req(env, 'POST', '/api/auth/register', {
    body: { signupCode, username: 'dm_carol', passphrase: 'carol-password-123' }
  });
  assert.equal(thirdReg.status, 403);

  // Unlimited code blocked when admin disables signups globally
  const unlimRes = await req(env, 'POST', '/api/admin/signup-codes', {
    token: adminToken,
    body: { label: 'Open', maxUses: null }
  });
  await req(env, 'PATCH', '/api/admin/settings', { token: adminToken, body: { signupsEnabled: false } });
  const pausedReg = await req(env, 'POST', '/api/auth/register', {
    body: { signupCode: unlimRes.json.signupCode.code, username: 'dm_dan', passphrase: 'dan-password-123' }
  });
  assert.equal(pausedReg.status, 403);

  // Alice and Bob each create their own campaign
  const cmpARes = await req(env, 'POST', '/api/campaigns', { token: aliceToken, body: { name: 'Alice World' } });
  const cmpBRes = await req(env, 'POST', '/api/campaigns', { token: bobToken, body: { name: 'Bob World' } });
  assert.equal(cmpARes.status, 201);
  assert.equal(cmpBRes.status, 201);
  const cmpAId = cmpARes.json.campaign.id;
  const cmpBId = cmpBRes.json.campaign.id;

  const charARes = await req(env, 'POST', `/api/campaigns/${cmpAId}/characters`, {
    token: aliceToken,
    body: { payload: sampleEnvelope('Lyra', 'P1', 30, 40) }
  });
  const charAId = charARes.json.character.id;
  const joinBRes = await req(env, 'POST', `/api/campaigns/${cmpBId}/invites`, {
    token: bobToken,
    body: { role: 'join', label: 'Bob Join' }
  });
  assert.equal(joinBRes.status, 201);

  // Alice sees ONLY Alice World
  const aliceList = await req(env, 'GET', '/api/campaigns', { token: aliceToken });
  assert.deepEqual(aliceList.json.campaigns.map(c => c.id), [cmpAId]);

  // Strict cross-DM isolation (403 on every Bob/Admin action)
  assert.equal((await req(env, 'GET', '/api/admin/overview', { token: aliceToken })).status, 403);
  assert.equal((await req(env, 'PATCH', `/api/campaigns/${cmpBId}`, { token: aliceToken, body: { name: 'Steal' } })).status, 403);
  assert.equal((await req(env, 'DELETE', `/api/campaigns/${cmpBId}`, { token: aliceToken })).status, 403);
  assert.equal((await req(env, 'GET', `/api/campaigns/${cmpBId}/characters`, { token: aliceToken })).status, 403);
  assert.equal((await req(env, 'GET', `/api/campaigns/${cmpBId}/invites`, { token: aliceToken })).status, 403);
  assert.equal((await req(env, 'POST', `/api/campaigns/${cmpAId}/invites`, { token: aliceToken, body: { role: 'dm' } })).status, 403);
  assert.equal((await req(env, 'DELETE', `/api/invites/${joinBRes.json.invite.id}`, { token: aliceToken })).status, 403);
  assert.equal((await req(env, 'GET', `/api/characters/${charAId}`, { token: bobToken })).status, 403);
  assert.equal((await req(env, 'PUT', `/api/characters/${charAId}`, { token: bobToken, body: { expectedVersion: 1, payload: sampleEnvelope('X', 'Y') } })).status, 403);
  assert.equal((await req(env, 'DELETE', `/api/characters/${charAId}`, { token: bobToken })).status, 403);

  // Per-DM campaign quota (max 10)
  for (let i = 2; i <= 10; i++) {
    const r = await req(env, 'POST', '/api/campaigns', { token: aliceToken, body: { name: `Alice #${i}` } });
    assert.equal(r.status, 201);
  }
  const overQuota = await req(env, 'POST', '/api/campaigns', { token: aliceToken, body: { name: 'Alice #11' } });
  assert.equal(overQuota.status, 403);

  // Owning DM can delete their own campaign
  assert.equal((await req(env, 'DELETE', `/api/campaigns/${cmpAId}`, { token: aliceToken })).status, 200);
});

test('admin user management, password reset tokens, player join, visibility, and 409 conflicts', async () => {
  const env = makeEnv();
  const setup = await req(env, 'POST', '/api/setup', {
    body: { username: 'admin', passphrase: 'admin-password-123' }
  });
  const adminToken = setup.json.token;
  const adminUserId = setup.json.user.id;

  const sc = (await req(env, 'POST', '/api/admin/signup-codes', { token: adminToken, body: { label: 'DM' } })).json.signupCode.code;
  const dmReg = await req(env, 'POST', '/api/auth/register', {
    body: { signupCode: sc, username: 'dm_one', displayName: 'DM One', passphrase: 'old-password-123' }
  });
  const dmId = dmReg.json.user.id;
  const dmOldTok = dmReg.json.token;

  // Admin cannot disable or delete themselves
  assert.equal((await req(env, 'PATCH', `/api/admin/users/${adminUserId}`, { token: adminToken, body: { disabled: true } })).status, 400);
  assert.equal((await req(env, 'DELETE', `/api/admin/users/${adminUserId}`, { token: adminToken })).status, 400);

  // Password reset token is rejected as normal Bearer auth, resets password, and revokes old sessions
  const resetReq = await req(env, 'POST', `/api/admin/users/${dmId}/reset-token`, { token: adminToken });
  assert.equal(resetReq.status, 201);
  const resetTok = resetReq.json.reset.token;
  assert.equal((await req(env, 'GET', '/api/me', { token: resetTok })).status, 401);

  const resetDo = await req(env, 'POST', '/api/auth/reset', {
    body: { token: resetTok, passphrase: 'new-password-456' }
  });
  assert.equal(resetDo.status, 200);
  const dmNewTok = resetDo.json.token;
  assert.equal((await req(env, 'GET', '/api/me', { token: dmOldTok })).status, 401);
  assert.equal((await req(env, 'GET', '/api/me', { token: dmNewTok })).status, 200);
  assert.equal((await req(env, 'POST', '/api/auth/reset', { body: { token: resetTok, passphrase: 'third-password-789' } })).status, 401);
  assert.equal((await req(env, 'POST', '/api/auth/login', { body: { username: 'dm_one', passphrase: 'old-password-123' } })).status, 401);
  assert.equal((await req(env, 'POST', '/api/auth/login', { body: { username: 'dm_one', passphrase: 'new-password-456' } })).status, 200);

  // Zero-account player join, visibility modes, viewer, optimistic locking, and 1 MB cap
  const cmpId = (await req(env, 'POST', '/api/campaigns', {
    token: dmNewTok,
    body: { name: 'Lost Mine', partyVisibility: 'full', allowPlayerCreate: true }
  })).json.campaign.id;
  const thorinId = (await req(env, 'POST', `/api/campaigns/${cmpId}/characters`, {
    token: dmNewTok,
    body: { payload: sampleEnvelope('Thorin', 'DM', 25, 32) }
  })).json.character.id;
  const joinInv = await req(env, 'POST', `/api/campaigns/${cmpId}/invites`, {
    token: dmNewTok,
    body: { role: 'join', label: 'Party Join' }
  });
  const joinToken = joinInv.json.invite.token;
  const joinRes = await req(env, 'POST', `/api/campaigns/${cmpId}/characters`, {
    token: joinToken,
    body: { payload: sampleEnvelope('Lyra', 'Alice', 38, 42) }
  });
  assert.equal(joinRes.status, 201);
  const lyraId = joinRes.json.character.id;
  const aliceToken = joinRes.json.playerToken;

  assert.equal((await req(env, 'GET', `/api/characters/${thorinId}`, { token: aliceToken })).json.canEdit, false);
  assert.equal((await req(env, 'PUT', `/api/characters/${thorinId}`, { token: aliceToken, body: { expectedVersion: 1, payload: sampleEnvelope('Hack', 'X') } })).status, 403);
  assert.equal((await req(env, 'PUT', `/api/characters/${lyraId}`, { token: aliceToken, body: { expectedVersion: 1, payload: sampleEnvelope('Lyra', 'Alice', 20, 42) } })).json.version, 2);
  assert.equal((await req(env, 'PUT', `/api/characters/${lyraId}`, { token: aliceToken, body: { expectedVersion: 1, payload: sampleEnvelope('Lyra', 'Alice', 5, 42) } })).status, 409);

  await req(env, 'PATCH', `/api/campaigns/${cmpId}`, { token: dmNewTok, body: { partyVisibility: 'summary' } });
  assert.equal((await req(env, 'GET', `/api/characters/${thorinId}`, { token: aliceToken })).status, 403);
  await req(env, 'PATCH', `/api/campaigns/${cmpId}`, { token: dmNewTok, body: { partyVisibility: 'none' } });
  assert.equal((await req(env, 'GET', `/api/campaigns/${cmpId}/characters`, { token: aliceToken })).json.characters.length, 1);

  const viewerTok = (await req(env, 'POST', `/api/campaigns/${cmpId}/invites`, { token: dmNewTok, body: { role: 'viewer' } })).json.invite.token;
  assert.equal((await req(env, 'GET', `/api/characters/${lyraId}`, { token: viewerTok })).json.canEdit, false);
  assert.equal((await req(env, 'PUT', `/api/characters/${lyraId}`, { token: viewerTok, body: { expectedVersion: 2, payload: sampleEnvelope('X', 'Y') } })).status, 403);

  const hugePayload = JSON.stringify({ payload: sampleEnvelope('Big', 'X'), pad: 'x'.repeat(1024 * 1024 + 100) });
  assert.equal((await req(env, 'POST', `/api/campaigns/${cmpId}/characters`, { token: dmNewTok, body: hugePayload })).status, 413);

  // Admin overview reports all entities accurately
  const ov = await req(env, 'GET', '/api/admin/overview', { token: adminToken });
  assert.equal(ov.status, 200);
  assert.equal(ov.json.stats.userCount, 2);
  assert.equal(ov.json.stats.campaignCount, 1);
  assert.equal(ov.json.stats.characterCount, 2);

  // Disable DM revokes active sessions and blocks login; re-enable restores login
  assert.equal((await req(env, 'PATCH', `/api/admin/users/${dmId}`, { token: adminToken, body: { disabled: true } })).status, 200);
  assert.equal((await req(env, 'GET', '/api/me', { token: dmNewTok })).status, 401);
  assert.equal((await req(env, 'POST', '/api/auth/login', { body: { username: 'dm_one', passphrase: 'new-password-456' } })).status, 403);
  assert.equal((await req(env, 'PATCH', `/api/admin/users/${dmId}`, { token: adminToken, body: { disabled: false } })).status, 200);
  assert.equal((await req(env, 'POST', '/api/auth/login', { body: { username: 'dm_one', passphrase: 'new-password-456' } })).status, 200);

  // Deleting user cascades their campaigns and characters
  assert.equal((await req(env, 'DELETE', `/api/admin/users/${dmId}`, { token: adminToken })).status, 200);
  const ovAfterDel = await req(env, 'GET', '/api/admin/overview', { token: adminToken });
  assert.equal(ovAfterDel.json.stats.userCount, 1);
  assert.equal(ovAfterDel.json.stats.campaignCount, 0);
  assert.equal(ovAfterDel.json.stats.characterCount, 0);
});

test('one-time 8-word recovery codes: issue, redeem with rotation, revoke old sessions, and regenerate', async () => {
  assert.equal(RECOVERY_WORD_COUNT, 8);
  assert.ok(RECOVERY_WORD_COUNT * Math.log2(SIGNUP_WORDS.length) >= 80);
  const gen = generateRecoveryCode();
  const genWords = gen.split('-');
  assert.equal(genWords.length, 8);
  assert.ok(genWords.every(w => SIGNUP_WORDS.includes(w)));

  const env = makeEnv();
  const setup = await req(env, 'POST', '/api/setup', {
    body: { username: 'admin', passphrase: 'admin-password-123' }
  });
  assert.equal(setup.status, 201);
  const adminRecovery = setup.json.recoveryCode;
  assert.equal(adminRecovery.split('-').length, 8);
  assert.equal(setup.json.user.recovery_code_hash, undefined);

  const sc = (await req(env, 'POST', '/api/admin/signup-codes', {
    token: setup.json.token,
    body: { label: 'DM' }
  })).json.signupCode.code;
  const dmReg = await req(env, 'POST', '/api/auth/register', {
    body: { signupCode: sc, username: 'dm_rec', passphrase: 'first-password-123' }
  });
  assert.equal(dmReg.status, 201);
  const firstRecovery = dmReg.json.recoveryCode;
  assert.equal(firstRecovery.split('-').length, 8);
  const firstTok = dmReg.json.token;

  // Wrong recovery code fails without consuming real code
  const badTry = await req(env, 'POST', '/api/auth/reset', {
    body: { username: 'dm_rec', recoveryCode: generateRecoveryCode(), passphrase: 'second-password-123' }
  });
  assert.equal(badTry.status, 401);

  // Redeem with spaces & mixed case -> rotates recovery code and revokes old session
  const redeem = await req(env, 'POST', '/api/auth/reset', {
    body: {
      username: 'DM_REC',
      recoveryCode: firstRecovery.replace(/-/g, ' ').toUpperCase(),
      passphrase: 'second-password-123'
    }
  });
  assert.equal(redeem.status, 200);
  const secondRecovery = redeem.json.recoveryCode;
  assert.equal(secondRecovery.split('-').length, 8);
  assert.notEqual(secondRecovery, firstRecovery);
  assert.equal((await req(env, 'GET', '/api/me', { token: firstTok })).status, 401);
  assert.equal((await req(env, 'GET', '/api/me', { token: redeem.json.token })).status, 200);
  assert.equal((await req(env, 'POST', '/api/auth/login', { body: { username: 'dm_rec', passphrase: 'first-password-123' } })).status, 401);
  assert.equal((await req(env, 'POST', '/api/auth/login', { body: { username: 'dm_rec', passphrase: 'second-password-123' } })).status, 200);

  // Old recovery code is rejected after use
  assert.equal((await req(env, 'POST', '/api/auth/reset', {
    body: { username: 'dm_rec', recoveryCode: firstRecovery, passphrase: 'third-password-123' }
  })).status, 401);

  // Regenerating recovery code requires current passphrase and invalidates the previous code
  assert.equal((await req(env, 'POST', '/api/auth/recovery-code', {
    token: redeem.json.token,
    body: { passphrase: 'wrong-password-123' }
  })).status, 401);
  const regen = await req(env, 'POST', '/api/auth/recovery-code', {
    token: redeem.json.token,
    body: { passphrase: 'second-password-123' }
  });
  assert.equal(regen.status, 200);
  const thirdRecovery = regen.json.recoveryCode;
  assert.equal(thirdRecovery.split('-').length, 8);
  assert.equal((await req(env, 'POST', '/api/auth/reset', {
    body: { username: 'dm_rec', recoveryCode: secondRecovery, passphrase: 'third-password-123' }
  })).status, 401);
  assert.equal((await req(env, 'POST', '/api/auth/reset', {
    body: { username: 'dm_rec', recoveryCode: thirdRecovery, passphrase: 'third-password-123' }
  })).status, 200);
});

test('auto-initializes schema on empty D1 and upgrades 0001-only DB without manual migrations', async () => {
  // 1. Brand-new empty database
  const emptyEnv = {
    DB: createMockD1({ migrations: [] }),
    ALLOWED_ORIGINS: 'https://nick-kraus.github.io,http://localhost:8000'
  };
  const h = await req(emptyEnv, 'GET', '/api/health');
  assert.equal(h.status, 200);
  assert.deepEqual(h.json, { ok: true, initialized: false, signupsEnabled: false, apiVersion: 2 });

  const setup = await req(emptyEnv, 'POST', '/api/setup', {
    body: { username: 'admin', displayName: 'Fresh Boss', passphrase: 'fresh-password-123' }
  });
  assert.equal(setup.status, 201);
  assert.ok(setup.json.token);
  assert.equal(setup.json.recoveryCode.split('-').length, 8);

  // 2. Database with only 0001_init.sql (missing users.recovery_code_hash)
  const legacyEnv = {
    DB: createMockD1({ migrations: [migrationSqls[0]] }),
    ALLOWED_ORIGINS: 'https://nick-kraus.github.io,http://localhost:8000'
  };
  const legacySetup = await req(legacyEnv, 'POST', '/api/setup', {
    body: { username: 'admin', displayName: 'Legacy Boss', passphrase: 'legacy-password-123' }
  });
  assert.equal(legacySetup.status, 201);
  assert.equal(legacySetup.json.recoveryCode.split('-').length, 8);

  const reset = await req(legacyEnv, 'POST', '/api/auth/reset', {
    body: {
      username: 'admin',
      recoveryCode: legacySetup.json.recoveryCode,
      passphrase: 'legacy-password-456'
    }
  });
  assert.equal(reset.status, 200);
  assert.equal(reset.json.recoveryCode.split('-').length, 8);
});

test('Wave 1 security: d1_migrations seeding, atomic setup/reset races, rate-limit pruning, and portrait sanitization', async () => {
  // 1. ensureSchema seeds d1_migrations and re-applying 0001_init.sql succeeds safely
  const emptyDb = createMockD1({ migrations: [] });
  const emptyEnv = { DB: emptyDb, ALLOWED_ORIGINS: 'https://nick-kraus.github.io,http://localhost:8000' };
  assert.equal((await req(emptyEnv, 'GET', '/api/health')).status, 200);
  const migRows = await emptyDb.prepare(`SELECT name FROM "d1_migrations" ORDER BY name`).all();
  assert.deepEqual(migRows.results.map(r => r.name), ['0001_init.sql', '0002_recovery_codes.sql']);
  for (const stmt of migrationSqls[0].split(';').map(s => s.trim()).filter(Boolean)) {
    await emptyDb.prepare(stmt).run();
  }

  // 2. Concurrent POST /api/setup yields exactly one 201 and one 409, with a single admin user
  const [s1, s2] = await Promise.all([
    req(emptyEnv, 'POST', '/api/setup', { body: { username: 'admin1', passphrase: 'setup-password-111' } }),
    req(emptyEnv, 'POST', '/api/setup', { body: { username: 'admin2', passphrase: 'setup-password-222' } })
  ]);
  assert.deepEqual([s1.status, s2.status].sort((a, b) => a - b), [201, 409]);
  const adminWinner = s1.status === 201 ? s1 : s2;
  const userCountRow = await emptyDb.prepare(`SELECT COUNT(*) AS c FROM users`).first();
  assert.equal(userCountRow.c, 1);
  const adminToken = adminWinner.json.token;

  // 3. Create DM and test admin reset-link recovery rotation + concurrent reuse rejection
  const sc = await req(emptyEnv, 'POST', '/api/admin/signup-codes', {
    token: adminToken,
    body: { label: 'Race DM', maxUses: 1 }
  });
  const dmReg = await req(emptyEnv, 'POST', '/api/auth/register', {
    body: { username: 'race_dm', passphrase: 'dm-password-111', signupCode: sc.json.signupCode.code }
  });
  assert.equal(dmReg.status, 201);
  const oldRec = dmReg.json.recoveryCode;
  const dmId = dmReg.json.user.id;

  const issued = await req(emptyEnv, 'POST', `/api/admin/users/${dmId}/reset-token`, { token: adminToken });
  assert.equal(issued.status, 201);
  const resetTok = issued.json.reset.token;

  const [r1, r2] = await Promise.all([
    req(emptyEnv, 'POST', '/api/auth/reset', { body: { token: resetTok, passphrase: 'dm-password-222' } }),
    req(emptyEnv, 'POST', '/api/auth/reset', { body: { token: resetTok, passphrase: 'dm-password-333' } })
  ]);
  assert.deepEqual([r1.status, r2.status].sort((a, b) => a - b), [200, 401]);
  const resetWinner = r1.status === 200 ? r1 : r2;
  const winnerPass = r1.status === 200 ? 'dm-password-222' : 'dm-password-333';
  const rotatedRec = resetWinner.json.recoveryCode;
  assert.equal(rotatedRec.split('-').length, 8);
  assert.notEqual(rotatedRec, oldRec);
  assert.equal((await req(emptyEnv, 'POST', '/api/auth/reset', {
    body: { username: 'race_dm', recoveryCode: oldRec, passphrase: 'dm-password-444' }
  })).status, 401);
  assert.equal((await req(emptyEnv, 'POST', '/api/auth/reset', {
    body: { username: 'race_dm', recoveryCode: rotatedRec, passphrase: 'dm-password-444' }
  })).status, 200);
  assert.equal((await req(emptyEnv, 'POST', '/api/auth/login', {
    body: { username: 'race_dm', passphrase: winnerPass }
  })).status, 401);

  // 4. recordAuthFailure locks out after 10 failures and prunes expired rows
  const staleTime = Date.now() - (20 * 60 * 1000);
  await emptyDb.prepare(
    `INSERT INTO auth_attempts (key, count, window_start, locked_until) VALUES ('ip:stale-test', 3, ?, 0)`
  ).bind(staleTime).run();
  for (let i = 0; i < 10; i++) {
    const bad = await req(emptyEnv, 'POST', '/api/auth/login', {
      ip: '198.51.100.42',
      body: { username: 'lockout_user', passphrase: 'wrong-password' }
    });
    assert.equal(bad.status, 401);
  }
  const locked = await req(emptyEnv, 'POST', '/api/auth/login', {
    ip: '198.51.100.42',
    body: { username: 'lockout_user', passphrase: 'dm-password-444' }
  });
  assert.equal(locked.status, 429);
  const staleCheck = await emptyDb.prepare(`SELECT key FROM auth_attempts WHERE key = 'ip:stale-test'`).first();
  assert.equal(staleCheck, null);

  // 5. extractSummary strips https:// and SVG portraits while preserving PNG base64 data URLs
  const cmpId = (await req(emptyEnv, 'POST', '/api/campaigns', {
    token: adminToken,
    body: { name: 'Sanitize Test' }
  })).json.campaign.id;
  const withBadPortrait = env => {
    const p = sampleEnvelope('Hero', 'P');
    p.character.details = { portrait: env };
    return p;
  };
  const cHttps = await req(emptyEnv, 'POST', `/api/campaigns/${cmpId}/characters`, {
    token: adminToken,
    body: { payload: withBadPortrait('https://evil.example/track.png') }
  });
  assert.equal(cHttps.json.character.summary.portrait, '');
  const cSvg = await req(emptyEnv, 'POST', `/api/campaigns/${cmpId}/characters`, {
    token: adminToken,
    body: { payload: withBadPortrait('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=') }
  });
  assert.equal(cSvg.json.character.summary.portrait, '');
  const validPng = 'data:image/png;base64,iVBORw0KGgo=';
  const cPng = await req(emptyEnv, 'POST', `/api/campaigns/${cmpId}/characters`, {
    token: adminToken,
    body: { payload: withBadPortrait(validPng) }
  });
  assert.equal(cPng.json.character.summary.portrait, validPng);

  // 6. Malformed percent-encoded route params return 400 instead of 500
  const badCmp = await req(emptyEnv, 'PATCH', '/api/campaigns/%E0%A4%A', {
    token: adminToken,
    body: { name: 'Bad' }
  });
  assert.equal(badCmp.status, 400);
  const badInv = await req(emptyEnv, 'DELETE', '/api/invites/%E0%A4%A', {
    token: adminToken
  });
  assert.equal(badInv.status, 400);
});
