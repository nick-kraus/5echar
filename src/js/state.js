import { createHistoryManager } from './storage.js';

export const INITIAL_DOCUMENT_HTML =
  typeof window !== 'undefined' && typeof window.__OFFLINE_BUNDLE_HTML__ === 'string' && window.__OFFLINE_BUNDLE_HTML__
    ? window.__OFFLINE_BUNDLE_HTML__
    : (typeof document !== 'undefined' && document.documentElement && typeof document.documentElement.outerHTML === 'string'
      ? '<!DOCTYPE html>\n' + document.documentElement.outerHTML
      : '');

export const SUPPORTS_FS_OPEN = typeof window !== 'undefined' && typeof window.showOpenFilePicker === 'function';
export const SUPPORTS_FS_SAVE = typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function';

export const history = createHistoryManager(50);
export const closeLiveEditors = [];
export const pageLeavePruners = [];
export const pendingNewEntries = new WeakSet();
export const noteFilterState = { query: '', tag: 'all' };
export const editingCompanionTraits = new Set();
export const expandedSpells = new Set();
export const openSpellCastUpdaters = new Map();
export const spellFilterState = { query: '', mode: 'all' };
export const inventoryFilterState = { query: '', category: 'all', filter: 'all' };
export const expandedInventoryIds = new Set();
export const editingInventoryNotes = new Set();

export const state = {
  character: null,
  preservedEnvelope: null,
  currentFileHandle: null,
  currentFileName: '',
  currentDropboxPath: '',
  currentGDriveFileId: '',
  currentCampaignCharId: '',
  currentCampaignId: '',
  currentCampaignVersion: 0,
  currentSheetReadOnly: false,
  currentFileLastModified: 0,
  sessionTabId: '',
  isDirty: false,
  activeLayoutMode: null,
  activePage: 1,
  guideOpen: false,
  guidePrevTitle: 'D&D 5e Character Sheet',
  sessionPersistTimer: null,
  sessionQuotaWarned: false,
  historyTimer: null,
  isApplyingHistory: false,
  saveInFlight: false,
  editRevision: 0,
  diceMode: 'normal',
  diceLog: [],
  rollToastTimer: null,
  selectedNoteId: null,
  lastModalTrigger: null,
  activeBreakdownKey: null,
  activeBreakdownAnchor: null,
  restModalTab: 'short',
  restPendingSpend: new Map(),
  restPendingHealed: 0,
  restRollLog: [],
  restOpts: {
    clearTempHp: true,
    reduceExhaustion: true,
    clearConcentration: true
  },
  showPactBarEmpty: false,
  activeSharePayloads: null,
  dropboxAuthCache: null,
  dropboxAuthHydrated: false,
  dropboxFilesCache: [],
  dropboxBusy: false,
  gdriveAuthCache: null,
  gdriveAuthHydrated: false,
  gdriveFilesCache: [],
  gdriveBusy: false,
  gdriveGisLoadPromise: null
};
