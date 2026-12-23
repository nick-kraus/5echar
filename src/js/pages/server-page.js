import { APP_VERSION } from '../constants.js';
import { $, escHtml } from '../utils.js';
import {
  normalizeServerUrl, decodeServerInviteFragment, buildServerInviteUrl,
  decodeServerSignupFragment, buildServerSignupUrl,
  decodePasswordResetFragment, buildPasswordResetUrl,
  isCampaignManagerRole, formatRelativeTime,
  buildPartyDashboardUrl, pickDefaultCampaignId, formatCampaignAccountLabel,
  SERVER_CHECK_RETRY_DELAYS_MS, isRetryableServerCheckError, formatServerCheckError
} from '../campaign-helpers.js';
import {
  getStoredCampaignAuth, clearStoredCampaignAuth,
  getLastCampaignServerUrl, rememberLastCampaignServerUrl,
  campaignFetch, formatBytes, copyTextToClipboard,
  bindTablistKeys, withBusy, setStatusMessage, setTabActive,
  authenticateCampaignToken, resolveCampaignCharRedirect,
  signOutCampaignSession, runZipExportFlow,
  confirmServerInviteConnect, confirmReplaceActiveSession
} from '../campaign-api.js';

let auth = null;
let campaigns = [];
let selectedCampaignId = '';
let invites = [];
let overview = null;
let lastHealth = null;
let activeTab = 'overview'; // 'overview' | 'users' | 'campaigns'
let authTab = 'login'; // 'login' | 'register'
let resetExpanded = false;
let resetMethod = 'recovery'; // 'recovery' | 'link'
let inviteExpanded = false;
let recoveryManageExpanded = false;
let pendingRecoveryCode = '';
let showRevokedTokens = false;
let showRevokedCodes = false;
let showRevokedInvites = false;
let initialized = false;
let checkedServerUrl = '';
let lastServerUrl = '';
let invitesFetchSeq = 0;
let serverCheckRetryTimer = null;
let serverCheckSeq = 0;

function cancelServerCheckRetry({ invalidate = false } = {}) {
  if (serverCheckRetryTimer !== null) {
    clearTimeout(serverCheckRetryTimer);
    serverCheckRetryTimer = null;
  }
  if (invalidate) serverCheckSeq++;
}

const setStatus = (msg, type = 'info') => setStatusMessage($('serverStatusMsg'), msg, type);

function setPassToggleState(btn, inp, visible) {
  if (!btn || !inp) return;
  inp.type = visible ? 'text' : 'password';
  btn.setAttribute('aria-pressed', visible ? 'true' : 'false');
  btn.setAttribute('aria-label', visible ? 'Hide passphrase' : 'Show passphrase');
  btn.textContent = visible ? 'Hide' : 'Show';
}

function resetPassVisibility(scope = document) {
  scope.querySelectorAll('.pass-toggle-btn').forEach(btn => {
    const inp = btn.dataset.togglePass ? $(btn.dataset.togglePass) : null;
    if (inp) setPassToggleState(btn, inp, false);
  });
}

function setCreatedLinkBox(visible, label = '', url = '', rawCode = '') {
  const box = $('lastCreatedLinkBox');
  if (!box) return;
  box.classList.toggle('hidden', !visible);
  $('lastCreatedLinkLabel').textContent = visible ? (label || 'Link Created') : 'Link Created';
  $('lastCreatedLinkInput').value = visible ? url : '';
  $('lastCreatedRawCode').textContent = visible ? rawCode : '';
  $('lastCreatedRawCodeWrap').classList.toggle('hidden', !visible || !rawCode);
}

const showCreatedLink = (label, url, rawCode = '') => setCreatedLinkBox(true, label, url, rawCode);
const hideCreatedLink = () => setCreatedLinkBox(false);

function makeActionBtn(text, { cls = 'btn btn-xs', danger = false, busyText = '', confirmMsg = '', onClick }) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = danger ? `${cls} btn-ghost` : cls;
  if (danger) btn.style.color = 'var(--accent)';
  btn.textContent = text;
  btn.addEventListener('click', () => {
    if (confirmMsg && !confirm(confirmMsg)) return;
    if (busyText) withBusy(btn, busyText, onClick);
    else onClick(btn);
  });
  return btn;
}

function renderRevocableList({ listEl, toggleEl, labelEl, showRevoked, items, emptyText, noneActiveText, renderItem }) {
  listEl.innerHTML = '';
  const revokedCount = items.filter(it => Boolean(it.revokedAt)).length;
  toggleEl.checked = showRevoked;
  labelEl.textContent = revokedCount > 0 ? `Show revoked (${revokedCount})` : 'Show revoked';
  const visible = showRevoked ? items : items.filter(it => !it.revokedAt);
  if (items.length === 0) {
    listEl.innerHTML = `<div style="font-size:12px;color:var(--text-muted);font-style:italic;">${emptyText}</div>`;
    return;
  }
  if (visible.length === 0) {
    listEl.innerHTML = `<div style="font-size:12px;color:var(--text-muted);font-style:italic;">${noneActiveText}</div>`;
    return;
  }
  visible.forEach(item => listEl.appendChild(renderItem(item)));
}

function bindBusyForm(formEl, btnEl, busyText, fn) {
  formEl.addEventListener('submit', e => {
    e.preventDefault();
    withBusy(btnEl, busyText, fn);
  });
}

async function restoreServerUrlAfterSignOut(url) {
  const norm = normalizeServerUrl(url || lastServerUrl || '');
  if (!norm) return;
  lastServerUrl = norm;
  const inp = $('campaignServerUrlInput');
  if (inp) inp.value = norm;
  try {
    lastHealth = await campaignFetch(norm, '/api/health');
    checkedServerUrl = norm;
  } catch {
    lastHealth = null;
    checkedServerUrl = '';
  }
}

async function clearSession(msg, type = 'warning', { fullReset = false } = {}) {
  cancelServerCheckRetry({ invalidate: true });
  const prevUrl = auth?.serverUrl || lastServerUrl;
  if (fullReset) await signOutCampaignSession(auth);
  else await clearStoredCampaignAuth();
  auth = null;
  campaigns = [];
  invites = [];
  overview = null;
  hideCreatedLink();
  if (fullReset) {
    selectedCampaignId = '';
    activeTab = 'overview';
    authTab = 'login';
    resetExpanded = false;
    resetMethod = 'recovery';
    recoveryManageExpanded = false;
    pendingRecoveryCode = '';
    showRevokedTokens = false;
    showRevokedCodes = false;
    showRevokedInvites = false;
    resetPassVisibility(document);
    $('recoveryCodeValue').textContent = '';
  }
  await restoreServerUrlAfterSignOut(prevUrl);
  setStatus(msg, type);
  render();
}

