import { APP_VERSION } from '../constants.js';
import { $, escHtml, fmtMod, toNum, toNullableNum, sanitizeImageDataUrl } from '../utils.js';
import { computeDerived } from '../derived.js';
import { parseAndLoadJsonText, serializeEnvelope } from '../model.js';
import {
  decodeServerInviteFragment, buildServerInviteUrl,
  buildSameOriginPartyTabUrl, isCampaignManagerRole,
  buildCharacterPartySummary, sortPartySummaries, formatRelativeTime
} from '../campaign-helpers.js';
import {
  getStoredCampaignAuth, saveStoredCampaignAuth, clearStoredCampaignAuth,
  idbPutLocalTabHandoff, campaignFetch, copyTextToClipboard,
  bindTablistKeys, withBusy, setStatusMessage, setTabActive,
  authenticateCampaignToken, resolveCampaignCharRedirect,
  signOutCampaignSession, runZipExportFlow, confirmServerInviteConnect
} from '../campaign-api.js';

const SUPPORTS_FS_OPEN = typeof window !== 'undefined' && typeof window.showOpenFilePicker === 'function';
const AUTO_REFRESH_KEY = '5echar_party_auto_refresh';

let auth = null;
let campaigns = [];
let selectedCampaignId = '';
let serverParty = [];
let localEntries = [];
let partyMode = 'local'; // 'local' | 'server'
let partyDisplay = 'cards'; // 'cards' | 'table'
let partySortKey = 'name';
let partySortDir = 'asc';
let autoRefreshTimer = null;
let campaignsFetchSeq = 0;
let partyFetchSeq = 0;
let lastSyncedAt = 0;
let lastSyncError = '';
let exportInFlight = false;
let isLoading = true;

const setPartyStatus = (msg, type = 'info') => setStatusMessage($('partyStatusMsg'), msg, type);

async function clearSession(msg, type = 'warning', { signOut = false } = {}) {
  if (signOut) await signOutCampaignSession(auth);
  else await clearStoredCampaignAuth();
  auth = null;
  campaigns = [];
  serverParty = [];
  selectedCampaignId = '';
  lastSyncedAt = 0;
  stopAutoRefresh();
  setPartyStatus(msg, type);
  render();
}

function updateUrlQuery({ push = false } = {}) {
  try {
    const params = new URLSearchParams();
    params.set('mode', partyMode);
    if (partyMode === 'server' && selectedCampaignId) params.set('c', selectedCampaignId);
    const nextUrl = `${window.location.pathname}?${params.toString()}`;
    const curUrl = `${window.location.pathname}${window.location.search}`;
    if (curUrl === nextUrl) return;
    if (push) window.history.pushState({ mode: partyMode, campaignId: selectedCampaignId }, '', nextUrl);
    else window.history.replaceState({ mode: partyMode, campaignId: selectedCampaignId }, '', nextUrl);
  } catch { /* ignore */ }
}

function stopAutoRefresh() {
  if (autoRefreshTimer !== null) {
    clearInterval(autoRefreshTimer);
    autoRefreshTimer = null;
  }
}

function syncAutoRefresh() {
  stopAutoRefresh();
  if (partyMode === 'server' && auth && $('togglePartyAutoRefresh').checked) {
    autoRefreshTimer = setInterval(() => {
      if (!document.hidden && partyMode === 'server' && auth) refreshServerParty({ quiet: true });
    }, 30000);
  }
}

