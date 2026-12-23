# 5echar Campaign Sync Server

A small Cloudflare Worker + D1 SQLite backend for running your own invite-only 5echar campaign server on Cloudflare's free tier. No credit card required, and it doesn't pause when idle.

Full user-facing guide (hosted alongside the app): [server-guide.html](../src/server-guide.html) (published as `/5echar/server-guide.html` on GitHub Pages).

## Deploy options

### Option 1: One-click Deploy to Cloudflare (recommended)
[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/nick-kraus/5echar)

1. Click **Deploy to Cloudflare**, sign in to your free Cloudflare account (skip adding a payment method), and connect GitHub or GitLab so Cloudflare can create your private copy of this repository.
2. Keep the default Worker name (`5echar-sync`), D1 database (`5echar-sync-db`), and `ALLOWED_ORIGINS` (unless you self-host 5echar on another domain), then click **Create and Deploy**.
3. Copy your live `https://....workers.dev` URL, open `server.html`, paste the URL, and click **Check Server** to claim the server as admin.

Cloudflare reads the root `wrangler.jsonc` to provision a D1 database bound to `DB` and runs `npm run deploy` (which deploys the Worker and applies remote D1 migrations). If migrations weren't run separately, `src/schema.js` also creates any missing tables automatically on first request.

### Option 2: Cloudflare `cf` CLI
If you prefer deploying from a terminal, Cloudflare's `cf` 1.0 CLI reads typed config from `cloudflare.config.ts`:
```sh
cd sync-server
npm install
npx cf auth login
npx cf d1 create --name 5echar-sync-db
npx cf d1 migrations apply <DATABASE_ID> --dir migrations
npm run deploy
```

`cf deploy` prints your live URL (`https://5echar-sync.<subdomain>.workers.dev`). Optionally add `id: "<DATABASE_ID>"` inside `bindings.d1(...)` in `cloudflare.config.ts`.

A brand-new `workers.dev` URL can take 1 to 2 minutes to come online after the first deploy while Cloudflare finishes DNS and TLS setup (`Check Server` on `server.html` reports any initial error and retries automatically).

## Local development

Run the real Worker against a local SQLite D1 database (no Cloudflare account required):

```sh
cd sync-server
npm install
npm run db:migrate:local
npm run dev
```

In a second terminal at the repo root, run `npm run dev` to serve the frontend on `http://localhost:8000/`. Open `http://localhost:8000/server.html` and connect to `http://localhost:8787`. Open `localhost`, not `127.0.0.1`, so CORS matches.

If you pulled schema changes and an older local DB fails, wipe `.cloudflare/state` (and any legacy `.wrangler/state`) and re-apply migrations:

```sh
rm -rf .cloudflare/state .wrangler/state
npm run db:migrate:local
```

## First-time setup in 5echar
1. Open `https://nick-kraus.github.io/5echar/` (offline `5echar.html` omits campaign sync).
2. Click **Campaign Server…**, paste your Worker URL, and click **Check Server**.
3. Pick an admin username and passphrase (8+ characters) to claim the server.
4. Go to **Server & Campaigns → Users & Signups** to create single-use or multi-use **DM signup links** (and toggle new signups on or off anytime).
5. Friends open a `#signup=` link, pick a username and passphrase, create their own isolated campaigns, and share zero-account `#server=` player invite links.

## Roles & quotas

| Role | Account | Scope | Key limits |
| --- | --- | --- | --- |
| `admin` | Yes (initial setup) | Whole server | Exempt from campaign/character caps |
| `dm` (account) | Yes (signup code) | Owned campaigns (`owner_user_id`) | Max `10` campaigns/DM, `25` chars/campaign |
| `dm` (scoped link) | No (admin link) | Single campaign | Can't create/delete campaigns or view others |
| `join` | No | Single campaign | Upgrades to `player` after uploading a `.5echar` file |
| `player` | No | Single character | Sees teammates per campaign visibility (`full`, `summary`, `none`) |
| `viewer` | No | Single campaign | Read-only access to Party View and full sheets |