function updateTabHash(tab, { push = true } = {}) {
  try {
    const qs = selectedCampaignId && tab === 'campaigns' ? `?c=${encodeURIComponent(selectedCampaignId)}` : '';
    const nextUrl = `${window.location.pathname}${qs}#${tab}`;
    const curUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (curUrl === nextUrl) return;
    if (push) window.history.pushState({ tab, campaignId: selectedCampaignId }, '', nextUrl);
    else window.history.replaceState({ tab, campaignId: selectedCampaignId }, '', nextUrl);
  } catch { /* ignore */ }
}

async function copyLink(url, msg, promptLabel = 'Copy this link:') {
  const copied = await copyTextToClipboard(url, promptLabel);
  setStatus(copied ? msg : 'Copy the value from the prompt.', 'info');
}

async function connectWithToken(serverUrl, token, { preferredCampaignId = '', openCharId = '', knownMe = null } = {}) {
  cancelServerCheckRetry({ invalidate: true });
  try {
    const { auth: nextAuth } = await authenticateCampaignToken(serverUrl, token, { preferredCampaignId, knownMe });
    lastServerUrl = nextAuth.serverUrl;
    checkedServerUrl = nextAuth.serverUrl;
    auth = nextAuth;
    if (!selectedCampaignId) selectedCampaignId = auth.campaignId || '';
    const charRedirect = resolveCampaignCharRedirect(auth, openCharId, window.location.href);
    if (charRedirect) {
      window.location.assign(charRedirect);
      return true;
    }
    if (auth.role === 'join' || auth.role === 'viewer') {
      window.location.assign(buildPartyDashboardUrl(selectedCampaignId));
      return true;
    }
    activeTab = auth.role === 'admin'
      ? (activeTab === 'campaigns' || activeTab === 'users' ? activeTab : 'overview')
      : 'campaigns';
    await refreshAll({ quiet: true });
    render();
    setStatus(
      auth.role === 'dm' && campaigns.length === 0
        ? 'Welcome. Create your first campaign below.'
        : `Signed in${auth.username ? ` as ${auth.username}` : ''} (${auth.role.toUpperCase()}).`,
      'info'
    );
    return true;
  } catch (err) {
    setStatus(`Could not connect: ${err.message}`, 'error');
    return false;
  }
}

async function finishAccountAuth(url, res, { fallbackUsername = '', fallbackDisplayName = '', captureRecovery = false, allowDisabled = false, disabledMsg = '' } = {}) {
  if (captureRecovery) pendingRecoveryCode = res.recoveryCode || '';
  if (allowDisabled && (res.disabled || !res.token)) {
    setStatus(res.message || disabledMsg, 'warning');
    render();
    return;
  }
  if (activeTab !== 'campaigns' && activeTab !== 'users') {
    activeTab = res.role === 'admin' ? 'overview' : 'campaigns';
  }
  const username = res.user?.username || fallbackUsername;
  await connectWithToken(url, res.token, {
    knownMe: {
      role: res.role,
      userId: res.user?.id || '',
      username,
      displayName: res.user?.displayName || fallbackDisplayName || username
    }
  });
}

async function refreshAll({ quiet = false } = {}) {
  if (!auth) return;
  try {
    if (auth.role === 'admin') {
      await refreshOverview({ quiet: true });
      if (auth) await refreshInvites();
    } else {
      const cmpRes = await campaignFetch(auth.serverUrl, '/api/campaigns', { token: auth.token });
      campaigns = Array.isArray(cmpRes?.campaigns) ? cmpRes.campaigns : [];
      selectedCampaignId = pickDefaultCampaignId(campaigns, selectedCampaignId, auth.campaignId);
      if (isCampaignManagerRole(auth.role)) await refreshInvites();
    }
    render();
    if (!quiet && auth) setStatus('Refreshed.', 'info');
  } catch (err) {
    if (err.status === 401) {
      await clearSession('Session expired or revoked. Sign in again.');
      return;
    }
    if (!quiet) setStatus(`Could not load server data: ${err.message}`, 'error');
  }
}

async function refreshOverview({ quiet = false } = {}) {
  if (!auth || auth.role !== 'admin') {
    overview = null;
    return;
  }
  try {
    const res = await campaignFetch(auth.serverUrl, '/api/admin/overview', { token: auth.token });
    overview = res;
    if (Array.isArray(res?.campaigns)) {
      campaigns = res.campaigns;
      if (!selectedCampaignId || !campaigns.some(c => c.id === selectedCampaignId)) {
        selectedCampaignId = campaigns[0]?.id || '';
      }
    }
    renderOverview();
    renderUsers();
    renderCampaignControls();
    if (!quiet) setStatus('Refreshed server overview.', 'info');
  } catch (err) {
    if (err.status === 401) {
      await clearSession('Admin session expired or revoked. Sign in again.');
      return;
    }
    if (!quiet) setStatus(`Could not load overview: ${err.message}`, 'error');
  }
}

async function refreshInvites() {
  if (!auth || !isCampaignManagerRole(auth.role) || !selectedCampaignId) {
    invites = [];
    renderInvites();
    return;
  }
  const seq = ++invitesFetchSeq;
  const targetCmp = selectedCampaignId;
  const tokenUsed = auth.token;
  try {
    const res = await campaignFetch(auth.serverUrl, `/api/campaigns/${encodeURIComponent(targetCmp)}/invites`, { token: tokenUsed });
    if (seq !== invitesFetchSeq || !auth || auth.token !== tokenUsed || selectedCampaignId !== targetCmp) return;
    invites = Array.isArray(res?.invites) ? res.invites : [];
  } catch (err) {
    if (seq !== invitesFetchSeq || !auth || auth.token !== tokenUsed || selectedCampaignId !== targetCmp) return;
    if (err.status === 401) {
      await clearSession('Session expired or revoked. Sign in again.');
      return;
    }
    invites = [];
  }
  renderInvites();
}

async function createAndCopyInvite(role, label = '', triggerBtn = null) {
  const targetCmpId = selectedCampaignId;
  if (!auth || !isCampaignManagerRole(auth.role) || !targetCmpId) return;
  if (role === 'dm' && auth.role !== 'admin') return;
  await withBusy(triggerBtn, 'Creating…', async () => {
    try {
      const res = await campaignFetch(auth.serverUrl, `/api/campaigns/${encodeURIComponent(targetCmpId)}/invites`, {
        method: 'POST',
        token: auth.token,
        body: { role, label }
      });
      const url = buildServerInviteUrl({ url: auth.serverUrl, token: res.invite.token, campaignId: targetCmpId }, window.location.href, 'party.html');
      const kind = role === 'dm' ? 'Scoped DM Link' : role === 'join' ? 'Campaign Join Link' : 'Read-Only Party Link';
      const cmp = campaigns.find(c => c.id === targetCmpId);
      showCreatedLink(`${kind}${cmp?.name ? ` (${cmp.name})` : ''}`, url);
      await copyLink(url, `Copied ${kind}.`);
      await refreshInvites();
      if (auth.role === 'admin') await refreshOverview({ quiet: true });
    } catch (err) {
      setStatus(`Could not create invite: ${err.message}`, 'error');
    }
  });
}

