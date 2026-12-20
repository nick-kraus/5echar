const FORMAT_ID = 'dnd5e-character-sheet';
const SCHEMA_VERSION = 12;
const APP_VERSION = '1.12.0';
const PUBLIC_SHARE_URL = 'https://nick-kraus.github.io/5echar/';
const OFFLINE_APP_FILENAME = '5echar.html';
const DROPBOX_APP_KEY = '6w86mlx0ik1le1k';
const DROPBOX_TOKEN_KEY = '5echar:dropbox:token:v1';
const DROPBOX_OAUTH_KEY = '5echar:dropbox:oauth:v1';
const DROPBOX_AUTH_DB_NAME = '5echar-dropbox-v1';
const DROPBOX_AUTH_STORE = 'auth';
const DROPBOX_AUTH_RECORD_KEY = 'current';
const GDRIVE_CLIENT_ID = '486014507845-h8bs43pn1qhp2klmopp2qsmku4a14ue0.apps.googleusercontent.com';
const GDRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const GDRIVE_FOLDER_NAME = '5echar';
const GDRIVE_TOKEN_KEY = '5echar:gdrive:token:v1';
const GDRIVE_AUTH_DB_NAME = '5echar-gdrive-v1';
const GDRIVE_AUTH_STORE = 'auth';
const GDRIVE_AUTH_RECORD_KEY = 'current';

const ABILITIES = [
  { key: 'str', name: 'Strength', abbr: 'STR' },
  { key: 'dex', name: 'Dexterity', abbr: 'DEX' },
  { key: 'con', name: 'Constitution', abbr: 'CON' },
  { key: 'int', name: 'Intelligence', abbr: 'INT' },
  { key: 'wis', name: 'Wisdom', abbr: 'WIS' },
  { key: 'cha', name: 'Charisma', abbr: 'CHA' }
];

const SKILLS = [
  { key: 'acrobatics', name: 'Acrobatics', ability: 'dex' },
  { key: 'animal_handling', name: 'Animal Handling', ability: 'wis' },
  { key: 'arcana', name: 'Arcana', ability: 'int' },
  { key: 'athletics', name: 'Athletics', ability: 'str' },
  { key: 'deception', name: 'Deception', ability: 'cha' },
  { key: 'history', name: 'History', ability: 'int' },
  { key: 'insight', name: 'Insight', ability: 'wis' },
  { key: 'intimidation', name: 'Intimidation', ability: 'cha' },
  { key: 'investigation', name: 'Investigation', ability: 'int' },
  { key: 'medicine', name: 'Medicine', ability: 'wis' },
  { key: 'nature', name: 'Nature', ability: 'int' },
  { key: 'perception', name: 'Perception', ability: 'wis' },
  { key: 'performance', name: 'Performance', ability: 'cha' },
  { key: 'persuasion', name: 'Persuasion', ability: 'cha' },
  { key: 'religion', name: 'Religion', ability: 'int' },
  { key: 'sleight_of_hand', name: 'Sleight of Hand', ability: 'dex' },
  { key: 'stealth', name: 'Stealth', ability: 'dex' },
  { key: 'survival', name: 'Survival', ability: 'wis' }
];


const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const EXHAUSTION_EFFECTS = [
  'Disadvantage on ability checks',
  'Speed halved',
  'Disadvantage on attack rolls and saving throws',
  'Hit point maximum halved',
  'Speed reduced to 0',
  'Death'
];

