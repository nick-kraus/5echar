import { APP_VERSION } from '../constants.js';
import { $, escHtml } from '../utils.js';
import { computeDerived } from '../derived.js';
import { parseAndLoadJsonText, serializeEnvelope } from '../model.js';
import {
  decodeServerInviteFragment, buildServerInviteUrl,
  buildSameOriginPartyTabUrl, isCampaignManagerRole,
  buildCharacterPartySummary, sortPartySummaries, formatRelativeTime
} from '../campaign-helpers.js';
import {
  getStoredCampaignAuth, saveStoredCampaignAuth, clearStoredCampaignAuth,
  idbPutLocalTabHandoff, campaignFetch, copyTextToClipboard, downloadCampaignSheetsZip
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
let lastSyncedAt = 0;
let exportInFlight = false;
let isLoading = true;

function bindTablistKeys(tablistEl) {
  if (!tablistEl) return;
  tablistEl.addEventListener('keydown', e => {
    const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
    if (!keys.includes(e.key)) return;
    const tabs = Array.from(tablistEl.querySelectorAll('[role="tab"]'))
      .filter(el => !el.disabled && !el.classList.contains('hidden'));
    if (tabs.length < 2) return;
    const idx = tabs.indexOf(document.activeElement);
    if (idx < 0) return;
    e.preventDefault();
    let nextIdx = idx;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = tabs.length - 1;
    tabs[nextIdx].focus();
    tabs[nextIdx].click();
  });
}

async function withBusy(btn, busyText, fn) {
  if (btn?.disabled) return;
  const prevText = btn ? btn.textContent : '';
  if (btn) {
    btn.disabled = true;
    if (busyText) btn.textContent = busyText;
  }
  try {
    return await fn();
  } finally {
    if (btn) {
      btn.disabled = false;
      if (busyText) btn.textContent = prevText;
    }
  }
}

function setPartyStatus(msg, type = 'info') {
  const el = $('partyStatusMsg');
  if (!el) return;
  if (!msg) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  el.textContent = msg;
  el.className = `party-status-msg${type === 'warning' ? ' warning' : type === 'error' ? ' error' : ''}`;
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
      if (document.hidden) return;
      if (partyMode === 'server' && auth) refreshServerParty({ quiet: true });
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
  if (!entry) return;
  const campaignId = entry.campaignId || selectedCampaignId;
  if (!campaignId || !entry.id) return;
  const targetUrl = buildSameOriginPartyTabUrl({ mode: 'server', campaignId, charId: entry.id }, window.location.href);
  if (newTab) {
    const win = window.open(targetUrl, '_blank', 'noopener');
    if (!win) setPartyStatus('Popup blocked. Allow popups for this site to open characters in new tabs.', 'warning');
  } else {
    window.location.assign(targetUrl);
  }
}

async function addLocalFiles(fileList, handles = []) {
  if (!fileList || fileList.length === 0) return;
  let added = 0;
  const errors = [];
  for (let i = 0; i < fileList.length; i++) {
    const file = fileList[i];
    const handle = handles[i] || null;
    try {
      const rawText = await file.text();
      const loaded = parseAndLoadJsonText(rawText);
      const summary = buildCharacterPartySummary(loaded.character, computeDerived(loaded.character));
      const existingIdx = localEntries.findIndex(e =>
        (handle && e.handle && e.fileName === file.name) || (!handle && e.fileName === file.name && e.name === summary.name)
      );
      const entry = {
        id: existingIdx >= 0 ? localEntries[existingIdx].id : `local_${Date.now().toString(36)}_${i}`,
        fileName: file.name || `${summary.name}.5echar`,
        handle,
        rawText,
        lastModified: Number(file.lastModified) || Date.now(),
        updatedAt: new Date(Number(file.lastModified) || Date.now()).toISOString(),
        name: summary.name,
        playerName: summary.playerName,
        canEdit: true,
        canViewSheet: true,
        summary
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
      const rawText = await file.text();
      const loaded = parseAndLoadJsonText(rawText);
      const summary = buildCharacterPartySummary(loaded.character, computeDerived(loaded.character));
      entry.rawText = rawText;
      entry.fileName = file.name || entry.fileName;
      entry.lastModified = Number(file.lastModified) || Date.now();
      entry.updatedAt = new Date(entry.lastModified).toISOString();
      entry.name = summary.name;
      entry.playerName = summary.playerName;
      entry.summary = summary;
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
  try {
    const cmpRes = await campaignFetch(auth.serverUrl, '/api/campaigns', { token: auth.token });
    campaigns = Array.isArray(cmpRes?.campaigns) ? cmpRes.campaigns : [];
    if (!selectedCampaignId || !campaigns.some(c => c.id === selectedCampaignId)) {
      selectedCampaignId = auth.campaignId && campaigns.some(c => c.id === auth.campaignId)
        ? auth.campaignId
        : (campaigns[0]?.id || '');
    }
    await refreshServerParty({ quiet });
  } catch (err) {
    if (err.status === 401) {
      await clearStoredCampaignAuth();
      auth = null;
      campaigns = [];
      serverParty = [];
      setPartyStatus('Campaign session expired or revoked. Sign in on the Campaign Server page.', 'warning');
      render();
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
  try {
    const res = await campaignFetch(auth.serverUrl, `/api/campaigns/${encodeURIComponent(selectedCampaignId)}/characters`, {
      token: auth.token
    });
    serverParty = Array.isArray(res?.characters) ? res.characters : [];
    lastSyncedAt = Date.now();
    if (res?.campaign) {
      const idx = campaigns.findIndex(c => c.id === res.campaign.id);
      if (idx >= 0) campaigns[idx] = { ...campaigns[idx], ...res.campaign };
      else campaigns.push(res.campaign);
    }
    render();
    if (!quiet) setPartyStatus(`Synced ${serverParty.length} character(s).`, 'info');
  } catch (err) {
    if (err.status === 401) {
      await clearStoredCampaignAuth();
      auth = null;
      serverParty = [];
      setPartyStatus('Campaign token expired or was revoked.', 'warning');
      render();
      return;
    }
    if (!quiet) setPartyStatus(`Could not refresh party: ${err.message}`, 'error');
  }
}

async function uploadFileToCampaign(file, { openAfter = false, triggerBtn = null } = {}) {
  if (!auth || !selectedCampaignId || !file) return;
  await withBusy(triggerBtn, 'Uploading…', async () => {
    try {
      const text = await file.text();
      const loaded = parseAndLoadJsonText(text);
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
        window.location.assign(buildSameOriginPartyTabUrl({
          mode: 'server',
          campaignId: selectedCampaignId,
          charId: res.character.id
        }, window.location.href));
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
      const url = buildServerInviteUrl({
        url: auth.serverUrl,
        token: res.invite.token,
        campaignId: selectedCampaignId,
        charId: entry.id
      }, window.location.href, '');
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
      await campaignFetch(auth.serverUrl, `/api/characters/${encodeURIComponent(entry.id)}`, {
        method: 'DELETE',
        token: auth.token
      });
      await refreshServerParty({ quiet: true });
      setPartyStatus(`Removed "${entry.name}".`, 'info');
    } catch (err) {
      setPartyStatus(`Could not delete character: ${err.message}`, 'error');
    }
  });
}

function renderCards(items) {
  const grid = $('partyCardsGrid');
  grid.innerHTML = '';
  const isMgr = partyMode === 'server' && isCampaignManagerRole(auth?.role);

  items.forEach(entry => {
    const s = entry.summary || {};
    const hpPct = s.hpMax > 0 ? Math.min(100, Math.max(0, Math.round((s.hpCurrent / s.hpMax) * 100))) : 0;
    const isDown = s.hpMax > 0 && s.hpCurrent <= 0;

    const card = document.createElement('article');
    card.className = `pc-card${isDown ? ' is-down' : ''}`;

    const head = document.createElement('div');
    head.className = 'pc-card-head';
    if (s.portrait) {
      const img = document.createElement('img');
      img.className = 'pc-avatar';
      img.src = s.portrait;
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
    const h3 = document.createElement('h3');
    h3.className = 'pc-name';
    h3.textContent = s.name || entry.name || 'Unnamed';
    const sub = document.createElement('div');
    sub.className = 'pc-sub';
    sub.textContent = [s.classSummary, s.playerName ? `Player: ${s.playerName}` : ''].filter(Boolean).join(' · ') || 'Level 1';
    idDiv.append(h3, sub);
    head.appendChild(idDiv);
    card.appendChild(head);

    const hpWrap = document.createElement('div');
    hpWrap.className = 'pc-hp-wrap';
    hpWrap.innerHTML = `<div class="pc-hp-label"><span>HP</span><span>${s.hpCurrent ?? 0} / ${s.hpMax ?? 0}${s.hpTemp > 0 ? ` (+${s.hpTemp})` : ''}</span></div>`;
    const hpTrack = document.createElement('div');
    hpTrack.className = 'pc-hp-track';
    const hpFill = document.createElement('div');
    hpFill.className = `pc-hp-fill${hpPct <= 25 ? ' is-low' : hpPct <= 50 ? ' is-mid' : ''}`;
    hpFill.style.width = `${hpPct}%`;
    hpTrack.appendChild(hpFill);
    hpWrap.appendChild(hpTrack);
    card.appendChild(hpWrap);

    const stats = document.createElement('div');
    stats.className = 'pc-stats';
    const initStr = `${(s.initiative ?? 0) >= 0 ? '+' : ''}${s.initiative ?? 0}`;
    [['AC', s.ac ?? 10], ['PASSIVE', s.passivePerception ?? 10], ['SPELL DC', s.spellSaveDc ?? '—'], ['INIT', initStr]].forEach(([lbl, val]) => {
      const box = document.createElement('div');
      box.className = 'pc-stat-box';
      box.innerHTML = `<div class="pc-stat-lbl">${lbl}</div><div class="pc-stat-val">${escHtml(String(val))}</div>`;
      stats.appendChild(box);
    });
    card.appendChild(stats);

    const tags = document.createElement('div');
    tags.className = 'pc-tags';
    if (s.concentration) {
      const t = document.createElement('span');
      t.className = 'pc-tag is-conc';
      t.textContent = `Conc: ${s.concentration}`;
      tags.appendChild(t);
    }
    if (s.exhaustion > 0) {
      const t = document.createElement('span');
      t.className = 'pc-tag is-exh';
      t.textContent = `Exhaustion ${s.exhaustion}`;
      tags.appendChild(t);
    }
    (Array.isArray(s.conditions) ? s.conditions : []).forEach(cond => {
      const t = document.createElement('span');
      t.className = 'pc-tag';
      t.textContent = cond;
      tags.appendChild(t);
    });
    card.appendChild(tags);

    const metaRow = document.createElement('div');
    metaRow.className = 'pc-meta-row';
    const updTxt = entry.updatedAt ? `Updated ${formatRelativeTime(entry.updatedAt)}` : '';
    const roleTxt = partyMode === 'local' ? (entry.fileName || 'Local file') : (entry.canEdit ? 'Can edit' : 'Read-only');
    metaRow.textContent = [roleTxt, updTxt].filter(Boolean).join(' · ');
    card.appendChild(metaRow);

    const actions = document.createElement('div');
    actions.className = 'pc-actions';
    const canOpen = partyMode === 'local' || entry.canViewSheet !== false;
    if (canOpen) {
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'btn btn-xs btn-primary';
      openBtn.textContent = 'Open Sheet';
      openBtn.title = 'Open sheet (Ctrl+click or middle-click for a new tab)';
      openBtn.addEventListener('click', e => {
        const nt = Boolean(e.ctrlKey || e.metaKey || e.shiftKey);
        if (partyMode === 'local') openLocalEntry(entry, { newTab: nt });
        else openServerEntry(entry, { newTab: nt });
      });
      openBtn.addEventListener('auxclick', e => {
        if (e.button !== 1) return;
        e.preventDefault();
        if (partyMode === 'local') openLocalEntry(entry, { newTab: true });
        else openServerEntry(entry, { newTab: true });
      });
      actions.appendChild(openBtn);

      if (partyMode === 'server') {
        const tabLink = document.createElement('a');
        tabLink.className = 'btn btn-xs';
        tabLink.href = buildSameOriginPartyTabUrl({ mode: 'server', campaignId: entry.campaignId || selectedCampaignId, charId: entry.id }, window.location.href);
        tabLink.target = '_blank';
        tabLink.rel = 'noopener';
        tabLink.textContent = 'New Tab';
        tabLink.title = 'Open this sheet in a separate browser tab';
        actions.appendChild(tabLink);
      } else {
        const tabBtn = document.createElement('button');
        tabBtn.type = 'button';
        tabBtn.className = 'btn btn-xs';
        tabBtn.textContent = 'New Tab';
        tabBtn.title = 'Open this sheet in a separate browser tab';
        tabBtn.addEventListener('click', () => openLocalEntry(entry, { newTab: true }));
        actions.appendChild(tabBtn);
      }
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
      actions.append(copyBtn, delBtn);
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
      actions.appendChild(rmBtn);
    }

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
    const tr = document.createElement('tr');
    const statusParts = [];
    if (s.concentration) statusParts.push(`Conc: ${s.concentration}`);
    if (s.exhaustion > 0) statusParts.push(`Exh ${s.exhaustion}`);
    if (Array.isArray(s.conditions) && s.conditions.length) statusParts.push(s.conditions.join(', '));
    const initStr = `${(s.initiative ?? 0) >= 0 ? '+' : ''}${s.initiative ?? 0}`;

    tr.innerHTML = `
      <td><strong>${escHtml(s.name || entry.name || 'Unnamed')}</strong><div style="font-size:10.5px;color:var(--text-muted);">${escHtml(s.classSummary || '')}</div></td>
      <td>${escHtml(s.playerName || '—')}</td>
      <td class="num">${s.hpCurrent ?? 0} / ${s.hpMax ?? 0}${s.hpTemp > 0 ? `<div style="font-size:9.5px;color:var(--text-muted);">+${s.hpTemp} tmp</div>` : ''}</td>
      <td class="num">${s.ac ?? 10}</td>
      <td class="num">${s.passivePerception ?? 10}</td>
      <td class="num">${s.spellSaveDc ?? '—'}</td>
      <td class="num">${initStr}</td>
      <td>${escHtml(statusParts.join(' · ') || '—')}</td>
      <td><div class="party-table-actions"></div></td>
    `;
    const act = tr.querySelector('.party-table-actions');
    const canOpen = partyMode === 'local' || entry.canViewSheet !== false;
    if (canOpen) {
      const charLabel = s.name || entry.name || 'character';
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'btn btn-xs btn-primary';
      openBtn.textContent = 'Open';
      openBtn.addEventListener('click', e => {
        const nt = Boolean(e.ctrlKey || e.metaKey || e.shiftKey);
        if (partyMode === 'local') openLocalEntry(entry, { newTab: nt });
        else openServerEntry(entry, { newTab: nt });
      });
      openBtn.addEventListener('auxclick', e => {
        if (e.button !== 1) return;
        e.preventDefault();
        if (partyMode === 'local') openLocalEntry(entry, { newTab: true });
        else openServerEntry(entry, { newTab: true });
      });
      act.appendChild(openBtn);

      if (partyMode === 'server') {
        const tabLink = document.createElement('a');
        tabLink.className = 'btn btn-xs';
        tabLink.href = buildSameOriginPartyTabUrl({ mode: 'server', campaignId: entry.campaignId || selectedCampaignId, charId: entry.id }, window.location.href);
        tabLink.target = '_blank';
        tabLink.rel = 'noopener';
        tabLink.textContent = '↗';
        tabLink.title = 'Open in new tab';
        tabLink.setAttribute('aria-label', `Open ${charLabel} in new tab`);
        act.appendChild(tabLink);
      } else {
        const tabBtn = document.createElement('button');
        tabBtn.type = 'button';
        tabBtn.className = 'btn btn-xs';
        tabBtn.textContent = '↗';
        tabBtn.title = 'Open in new tab';
        tabBtn.setAttribute('aria-label', `Open ${charLabel} in new tab`);
        tabBtn.addEventListener('click', () => openLocalEntry(entry, { newTab: true }));
        act.appendChild(tabBtn);
      }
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
      act.append(copyBtn, delBtn);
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
      act.appendChild(rmBtn);
    }
    tbody.appendChild(tr);
  });
}

function render() {
  const isServer = partyMode === 'server';
  const isMgr = isCampaignManagerRole(auth?.role);

  $('btnPartyModeLocal').classList.toggle('active', !isServer);
  $('btnPartyModeLocal').setAttribute('aria-selected', isServer ? 'false' : 'true');
  $('btnPartyModeServer').classList.toggle('active', isServer);
  $('btnPartyModeServer').setAttribute('aria-selected', isServer ? 'true' : 'false');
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

  const showJoin = Boolean(isServer && auth && auth.role === 'join' && selectedCampaignId);
  $('campaignJoinBanner').classList.toggle('hidden', !showJoin);
  if (showJoin) {
    const cmp = campaigns.find(c => c.id === selectedCampaignId);
    $('campaignJoinInfo').textContent = `Invited to join "${cmp?.name || 'campaign'}". Upload your existing .5echar file to join.`;
  }

  $('btnPartyViewCards').classList.toggle('active', partyDisplay === 'cards');
  $('btnPartyViewCards').setAttribute('aria-pressed', partyDisplay === 'cards' ? 'true' : 'false');
  $('btnPartyViewTable').classList.toggle('active', partyDisplay === 'table');
  $('btnPartyViewTable').setAttribute('aria-pressed', partyDisplay === 'table' ? 'true' : 'false');

  document.querySelectorAll('.party-sort-btn').forEach(btn => {
    if (!btn.dataset.baseLabel) btn.dataset.baseLabel = btn.textContent.trim();
    const key = btn.dataset.sortKey || 'name';
    const active = key === partySortKey;
    btn.classList.toggle('is-active', active);
    btn.textContent = active
      ? `${btn.dataset.baseLabel} ${partySortDir === 'asc' ? '▲' : '▼'}`
      : btn.dataset.baseLabel;
    const th = btn.closest('th');
    if (th) {
      th.setAttribute('aria-sort', active ? (partySortDir === 'asc' ? 'ascending' : 'descending') : 'none');
    }
  });

  const rawList = isServer ? serverParty : localEntries;
  const sorted = sortPartySummaries(rawList, partySortKey, partySortDir);

  const emptyEl = $('partyEmptyState');
  const grid = $('partyCardsGrid');
  const tbl = $('partyTableWrap');

  if (isLoading) {
    emptyEl.classList.remove('hidden');
    emptyEl.textContent = 'Loading party…';
    grid.classList.add('hidden');
    tbl.classList.add('hidden');
    return;
  }

  if (isServer && !auth) {
    emptyEl.classList.remove('hidden');
    emptyEl.innerHTML = 'Not connected to a Campaign Server yet. Go to <a href="./server.html" style="color:var(--accent);font-weight:600;">Campaign Server</a> to sign in, or <a href="./server-guide.html" style="color:var(--accent);font-weight:600;">read the setup guide</a>.';
    grid.classList.add('hidden');
    tbl.classList.add('hidden');
    return;
  }

  if (sorted.length === 0) {
    emptyEl.classList.remove('hidden');
    emptyEl.innerHTML = isServer
      ? 'No characters in this campaign yet. Upload a <code>.5echar</code> file above or share a <strong>Join Campaign Link</strong> from <a href="./server.html#campaigns" style="color:var(--accent);font-weight:600;">Campaign &amp; Invites</a>.'
      : 'No local characters loaded yet. Drop one or more <code>.5echar</code> files above or click <strong>+ Add Character Files…</strong>.';
    grid.classList.add('hidden');
    tbl.classList.add('hidden');
    return;
  }

  emptyEl.classList.add('hidden');
  grid.classList.toggle('hidden', partyDisplay !== 'cards');
  tbl.classList.toggle('hidden', partyDisplay !== 'table');
  if (partyDisplay === 'cards') renderCards(sorted);
  else renderTable(sorted);
}

function bindEvents() {
  document.querySelectorAll('[role="tablist"]').forEach(bindTablistKeys);

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && partyMode === 'server' && auth && $('togglePartyAutoRefresh').checked) {
      if (Date.now() - lastSyncedAt >= 30000) refreshServerParty({ quiet: true });
    }
  });

  window.addEventListener('popstate', async () => {
    const p = new URLSearchParams(window.location.search);
    const modeParam = p.get('mode');
    if (modeParam === 'local') partyMode = 'local';
    else if (modeParam === 'server') partyMode = 'server';
    else partyMode = auth ? 'server' : 'local';
    const cmpParam = p.get('c');
    if (cmpParam) selectedCampaignId = cmpParam;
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
    withBusy($('btnPartySignOut'), 'Signing out…', async () => {
      if (auth?.serverUrl && auth?.token) {
        try {
          await campaignFetch(auth.serverUrl, '/api/auth/logout', { method: 'POST', token: auth.token });
        } catch { /* ignore */ }
      }
      await clearStoredCampaignAuth();
      auth = null;
      campaigns = [];
      serverParty = [];
      selectedCampaignId = '';
      lastSyncedAt = 0;
      stopAutoRefresh();
      setPartyStatus('Signed out.', 'info');
      render();
    });
  });
  $('btnPartyViewCards').addEventListener('click', () => { partyDisplay = 'cards'; render(); });
  $('btnPartyViewTable').addEventListener('click', () => { partyDisplay = 'table'; render(); });
  $('togglePartyAutoRefresh').addEventListener('change', e => {
    try {
      window.sessionStorage.setItem(AUTO_REFRESH_KEY, e.target.checked ? '1' : '0');
    } catch { /* ignore */ }
    syncAutoRefresh();
  });
  $('btnRefreshParty').addEventListener('click', () => {
    if (partyMode === 'server') {
      withBusy($('btnRefreshParty'), 'Refreshing…', () => refreshServerParty({ quiet: false }));
    } else {
      refreshLocalFromDisk();
    }
  });
  $('partyCampaignSelect').addEventListener('change', e => {
    selectedCampaignId = e.target.value;
    updateUrlQuery({ push: true });
    refreshServerParty({ quiet: true });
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
  ['dragenter', 'dragover'].forEach(ev => {
    dropzone.addEventListener(ev, e => { e.preventDefault(); dropzone.classList.add('is-dragover'); });
  });
  ['dragleave', 'drop'].forEach(ev => {
    dropzone.addEventListener(ev, e => { e.preventDefault(); dropzone.classList.remove('is-dragover'); });
  });
  dropzone.addEventListener('drop', e => {
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) addLocalFiles(files);
  });

  $('btnUploadFileToServer').addEventListener('click', () => {
    const inp = $('serverUploadFileInput');
    inp.value = '';
    inp.click();
  });
  $('btnDownloadCampaignZip').addEventListener('click', async () => {
    if (!auth || !isCampaignManagerRole(auth.role) || !selectedCampaignId || exportInFlight) return;
    exportInFlight = true;
    const btn = $('btnDownloadCampaignZip');
    btn.disabled = true;
    const activeCmp = campaigns.find(c => c.id === selectedCampaignId);
    try {
      setPartyStatus('Listing campaign sheets…', 'info');
      const res = await downloadCampaignSheetsZip({
        serverUrl: auth.serverUrl,
        token: auth.token,
        scope: 'campaign',
        campaignId: selectedCampaignId,
        campaignName: activeCmp?.name || '',
        onProgress: (done, total) => setPartyStatus(`Exporting ${done} / ${total} character sheets…`, 'info')
      });
      if (res.count === 0) {
        setPartyStatus(`No character sheets in "${activeCmp?.name || 'campaign'}" yet.`, 'info');
      } else {
        setPartyStatus(`Downloaded ${res.fileName} (${res.count} sheet${res.count === 1 ? '' : 's'}).`, 'info');
      }
    } catch (err) {
      setPartyStatus(`Export failed: ${err.message}`, 'error');
    } finally {
      exportInFlight = false;
      btn.disabled = false;
    }
  });
  $('serverUploadFileInput').addEventListener('change', e => {
    const file = e.target.files?.[0];
    if (file) uploadFileToCampaign(file, { openAfter: false, triggerBtn: $('btnUploadFileToServer') });
  });

  $('btnJoinWithFile').addEventListener('click', () => {
    const inp = $('joinUploadFileInput');
    inp.value = '';
    inp.click();
  });
  $('joinUploadFileInput').addEventListener('change', e => {
    const file = e.target.files?.[0];
    if (file) uploadFileToCampaign(file, { openAfter: true, triggerBtn: $('btnJoinWithFile') });
  });
}

async function init() {
  $('siteFooter').textContent = `5echar v${APP_VERSION}`;
  try {
    if (window.sessionStorage.getItem(AUTO_REFRESH_KEY) === '1') {
      $('togglePartyAutoRefresh').checked = true;
    }
  } catch { /* ignore */ }
  bindEvents();

  const params = new URLSearchParams(window.location.search);
  const hash = window.location.hash || '';

  if (hash.startsWith('#signup=') || hash.startsWith('#reset=')) {
    window.location.replace(`./server.html${hash}`);
    return;
  }

  const invite = decodeServerInviteFragment(hash);
  if (invite) {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    try {
      const me = await campaignFetch(invite.url, '/api/me', { token: invite.token });
      auth = await saveStoredCampaignAuth({
        serverUrl: invite.url,
        token: invite.token,
        role: me.role,
        userId: me.userId || '',
        username: me.username || '',
        displayName: me.displayName || me.username || '',
        campaignId: invite.campaignId || me.campaignId || '',
        characterId: me.characterId || '',
        label: me.label || ''
      });
      if (invite.charId) {
        window.location.replace(buildSameOriginPartyTabUrl({
          mode: 'server',
          campaignId: invite.campaignId || auth.campaignId,
          charId: invite.charId
        }, window.location.href));
        return;
      }
      if (auth.role === 'player' && auth.characterId) {
        window.location.replace(buildSameOriginPartyTabUrl({
          mode: 'server',
          campaignId: auth.campaignId,
          charId: auth.characterId
        }, window.location.href));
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

  auth = await getStoredCampaignAuth();
  const modeParam = params.get('mode');
  if (modeParam === 'local') partyMode = 'local';
  else if (modeParam === 'server') partyMode = 'server';
  else partyMode = auth ? 'server' : 'local';

  const cmpParam = params.get('c');
  if (cmpParam) selectedCampaignId = cmpParam;

  if (partyMode === 'server' && auth) {
    render();
    await refreshCampaignsAndParty({ quiet: true });
    syncAutoRefresh();
  }
  isLoading = false;
  render();
}

init();