async function deleteCampaign(cmp, triggerBtn = null) {
  if (!auth || !cmp?.id) return;
  const canDelete = auth.role === 'admin' || (auth.role === 'dm' && auth.userId && cmp.ownerUserId === auth.userId);
  if (!canDelete || !confirm(`Delete campaign "${cmp.name}" and all characters inside it?`)) return;
  await withBusy(triggerBtn, 'Deleting…', async () => {
    try {
      await campaignFetch(auth.serverUrl, `/api/campaigns/${encodeURIComponent(cmp.id)}`, { method: 'DELETE', token: auth.token });
      if (selectedCampaignId === cmp.id) selectedCampaignId = '';
      await refreshAll({ quiet: true });
      setStatus(`Deleted campaign "${cmp.name}".`, 'info');
    } catch (err) {
      setStatus(`Delete failed: ${err.message}`, 'error');
    }
  });
}

async function patchSelectedCampaign(body, successMsg = '') {
  if (!auth || !selectedCampaignId) return;
  try {
    await campaignFetch(auth.serverUrl, `/api/campaigns/${encodeURIComponent(selectedCampaignId)}`, {
      method: 'PATCH',
      token: auth.token,
      body
    });
    await refreshAll({ quiet: true });
    if (successMsg) setStatus(successMsg, 'info');
  } catch (err) {
    if (err.status === 401) {
      await clearSession('Session expired or revoked. Sign in again.');
      return;
    }
    renderCampaignControls();
    setStatus(`Update failed: ${err.message}`, 'error');
  }
}

async function revokeByPath(path, successMsg, refreshAfter) {
  try {
    await campaignFetch(auth.serverUrl, path, { method: 'DELETE', token: auth.token });
    await refreshAfter();
    setStatus(successMsg, 'info');
  } catch (err) {
    setStatus(`Could not revoke: ${err.message}`, 'error');
  }
}

function renderOverview() {
  const stats = overview?.stats || { campaignCount: 0, userCount: 0, characterCount: 0, totalPayloadBytes: 0 };
  $('adminStatsGrid').innerHTML = [
    ['Campaigns', stats.campaignCount],
    ['Users', stats.userCount ?? 0],
    ['Characters', stats.characterCount],
    ['Storage', formatBytes(stats.totalPayloadBytes)]
  ].map(([lbl, val]) => `<div class="admin-stat-box"><div class="admin-stat-lbl">${lbl}</div><div class="admin-stat-val">${escHtml(String(val))}</div></div>`).join('');

  const cmpList = $('adminCampaignsList');
  cmpList.innerHTML = '';
  const cmps = Array.isArray(overview?.campaigns) ? overview.campaigns : [];
  if (cmps.length === 0) {
    cmpList.innerHTML = '<div style="font-size:12px;color:var(--text-muted);font-style:italic;">No campaigns yet. Create one in Campaign &amp; Invites.</div>';
  } else {
    cmps.forEach(cmp => {
      const row = document.createElement('div');
      row.className = 'admin-campaign-row';
      const info = document.createElement('div');
      info.className = 'admin-campaign-info';
      const nm = document.createElement('div');
      nm.className = 'admin-campaign-name';
      nm.textContent = cmp.name;
      const meta = document.createElement('div');
      meta.className = 'admin-campaign-meta';
      const vis = cmp.partyVisibility === 'summary' ? 'Summary only' : cmp.partyVisibility === 'none' ? 'Own sheet only' : 'Full sheets';
      meta.textContent = [
        cmp.ownerUsername ? `Owner: ${cmp.ownerUsername}` : '',
        `${cmp.characterCount ?? 0} char${cmp.characterCount === 1 ? '' : 's'}`,
        `${cmp.activeInviteCount ?? 0} link${cmp.activeInviteCount === 1 ? '' : 's'}`,
        vis,
        formatBytes(cmp.payloadBytes || 0)
      ].filter(Boolean).join(' · ');
      info.append(nm, meta);

      const act = document.createElement('div');
      act.className = 'admin-campaign-actions';
      const partyLink = document.createElement('a');
      partyLink.className = 'btn btn-xs btn-primary';
      partyLink.href = `./party.html?mode=server&c=${encodeURIComponent(cmp.id)}`;
      partyLink.textContent = 'Party';
      act.append(
        partyLink,
        makeActionBtn('Manage', {
          onClick: async () => {
            selectedCampaignId = cmp.id;
            activeTab = 'campaigns';
            updateTabHash('campaigns');
            await refreshInvites();
            render();
          }
        }),
        makeActionBtn('Delete', { danger: true, onClick: btn => deleteCampaign(cmp, btn) })
      );
      row.append(info, act);
      cmpList.appendChild(row);
    });
  }

  renderRevocableList({
    listEl: $('adminTokensList'),
    toggleEl: $('toggleShowRevokedTokens'),
    labelEl: $('lblShowRevokedTokens'),
    showRevoked: showRevokedTokens,
    items: Array.isArray(overview?.tokens) ? overview.tokens : [],
    emptyText: 'No links or sessions yet.',
    noneActiveText: 'No active links or sessions. Check &ldquo;Show revoked&rdquo; to view past entries.',
    renderItem: tok => {
      const row = document.createElement('div');
      row.className = `campaign-invite-row${tok.revokedAt ? ' is-revoked' : ''}`;
      const main = document.createElement('div');
      main.className = 'admin-token-main';
      const badge = document.createElement('span');
      badge.className = `admin-role-badge role-${tok.role}`;
      badge.textContent = tok.role;
      const text = document.createElement('span');
      text.textContent = [tok.username || tok.label || tok.role, tok.campaignName || '', tok.createdAt ? formatRelativeTime(tok.createdAt) : '', tok.revokedAt ? 'revoked' : ''].filter(Boolean).join(' · ');
      main.append(badge, text);
      row.appendChild(main);
      if (tok.isCurrent) {
        const cur = document.createElement('span');
        cur.style.cssText = 'font-size:10.5px;color:var(--text-muted);';
        cur.textContent = 'active';
        row.appendChild(cur);
      } else if (!tok.revokedAt) {
        const target = tok.username || tok.label || '';
        row.appendChild(makeActionBtn('Revoke', {
          danger: true,
          busyText: 'Revoking…',
          confirmMsg: `Revoke ${tok.role} link/session${target ? ` for "${target}"` : ''}?`,
          onClick: () => revokeByPath(`/api/invites/${encodeURIComponent(tok.id)}`, 'Revoked link or session.', async () => {
            await refreshOverview({ quiet: true });
            await refreshInvites();
          })
        }));
      }
      return row;
    }
  });
}