async function openLocalEntry(entry, { newTab = false } = {}) {
  if (!entry) return;
  let tabWin = null;
  if (newTab) {
    tabWin = window.open('about:blank', '_blank');
    if (!tabWin) {
      setPartyStatus('Popup blocked. Allow popups for this site to open local characters in new tabs.', 'warning');
      return;
    }
  }
  const handoffId = `h_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const ok = await idbPutLocalTabHandoff(handoffId, {
    rawText: entry.rawText,
    fileName: entry.fileName,
    handle: entry.handle || null,
    lastModified: entry.lastModified || 0
  });
  if (!ok) {
    if (tabWin) { try { tabWin.close(); } catch { /* ignore */ } }
    setPartyStatus('Could not prepare character data for the sheet page.', 'error');
    return;
  }
  const targetUrl = buildSameOriginPartyTabUrl({ mode: 'local', handoffId }, window.location.href);
  if (tabWin) {
    try { tabWin.opener = null; } catch { /* ignore */ }
    tabWin.location.replace(targetUrl);
  } else {
    window.location.assign(targetUrl);
  }
}

function openServerEntry(entry, { newTab = false } = {}) {
  const campaignId = entry?.campaignId || selectedCampaignId;
  if (!campaignId || !entry?.id) return;
  const targetUrl = buildSameOriginPartyTabUrl({ mode: 'server', campaignId, charId: entry.id }, window.location.href);
  if (newTab) {
    const win = window.open(targetUrl, '_blank', 'noopener');
    if (!win) setPartyStatus('Popup blocked. Allow popups for this site to open characters in new tabs.', 'warning');
  } else {
    window.location.assign(targetUrl);
  }
}

function openPartyEntry(entry, opts = {}) {
  if (partyMode === 'local') return openLocalEntry(entry, opts);
  return openServerEntry(entry, opts);
}

async function parseLocalCharacterFile(file) {
  const rawText = await file.text();
  const loaded = parseAndLoadJsonText(rawText);
  const summary = buildCharacterPartySummary(loaded.character, computeDerived(loaded.character));
  const lastModified = Number(file.lastModified) || Date.now();
  return { rawText, lastModified, updatedAt: new Date(lastModified).toISOString(), summary };
}

async function addLocalFiles(fileList, handles = []) {
  if (!fileList || fileList.length === 0) return;
  let added = 0;
  const errors = [];
  for (let i = 0; i < fileList.length; i++) {
    const file = fileList[i];
    const handle = handles[i] || null;
    try {
      const parsed = await parseLocalCharacterFile(file);
      let existingIdx = -1;
      for (let j = 0; j < localEntries.length; j++) {
        const e = localEntries[j];
        if (handle && e.handle && typeof handle.isSameEntry === 'function') {
          try {
            if (await handle.isSameEntry(e.handle)) { existingIdx = j; break; }
          } catch {
            if (e.fileName === file.name) { existingIdx = j; break; }
          }
        } else if (!handle && e.fileName === file.name && e.name === parsed.summary.name) {
          existingIdx = j;
          break;
        }
      }
      const entry = {
        id: existingIdx >= 0 ? localEntries[existingIdx].id : `local_${Date.now().toString(36)}_${i}`,
        fileName: file.name || `${parsed.summary.name}.5echar`,
        handle,
        rawText: parsed.rawText,
        lastModified: parsed.lastModified,
        updatedAt: parsed.updatedAt,
        name: parsed.summary.name,
        playerName: parsed.summary.playerName,
        canEdit: true,
        canViewSheet: true,
        summary: parsed.summary
      };
      if (existingIdx >= 0) localEntries[existingIdx] = entry;
      else localEntries.push(entry);
      added++;
    } catch (err) {
      errors.push(`${file.name}: ${err.message}`);
    }
  }
  partyMode = 'local';
  updateUrlQuery();
  render();
  if (errors.length) setPartyStatus(`Loaded ${added} character(s). Skipped: ${errors.join('; ')}`, 'warning');
  else if (added > 0) setPartyStatus(`Loaded ${added} character file(s) into Local Party Binder.`, 'info');
}

async function pickLocalFiles() {
  if (SUPPORTS_FS_OPEN) {
    try {
      const handles = await window.showOpenFilePicker({
        multiple: true,
        types: [{ description: 'D&D 5e Character File', accept: { 'application/json': ['.5echar', '.json'] } }],
        excludeAcceptAllOption: false
      });
      if (!handles || !handles.length) return;
      const files = [];
      for (const h of handles) files.push(await h.getFile());
      await addLocalFiles(files, handles);
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }
  const inp = $('localBinderFileInput');
  inp.value = '';
  inp.click();
}

async function refreshLocalFromDisk() {
  let refreshed = 0;
  const warnings = [];
  for (const entry of localEntries) {
    if (!entry.handle) continue;
    try {
      const file = await entry.handle.getFile();
      const parsed = await parseLocalCharacterFile(file);
      Object.assign(entry, {
        rawText: parsed.rawText,
        fileName: file.name || entry.fileName,
        lastModified: parsed.lastModified,
        updatedAt: parsed.updatedAt,
        name: parsed.summary.name,
        playerName: parsed.summary.playerName,
        summary: parsed.summary
      });
      refreshed++;
    } catch (err) {
      warnings.push(`${entry.fileName}: ${err.message}`);
    }
  }
  render();
  if (warnings.length) setPartyStatus(`Refreshed ${refreshed} file(s). Could not re-read: ${warnings.join('; ')}`, 'warning');
  else setPartyStatus(refreshed > 0 ? `Refreshed ${refreshed} file(s) from disk.` : 'No disk-linked files to refresh.', 'info');
}

async function refreshCampaignsAndParty({ quiet = false } = {}) {
  if (!auth) {
    campaigns = [];
    serverParty = [];
    render();
    return;
  }
  const seq = ++campaignsFetchSeq;
  const tokenUsed = auth.token;
  try {
    const cmpRes = await campaignFetch(auth.serverUrl, '/api/campaigns', { token: tokenUsed });
    if (seq !== campaignsFetchSeq || !auth || auth.token !== tokenUsed) return;
    campaigns = Array.isArray(cmpRes?.campaigns) ? cmpRes.campaigns : [];
    if (!selectedCampaignId || !campaigns.some(c => c.id === selectedCampaignId)) {
      selectedCampaignId = auth.campaignId && campaigns.some(c => c.id === auth.campaignId)
        ? auth.campaignId
        : (campaigns[0]?.id || '');
    }
    await refreshServerParty({ quiet });
  } catch (err) {
    if (seq !== campaignsFetchSeq || !auth || auth.token !== tokenUsed) return;
    if (err.status === 401) {
      await clearSession('Campaign session expired or revoked. Sign in on the Campaign Server page.');
      return;
    }
    if (!quiet) setPartyStatus(`Could not load campaigns: ${err.message}`, 'error');
  }
}

async function refreshServerParty({ quiet = false } = {}) {
  if (!auth || !selectedCampaignId) {
    serverParty = [];
    render();
    return;
  }
  const seq = ++partyFetchSeq;
  const targetCmp = selectedCampaignId;
  const tokenUsed = auth.token;
  try {
    const res = await campaignFetch(auth.serverUrl, `/api/campaigns/${encodeURIComponent(targetCmp)}/characters`, { token: tokenUsed });
    if (seq !== partyFetchSeq || !auth || auth.token !== tokenUsed || selectedCampaignId !== targetCmp) return;
    serverParty = Array.isArray(res?.characters) ? res.characters : [];
    lastSyncedAt = Date.now();
    lastSyncError = '';
    if (res?.campaign) {
      const idx = campaigns.findIndex(c => c.id === res.campaign.id);
      if (idx >= 0) campaigns[idx] = { ...campaigns[idx], ...res.campaign };
      else campaigns.push(res.campaign);
    }
    render();
    if (!quiet) setPartyStatus(`Synced ${serverParty.length} character(s).`, 'info');
  } catch (err) {
    if (seq !== partyFetchSeq || !auth || auth.token !== tokenUsed || selectedCampaignId !== targetCmp) return;
    if (err.status === 401) {
      await clearSession('Campaign token expired or was revoked.');
      return;
    }
    lastSyncError = err.message || 'Sync failed';
    render();
    if (!quiet) setPartyStatus(`Could not refresh party: ${err.message}`, 'error');
  }
}

async function uploadFileToCampaign(file, { openAfter = false, triggerBtn = null } = {}) {
  if (!auth || !selectedCampaignId || !file) return;
  await withBusy(triggerBtn, 'Uploading…', async () => {
    try {
      const loaded = parseAndLoadJsonText(await file.text());
      const envelope = serializeEnvelope(loaded.character, loaded.preservedEnvelope);
      const summary = buildCharacterPartySummary(loaded.character, computeDerived(loaded.character));
      const res = await campaignFetch(auth.serverUrl, `/api/campaigns/${encodeURIComponent(selectedCampaignId)}/characters`, {
        method: 'POST',
        token: auth.token,
        body: { payload: envelope, summary }
      });
      if (res.playerToken) {
        auth = await saveStoredCampaignAuth({
          serverUrl: auth.serverUrl,
          token: res.playerToken,
          role: 'player',
          campaignId: selectedCampaignId,
          characterId: res.character.id,
          label: summary.playerName || summary.name
        });
      }
      if (openAfter && res.character?.id) {
        window.location.assign(buildSameOriginPartyTabUrl({ mode: 'server', campaignId: selectedCampaignId, charId: res.character.id }, window.location.href));
        return;
      }
      await refreshServerParty({ quiet: true });
      setPartyStatus(`Added "${summary.name}" to the campaign.`, 'info');
    } catch (err) {
      setPartyStatus(`Could not upload character: ${err.message}`, 'error');
    }
  });
}

async function copyPlayerLink(entry, triggerBtn = null) {
  if (!auth || !isCampaignManagerRole(auth.role) || !selectedCampaignId || !entry?.id) return;
  await withBusy(triggerBtn, 'Copying…', async () => {
    try {
      const res = await campaignFetch(auth.serverUrl, `/api/campaigns/${encodeURIComponent(selectedCampaignId)}/invites`, {
        method: 'POST',
        token: auth.token,
        body: { role: 'player', characterId: entry.id, label: `${entry.name} Player Link` }
      });
      const url = buildServerInviteUrl({ url: auth.serverUrl, token: res.invite.token, campaignId: selectedCampaignId, charId: entry.id }, window.location.href, '');
      const copied = await copyTextToClipboard(url);
      setPartyStatus(copied ? `Copied Player Edit Link for ${entry.name}.` : 'Copy the link from the prompt.', 'info');
    } catch (err) {
      setPartyStatus(`Could not create invite: ${err.message}`, 'error');
    }
  });
}

async function deleteServerChar(entry, triggerBtn = null) {
  if (!auth || !isCampaignManagerRole(auth.role) || !entry?.id) return;
  if (!confirm(`Delete "${entry.name}" from this campaign? This cannot be undone.`)) return;
  await withBusy(triggerBtn, 'Deleting…', async () => {
    try {
      await campaignFetch(auth.serverUrl, `/api/characters/${encodeURIComponent(entry.id)}`, { method: 'DELETE', token: auth.token });
      await refreshServerParty({ quiet: true });
      setPartyStatus(`Removed "${entry.name}".`, 'info');
    } catch (err) {
      setPartyStatus(`Could not delete character: ${err.message}`, 'error');
    }
  });
}

function appendEntryActions(container, entry, { isMgr, compact = false }) {
  const s = entry.summary || {};
  const canOpen = partyMode === 'local' || entry.canViewSheet !== false;
  if (canOpen) {
    const charLabel = s.name || entry.name || 'character';
    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'btn btn-xs btn-primary';
    openBtn.textContent = compact ? 'Open' : 'Open Sheet';
    const defaultNewTab = partyMode === 'local';
    if (!compact) openBtn.title = defaultNewTab ? 'Open sheet in a new tab (keeps Local Party Binder loaded)' : 'Open sheet (Ctrl+click or middle-click for a new tab)';
    openBtn.addEventListener('click', e => openPartyEntry(entry, { newTab: defaultNewTab || Boolean(e.ctrlKey || e.metaKey || e.shiftKey) }));
    openBtn.addEventListener('auxclick', e => {
      if (e.button !== 1) return;
      e.preventDefault();
      openPartyEntry(entry, { newTab: true });
    });
    container.appendChild(openBtn);

    const newTabEl = document.createElement(partyMode === 'server' ? 'a' : 'button');
    newTabEl.className = 'btn btn-xs';
    newTabEl.textContent = compact ? '↗' : 'New Tab';
    newTabEl.title = compact ? 'Open in new tab' : 'Open this sheet in a separate browser tab';
    if (compact) newTabEl.setAttribute('aria-label', `Open ${charLabel} in new tab`);
    if (partyMode === 'server') {
      newTabEl.href = buildSameOriginPartyTabUrl({ mode: 'server', campaignId: entry.campaignId || selectedCampaignId, charId: entry.id }, window.location.href);
      newTabEl.target = '_blank';
      newTabEl.rel = 'noopener';
    } else {
      newTabEl.type = 'button';
      newTabEl.addEventListener('click', () => openLocalEntry(entry, { newTab: true }));
    }
    container.appendChild(newTabEl);
  }

  if (isMgr) {
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-xs';
    copyBtn.textContent = 'Copy Link';
    copyBtn.addEventListener('click', () => copyPlayerLink(entry, copyBtn));
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-xs btn-ghost';
    delBtn.style.color = 'var(--accent)';
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', () => deleteServerChar(entry, delBtn));
    container.append(copyBtn, delBtn);
  } else if (partyMode === 'local') {
    const rmBtn = document.createElement('button');
    rmBtn.type = 'button';
    rmBtn.className = 'btn btn-xs btn-ghost';
    rmBtn.style.color = 'var(--accent)';
    rmBtn.textContent = 'Remove';
    rmBtn.addEventListener('click', () => {
      localEntries = localEntries.filter(e => e.id !== entry.id);
      render();
    });
    container.appendChild(rmBtn);
  }
}

function renderCards(items) {
  const grid = $('partyCardsGrid');
  grid.innerHTML = '';
  const isMgr = partyMode === 'server' && isCampaignManagerRole(auth?.role);

  items.forEach(entry => {
    const s = entry.summary || {};
    const hpCur = Math.round(toNum(s.hpCurrent, 0));
    const hpMax = Math.max(0, Math.round(toNum(s.hpMax, 0)));
    const hpTmp = Math.max(0, Math.round(toNum(s.hpTemp, 0)));
    const hpPct = hpMax > 0 ? Math.min(100, Math.max(0, Math.round((hpCur / hpMax) * 100))) : 0;
    const ac = Math.round(toNum(s.ac, 10));
    const pp = Math.round(toNum(s.passivePerception, 10));
    const dcRaw = toNullableNum(s.spellSaveDc);
    const dc = dcRaw !== null ? Math.round(dcRaw) : '—';
    const init = Math.round(toNum(s.initiative, 0));
    const card = document.createElement('article');
    card.className = `pc-card${hpMax > 0 && hpCur <= 0 ? ' is-down' : ''}`;

    const head = document.createElement('div');
    head.className = 'pc-card-head';
    const safePortrait = sanitizeImageDataUrl(s.portrait);
    if (safePortrait) {
      const img = document.createElement('img');
      img.className = 'pc-avatar';
      img.src = safePortrait;
      img.alt = `${s.name || 'Character'} portrait`;
      head.appendChild(img);
    } else {
      const fb = document.createElement('div');
      fb.className = 'pc-avatar-fallback';
      fb.textContent = (s.name || '?').trim().charAt(0).toUpperCase() || '?';
      head.appendChild(fb);
    }
    const idDiv = document.createElement('div');
    idDiv.className = 'pc-id';
    const heading = document.createElement('h2');
    heading.className = 'pc-name';
    heading.textContent = s.name || entry.name || 'Unnamed';
    const sub = document.createElement('div');
    sub.className = 'pc-sub';
    sub.textContent = [s.classSummary, s.playerName ? `Player: ${s.playerName}` : ''].filter(Boolean).join(' · ') || 'Level 1';
    idDiv.append(heading, sub);
    head.appendChild(idDiv);
    card.appendChild(head);

    const hpWrap = document.createElement('div');
    hpWrap.className = 'pc-hp-wrap';
    hpWrap.innerHTML = `<div class="pc-hp-label"><span>HP</span><span>${escHtml(String(hpCur))} / ${escHtml(String(hpMax))}${hpTmp > 0 ? ` (+${escHtml(String(hpTmp))})` : ''}</span></div><div class="pc-hp-track"><div class="pc-hp-fill${hpPct <= 25 ? ' is-low' : hpPct <= 50 ? ' is-mid' : ''}" style="width:${hpPct}%"></div></div>`;
    card.appendChild(hpWrap);

    const stats = document.createElement('div');
    stats.className = 'pc-stats';
    stats.innerHTML = [['AC', ac], ['PASSIVE', pp], ['SPELL DC', dc], ['INIT', fmtMod(init)]]
      .map(([lbl, val]) => `<div class="pc-stat-box"><div class="pc-stat-lbl">${lbl}</div><div class="pc-stat-val">${escHtml(String(val))}</div></div>`)
      .join('');
    card.appendChild(stats);

    const tags = document.createElement('div');
    tags.className = 'pc-tags';
    const addTag = (text, cls = '') => {
      const t = document.createElement('span');
      t.className = `pc-tag${cls ? ` ${cls}` : ''}`;
      t.textContent = text;
      tags.appendChild(t);
    };
    if (s.concentration) addTag(`Conc: ${s.concentration}`, 'is-conc');
    if (s.exhaustion > 0) addTag(`Exhaustion ${s.exhaustion}`, 'is-exh');
    (Array.isArray(s.conditions) ? s.conditions : []).forEach(cond => addTag(cond));
    card.appendChild(tags);

    const metaRow = document.createElement('div');
    metaRow.className = 'pc-meta-row';
    const roleTxt = partyMode === 'local' ? (entry.fileName || 'Local file') : (entry.canEdit ? 'Can edit' : 'Read-only');
    metaRow.textContent = [roleTxt, entry.updatedAt ? `Updated ${formatRelativeTime(entry.updatedAt)}` : ''].filter(Boolean).join(' · ');
    card.appendChild(metaRow);

    const actions = document.createElement('div');
    actions.className = 'pc-actions';
    appendEntryActions(actions, entry, { isMgr, compact: false });
    card.appendChild(actions);
    grid.appendChild(card);
  });
}

function renderTable(items) {
  const tbody = $('partyTableBody');
  tbody.innerHTML = '';
  const isMgr = partyMode === 'server' && isCampaignManagerRole(auth?.role);
  items.forEach(entry => {
    const s = entry.summary || {};
    const hpCur = Math.round(toNum(s.hpCurrent, 0));
    const hpMax = Math.max(0, Math.round(toNum(s.hpMax, 0)));
    const hpTmp = Math.max(0, Math.round(toNum(s.hpTemp, 0)));
    const ac = Math.round(toNum(s.ac, 10));
    const pp = Math.round(toNum(s.passivePerception, 10));
    const dcRaw = toNullableNum(s.spellSaveDc);
    const dc = dcRaw !== null ? Math.round(dcRaw) : '—';
    const init = Math.round(toNum(s.initiative, 0));
    const tr = document.createElement('tr');
    const statusParts = [];
    if (s.concentration) statusParts.push(`Conc: ${s.concentration}`);
    if (s.exhaustion > 0) statusParts.push(`Exh ${s.exhaustion}`);
    if (Array.isArray(s.conditions) && s.conditions.length) statusParts.push(s.conditions.join(', '));
    tr.innerHTML = `
      <td><strong>${escHtml(s.name || entry.name || 'Unnamed')}</strong><div style="font-size:10.5px;color:var(--text-muted);">${escHtml(s.classSummary || '')}</div></td>
      <td>${escHtml(s.playerName || '—')}</td>
      <td class="num">${escHtml(String(hpCur))} / ${escHtml(String(hpMax))}${hpTmp > 0 ? `<div style="font-size:9.5px;color:var(--text-muted);">+${escHtml(String(hpTmp))} tmp</div>` : ''}</td>
      <td class="num">${escHtml(String(ac))}</td>
      <td class="num">${escHtml(String(pp))}</td>
      <td class="num">${escHtml(String(dc))}</td>
      <td class="num">${escHtml(String(fmtMod(init)))}</td>
      <td>${escHtml(statusParts.join(' · ') || '—')}</td>
      <td><div class="party-table-actions"></div></td>
    `;
    appendEntryActions(tr.querySelector('.party-table-actions'), entry, { isMgr, compact: true });
    tbody.appendChild(tr);
  });
}

function render() {
  const isServer = partyMode === 'server';
  const isMgr = isCampaignManagerRole(auth?.role);

  setTabActive($('btnPartyModeLocal'), !isServer);
  setTabActive($('btnPartyModeServer'), isServer);
  $('partyContentRegion').setAttribute('aria-labelledby', isServer ? 'btnPartyModeServer' : 'btnPartyModeLocal');
  $('localBinderBar').classList.toggle('hidden', isServer);
  $('partyServerControls').classList.toggle('hidden', !isServer);
  $('btnRefreshParty').classList.toggle('hidden', !isServer || !auth);

  const showAccount = isServer && Boolean(auth);
  $('partyAccountBar').classList.toggle('hidden', !showAccount);
  if (showAccount) {
    $('partyAccountMeta').textContent = `${auth.username ? `${auth.username} (${auth.role.toUpperCase()})` : auth.role.toUpperCase()} · ${auth.serverUrl}`;
  }

  $('btnRefreshLocalBinder').classList.toggle('hidden', !localEntries.some(e => Boolean(e.handle)));
  $('btnClearLocalBinder').classList.toggle('hidden', localEntries.length === 0);

  const cmpSel = $('partyCampaignSelect');
  cmpSel.innerHTML = '';
  if (campaigns.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'No campaigns yet';
    cmpSel.appendChild(opt);
  } else {
    campaigns.forEach(cmp => {
      const opt = document.createElement('option');
      opt.value = cmp.id;
      opt.textContent = cmp.name;
      if (cmp.id === selectedCampaignId) opt.selected = true;
      cmpSel.appendChild(opt);
    });
  }
  cmpSel.disabled = !auth || campaigns.length === 0;

  const manageLink = $('btnManageCampaign');
  manageLink.classList.toggle('hidden', !isMgr);
  manageLink.textContent = auth?.role === 'admin' ? 'Server & Campaigns' : 'Campaign & Invites';
  manageLink.href = selectedCampaignId
    ? `./server.html?c=${encodeURIComponent(selectedCampaignId)}#campaigns`
    : './server.html#campaigns';
  $('btnUploadFileToServer').classList.toggle('hidden', !isServer || !isMgr || !selectedCampaignId);
  $('btnDownloadCampaignZip').classList.toggle('hidden', !isServer || !isMgr || !selectedCampaignId);

  const activeCmp = campaigns.find(c => c.id === selectedCampaignId);
  const showJoin = Boolean(isServer && auth && auth.role === 'join' && selectedCampaignId && (!activeCmp || activeCmp.allowPlayerCreate !== false));
  $('campaignJoinBanner').classList.toggle('hidden', !showJoin);
  if (showJoin) {
    $('campaignJoinInfo').textContent = `Invited to join "${activeCmp?.name || 'campaign'}". Upload your existing .5echar file to join.`;
  }

  const syncMeta = $('partySyncMeta');
  if (syncMeta) {
    const showSync = isServer && Boolean(auth) && (lastSyncError || lastSyncedAt > 0);
    syncMeta.classList.toggle('hidden', !showSync);
    syncMeta.classList.toggle('is-error', Boolean(lastSyncError));
    syncMeta.textContent = lastSyncError ? 'Sync failed' : (lastSyncedAt > 0 ? `Synced ${formatRelativeTime(lastSyncedAt)}` : '');
    syncMeta.title = lastSyncError ? lastSyncError : '';
  }

  $('partySortSelect').value = partySortKey;
  $('btnPartySortDir').textContent = partySortDir === 'asc' ? '▲' : '▼';
  $('btnPartySortDir').setAttribute('aria-label', partySortDir === 'asc' ? 'Ascending (click to reverse)' : 'Descending (click to reverse)');

  setTabActive($('btnPartyViewCards'), partyDisplay === 'cards', 'aria-pressed');
  setTabActive($('btnPartyViewTable'), partyDisplay === 'table', 'aria-pressed');

  document.querySelectorAll('.party-sort-btn').forEach(btn => {
    if (!btn.dataset.baseLabel) btn.dataset.baseLabel = btn.textContent.trim();
    const active = (btn.dataset.sortKey || 'name') === partySortKey;
    btn.classList.toggle('is-active', active);
    btn.textContent = active ? `${btn.dataset.baseLabel} ${partySortDir === 'asc' ? '▲' : '▼'}` : btn.dataset.baseLabel;
    const th = btn.closest('th');
    if (th) th.setAttribute('aria-sort', active ? (partySortDir === 'asc' ? 'ascending' : 'descending') : 'none');
  });

  const sorted = sortPartySummaries(isServer ? serverParty : localEntries, partySortKey, partySortDir);
  const emptyEl = $('partyEmptyState');
  const grid = $('partyCardsGrid');
  const tbl = $('partyTableWrap');

  if (isLoading || (isServer && !auth) || sorted.length === 0) {
    emptyEl.classList.remove('hidden');
    grid.classList.add('hidden');
    tbl.classList.add('hidden');
    if (isLoading) {
      emptyEl.textContent = 'Loading party…';
    } else if (isServer && !auth) {
      emptyEl.innerHTML = 'Not connected to a Campaign Server yet. Go to <a href="./server.html" style="color:var(--accent);font-weight:600;">Campaign Server</a> to sign in, or <a href="./server-guide.html" style="color:var(--accent);font-weight:600;">read the setup guide</a>.';
    } else if (!isServer) {
      emptyEl.innerHTML = 'No local characters loaded yet. Drop one or more <code>.5echar</code> files above or click <strong>+ Add Character Files…</strong>.';
    } else if (isMgr && campaigns.length === 0) {
      emptyEl.innerHTML = 'No campaigns yet. <a href="./server.html#campaigns" style="color:var(--accent);font-weight:600;">Create your first campaign</a> on the Campaign Server page.';
    } else if (isMgr) {
      emptyEl.innerHTML = 'No characters in this campaign yet. Upload <code>.5echar</code> files above or share a <strong>Join Campaign Link</strong> from <a href="./server.html#campaigns" style="color:var(--accent);font-weight:600;">Campaign &amp; Invites</a>.';
    } else if (auth.role === 'join') {
      emptyEl.innerHTML = activeCmp && activeCmp.allowPlayerCreate === false
        ? 'Player self-joining is currently disabled for this campaign. Ask your DM to re-enable it or upload your sheet.'
        : 'Upload your <code>.5echar</code> file above to join this campaign.';
    } else {
      emptyEl.textContent = 'No party characters visible yet.';
    }
    return;
  }

  emptyEl.classList.add('hidden');
  grid.classList.toggle('hidden', partyDisplay !== 'cards');
  tbl.classList.toggle('hidden', partyDisplay !== 'table');
  if (partyDisplay === 'cards') renderCards(sorted);
  else renderTable(sorted);
}

