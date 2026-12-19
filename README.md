# 5echar

A single-file HTML character sheet for D&D 5e (2014) that reads and writes versioned `.5echar` JSON files with no backend, build step, or external dependencies.

Live copy: https://nick-kraus.github.io/5echar/

## Why this exists

Fillable PDF character sheets are fragile, viewers handle form updates inconsistently and often drop edits when you save. Most online character sheets lock basic features behind accounts and paid subscriptions, or tie your data to a single browser. `5echar` keeps your character in a plain versioned file on disk and runs offline out of one `index.html`.

## Quickstart

Open `index.html` in a browser, or use the hosted page above. From the hosted page, use Menu -> **Download Offline App** to save a standalone `5echar.html` copy. Click **Load Sample Character (Lyra Vance)** on the start screen to try every feature against an SRD 5.1 character (`samples/lyra-vance.5echar`).

Run a local dev server on `http://localhost:8000/` (needed for testing Dropbox sign-in locally):

```sh
node scripts/dev-server.mjs
```

Run the regression suite (Node.js required; not needed for use):

```sh
node tests/verify.mjs
```

## Usage

- **Tabs**: `Stats & Combat` (Page 1), `Bio & Details` (Page 2), `Spellcasting` (Page 3), `Companions` (Page 4), and `Notes` (Page 5).
- **Saving**: `Ctrl+S` / `Cmd+S` overwrites the opened `.5echar` file in place when the File System Access API is available, and downloads a `.5echar` copy otherwise. Legacy `.json` exports still open.
- **Shortcuts**: `Ctrl+S` save, `Ctrl+Z` / `Ctrl+Y` (or `Ctrl+Shift+Z`) undo/redo up to 50 steps outside text inputs, `D` toggle dice drawer, `M` toggle global modifiers, `ArrowLeft`/`ArrowRight` switch focused tabs, `Escape` close popovers and modals.
- **Markdown**: Multi-line fields and Notes use single-line live preview (only the active line shows raw syntax). Supports headings, emphasis, lists, clickable `- [ ]` / `- [x]` checklists, `[[Note Title]]` internal links, and Menu -> **Export Notes (.zip)** to download all notes as a zipped folder of `.md` files.
- **Sharing**: Menu -> **Share...** packs the character into a `#s=` deflate-compressed URL fragment (using the hosted GitHub Pages URL when run from `file://`) or opens the native file share sheet when supported.
- **Dropbox sync**: Menu -> **Dropbox...** (or **Open from Dropbox** on the start screen) connects via OAuth 2.0 PKCE to your isolated `/Apps/5echar/` folder on HTTPS or `http://localhost:8000/`. Once linked, `Ctrl+S` overwrites the Dropbox file directly in any browser.
- **Google Drive sync**: Menu -> **Google Drive...** (or **Open from Google Drive** on the start screen) connects via Google Identity Services (`drive.file` scope) to a `5echar` folder in your Drive on HTTPS or `http://localhost:8000/`. Once linked, `Ctrl+S` overwrites the Drive file directly in any browser.
- **Printing**: `Ctrl+P` outputs Pages 1–3 on US Letter portrait sheets and appends Companions and Notes only when non-empty.
- **In-app guide**: Menu -> **How to Use & Guide** documents automatic calculations, dice formulas, rests, and Markdown syntax.
- **File format (`schemaVersion: 11`)**: Canonical inputs only; derived stats and active Global Modifiers recalculate on load. Older `v1`–`v10` saves migrate forward automatically, and unrecognized keys or newer schema versions survive round-trips intact.
- **Sample sync**: `index.html` embeds a minified copy of `samples/lyra-vance.5echar` inside `<script id="embeddedSampleData">` for offline start-screen loading. `tests/verify.mjs` fails if the two drift.

## Known Issues / Caveats

- **In-place saving is Chromium-only**: Firefox, Safari, and most mobile browsers do not expose `showOpenFilePicker`/`showSaveFilePicker`, so Save falls back to downloading a new file.
- **Refresh state is tab-scoped**: Refresh survival uses `sessionStorage` plus an `IndexedDB` file-handle pointer (no persistent browser database). Closing the tab drops unsaved session state, and Chromium prompts to reconnect the file handle after a browser restart.
- **Share links drop images**: Embedded portrait and organization symbol images are stripped from `#s=` URLs to keep links manageable; use **Download Copy** or native **Share File** to keep images.
- **Print edge cases**: Designed for US Letter portrait. Very long 3-class headers or 3-die Hit Dice strings (such as `2d10 + 5d6 + 2d8`) clip slightly inside their Page 1 boxes.
- **Cloud sync requires HTTPS or localhost**: Dropbox and Google Drive sign-in cannot run from `file://`. Dropbox refresh tokens stay remembered in `IndexedDB` until you click **Disconnect**; Google Drive issues 1-hour tokens cached in `IndexedDB` (reconnect in one click after expiry). Character sheets are never stored in browser storage.
- **Scope gaps**: Targets D&D 5e (2014) only. OneDrive sync, structured inventory/encumbrance tracking, and guided level-up are not implemented yet.