function renderUsers() {
  if (overview?.settings) $('toggleSignupsEnabled').checked = Boolean(overview.settings.signupsEnabled);

  renderRevocableList({
    listEl: $('adminSignupCodesList'),
    toggleEl: $('toggleShowRevokedCodes'),
    labelEl: $('lblShowRevokedCodes'),
    showRevoked: showRevokedCodes,
    items: Array.isArray(overview?.signupCodes) ? overview.signupCodes : [],
    emptyText: 'No signup codes yet. Create one above to invite DMs.',
    noneActiveText: 'No active signup codes. Check &ldquo;Show revoked&rdquo; to view revoked codes.',
    renderItem: sc => {
      const exhausted = sc.maxUses !== null && sc.usesCount >= sc.maxUses;
      const row = document.createElement('div');
      row.className = `campaign-invite-row${sc.revokedAt || exhausted ? ' is-revoked' : ''}`;
      const main = document.createElement('div');
      main.className = 'admin-token-main';
      const hint = document.createElement('code');
      hint.textContent = sc.codeHint || 'code';
      const txt = document.createElement('span');
      const useText = sc.maxUses === null ? `${sc.usesCount} used` : `${sc.usesCount}/${sc.maxUses} used`;
      txt.textContent = [sc.label, useText, sc.revokedAt ? 'revoked' : (exhausted ? 'full' : '')].filter(Boolean).join(' · ');
      main.append(hint, txt);
      row.appendChild(main);
      if (!sc.revokedAt) {
        row.appendChild(makeActionBtn('Revoke', {
          danger: true,
          busyText: 'Revoking…',
          confirmMsg: `Revoke signup code "${sc.label || sc.codeHint || 'code'}"?`,
          onClick: () => revokeByPath(`/api/admin/signup-codes/${encodeURIComponent(sc.id)}`, 'Revoked signup code.', () => refreshOverview({ quiet: true }))
        }));
      }
      return row;
    }
  });

  const usersList = $('adminUsersList');
  usersList.innerHTML = '';
  const users = Array.isArray(overview?.users) ? overview.users : [];
  if (users.length === 0) {
    usersList.innerHTML = '<div style="font-size:12px;color:var(--text-muted);font-style:italic;">No registered accounts yet.</div>';
    return;
  }
  users.forEach(u => {
    const row = document.createElement('div');
    row.className = `admin-campaign-row${u.disabledAt ? ' is-disabled' : ''}`;
    const info = document.createElement('div');
    info.className = 'admin-campaign-info';
    const title = document.createElement('div');
    title.className = 'admin-token-main';
    const badge = document.createElement('span');
    badge.className = `admin-role-badge role-${u.role}`;
    badge.textContent = u.role;
    const nm = document.createElement('strong');
    nm.style.fontSize = '12.5px';
    nm.textContent = u.username;
    title.append(badge, nm);
    const meta = document.createElement('div');
    meta.className = 'admin-campaign-meta';
    meta.textContent = [
      u.displayName && u.displayName !== u.username ? u.displayName : '',
      `${u.campaignCount ?? 0} campaign${u.campaignCount === 1 ? '' : 's'}`,
      u.disabledAt ? 'disabled' : ''
    ].filter(Boolean).join(' · ');
    info.append(title, meta);

    const act = document.createElement('div');
    act.className = 'admin-campaign-actions';
    act.appendChild(makeActionBtn('Reset Link', {
      busyText: 'Creating…',
      onClick: async () => {
        try {
          const res = await campaignFetch(auth.serverUrl, `/api/admin/users/${encodeURIComponent(u.id)}/reset-token`, { method: 'POST', token: auth.token });
          const url = buildPasswordResetUrl({ url: auth.serverUrl, token: res.reset.token, username: u.username }, window.location.href);
          showCreatedLink(`24-Hour Reset Link (${u.username})`, url);
          await copyLink(url, `Copied 24-hour password reset link for ${u.username}.`);
          await refreshOverview({ quiet: true });
        } catch (err) {
          setStatus(`Could not create reset link: ${err.message}`, 'error');
        }
      }
    }));

    if (!u.isCurrent) {
      act.append(
        makeActionBtn(u.disabledAt ? 'Enable' : 'Disable', {
          busyText: 'Saving…',
          onClick: async () => {
            try {
              await campaignFetch(auth.serverUrl, `/api/admin/users/${encodeURIComponent(u.id)}`, {
                method: 'PATCH',
                token: auth.token,
                body: { disabled: !u.disabledAt }
              });
              await refreshOverview({ quiet: true });
              setStatus(u.disabledAt ? `Enabled ${u.username}.` : `Disabled ${u.username}.`, 'info');
            } catch (err) {
              setStatus(`Update failed: ${err.message}`, 'error');
            }
          }
        }),
        makeActionBtn('Delete', {
          danger: true,
          busyText: 'Deleting…',
          confirmMsg: `Delete account "${u.username}" and all campaigns they own?`,
          onClick: async () => {
            try {
              await campaignFetch(auth.serverUrl, `/api/admin/users/${encodeURIComponent(u.id)}`, { method: 'DELETE', token: auth.token });
              await refreshAll({ quiet: true });
              setStatus(`Deleted account "${u.username}".`, 'info');
            } catch (err) {
              setStatus(`Delete failed: ${err.message}`, 'error');
            }
          }
        })
      );
    }
    row.append(info, act);
    usersList.appendChild(row);
  });
}

function renderInvites() {
  renderRevocableList({
    listEl: $('campaignInviteList'),
    toggleEl: $('toggleShowRevokedInvites'),
    labelEl: $('lblShowRevokedInvites'),
    showRevoked: showRevokedInvites,
    items: invites,
    emptyText: 'No invite links created yet.',
    noneActiveText: 'No active invite links. Check &ldquo;Show revoked&rdquo; to view revoked links.',
    renderItem: inv => {
      const row = document.createElement('div');
      row.className = `campaign-invite-row${inv.revokedAt ? ' is-revoked' : ''}`;
      const info = document.createElement('span');
      info.textContent = `${inv.label || inv.role} · ${inv.role.toUpperCase()}${inv.revokedAt ? ' (revoked)' : ''}`;
      row.appendChild(info);
      if (!inv.revokedAt) {
        row.appendChild(makeActionBtn('Revoke', {
          danger: true,
          busyText: 'Revoking…',
          confirmMsg: `Revoke ${inv.role} invite${inv.label ? ` "${inv.label}"` : ''}?`,
          onClick: () => revokeByPath(`/api/invites/${encodeURIComponent(inv.id)}`, 'Revoked invite link.', async () => {
            await refreshInvites();
            if (auth.role === 'admin') await refreshOverview({ quiet: true });
          })
        }));
      }
      return row;
    }
  });
}

function renderCampaignControls() {
  const sel = $('campaignSelect');
  sel.innerHTML = '';
  campaigns.forEach(c => {
    const opt = document.createElement('option');
    opt.value = c.id;
    opt.textContent = `${c.name} (${c.characterCount ?? 0})`;
    if (c.id === selectedCampaignId) opt.selected = true;
    sel.appendChild(opt);
  });
  const activeCmp = campaigns.find(c => c.id === selectedCampaignId);
  const isAdmin = auth?.role === 'admin';
  const isDmAccount = auth?.role === 'dm' && Boolean(auth.userId);
  $('campaignCreateBox').classList.toggle('hidden', !isAdmin && !isDmAccount);
  $('campaignActiveSettings').classList.toggle('hidden', !activeCmp);
  $('btnDeleteCampaign').classList.toggle('hidden', !(isAdmin || (isDmAccount && activeCmp?.ownerUserId === auth.userId)));
  $('btnCopyDmInvite').classList.toggle('hidden', !isAdmin);
  if (activeCmp) {
    $('campaignVisibilitySelect').value = activeCmp.partyVisibility || 'full';
    $('campaignAllowJoinToggle').checked = Boolean(activeCmp.allowPlayerCreate);
    $('btnCopyJoinInvite').classList.toggle('btn-primary', Boolean(activeCmp.allowPlayerCreate));
    $('btnOpenActiveCampaignParty').href = buildPartyDashboardUrl(activeCmp.id);
  }
}