const CONDITIONS = [
  { id: 'blinded', name: 'Blinded', zeroSpeed: false, summary: "Can't see; auto-fails sight checks. Attacks vs. you have advantage; your attacks have disadvantage." },
  { id: 'charmed', name: 'Charmed', zeroSpeed: false, summary: "Can't attack or target the charmer with harmful effects. Charmer has advantage on social checks against you." },
  { id: 'deafened', name: 'Deafened', zeroSpeed: false, summary: "Can't hear; automatically fails ability checks that require hearing." },
  { id: 'frightened', name: 'Frightened', zeroSpeed: false, summary: 'Disadvantage on ability checks and attacks while source is in sight; cannot willingly move closer to it.' },
  { id: 'grappled', name: 'Grappled', zeroSpeed: true, summary: 'Speed becomes 0 (cannot benefit from speed bonuses). Ends if grappler is incapacitated or forced apart.' },
  { id: 'incapacitated', name: 'Incapacitated', zeroSpeed: false, summary: "Can't take actions or reactions." },
  { id: 'invisible', name: 'Invisible', zeroSpeed: false, summary: 'Heavily obscured and impossible to see without special sense. Your attacks have advantage; attacks vs. you have disadvantage.' },
  { id: 'paralyzed', name: 'Paralyzed', zeroSpeed: true, summary: "Incapacitated; can't move or speak; auto-fails STR/DEX saves. Attacks have advantage; hits within 5 ft are critical." },
  { id: 'petrified', name: 'Petrified', zeroSpeed: true, summary: "Turned to stone; incapacitated; can't move/speak; weight ×10; auto-fails STR/DEX saves; resistance to all damage; immune to poison/disease." },
  { id: 'poisoned', name: 'Poisoned', zeroSpeed: false, summary: 'Disadvantage on attack rolls and ability checks.' },
  { id: 'prone', name: 'Prone', zeroSpeed: false, summary: 'Crawl or spend half speed to stand. Disadvantage on attacks. Melee attacks within 5 ft have advantage; farther attacks have disadvantage.' },
  { id: 'restrained', name: 'Restrained', zeroSpeed: true, summary: 'Speed becomes 0; disadvantage on attack rolls and DEX saves; attacks against you have advantage.' },
  { id: 'stunned', name: 'Stunned', zeroSpeed: true, summary: "Incapacitated; can't move; falters speech; auto-fails STR/DEX saves; attacks against you have advantage." },
  { id: 'unconscious', name: 'Unconscious', zeroSpeed: true, summary: "Incapacitated; can't move/speak; drops held items; falls prone; auto-fails STR/DEX saves; attacks have advantage; hits within 5 ft are critical." }
];

const RESOURCE_RESET_LABELS = {
  short: 'SR',
  long: 'LR',
  dawn: 'Dawn',
  manual: 'Man'
};

const RESOURCE_PRESETS = [
  { name: 'Second Wind', max: 1, resetOn: 'short', display: 'pips' },
  { name: 'Action Surge', max: 1, resetOn: 'short', display: 'pips' },
  { name: 'Indomitable', max: 1, resetOn: 'long', display: 'pips' },
  { name: 'Rage', max: 2, resetOn: 'long', display: 'pips' },
  { name: 'Bardic Inspiration', max: 3, resetOn: 'long', display: 'pips' },
  { name: 'Channel Divinity', max: 1, resetOn: 'short', display: 'pips' },
  { name: 'Wild Shape', max: 2, resetOn: 'short', display: 'pips' },
  { name: 'Ki Points', max: 2, resetOn: 'short', display: 'counter' },
  { name: 'Lay on Hands', max: 5, resetOn: 'long', display: 'counter' },
  { name: 'Sorcery Points', max: 2, resetOn: 'long', display: 'counter' },
  { name: 'Arcane Recovery', max: 1, resetOn: 'long', display: 'pips' },
  { name: 'Wholeness of Body', max: 1, resetOn: 'long', display: 'pips' }
];

