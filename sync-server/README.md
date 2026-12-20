# 5echar Campaign Sync Server

A small Cloudflare Worker + D1 SQLite backend so a DM can host their own campaign server on Cloudflare's free tier (no credit card required, never pauses when idle).

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/nick-kraus/5echar/tree/main/sync-server)

## Deploy options

### Option 1: One-click button
Click **Deploy to Cloudflare** above. Cloudflare clones this folder, creates a D1 database bound to `DB`, runs `migrations/0001_init.sql` via `npm run deploy`, and gives you a `https://5echar-sync.<subdomain>.workers.dev` URL.

*(Note: if Cloudflare's deploy button has trouble cloning a SHA-256 GitHub repository, use Option 2 below.)*

### Option 2: Local Wrangler CLI
```sh
cd sync-server
npm install
npx wrangler login
npx wrangler d1 create 5echar-sync-db
# Paste the returned database_id into wrangler.jsonc
npm run deploy
```

## First-time setup in 5echar
1. Open `https://nick-kraus.github.io/5echar/` (hosted site — offline `5echar.html` omits campaign sync).
2. Click **Campaign Server…** and paste your deployed `*.workers.dev` URL.
3. Choose a DM passphrase (8+ characters) to claim the server.
4. Create a campaign, pick teammate visibility (`Full Sheets`, `Summary Cards Only`, or `Own Sheet Only`), and copy a **Campaign Join Link** to send to players who already made a character.

## Configuration
- `ALLOWED_ORIGINS` in `wrangler.jsonc`: comma-separated origins allowed to call your Worker (defaults to `https://nick-kraus.github.io,http://localhost:8000`). Add your own fork URL if you self-host the frontend.
- Avoid binding Cloudflare R2 unless you want to add a payment method — Workers + D1 alone run without a card.

## Free-tier limits (Workers + D1)
- 100,000 requests/day
- 5,000,000 D1 row reads/day and 100,000 row writes/day
- 500 MB per D1 database (uploads are capped at 1 MB per `.5echar` file)
- Does not pause on inactivity

## Local tests
```sh
npm test
```