function render() {
  $('serverLoadingState').classList.toggle('hidden', initialized);
  $('recoveryCodeBanner').classList.toggle('hidden', !pendingRecoveryCode);
  if (pendingRecoveryCode) $('recoveryCodeValue').textContent = pendingRecoveryCode;
  if (!initialized) {
    $('campaignConnectPane').classList.add('hidden');
    $('campaignManagePane').classList.add('hidden');
    return;
  }

  $('campaignConnectPane').classList.toggle('hidden', Boolean(auth));
  $('campaignManagePane').classList.toggle('hidden', !auth);

  if (!auth) {
    $('campaignSetupBox').classList.toggle('hidden', !lastHealth || lastHealth.initialized !== false);
    $('campaignAuthBox').classList.toggle('hidden', !lastHealth || lastHealth.initialized !== true);
    setTabActive($('btnAuthTabLogin'), authTab === 'login');
    setTabActive($('btnAuthTabRegister'), authTab === 'register');
    $('campaignLoginPane').classList.toggle('hidden', authTab !== 'login');
    $('campaignRegisterPane').classList.toggle('hidden', authTab !== 'register');
    const signupsPaused = Boolean(lastHealth && lastHealth.initialized === true && lastHealth.signupsEnabled === false);
    $('registerPausedNotice').classList.toggle('hidden', !signupsPaused);
    $('btnCampaignRegisterSubmit').disabled = signupsPaused;
    $('campaignResetPane').classList.toggle('hidden', !resetExpanded);
    setTabActive($('btnResetTabRecovery'), resetMethod === 'recovery');
    setTabActive($('btnResetTabLink'), resetMethod === 'link');
    $('resetModeRecovery').classList.toggle('hidden', resetMethod !== 'recovery');
    $('resetModeLink').classList.toggle('hidden', resetMethod !== 'link');
    $('campaignInvitePasteBox').classList.toggle('hidden', !inviteExpanded);
    return;
  }

  $('campaignConnectedMeta').textContent = formatCampaignAccountLabel(auth);
  $('btnOpenPartyLink').href = buildPartyDashboardUrl(selectedCampaignId);
  const hasAccount = Boolean(auth.userId);
  $('btnToggleRecoveryManage').classList.toggle('hidden', !hasAccount);
  $('campaignRecoveryManageBox').classList.toggle('hidden', !hasAccount || !recoveryManageExpanded);

  const isAdmin = auth.role === 'admin';
  const isMgr = isCampaignManagerRole(auth.role);
  $('campaignNonManagerPane').classList.toggle('hidden', isMgr);
  if (!isMgr) {
    $('campaignNonManagerText').textContent = `Connected as ${auth.role.toUpperCase()}. Use the Party Dashboard or Character Sheet to play.`;
    const partyHref = buildPartyDashboardUrl(selectedCampaignId);
    $('btnNonManagerParty').href = partyHref;
    $('btnNonManagerSheet').href = resolveCampaignCharRedirect(auth, '', window.location.href) || './';
  }
  $('campaignAdminTabs').classList.toggle('hidden', !isAdmin);
  if (!isAdmin) activeTab = 'campaigns';

  setTabActive($('btnTabOverview'), isAdmin && activeTab === 'overview');
  setTabActive($('btnTabUsers'), isAdmin && activeTab === 'users');
  setTabActive($('btnTabCampaigns'), activeTab === 'campaigns');

  $('paneOverview').classList.toggle('hidden', !isAdmin || activeTab !== 'overview');
  $('paneUsers').classList.toggle('hidden', !isAdmin || activeTab !== 'users');
  $('paneCampaigns').classList.toggle('hidden', !isMgr || (isAdmin && activeTab !== 'campaigns'));

  if (isMgr) renderCampaignControls();
  if (isAdmin) {
    renderOverview();
    renderUsers();
  }
}