Other limits: `1 MB` max upload per sheet, `45 KB` max portrait inside Party card summaries, `30`-day login sessions, `24`-hour single-use password reset links, and `10` failed auth attempts per `15` minutes (`429`).

## API overview

- `GET /api/health` (public): `{ ok, initialized, signupsEnabled, apiVersion: 2 }`
- `POST /api/setup` (uninitialized only): claim server as `admin`
- `POST /api/auth/register` (rate-limited): create `dm` account with signup code
- `POST /api/auth/login` (rate-limited): username + passphrase sign-in
- `POST /api/auth/logout` (auth): revoke current session token immediately
- `POST /api/auth/reset` (rate-limited): redeem single-use reset token or 8-word one-time recovery code (rotates recovery code and revokes old sessions)
- `POST /api/auth/recovery-code` (auth, rate-limited): verify current passphrase and generate a new 8-word one-time recovery code
- `GET /api/me` (auth): current token/user metadata
- `GET/POST /api/campaigns`, `PATCH/DELETE /api/campaigns/:id`
- `GET/POST /api/campaigns/:id/characters`, `GET/PUT/DELETE /api/characters/:id` (optimistic locking with `409`)
- `GET/POST /api/campaigns/:id/invites`, `DELETE /api/invites/:tokenId`
- Admin-only: `GET /api/admin/overview`, `PATCH /api/admin/settings`, `POST/DELETE /api/admin/signup-codes`, `PATCH/DELETE /api/admin/users/:id`, `POST /api/admin/users/:id/reset-token`

## Security & trust model
- Passphrases use a random 16-byte salt per user and PBKDF2-SHA256 (`100,000` iterations) with constant-time compare. Unknown usernames run a dummy derivation to reduce timing leaks.
- Opaque 256-bit tokens and 8-word one-time recovery codes (80 bits of entropy) are stored only as SHA-256 hashes in D1. `reset` tokens are rejected as Bearer auth.
- Every campaign, character, and invite query checks `owner_user_id` or `campaign_id` server-side. Cross-DM access returns `403`.
- Disabling a user revokes their active sessions immediately. Deleting a user cascades their campaigns and tokens.
- **Trust boundary:** DMs and players are isolated from each other, not from the server admin. Sheets aren't end-to-end encrypted inside D1. Only share a server with people who trust the host, or let others deploy their own copy.

## Configuration
- `ALLOWED_ORIGINS` in `sync-server/cloudflare.config.ts` (for `cf` CLI deploys) and root `wrangler.jsonc` (for one-click Deploy to Cloudflare deploys): comma-separated origins allowed to call your Worker (defaults to `https://nick-kraus.github.io,http://localhost:8000`). Add your own fork URL if you self-host the frontend.
- Don't bind Cloudflare R2 unless you want to add a payment method. Workers + D1 alone run free.

## Backups & updates
Admins can click **Download All Sheets (.zip)** in **Server Overview** on `server.html` to save every `.5echar` sheet organized by campaign folder. DMs can click **Download .zip** in **Campaign & Invites** or on `party.html` to export their own campaign's sheets.

For full database point-in-time recovery, use `npx cf d1 time-travel get-bookmark <DATABASE_ID>` and `restore`. To export a plain SQL dump file, run the bundled Wrangler export script:
```sh
npm run db:export
```
For one-click deployments, sync or pull updates into your connected repository while keeping your `wrangler.jsonc` `database_id` (and any custom `ALLOWED_ORIGINS`), and Cloudflare Workers Builds redeploys and applies new migrations automatically.

To update a `cf` CLI deploy after pulling repo changes, run `npm install`, `npx cf d1 migrations apply <DATABASE_ID> --dir migrations`, and `npm run deploy` inside `sync-server/`.

## Free-tier limits (Workers + D1)
- `100,000` requests/day and `10 ms` CPU/request
- `5,000,000` D1 row reads/day and `100,000` row writes/day
- `500 MB` per D1 database
- Doesn't pause on inactivity

## Tests
Runs the real `src/worker.js` against `migrations/0001_init.sql` using Node's built-in `node:sqlite`:
```sh
npm test
```