function syncRouteFromQuery() {
  const params = new URLSearchParams(window.location.search);
  const modeParam = params.get('mode');
  partyMode = modeParam === 'local' ? 'local' : modeParam === 'server' ? 'server' : (auth ? 'server' : 'local');
  const cmpParam = params.get('c');
  if (cmpParam) selectedCampaignId = cmpParam;
}

function bindEvents() {
  document.querySelectorAll('[role="tablist"]').forEach(bindTablistKeys);

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && partyMode === 'server' && auth && $('togglePartyAutoRefresh').checked && Date.now() - lastSyncedAt >= 30000) {
      refreshServerParty({ quiet: true });
    }
  });

  window.addEventListener('popstate', async () => {
    syncRouteFromQuery();
    if (partyMode === 'server' && auth) {
      render();
      await refreshCampaignsAndParty({ quiet: true });
      syncAutoRefresh();
    } else {
      stopAutoRefresh();
      render();
    }
  });

  $('btnPartyModeLocal').addEventListener('click', () => {
    partyMode = 'local';
    setPartyStatus('', 'info');
    stopAutoRefresh();
    updateUrlQuery({ push: true });
    render();
  });
  $('btnPartyModeServer').addEventListener('click', () => {
    partyMode = 'server';
    setPartyStatus('', 'info');
    updateUrlQuery({ push: true });
    render();
    if (auth) refreshCampaignsAndParty({ quiet: true });
    syncAutoRefresh();
  });
  $('btnPartySignOut').addEventListener('click', () => {
    withBusy($('btnPartySignOut'), 'Signing out…', () => clearSession('Signed out.', 'info', { signOut: true }));
  });
  $('btnPartyViewCards').addEventListener('click', () => { partyDisplay = 'cards'; render(); });
  $('btnPartyViewTable').addEventListener('click', () => { partyDisplay = 'table'; render(); });
  $('togglePartyAutoRefresh').addEventListener('change', e => {
    try { window.sessionStorage.setItem(AUTO_REFRESH_KEY, e.target.checked ? '1' : '0'); } catch { /* ignore */ }
    syncAutoRefresh();
  });
  $('btnRefreshParty').addEventListener('click', () => {
    if (partyMode === 'server') withBusy($('btnRefreshParty'), 'Refreshing…', () => refreshServerParty({ quiet: false }));
  });
  $('partyCampaignSelect').addEventListener('change', e => {
    selectedCampaignId = e.target.value;
    updateUrlQuery({ push: true });
    refreshServerParty({ quiet: true });
  });

  $('partySortSelect').addEventListener('change', e => {
    partySortKey = e.target.value || 'name';
    render();
  });
  $('btnPartySortDir').addEventListener('click', () => {
    partySortDir = partySortDir === 'asc' ? 'desc' : 'asc';
    render();
  });
  document.querySelectorAll('.party-sort-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.sortKey || 'name';
      if (partySortKey === key) partySortDir = partySortDir === 'asc' ? 'desc' : 'asc';
      else { partySortKey = key; partySortDir = 'asc'; }
      render();
    });
  });

  $('btnAddLocalPartyFiles').addEventListener('click', pickLocalFiles);
  $('localBinderFileInput').addEventListener('change', e => addLocalFiles(e.target.files));
  $('btnRefreshLocalBinder').addEventListener('click', refreshLocalFromDisk);
  $('btnClearLocalBinder').addEventListener('click', () => {
    localEntries = [];
    setPartyStatus('', 'info');
    render();
  });

  const dropzone = $('localBinderDropzone');
  ['dragenter', 'dragover'].forEach(ev => dropzone.addEventListener(ev, e => { e.preventDefault(); dropzone.classList.add('is-dragover'); }));
  ['dragleave', 'drop'].forEach(ev => dropzone.addEventListener(ev, e => { e.preventDefault(); dropzone.classList.remove('is-dragover'); }));
  dropzone.addEventListener('drop', async e => {
    const items = Array.from(e.dataTransfer?.items || []);
    if (items.length > 0 && items.some(it => typeof it.getAsFileSystemHandle === 'function')) {
      const files = [];
      const handles = [];
      for (const item of items) {
        if (item.kind !== 'file') continue;
        let handle = null;
        try {
          const h = await item.getAsFileSystemHandle();
          if (h && h.kind === 'file') handle = h;
        } catch { /* ignore */ }
        const file = handle ? await handle.getFile().catch(() => null) : item.getAsFile();
        if (file) {
          files.push(file);
          handles.push(handle);
        }
      }
      if (files.length > 0) await addLocalFiles(files, handles);
      return;
    }
    if (e.dataTransfer?.files?.length > 0) addLocalFiles(e.dataTransfer.files);
  });

  $('btnDownloadCampaignZip').addEventListener('click', async () => {
    if (!auth || !isCampaignManagerRole(auth.role) || !selectedCampaignId || exportInFlight) return;
    exportInFlight = true;
    const activeCmp = campaigns.find(c => c.id === selectedCampaignId);
    try {
      await runZipExportFlow({
        auth,
        scope: 'campaign',
        campaignId: selectedCampaignId,
        campaignName: activeCmp?.name || '',
        buttons: [$('btnDownloadCampaignZip')],
        setStatus: setPartyStatus
      });
    } finally {
      exportInFlight = false;
    }
  });

  const wireUploadBtn = (btnEl, inpEl, openAfter) => {
    btnEl.addEventListener('click', () => { inpEl.value = ''; inpEl.click(); });
    inpEl.addEventListener('change', async e => {
      const files = Array.from(e.target.files || []);
      if (!files.length) return;
      if (openAfter || files.length === 1) {
        await uploadFileToCampaign(files[0], { openAfter, triggerBtn: btnEl });
        return;
      }
      for (const f of files) {
        await uploadFileToCampaign(f, { openAfter: false, triggerBtn: btnEl });
      }
    });
  };
  wireUploadBtn($('btnUploadFileToServer'), $('serverUploadFileInput'), false);
  wireUploadBtn($('btnJoinWithFile'), $('joinUploadFileInput'), true);
}