function bindEvents() {
  window.addEventListener('beforeunload', e => {
    if (pendingRecoveryCode) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  window.addEventListener('popstate', async () => {
    if (!auth) return;
    const h = window.location.hash || '';
    const nextCmp = new URLSearchParams(window.location.search).get('c') || '';
    const nextTab = h === '#users' ? 'users' : h === '#campaigns' ? 'campaigns' : 'overview';
    activeTab = auth.role === 'admin' ? nextTab : 'campaigns';
    if (nextCmp && campaigns.some(c => c.id === nextCmp)) selectedCampaignId = nextCmp;
    render();
    if (activeTab === 'campaigns') await refreshInvites();
    else if (auth.role === 'admin') await refreshOverview({ quiet: true });
  });

  document.querySelectorAll('[role="tablist"]').forEach(bindTablistKeys);

  document.querySelectorAll('.pass-toggle-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const inp = btn.dataset.togglePass ? $(btn.dataset.togglePass) : null;
      if (inp) setPassToggleState(btn, inp, inp.type === 'password');
    });
  });

  $('btnCopyLastLink').addEventListener('click', async () => {
    const val = $('lastCreatedLinkInput').value;
    if (val) await copyLink(val, 'Copied link to clipboard.');
  });
  $('btnDismissLastLink').addEventListener('click', hideCreatedLink);

  $('toggleShowRevokedTokens').addEventListener('change', e => { showRevokedTokens = Boolean(e.target.checked); renderOverview(); });
  $('toggleShowRevokedCodes').addEventListener('change', e => { showRevokedCodes = Boolean(e.target.checked); renderUsers(); });
  $('toggleShowRevokedInvites').addEventListener('change', e => { showRevokedInvites = Boolean(e.target.checked); renderInvites(); });

  $('campaignServerUrlInput').addEventListener('input', e => {
    cancelServerCheckRetry({ invalidate: true });
    if (lastHealth && normalizeServerUrl(e.target.value) !== checkedServerUrl) {
      lastHealth = null;
      checkedServerUrl = '';
      render();
    }
  });

  async function runServerCheck(url, retryIndex = 0) {
    const btn = $('btnCampaignCheckServer');
    if (btn?.disabled) return;
    cancelServerCheckRetry();
    const seq = ++serverCheckSeq;
    const maxRetries = SERVER_CHECK_RETRY_DELAYS_MS.length;
    await withBusy(btn, retryIndex > 0 ? 'Retrying…' : 'Checking…', async () => {
      try {
        setStatus(
          retryIndex > 0
            ? `Retrying server check (retry ${retryIndex} of ${maxRetries})…`
            : 'Checking server…',
          'info'
        );
        const health = await campaignFetch(url, '/api/health');
        if (auth || seq !== serverCheckSeq || normalizeServerUrl($('campaignServerUrlInput').value) !== url) return;
        lastHealth = health;
        checkedServerUrl = url;
        lastServerUrl = url;
        void rememberLastCampaignServerUrl(url);
        $('campaignServerUrlInput').value = url;
        setStatus(
          lastHealth.initialized
            ? (lastHealth.signupsEnabled
              ? 'Server found. Sign in, or register a DM account with a signup code.'
              : 'Server found. Sign in with your account (new DM signups are currently paused).')
            : 'Fresh server detected. Create the server admin account to get started.',
          'info'
        );
        render();
      } catch (err) {
        if (auth || seq !== serverCheckSeq || normalizeServerUrl($('campaignServerUrlInput').value) !== url) return;
        lastHealth = null;
        checkedServerUrl = '';
        if (isRetryableServerCheckError(err) && retryIndex < maxRetries) {
          const delayMs = SERVER_CHECK_RETRY_DELAYS_MS[retryIndex];
          const retryDelaySec = Math.round(delayMs / 1000);
          setStatus(
            formatServerCheckError(err, { retryIndex: retryIndex + 1, maxRetries, retryDelaySec }),
            'error'
          );
          serverCheckRetryTimer = setTimeout(() => {
            serverCheckRetryTimer = null;
            if (auth || seq !== serverCheckSeq || normalizeServerUrl($('campaignServerUrlInput').value) !== url) return;
            runServerCheck(url, retryIndex + 1);
          }, delayMs);
        } else if (isRetryableServerCheckError(err)) {
          setStatus(
            formatServerCheckError(err, { retryIndex: maxRetries + 1, maxRetries }),
            'error'
          );
        } else {
          setStatus(formatServerCheckError(err), 'error');
        }
        render();
      }
    });
  }

  $('formCheckServer').addEventListener('submit', e => {
    e.preventDefault();
    if ($('btnCampaignCheckServer')?.disabled) return;
    cancelServerCheckRetry({ invalidate: true });
    const url = normalizeServerUrl($('campaignServerUrlInput').value);
    if (!url) {
      setStatus('Enter a valid HTTPS URL (or http://localhost).', 'error');
      return;
    }
    runServerCheck(url, 0);
  });

  $('btnAuthTabLogin').addEventListener('click', () => { authTab = 'login'; render(); });
  $('btnAuthTabRegister').addEventListener('click', () => { authTab = 'register'; resetExpanded = false; render(); });
  $('btnToggleResetPane').addEventListener('click', () => { resetExpanded = !resetExpanded; render(); });
  $('btnResetTabRecovery').addEventListener('click', () => { resetMethod = 'recovery'; render(); });
  $('btnResetTabLink').addEventListener('click', () => { resetMethod = 'link'; render(); });
  $('btnToggleInvitePaste').addEventListener('click', () => { inviteExpanded = !inviteExpanded; render(); });
  $('btnToggleRecoveryManage').addEventListener('click', () => { recoveryManageExpanded = !recoveryManageExpanded; render(); });
  $('btnCopyRecoveryCode').addEventListener('click', async () => {
    if (pendingRecoveryCode) await copyLink(pendingRecoveryCode, 'Copied recovery code. Save it somewhere safe.', 'Copy this recovery code:');
  });
  $('btnDismissRecoveryCode').addEventListener('click', () => {
    pendingRecoveryCode = '';
    $('recoveryCodeValue').textContent = '';
    render();
  });

  bindBusyForm($('campaignRecoveryManageBox'), $('btnGenerateRecoveryCode'), 'Generating…', async () => {
    if (!auth?.userId) return;
    const passphrase = $('campaignRecoveryRotatePassInput').value;
    if (!passphrase) {
      setStatus('Enter your current passphrase to generate a new recovery code.', 'error');
      return;
    }
    try {
      const res = await campaignFetch(auth.serverUrl, '/api/auth/recovery-code', {
        method: 'POST',
        token: auth.token,
        body: { passphrase }
      });
      $('campaignRecoveryRotatePassInput').value = '';
      resetPassVisibility($('campaignRecoveryManageBox'));
      recoveryManageExpanded = false;
      pendingRecoveryCode = res.recoveryCode || '';
      setStatus('Generated a new one-time recovery code. Save it now.', 'info');
      render();
    } catch (err) {
      setStatus(`Could not generate recovery code: ${err.message}`, 'error');
    }
  });

  bindBusyForm($('campaignInvitePasteBox'), $('btnConnectInviteLink'), 'Opening…', async () => {
    const raw = $('campaignInviteLinkInput').value.trim();
    const signup = raw.includes('#signup=') ? decodeServerSignupFragment(raw.slice(raw.indexOf('#signup='))) : null;
    if (signup) {
      $('campaignInviteLinkInput').value = '';
      inviteExpanded = false;
      lastHealth = { ok: true, initialized: true, signupsEnabled: true };
      checkedServerUrl = signup.url;
      lastServerUrl = signup.url;
      authTab = 'register';
      resetExpanded = false;
      $('campaignServerUrlInput').value = signup.url;
      $('campaignRegCodeInput').value = signup.code;
      setStatus('Signup code loaded. Choose a username and passphrase to create your DM account.', 'info');
      render();
      $('campaignRegUserInput').focus();
      return;
    }
    const reset = raw.includes('#reset=') ? decodePasswordResetFragment(raw.slice(raw.indexOf('#reset='))) : null;
    if (reset) {
      $('campaignInviteLinkInput').value = '';
      inviteExpanded = false;
      lastHealth = { ok: true, initialized: true };
      checkedServerUrl = reset.url;
      lastServerUrl = reset.url;
      authTab = 'login';
      resetExpanded = true;
      resetMethod = 'link';
      $('campaignServerUrlInput').value = reset.url;
      $('campaignResetTokenInput').value = reset.token;
      setStatus(`Enter a new passphrase (8+ characters)${reset.username ? ` for ${reset.username}` : ''}.`, 'info');
      render();
      $('campaignResetPassInput').focus();
      return;
    }
    const inv = decodeServerInviteFragment(raw.includes('#server=') ? raw.slice(raw.indexOf('#server=')) : raw);
    if (!inv) {
      setStatus('That does not look like a valid invite, signup, or reset link.', 'error');
      return;
    }
    await connectWithToken(inv.url, inv.token, { preferredCampaignId: inv.campaignId, openCharId: inv.charId });
  });

  bindBusyForm($('campaignSetupBox'), $('btnCampaignSetupSubmit'), 'Creating…', async () => {
    const url = normalizeServerUrl($('campaignServerUrlInput').value);
    const username = $('campaignSetupUserInput').value.trim() || 'admin';
    const displayName = $('campaignSetupDisplayInput').value.trim();
    const passphrase = $('campaignSetupPassInput').value;
    if (!url || passphrase.length < 8) {
      setStatus('Enter a valid server URL and a passphrase of at least 8 characters.', 'error');
      return;
    }
    try {
      const res = await campaignFetch(url, '/api/setup', { method: 'POST', body: { username, displayName, passphrase } });
      $('campaignSetupPassInput').value = '';
      resetPassVisibility($('campaignSetupBox'));
      await finishAccountAuth(url, res, { fallbackUsername: username, fallbackDisplayName: displayName, captureRecovery: true });
    } catch (err) {
      setStatus(`Setup failed: ${err.message}`, 'error');
    }
  });

  bindBusyForm($('campaignLoginPane'), $('btnCampaignLoginSubmit'), 'Signing in…', async () => {
    const url = normalizeServerUrl($('campaignServerUrlInput').value);
    const username = $('campaignLoginUserInput').value.trim();
    const passphrase = $('campaignLoginPassInput').value;
    if (!url || !username || !passphrase) {
      setStatus('Enter your server URL, username, and passphrase.', 'error');
      return;
    }
    try {
      const res = await campaignFetch(url, '/api/auth/login', { method: 'POST', body: { username, passphrase } });
      $('campaignLoginPassInput').value = '';
      resetPassVisibility($('campaignLoginPane'));
      await finishAccountAuth(url, res, { fallbackUsername: username });
    } catch (err) {
      setStatus(`Sign-in failed: ${err.message}`, 'error');
    }
  });

  bindBusyForm($('campaignRegisterPane'), $('btnCampaignRegisterSubmit'), 'Creating…', async () => {
    const url = normalizeServerUrl($('campaignServerUrlInput').value);
    const signupCode = $('campaignRegCodeInput').value.trim();
    const username = $('campaignRegUserInput').value.trim();
    const displayName = $('campaignRegDisplayInput').value.trim();
    const passphrase = $('campaignRegPassInput').value;
    if (!url || !signupCode || !username || passphrase.length < 8) {
      setStatus('Enter server URL, signup code, username, and a passphrase of at least 8 characters.', 'error');
      return;
    }
    try {
      const res = await campaignFetch(url, '/api/auth/register', {
        method: 'POST',
        body: { signupCode, username, displayName, passphrase }
      });
      $('campaignRegPassInput').value = '';
      $('campaignRegCodeInput').value = '';
      resetPassVisibility($('campaignRegisterPane'));
      await finishAccountAuth(url, res, { fallbackUsername: username, fallbackDisplayName: displayName, captureRecovery: true });
    } catch (err) {
      setStatus(`Registration failed: ${err.message}`, 'error');
    }
  });

  bindBusyForm($('resetModeRecovery'), $('btnCampaignRecoverySubmit'), 'Resetting…', async () => {
    const url = normalizeServerUrl($('campaignServerUrlInput').value);
    const username = $('campaignRecoveryUserInput').value.trim();
    const recoveryCode = $('campaignRecoveryCodeInput').value.trim();
    const passphrase = $('campaignRecoveryPassInput').value;
    if (!url || !username || !recoveryCode || passphrase.length < 8) {
      setStatus('Enter server URL, username, 8-word recovery code, and a new passphrase of at least 8 characters.', 'error');
      return;
    }
    try {
      const res = await campaignFetch(url, '/api/auth/reset', { method: 'POST', body: { username, recoveryCode, passphrase } });
      $('campaignRecoveryPassInput').value = '';
      $('campaignRecoveryCodeInput').value = '';
      resetPassVisibility($('resetModeRecovery'));
      resetExpanded = false;
      await finishAccountAuth(url, res, {
        fallbackUsername: username,
        captureRecovery: true,
        allowDisabled: true,
        disabledMsg: 'Passphrase updated, but this account is disabled. Save your new recovery code above.'
      });
    } catch (err) {
      setStatus(`Recovery failed: ${err.message}`, 'error');
    }
  });

  bindBusyForm($('resetModeLink'), $('btnCampaignResetSubmit'), 'Setting…', async () => {
    const rawTok = $('campaignResetTokenInput').value.trim();
    const parsedFromUrl = rawTok.includes('#reset=')
      ? decodePasswordResetFragment(rawTok.slice(rawTok.indexOf('#reset=')))
      : null;
    const url = normalizeServerUrl(parsedFromUrl?.url || $('campaignServerUrlInput').value);
    const token = parsedFromUrl?.token || rawTok;
    const passphrase = $('campaignResetPassInput').value;
    if (!url || !token || passphrase.length < 8) {
      setStatus('Enter a valid reset link/token and a new passphrase of at least 8 characters.', 'error');
      return;
    }
    try {
      const res = await campaignFetch(url, '/api/auth/reset', { method: 'POST', body: { token, passphrase } });
      $('campaignResetPassInput').value = '';
      $('campaignResetTokenInput').value = '';
      resetPassVisibility($('resetModeLink'));
      resetExpanded = false;
      await finishAccountAuth(url, res, {
        captureRecovery: true,
        allowDisabled: true,
        disabledMsg: 'Passphrase updated, but this account is disabled. Save your new recovery code above.'
      });
    } catch (err) {
      setStatus(`Reset failed: ${err.message}`, 'error');
    }
  });

  $('btnCampaignSignOut').addEventListener('click', () => {
    withBusy($('btnCampaignSignOut'), 'Signing out…', () => clearSession('Signed out.', 'info', { fullReset: true }));
  });

  const switchTab = async (tab, refreshFn) => {
    activeTab = tab;
    updateTabHash(tab);
    render();
    await refreshFn();
  };
  $('btnTabOverview').addEventListener('click', () => switchTab('overview', () => refreshOverview({ quiet: true })));
  $('btnTabUsers').addEventListener('click', () => switchTab('users', () => refreshOverview({ quiet: true })));
  $('btnTabCampaigns').addEventListener('click', () => switchTab('campaigns', refreshInvites));

  $('btnRefreshOverview').addEventListener('click', () => withBusy($('btnRefreshOverview'), 'Refreshing…', () => refreshOverview({ quiet: false })));
  $('btnRefreshUsers').addEventListener('click', () => withBusy($('btnRefreshUsers'), 'Refreshing…', () => refreshOverview({ quiet: false })));

  $('toggleSignupsEnabled').addEventListener('change', async e => {
    if (!auth || auth.role !== 'admin') return;
    try {
      await campaignFetch(auth.serverUrl, '/api/admin/settings', {
        method: 'PATCH',
        token: auth.token,
        body: { signupsEnabled: Boolean(e.target.checked) }
      });
      await refreshOverview({ quiet: true });
      setStatus(e.target.checked ? 'New DM signups enabled.' : 'New DM signups paused.', 'info');
    } catch (err) {
      if (err.status === 401) {
        await clearSession('Admin session expired or revoked. Sign in again.');
        return;
      }
      renderUsers();
      setStatus(`Could not update signup setting: ${err.message}`, 'error');
    }
  });

  bindBusyForm($('formCreateSignupCode'), $('btnCreateSignupCode'), 'Creating…', async () => {
    if (!auth || auth.role !== 'admin') return;
    const label = $('signupLabelInput').value.trim() || 'DM Signup';
    const rawUses = $('signupUsesSelect').value;
    const maxUses = rawUses ? Number(rawUses) : null;
    try {
      const res = await campaignFetch(auth.serverUrl, '/api/admin/signup-codes', {
        method: 'POST',
        token: auth.token,
        body: { label, maxUses }
      });
      $('signupLabelInput').value = '';
      const url = buildServerSignupUrl({ url: auth.serverUrl, code: res.signupCode.code }, window.location.href);
      showCreatedLink(`DM Signup Link: ${label}`, url, res.signupCode.code);
      await copyLink(url, `Copied signup link (code: ${res.signupCode.code}).`);
      await refreshOverview({ quiet: true });
    } catch (err) {
      setStatus(`Could not create signup code: ${err.message}`, 'error');
    }
  });

  bindBusyForm($('campaignCreateBox'), $('btnCreateCampaign'), 'Creating…', async () => {
    const name = $('campaignNewNameInput').value.trim();
    const canCreate = auth && (auth.role === 'admin' || (auth.role === 'dm' && Boolean(auth.userId)));
    if (!canCreate || !name) return;
    try {
      const res = await campaignFetch(auth.serverUrl, '/api/campaigns', {
        method: 'POST',
        token: auth.token,
        body: { name, partyVisibility: 'full', allowPlayerCreate: true }
      });
      $('campaignNewNameInput').value = '';
      selectedCampaignId = res.campaign.id;
      await refreshAll({ quiet: true });
      setStatus(`Created campaign "${res.campaign.name}".`, 'info');
    } catch (err) {
      setStatus(`Could not create campaign: ${err.message}`, 'error');
    }
  });

  $('campaignSelect').addEventListener('change', async e => {
    selectedCampaignId = e.target.value;
    updateTabHash('campaigns');
    await refreshInvites();
    render();
  });
  $('campaignVisibilitySelect').addEventListener('change', e => patchSelectedCampaign({ partyVisibility: e.target.value }, 'Updated teammate visibility.'));
  $('campaignAllowJoinToggle').addEventListener('change', e => patchSelectedCampaign(
    { allowPlayerCreate: Boolean(e.target.checked) },
    e.target.checked ? 'Player self-join enabled.' : 'Player self-join disabled.'
  ));

  $('btnCopyDmInvite').addEventListener('click', () => {
    const cmp = campaigns.find(c => c.id === selectedCampaignId);
    createAndCopyInvite('dm', cmp ? `${cmp.name} DM Link` : 'Campaign DM Link', $('btnCopyDmInvite'));
  });
  $('btnCopyJoinInvite').addEventListener('click', () => createAndCopyInvite('join', 'Campaign Join Link', $('btnCopyJoinInvite')));
  $('btnCopyViewerInvite').addEventListener('click', () => createAndCopyInvite('viewer', 'Read-Only Party Link', $('btnCopyViewerInvite')));
  $('btnDeleteCampaign').addEventListener('click', () => {
    const cmp = campaigns.find(c => c.id === selectedCampaignId);
    if (cmp) deleteCampaign(cmp, $('btnDeleteCampaign'));
  });

  const exportZip = opts => runZipExportFlow({
    auth,
    ...opts,
    buttons: [$('btnDownloadAllSheetsZip'), $('btnDownloadCampaignZip')],
    setStatus
  });
  $('btnDownloadAllSheetsZip').addEventListener('click', () => {
    if (auth?.role === 'admin') exportZip({ scope: 'server' });
  });
  $('btnDownloadCampaignZip').addEventListener('click', () => {
    const cmp = campaigns.find(c => c.id === selectedCampaignId);
    if (cmp) exportZip({ scope: 'campaign', campaignId: cmp.id, campaignName: cmp.name });
  });
}

