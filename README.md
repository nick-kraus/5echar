# 5echar — D&D 5e (2014) Character Sheet

A single-file, offline-capable, responsive D&D 5e (2014) character sheet styled after all 3 pages of the official fillable character sheet in a fixed **parchment** theme.

- **Hosted sheet:** [https://nick-kraus.github.io/5echar/](https://nick-kraus.github.io/5echar/)

- **No build step or external dependencies.**
- **No permanent browser database (`localStorage` / cookies).** Your versioned **`.5echar`** character file (JSON under the hood; legacy `.json` files still open cleanly) is the sole source of truth across browsers and devices. Tab-scoped `sessionStorage` is used only to keep your open character, unsaved edits, and active tab across a page refresh (cleared when the tab closes), and `IndexedDB` stores only the linked file handle pointer so refreshed tabs can reconnect and check for updated files on disk.

## Usage

### Local
Open [`index.html`](index.html) directly in any modern browser.

### GitHub Pages / Static Hosting
Served directly from the root of `main` at [https://nick-kraus.github.io/5echar/](https://nick-kraus.github.io/5echar/) (enable **Settings → Pages → Branch: `main` / `(root)`**). Shareable links generated from a local `file://` copy automatically use this hosted URL.

### Start Screen & Controls
- **Create New Character**: Enter basic Page 1 info (Name, Class, Level, Race, Background, Player Name, Alignment, HP Max, Speed, and starting Ability Scores) to launch the sheet.
- **Open Character File**: Open an existing `.5echar` (or legacy `.json`) file — or click **Load Sample Character (Lyra Vance)** on the start screen to load the embedded offline copy immediately (saved as an unlinked copy so you never accidentally overwrite [`samples/lyra-vance.5echar`](samples/lyra-vance.5echar)).
- **Dice Roller (`Dice` / `D`)**: Opens a slide-out in-memory roller drawer (hidden in print) with **Disadv / Normal / Adv** toggle, quick `d4`–`d100` buttons, custom formulas (e.g. `2d6+3`, `4d6kh3`, `1d8+1d4-2`), Nat 20 / Nat 1 badges, and a 50-entry session log. Clicking any **Ability modifier** or **d20 icon** (on Saving Throws, Skills, Initiative, Attacks, and Spell Attack Bonus) shows a semi-transparent popup without opening the drawer — while still recording every roll into the Dice Roller history (click the popup to open the full log).
- **Status, Exhaustion & Concentration**: Click the compact **Status** strip under Death Saves to track **Concentration** (also surfaced as a pill in the top bar across all tabs), **Exhaustion (0–6)** with cumulative 5e (2014) penalties, and all **14 SRD 5.1 conditions** with tooltips and an active-effects summary. Non-destructive `½` / `0` badges appear on Speed and HP Max when affected; the strip automatically omits itself from Print / PDF when clear.
- **Class Resources & Limited-Use Counters**: Compact **Resources** panel under Status tracks abilities (Second Wind, Action Surge, Ki, Rage, Sorcery Points, etc.) as clickable **pips** or numeric **− / + counters** with reset tags (`SR`, `LR`, `Dawn`, `Man`). Click **`+ Manage`** to edit, add custom counters, add **SRD 5.1 presets**, or restore all. Automatically omitted from Print / PDF when empty.
- **Short Rest & Long Rest**: Open from the **topbar bed icon** or the **Hit Dice `Rest` link**. **Short Rest** supports rolling or manually entering single/multiclass Hit Dice (adds CON mod, min 0/die), previews HP healing, recharges `SR` resources and **Pact Magic** slots (when tracked), and reminds Wizards of Arcane Recovery. **Long Rest** previews and restores HP, optional Temp HP clear, up to `max(1, floor(totalHD / 2))` Hit Dice, all expended spell & Pact Magic slots, Death Saves, `SR`/`LR` resources, optional Exhaustion `−1`, and optional Concentration end — all in a single Undo step.
- **Combat & QoL Automations**:
  - **Quick HP helper (`±`)**: Damage absorbs **Temp HP first**, prompts a 1-click **Concentration CON save** (`DC max(10, floor(damage / 2))`) when concentrating, offers **Mark Unconscious** at `0 HP`, and resets Death Saves / clears Unconscious when healing from `0 HP` (respects halved HP max at Exhaustion 4+ and non-stacking Temp HP).
  - **Death Save d20 roller**: Auto-applies 5e (2014) outcomes (`1` = +2 fail, `2–9` = +1 fail, `10–19` = +1 success, `20` = regain 1 HP & reset).
  - **Status-aware roll hints & Nat-20 Crit Damage**: Subtle non-blocking reminder notes appear in roll popups and the Dice Drawer when Exhaustion or conditions affect a roll; Nat 20 attacks offer a 1-click **Roll Crit Damage** button that doubles dice only.
  - **XP & Wealth**: XP field tooltip shows next 5e (2014) level threshold (with a `★ LV UP` badge when reached), and the coin stack displays total wealth in **GP** (hidden in print).
- **Undo / Redo (`↶` / `↷`)**: Keeps up to **50** in-memory editing steps (`Ctrl+Z` / `Cmd+Z` to undo, `Ctrl+Y` or `Ctrl+Shift+Z` to redo when not focused inside a text input so native browser text undo continues working normally). Rapid typing groups automatically into one step; discrete toggles and add/remove actions create immediate steps. Undoing back to your last saved state restores the `Saved` indicator.
- **Gear Menu (File)**: Condenses **New Character**, **Open Character…**, **Save** (`Ctrl+S`), **Download Copy**, **Share…**, and **Print / PDF** (`Ctrl+P`) into a single top-right gear dropdown menu once a character is open (leaving **Undo / Redo**, **Dice**, and **Rest** directly accessible on the bar).
- **Share… (Snapshot Link & File Share)**: Generates a compressed URL fragment link (`#s=...` via native `CompressionStream`, zero server required) that opens straight into an unlinked copy on any device (omitting embedded portrait/symbol images). **Copy Link** writes a rich named link alongside the plain URL, with extra **Copy Markdown** and **Copy Raw URL** buttons. When supported by your device, **Share File…** opens the native share sheet (`navigator.share`) to send the full `.5echar` file.
- **Save (`Ctrl+S` / `Cmd+S`)**: Uses the **File System Access API** (the same mechanism draw.io / diagrams.net uses):
  - In **Chrome / Edge / Brave / Opera**, opening a file with **Open Character File** links its file handle so **Save** and **`Ctrl+S`** overwrite that exact file in place (after granting permission). For a brand-new character, the first Save prompts where to save once (defaulting to `.5echar`) and links that file for all future saves.
  - In **Firefox / Safari / mobile**, Save automatically falls back to downloading a `.5echar` file.
- **Download Copy**: Always downloads a separate `.5echar` backup copy regardless of browser or linked file.
- **Print / PDF**: Prints core Pages 1–3 (`Stats & Combat`, `Bio & Details`, `Spellcasting`) as crisp US Letter portrait sheets matching the official fillable PDF, with native-PDF Markdown rendering and equal-height columns, plus optional **Companions** and **Notes** appendix pages automatically when non-empty.

### Bio & Details (Page 2)
Switch between **Stats & Combat**, **Bio & Details**, **Spellcasting**, **Companions**, and **Notes** using the tabs in the top bar:
- **Header**: Synced Character Name + Age, Height, Weight, Eyes, Skin, Hair.
- **Left Column**: Character Appearance (text + optional compressed portrait upload) and Character Backstory.
- **Right Column**: Allies & Organizations (with inset Organization Name & optional compressed Symbol upload), Additional Features & Traits, and Treasure.

### Spellcasting (Page 3)
- **Header**: Spellcasting Class, Spellcasting Ability (`INT` / `WIS` / `CHA`), auto-calculated **Spell Save DC** (`8 + PB + mod`, click to override), and **Spell Attack Bonus** (`PB + mod`, click to override).
- **Search, Filter & Prepared Tracker**: Compact toolbar (hidden in print) fuzzy-filters spells by name, school, components, or material cost (tolerates small typos and multi-word queries), with quick chips (**All**, **Prepared**, **Ritual**, **Conc**) and a clickable **`Prepared: X / Y`** badge (auto-calculates for Wizard/Cleric/Druid/Paladin, including multiclass; click to override or reset).
- **Pact Magic (Warlock)**: Click **`+ Pact Magic`** to track Warlock slot level, total slots, and clickable pips separately from standard spellcasting slots; automatically recharges on both Short Rest and Long Rest and prints as a single compact line only when non-empty.
- **3-Column Spellbook**: Classic `0–2 | 3–5 | 6–9` layout with Cantrips (`0`), `SLOTS TOTAL` and interactive `SLOTS EXPENDED` pips for levels `1–9`, and spell rows with `PREPARED` circles (`○` / `●`) plus compact **`R`** (Ritual), **`C`** (Concentration), and **`$`** (costly material tooltip) badges. Click any spell name to open its drawer with a 1-click **Cast** bar (standard, upcast, Pact Magic, or **Cast as Ritual**, auto-updating active Concentration), flags/material cost, and **Markdown Description** (drawers hidden in print so Page 3 stays a crisp 1-page fillable sheet with grayscale `R`/`C` badges).

### Companions, Familiars & Wild Shape (Page 4)
- Add editable stat blocks with role tags (`Familiar`, `Companion`, `Mount`, `Summon`, `Wild Shape`, `Other`).
- Includes AC, HP (`Current / Max` with `−` / `+` steppers), Speed, 6 Ability Scores with auto-mods and **d20 roll buttons**, Senses, Skills, and click-to-edit **Markdown Traits & Actions**.
- **Smart print default**: Prints cleanly as Page 4 when at least one companion exists; omitted completely when empty.

### Campaign & Session Notes (Page 5)
- Two-pane desktop layout (fuzzy-searchable/tag-filtered note list with count label + editor, collapsing cleanly to single-pane on mobile) reusing the Obsidian-style **Markdown Live Preview** engine. Press `Enter` in Search to jump straight to the top match.
- Create titled entries with optional **Tag** (`Session`, `NPC`, `Quest`, `Location`, `Lore`, `Downtime`, or custom) and **Date**, reorder (`↑`/`↓`), filter by tag or fuzzy query, link between notes with **`[[Note Title]]`** / **`[[Note Title|Label]]`**, and delete (with Undo notice).
- **Import & Export `.md`**: Import one or multiple Markdown files (parsing optional YAML frontmatter, `# Heading`, or filename as the title), **Copy** a note cleanly for Discord/chat, or **Export `.md`** with round-trippable frontmatter.
- **Smart print default**: Prints cleanly as an appendix page with rendered Markdown (flowing naturally across pages for long session logs) when at least one note exists; omitted completely when empty.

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
- **Quotes, Rules, Checklists & Links**: `> quote`, `---`, clickable `- [ ]` / `- [x]` task checklists (toggleable right in preview mode), `[label](https://...)`, and `[[Note Title]]` / `[[Note Title|Label]]` internal note links

Raw Markdown is stored as plain strings inside the JSON save (XSS-escaped before rendering, no schema changes required) and renders formatted in Print / PDF.

### Sheet Auto-Calculations
- **Classes & Levels (Multiclassing)**: Click the **Class & Level** field to open the inline popover and manage one or more `{ name, level }` entries (`Fighter 3 / Wizard 2`). Total level is always derived from the sum.
- **Ability Modifiers**: `floor((score - 10) / 2)`
- **Proficiency Bonus**: `ceil(totalLevel / 4) + 1` (click the badge to set/reset a manual override)
- **Saving Throws**: Binary toggle (`○` None / `●` Proficient) — click the bonus value to set/reset a manual override, or the d20 icon to roll
- **Skills (all 18)**: 3-state cycle (`○` None → `●` Proficient → `★` Expertise) — click the bonus value to set/reset a manual override, or the d20 icon to roll
- **Passive Wisdom (Perception)**: `10 + Perception total` (automatically reflects Perception overrides)
- **Initiative**: Defaults to `DEX` modifier (click the value to set/reset a manual override)

## Versioned JSON Format (`schemaVersion: 10`)

Only canonical input data is stored (derived modifiers, total level, Spell Save DC, and Spell Attack Bonus are always recalculated on load and edit):

```json
{
  "format": "dnd5e-character-sheet",
  "schemaVersion": 10,
  "appVersion": "1.10.0",
  "savedAt": "2026-12-18T21:32:31.000Z",
  "character": {
    "classes": [
      { "name": "Fighter", "level": 3 },
      { "name": "Wizard", "level": 2 }
    ],
    "details": { ... },
    "spellcasting": { ... },
    ...
  },
  "extensions": {}
}
```

- **Backward compatibility**: `schemaVersion: 1` saves automatically chain through `MIGRATIONS[1]`–`MIGRATIONS[9]` → `v10` (`classes[]` + `details` + `spellcasting` + `savingThrowOverrides` / `skillOverrides` + `status` + `resources[]` + `companions[]` + `preparedMaxOverride` / `pactMagic` / spell flags + `notes[]`), and `v2`–`v9` saves upgrade cleanly. Missing fields backfill via `normalizeCharacter()`.
- **Forward compatibility**: Unrecognized keys at the root, inside `character` / nested objects, inside attack rows, and inside `extensions` are preserved across save/load round-trips. Files with a newer `schemaVersion` display a non-blocking warning and keep their original higher `schemaVersion` when re-saved.

## Automated Tests

A zero-dependency regression test suite lives at [`tests/verify.mjs`](tests/verify.mjs) (not needed for deployment — only `index.html` is deployed):

```powershell
node tests/verify.mjs
```

It verifies offline/no-storage guarantees, DOM ID and print-mirror integrity, responsive layout section coverage (`wide`, `classic`, `portrait`, `mobile`), 5e (2014) stat calculations (including Expertise and `0` overrides), versioned JSON round-trips and forward compatibility, invalid input rejection, and the File System Access API helper flow.