async function init() {
  $('siteFooter').textContent = `5echar v${APP_VERSION}`;
  try {
    if (window.sessionStorage.getItem(AUTO_REFRESH_KEY) === '1') $('togglePartyAutoRefresh').checked = true;
  } catch { /* ignore */ }
  bindEvents();

  const hash = window.location.hash || '';
  if (hash.startsWith('#signup=') || hash.startsWith('#reset=')) {
    window.location.replace(`./server.html${hash}`);
    return;
  }

  const invite = decodeServerInviteFragment(hash);
  if (invite) {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    const confirmed = await confirmServerInviteConnect(invite.url);
    if (!confirmed) {
      setPartyStatus('Cancelled connecting to invite link.', 'info');
    } else {
      try {
        const { auth: nextAuth } = await authenticateCampaignToken(invite.url, invite.token, { preferredCampaignId: invite.campaignId });
        auth = nextAuth;
        const charRedirect = resolveCampaignCharRedirect(auth, invite.charId, window.location.href);
        if (charRedirect) {
          window.location.replace(charRedirect);
          return;
        }
        partyMode = 'server';
        selectedCampaignId = auth.campaignId || '';
        updateUrlQuery();
        await refreshCampaignsAndParty({ quiet: true });
        isLoading = false;
        render();
        syncAutoRefresh();
        return;
      } catch (err) {
        setPartyStatus(`Could not accept invite link: ${err.message}`, 'error');
      }
    }
  }

  auth = await getStoredCampaignAuth();
  syncRouteFromQuery();
  if (partyMode === 'server' && auth) {
    render();
    await refreshCampaignsAndParty({ quiet: true });
    syncAutoRefresh();
  }
  isLoading = false;
  render();
}

init();
