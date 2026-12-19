# D&D 5e (2014) Character Sheet — Pages 1 & 2

A single-file, offline-capable, responsive D&D 5e (2014) character sheet styled after Pages 1 & 2 of the official fillable character sheet in a fixed **parchment** theme.

- **No build step or external dependencies.**
- **No `localStorage` or browser storage.** Your versioned `.json` file is the sole source of truth, so you can open the sheet on any browser or device (or host it on GitHub Pages) and keep your character file synced.

## Usage

### Local
Open [`index.html`](index.html) directly in any modern browser.

### GitHub Pages / Static Hosting
Push `index.html` to a GitHub repository and enable **Settings → Pages** serving from the root of your default branch.

### Start Screen & Controls
- **Create New Character**: Enter basic Page 1 info (Name, Class, Level, Race, Background, Player Name, Alignment, HP Max, Speed, and starting Ability Scores) to launch the sheet.
- **Load JSON**: Open an existing `.json` character file (try [`samples/lyra-vance.json`](samples/lyra-vance.json) to explore every Page 1 feature immediately — Expertise, negative modifier, Inspiration, Initiative override, 4 attack rows, Death Saves, all 5 coins, and multi-line notes).
- **Save (`Ctrl+S` / `Cmd+S`)**: Uses the **File System Access API** (the same mechanism draw.io / diagrams.net uses):
  - In **Chrome / Edge / Brave / Opera**, opening a file with **Load JSON** links its file handle so **Save** and **`Ctrl+S`** overwrite that exact file in place (after granting permission). For a brand-new character, the first Save prompts where to save once and links that file for all future saves.
  - In **Firefox / Safari / mobile**, Save automatically falls back to downloading a `.json` file.
- **Download**: Always downloads a separate `.json` backup copy regardless of browser or linked file.
- **Print / PDF**: Prints **both Page 1 and Page 2** as crisp US Letter portrait sheets matching the official fillable PDF, with native-PDF text rendering and equal-height columns.

### Bio & Details (Page 2)
Switch between **Stats & Combat** and **Bio & Details** using the tabs in the top bar:
- **Header**: Synced Character Name + Age, Height, Weight, Eyes, Skin, Hair.
- **Left Column**: Character Appearance (text + optional compressed portrait upload) and Character Backstory.
- **Right Column**: Allies & Organizations (with inset Organization Name & optional compressed Symbol upload), Additional Features & Traits, and Treasure.

### Responsive Layouts
- **Wide / Landscape Desktop** (`≥ 1200px`, landscape): Compact 4-column equal-height layout designed to fit on one screen without scrolling.
- **Standard Landscape** (`900px–1199px`): Classic 3-column equal-height Page 1 layout.
- **Portrait Tablet** (`640px+` portrait / `< 900px`): Horizontally condensed 2-column layout.
- **Mobile** (`< 640px`): Single-column stacked layout with a 3×2 ability grid.
- In every layout, the **Ability Scores strip** matches the exact height from **Inspiration** down to **Skills**, and all columns align flush at the bottom.

### Markdown Live Preview in Text Boxes
All multi-line text boxes (Features & Traits, Equipment, Attacks Notes, Personality, Appearance, Backstory, Allies, Additional Features, and Treasure) support **Obsidian-style Live Preview Markdown**:
- Click any line to edit it — **only the active line shows raw Markdown** while every other line stays formatted.
- Navigate seamlessly with `ArrowUp` / `ArrowDown`, split lines with `Enter` (auto-continues `-`, `*`, `•`, numbered lists, and `>` quotes; press `Enter` on an empty item to exit), merge with `Backspace`/`Delete`, paste multi-line text, and exit preview edit with `Escape` or clicking outside.
- **Headings**: `#`, `##`, `###`, `####`
- **Emphasis**: `**bold**`, `*italic*`, `***bold italic***`, `~~strikethrough~~`, `` `inline code` ``
- **Lists**: `- item`, `* item`, `• item`, and numbered `1. item`
- **Quotes, Rules & Links**: `> quote`, `---`, `[label](https://...)`

Raw Markdown is stored as plain strings inside the JSON save (XSS-escaped before rendering, no schema changes required) and renders formatted in Print / PDF.

### Sheet Auto-Calculations
- **Classes & Levels (Multiclassing)**: Click the **Class & Level** field to open the inline popover and manage one or more `{ name, level }` entries (`Fighter 3 / Wizard 2`). Total level is always derived from the sum.
- **Ability Modifiers**: `floor((score - 10) / 2)`
- **Proficiency Bonus**: `ceil(totalLevel / 4) + 1` (click the badge to set/reset a manual override)
- **Saving Throws**: Binary toggle (`○` None / `●` Proficient)
- **Skills (all 18)**: 3-state cycle (`○` None → `●` Proficient → `★` Expertise)
- **Passive Wisdom (Perception)**: `10 + Perception total`
- **Initiative**: Defaults to `DEX` modifier (click the value to set/reset a manual override)

## Versioned JSON Format (`schemaVersion: 3`)

Only canonical input data is stored (derived modifiers and total level are always recalculated on load and edit):

```json
{
  "format": "dnd5e-character-sheet",
  "schemaVersion": 3,
  "appVersion": "1.3.0",
  "savedAt": "2026-12-18T21:13:31.000Z",
  "character": {
    "classes": [
      { "name": "Fighter", "level": 3 },
      { "name": "Wizard", "level": 2 }
    ],
    "details": { ... },
    ...
  },
  "extensions": {}
}
```

- **Backward compatibility**: `schemaVersion: 1` saves (`className` + `level`) automatically chain through `MIGRATIONS[1]` → `MIGRATIONS[2]` → `v3` (`classes[]` + `details`), and `schemaVersion: 2` saves upgrade cleanly to `v3`. Missing fields backfill via `normalizeCharacter()`.
- **Forward compatibility**: Unrecognized keys at the root, inside `character` / nested objects, inside attack rows, and inside `extensions` are preserved across save/load round-trips. Files with a newer `schemaVersion` display a non-blocking warning and keep their original higher `schemaVersion` when re-saved.

## Automated Tests

A zero-dependency regression test suite lives at [`tests/verify.mjs`](tests/verify.mjs) (not needed for deployment — only `index.html` is deployed):

```powershell
node tests/verify.mjs
```

It verifies offline/no-storage guarantees, DOM ID and print-mirror integrity, responsive layout section coverage (`wide`, `classic`, `portrait`, `mobile`), 5e (2014) stat calculations (including Expertise and `0` overrides), versioned JSON round-trips and forward compatibility, invalid input rejection, and the File System Access API helper flow.