const MODIFIER_TARGET_GROUPS = [
  {
    label: 'Combat & Core',
    items: [
      { value: 'ac', label: 'Armor Class' },
      { value: 'init', label: 'Initiative' },
      { value: 'speed', label: 'Speed (ft)' },
      { value: 'hpMax', label: 'HP Maximum' },
      { value: 'pb', label: 'Proficiency Bonus' }
    ]
  },
  {
    label: 'Ability Scores',
    items: ABILITIES.map(a => ({ value: `ability:${a.key}`, label: `${a.name} Score` }))
  },
  {
    label: 'Saving Throws',
    items: [
      { value: 'allSaves', label: 'All Saving Throws' },
      ...ABILITIES.map(a => ({ value: `save:${a.key}`, label: `${a.abbr} Save` }))
    ]
  },
  {
    label: 'Skills',
    items: [
      { value: 'allSkills', label: 'All Skills' },
      ...SKILLS.map(s => ({ value: `skill:${s.key}`, label: s.name }))
    ]
  },
  {
    label: 'Spellcasting',
    items: [
      { value: 'spellDC', label: 'Spell Save DC' },
      { value: 'spellAtk', label: 'Spell Attack Bonus' }
    ]
  }
];

const MODIFIER_TARGETS = MODIFIER_TARGET_GROUPS.flatMap(g => g.items);


const XP_THRESHOLDS = [
  0, 300, 900, 2700, 6500,
  14000, 23000, 34000, 48000, 64000,
  85000, 100000, 120000, 140000, 165000,
  195000, 225000, 265000, 305000, 355000
];

const COMPANION_KINDS = ['Familiar', 'Companion', 'Mount', 'Summon', 'Wild Shape', 'Other'];

const DICE_LOG_MAX = 50;
const ROLL_TOAST_MS = 4800;

const HISTORY_DEBOUNCE_MS = 450;

const SESSION_KEY = '5echar:session:v1';
const HANDLE_DB_NAME = '5echar-handles';
const HANDLE_STORE = 'handles';

const LAYOUT_MAP = {
  wide: [
    ['secCore'],
    ['secCombat', 'secPassive', 'secProfs'],
    ['secAttacks', 'secEquipment'],
    ['secPersonality', 'secFeatures']
  ],
  classic: [
    ['secCore', 'secPassive', 'secProfs'],
    ['secCombat', 'secAttacks', 'secEquipment'],
    ['secPersonality', 'secFeatures'],
    []
  ],
  portrait: [
    ['secCore', 'secPassive', 'secProfs', 'secPersonality'],
    ['secCombat', 'secAttacks', 'secEquipment', 'secFeatures'],
    [],
    []
  ],
  mobile: [
    ['secCore', 'secCombat', 'secAttacks', 'secEquipment', 'secPassive', 'secProfs', 'secPersonality', 'secFeatures'],
    [],
    [],
    []
  ]
};

const MAX_SHARE_DECOMPRESSED_BYTES = 8 * 1024 * 1024;

const INVENTORY_CATEGORIES = [
  'Weapon', 'Armor', 'Gear', 'Consumable', 'Magic Item', 'Treasure', 'Container', 'Other'
];

export {
  FORMAT_ID, SCHEMA_VERSION, APP_VERSION, PUBLIC_SHARE_URL, OFFLINE_APP_FILENAME,
  DROPBOX_APP_KEY, DROPBOX_TOKEN_KEY, DROPBOX_OAUTH_KEY, DROPBOX_AUTH_DB_NAME, DROPBOX_AUTH_STORE, DROPBOX_AUTH_RECORD_KEY,
  GDRIVE_CLIENT_ID, GDRIVE_SCOPE, GDRIVE_FOLDER_NAME, GDRIVE_TOKEN_KEY, GDRIVE_AUTH_DB_NAME, GDRIVE_AUTH_STORE, GDRIVE_AUTH_RECORD_KEY,
  ABILITIES, SKILLS, FORBIDDEN_KEYS,
  EXHAUSTION_EFFECTS, CONDITIONS, RESOURCE_RESET_LABELS, RESOURCE_PRESETS,
  MODIFIER_TARGET_GROUPS, MODIFIER_TARGETS,
  XP_THRESHOLDS, COMPANION_KINDS, INVENTORY_CATEGORIES,
  DICE_LOG_MAX, ROLL_TOAST_MS, HISTORY_DEBOUNCE_MS,
  SESSION_KEY, HANDLE_DB_NAME, HANDLE_STORE,
  LAYOUT_MAP, MAX_SHARE_DECOMPRESSED_BYTES
};
