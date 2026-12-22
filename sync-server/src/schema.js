const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS server_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'dm')),
    recovery_code_hash TEXT,
    disabled_at TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS signup_codes (
    id TEXT PRIMARY KEY,
    code_hash TEXT NOT NULL UNIQUE,
    code_hint TEXT NOT NULL DEFAULT '',
    label TEXT NOT NULL DEFAULT '',
    max_uses INTEGER,
    uses_count INTEGER NOT NULL DEFAULT 0,
    created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    revoked_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS campaigns (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    owner_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    party_visibility TEXT NOT NULL DEFAULT 'full' CHECK (party_visibility IN ('full', 'summary', 'none')),
    allow_player_create INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_campaigns_owner ON campaigns(owner_user_id)`,
  `CREATE TABLE IF NOT EXISTS characters (
    id TEXT PRIMARY KEY,
    campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    player_name TEXT NOT NULL DEFAULT '',
    summary_json TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    updated_by TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE INDEX IF NOT EXISTS idx_characters_campaign ON characters(campaign_id)`,
  `CREATE TABLE IF NOT EXISTS tokens (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL CHECK (role IN ('admin', 'dm', 'player', 'join', 'viewer', 'reset')),
    user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    campaign_id TEXT REFERENCES campaigns(id) ON DELETE CASCADE,
    character_id TEXT REFERENCES characters(id) ON DELETE CASCADE,
    label TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    expires_at TEXT,
    revoked_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_tokens_hash ON tokens(token_hash)`,
  `CREATE INDEX IF NOT EXISTS idx_tokens_user ON tokens(user_id)`,
  `CREATE TABLE IF NOT EXISTS auth_attempts (
    key TEXT PRIMARY KEY,
    count INTEGER NOT NULL DEFAULT 0,
    window_start INTEGER NOT NULL,
    locked_until INTEGER NOT NULL DEFAULT 0
  )`
];

const KNOWN_MIGRATIONS = ['0001_init.sql', '0002_recovery_codes.sql'];
const D1_MIGRATIONS_TABLE_DDL = `CREATE TABLE IF NOT EXISTS "d1_migrations"(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE,
  applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
)`;

const schemaReadyByDb = new WeakMap();

async function ensureSchema(db) {
  if (!db) return;
  let promise = schemaReadyByDb.get(db);
  if (!promise) {
    promise = (async () => {
      try {
        const applied = await db.prepare(
          `SELECT name FROM "d1_migrations" WHERE name = ?`
        ).bind('0002_recovery_codes.sql').first();
        if (applied) return;
      } catch {
        // d1_migrations table does not exist yet; proceed with full schema initialization.
      }
      const ddlStmts = [D1_MIGRATIONS_TABLE_DDL, ...SCHEMA_STATEMENTS].map(sql => db.prepare(sql));
      if (typeof db.batch === 'function') {
        await db.batch(ddlStmts);
      } else {
        for (const stmt of ddlStmts) await stmt.run();
      }
      const cols = await db.prepare('PRAGMA table_info(users)').all();
      if (!(cols?.results || []).some(c => c.name === 'recovery_code_hash')) {
        await db.prepare('ALTER TABLE users ADD COLUMN recovery_code_hash TEXT').run();
      }
      const seedStmts = KNOWN_MIGRATIONS.map(name =>
        db.prepare(`INSERT OR IGNORE INTO "d1_migrations" (name) VALUES (?)`).bind(name)
      );
      if (typeof db.batch === 'function') {
        await db.batch(seedStmts);
      } else {
        for (const stmt of seedStmts) await stmt.run();
      }
    })().catch(err => {
      schemaReadyByDb.delete(db);
      throw err;
    });
    schemaReadyByDb.set(db, promise);
  }
  await promise;
}

export { SCHEMA_STATEMENTS, KNOWN_MIGRATIONS, D1_MIGRATIONS_TABLE_DDL, ensureSchema };