async function initHashLink(decoded, { signupsEnabled, nextAuthTab, expandReset, msg, focusEl }) {
  cancelServerCheckRetry({ invalidate: true });
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  const confirmed = await confirmReplaceActiveSession('Opening this link');
  if (!confirmed) return false;
  await clearStoredCampaignAuth();
  auth = null;
  lastHealth = signupsEnabled ? { ok: true, initialized: true, signupsEnabled: true } : { ok: true, initialized: true };
  checkedServerUrl = decoded.url;
  lastServerUrl = decoded.url;
  authTab = nextAuthTab;
  resetExpanded = expandReset;
  $('campaignServerUrlInput').value = decoded.url;
  setStatus(msg, 'info');
  initialized = true;
  render();
  focusEl?.focus();
  return true;
}

async function init() {
  $('siteFooter').textContent = `5echar v${APP_VERSION}`;
  bindEvents();

  const params = new URLSearchParams(window.location.search);
  const hash = window.location.hash || '';

  const signup = decodeServerSignupFragment(hash);
  if (signup) {
    const accepted = await initHashLink(signup, {
      signupsEnabled: true,
      nextAuthTab: 'register',
      expandReset: false,
      msg: 'Signup code loaded. Choose a username and passphrase to create your DM account.',
      focusEl: $('campaignRegUserInput')
    });
    if (accepted) {
      $('campaignRegCodeInput').value = signup.code;
      return;
    }
    setStatus('Cancelled opening link.', 'info');
  }

  const reset = decodePasswordResetFragment(hash);
  if (reset) {
    const accepted = await initHashLink(reset, {
      signupsEnabled: false,
      nextAuthTab: 'login',
      expandReset: true,
      msg: `Enter a new passphrase (8+ characters)${reset.username ? ` for ${reset.username}` : ''}.`,
      focusEl: $('campaignResetPassInput')
    });
    if (accepted) {
      resetMethod = 'link';
      $('campaignResetTokenInput').value = reset.token;
      render();
      return;
    }
    setStatus('Cancelled opening link.', 'info');
  }

  const invite = decodeServerInviteFragment(hash);
  if (invite) {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    const confirmed = await confirmServerInviteConnect(invite.url);
    if (confirmed) {
      initialized = true;
      await connectWithToken(invite.url, invite.token, { preferredCampaignId: invite.campaignId, openCharId: invite.charId });
      return;
    }
    setStatus('Cancelled connecting to invite link.', 'info');
  }

  activeTab = hash === '#users' ? 'users' : hash === '#campaigns' ? 'campaigns' : 'overview';
  auth = await getStoredCampaignAuth();
  if (auth?.serverUrl) lastServerUrl = auth.serverUrl;
  else if (!$('campaignServerUrlInput').value.trim()) {
    const remembered = await getLastCampaignServerUrl();
    if (remembered) {
      lastServerUrl = remembered;
      $('campaignServerUrlInput').value = remembered;
    }
  }
  const queryCmp = params.get('c') || '';
  if (queryCmp) selectedCampaignId = queryCmp;
  initialized = true;
  if (auth) await refreshAll({ quiet: true });
  else render();
}

init();
