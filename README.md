# 5echar

A D&D 5e (2014) character sheet web app that reads and writes versioned `.5echar` JSON files with no backend, accounts, or runtime dependencies.

Live copy: https://nick-kraus.github.io/5echar/

## Why this exists

Fillable PDF character sheets are fragile, viewers handle form updates inconsistently and often drop edits when you save. Most online character sheets lock basic features behind accounts and paid subscriptions, or tie your data to a single browser. `5echar` keeps your character in a plain versioned file on disk and builds a standalone offline `5echar.html` alongside the hosted site.

## Quickstart

Run the local dev server against the unbuilt modular `src/` files on `http://localhost:8000/` (needed for testing Dropbox and Google Drive sign-in locally):

```sh
npm run dev
```

Build the minified GitHub Pages site (`dist/`) and standalone single-file offline bundle (`dist/5echar.html`):

```sh
npm ci
npm run build
npm run test:build
```

Run unit and static checks:

```sh
npm test
```

Containerized build/dev via Docker:

```sh
docker build -t 5echar .
docker run --rm -v "$(pwd)/dist:/app/dist" 5echar
docker run --rm -p 8000:8000 5echar npm run dev
```

## Campaign Server (Optional Self-Hosted Sync)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/nick-kraus/5echar)

For live online party sync, deploy your own free Cloudflare Workers + D1 server in a few clicks (no credit card required). It gives you an admin console, isolated DM accounts via signup codes, and zero-account player invite links; once deployed, paste your `workers.dev` URL on `server.html`. See [sync-server/README.md](sync-server/README.md) or the [Campaign Server Guide](https://nick-kraus.github.io/5echar/server-guide.html) for full setup steps, CLI instructions, and security details.

## Project Layout

- `src/index.html` — Character sheet HTML shell (also built into standalone offline `dist/5echar.html` with hosted links stripped).
- `src/party.html` — Dedicated hosted DM Party Dashboard page (`Local Party Binder` + `Campaign Server`, bookmarkable via `?mode=` and `?c=`).
- `src/server.html` — Dedicated hosted Campaign Server, account login/signup, and admin console (`#overview`, `#users`, `#campaigns`).
- `src/server-guide.html` — Hosted Campaign Server setup, roles, security, and limits guide (built to `dist/server-guide.html`; excluded from offline `5echar.html`).
- `src/styles/` — Split CSS modules (`tokens.css`, `layout.css`, `sheet.css`, `print.css`, `modals.css`, `companions-notes.css`) imported in cascade order by `main.css`.
- `src/js/` — Pure logic modules (`constants.js`, `utils.js`, `markdown.js`, `rules.js`, `notes.js`, `inventory.js`, `reference-import.js`, `campaign-helpers.js`, `model.js`, `derived.js`, `storage.js`, `share.js`, `cloud-helpers.js`), shared `state.js`, and DOM modules under `src/js/ui/`.
- `sync-server/` — Optional zero-dependency Cloudflare Workers + D1 campaign backend (free tier, no credit card, never pauses) for BYOB DM-hosted invite links and live party sync. Excluded from offline `dist/5echar.html`.
- `wrangler.jsonc` — Root Cloudflare Workers config for one-click deployment of `sync-server/` (cloning the full repo).
- `samples/lyra-vance.5echar` — SRD 5.1 sample character (lazy-fetched on the hosted site; omitted from offline `dist/5echar.html`).
- `samples/party/` — Extra repo-only `.5echar` characters for testing multi-character Party View and Campaign Server (not bundled into the web app).
- `scripts/build.mjs` — `esbuild` dual-target pipeline emitting content-hashed `dist/` + Base85-encoded gzip single-file `dist/5echar.html`.
- `scripts/dev-server.mjs` — Zero-dependency HTTP server serving `src/`, `/samples/`, and built `dist/5echar.html`.
- `.github/workflows/deploy.yml` — Runs `npm test`, `npm run build`, and `npm run test:build`, then deploys `dist/` to GitHub Pages on push to `main`.

## Usage

- **Tabs**: `Stats & Combat` (Page 1), `Bio & Details` (Page 2), `Spellcasting` (Page 3), `Equipment` (Page 6 appendix), `Companions` (Page 4), and `Notes` (Page 5).
- **Equipment & optional encumbrance**: Track gear, equipped flags, magic-item attunement (warns above `3`), category/search filters, Markdown item notes, and one-click **Copy to Page 1**. Item weights are optional and stay hidden unless you enable **Track Weight** (`STR × 15 lb` capacity, optional Variant Encumbrance `×5` / `×10`, and optional `50 coins = 1 lb`).
- **Saving**: `Ctrl+S` / `Cmd+S` overwrites the opened `.5echar` file in place when the File System Access API is available, and downloads a `.5echar` copy otherwise. Legacy `.json` exports still open.
- **Offline copy**: Menu -> **Download Offline App** fetches the built standalone `5echar.html` from the hosted site (or re-downloads itself when already running offline from `file://`).
- **Shortcuts**: `Ctrl+S` save, `Ctrl+Z` / `Ctrl+Y` (or `Ctrl+Shift+Z`) undo/redo up to 50 steps outside text inputs, `D` toggle dice drawer, `M` toggle global modifiers, `ArrowLeft`/`ArrowRight` switch focused tabs, `Escape` close popovers and modals.
- **Markdown**: Multi-line fields and Notes use single-line live preview (only the active line shows raw syntax). Supports headings, emphasis, lists, clickable `- [ ]` / `- [x]` checklists, `[[Note Title]]` internal links, and Menu -> **Export Notes (.zip)** to download all notes as a zipped folder of `.md` files.
- **Sharing**: Menu -> **Share...** packs the character into a `#s=` deflate-compressed URL fragment (using the hosted GitHub Pages URL when run from `file://`) or opens the native file share sheet when supported.
- **Dropbox sync** *(hosted site / local dev server only; stripped from offline `5echar.html`)*: Menu -> **Dropbox...** connects via OAuth 2.0 PKCE to your isolated `/Apps/5echar/` folder on HTTPS or `http://localhost:8000/`. Once linked, `Ctrl+S` overwrites the Dropbox file directly in any browser.
- **Google Drive sync** *(hosted site / local dev server only; stripped from offline `5echar.html`)*: Menu -> **Google Drive...** connects via Google Identity Services (`drive.file` scope) to a `5echar` folder in your Drive on HTTPS or `http://localhost:8000/`. Once linked, `Ctrl+S` overwrites the Drive file directly in any browser.
- **DM Party View & Campaign Server** *(hosted site only; stripped from offline `5echar.html`)*: Dedicated bookmarkable pages keep offline use lean. Open `party.html` to drop multiple local `.5echar` files side by side as cards or a sortable table (no server required). For live online play, deploy `sync-server/` to your own free Cloudflare account using the one-click **Deploy to Cloudflare** button above (which clones this repo into your account using root `wrangler.jsonc`) or the `cf` CLI, sign in at `server.html`, and share **DM signup links** from **Users & Signups** so friends register isolated DM accounts and create campaigns. Players need no account and join with a `#server=` **Campaign Join Link**. See `server-guide.html` for setup, security, and limits.
- **Printing**: `Ctrl+P` outputs Pages 1–3 on US Letter portrait sheets and appends Equipment, Companions, and Notes only when non-empty.
- **In-app guide**: Menu -> **How to Use & Guide** documents automatic calculations, dice formulas, rests, and Markdown syntax.
- **Importing spells, items & creatures (JSON)**: Click **Import…** on the Spellcasting, Equipment, or Companions tab (works on both the hosted site and offline `5echar.html`) to paste or drop Open5e (v1 or v2) or structured 5e JSON data. It accepts a single object, an array of objects, a paginated Open5e `results` response, or a grouped object (`spell`, `item`, `baseitem`, `variant`, or `monster` arrays), auto-detects the entry type, previews the converted Markdown, flags duplicates, and supports one-click **Undo**. Example Open5e v2 SRD 5.1 spell:

  ```json
  {
    "key": "srd_fireball",
    "name": "Fireball",
    "level": 3,
    "school": { "name": "Evocation", "key": "evocation" },
    "casting_time": "action",
    "range_text": "150 feet",
    "verbal": true,
    "somatic": true,
    "material": true,
    "material_specified": "A tiny ball of bat guano and sulfur.",
    "duration": "instantaneous",
    "concentration": false,
    "ritual": false,
    "desc": "A bright streak flashes from your pointing finger to a point you choose within range and then blossoms with a low roar into an explosion of flame. Each creature in a 20-foot-radius sphere centered on that point must make a dexterity saving throw. A target takes 8d6 fire damage on a failed save, or half as much damage on a successful one. The fire spreads around corners. It ignites flammable objects in the area that aren't being worn or carried.",
    "higher_level": "When you cast this spell using a spell slot of 4th level or higher, the damage increases by 1d6 for each slot level above 3rd."
  }
  ```

- **File format (`schemaVersion: 12`)**: Canonical inputs only; derived stats and active Global Modifiers recalculate on load. Older `v1`–`v11` saves migrate forward automatically, and unrecognized keys or newer schema versions survive round-trips intact.

## Known Issues / Caveats

- **In-place saving is Chromium-only**: Firefox, Safari, and most mobile browsers do not expose `showOpenFilePicker`/`showSaveFilePicker`, so Save falls back to downloading a new file.
- **Refresh state is tab-scoped**: Refresh survival uses `sessionStorage` plus an `IndexedDB` file-handle pointer (no persistent browser database). Closing the tab drops unsaved session state, and Chromium prompts to reconnect the file handle after a browser restart.
- **Share links drop images**: Embedded portrait and organization symbol images are stripped from `#s=` URLs to keep links manageable; use **Download Copy** or native **Share File** to keep images.
- **Cloud sync requires HTTPS or localhost**: Dropbox and Google Drive sign-in cannot run from `file://`. Dropbox refresh tokens stay remembered in `IndexedDB` until you click **Disconnect**; Google Drive issues 1-hour tokens cached in `IndexedDB` (reconnect in one click after expiry). Character sheets are never stored in browser storage.
- **Scope gaps**: Targets D&D 5e (2014) only. OneDrive sync and guided level-up are not implemented yet.
