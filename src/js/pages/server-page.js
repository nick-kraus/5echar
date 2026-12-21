import { APP_VERSION } from '../constants.js';
import { $, escHtml } from '../utils.js';
import {
  normalizeServerUrl, decodeServerInviteFragment, buildServerInviteUrl,
  decodeServerSignupFragment, buildServerSignupUrl,
  decodePasswordResetFragment, buildPasswordResetUrl,
  isCampaignManagerRole, formatRelativeTime
} from '../campaign-helpers.js';
import {
  getStoredCampaignAuth, saveStoredCampaignAuth, clearStoredCampaignAuth,
  campaignFetch, formatBytes, copyTextToClipboard, downloadCampaignSheetsZip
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
let exportInFlight = false;
let initialized = false;
let checkedServerUrl = '';
let lastServerUrl = '';

function setPassToggleState(btn, inp, visible) {
  if (!btn || !inp) return;
  inp.type = visible ? 'text' : 'password';
  btn.setAttribute('aria-pressed', visible ? 'true' : 'false');
  btn.setAttribute('aria-label', visible ? 'Hide passphrase' : 'Show passphrase');
  btn.textContent = visible ? 'Hide' : 'Show';
}

function resetPassVisibility(scope = document) {
  scope.querySelectorAll('.pass-toggle-btn').forEach(btn => {
    const targetId = btn.dataset.togglePass;
    const inp = targetId ? $(targetId) : null;
    if (inp) setPassToggleState(btn, inp, false);
  });
}

function showCreatedLink(label, url, rawCode = '') {
  const box = $('lastCreatedLinkBox');
  if (!box) return;
  $('lastCreatedLinkLabel').textContent = label || 'Link Created';
  $('lastCreatedLinkInput').value = url || '';
  const codeWrap = $('lastCreatedRawCodeWrap');
  const codeEl = $('lastCreatedRawCode');
  if (rawCode) {
    codeEl.textContent = rawCode;
    codeWrap.classList.remove('hidden');
  } else {
    codeEl.textContent = '';
    codeWrap.classList.add('hidden');
  }
  box.classList.remove('hidden');
}

function hideCreatedLink() {
  const box = $('lastCreatedLinkBox');
  if (!box) return;
  box.classList.add('hidden');
  $('lastCreatedLinkInput').value = '';
  $('lastCreatedRawCode').textContent = '';
  $('lastCreatedRawCodeWrap').classList.add('hidden');
}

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

function setStatus(msg, type = 'info') {
  const el = $('serverStatusMsg');
  if (!el) return;
  if (!msg) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  el.textContent = msg;
  el.className = `party-status-msg${type === 'warning' ? ' warning' : type === 'error' ? ' error' : ''}`;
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

async function copyLink(url, msg) {
  const copied = await copyTextToClipboard(url);
  setStatus(copied ? msg : 'Copy the link from the prompt.', 'info');
}

async function connectWithToken(serverUrl, token, { preferredCampaignId = '', openCharId = '', knownMe = null } = {}) {
  const normUrl = normalizeServerUrl(serverUrl);
  if (!normUrl || !token) {
    setStatus('Enter a valid server URL and invite link.', 'error');
    return false;
  }
  try {
    const me = knownMe || await campaignFetch(normUrl, '/api/me', { token });
    lastServerUrl = normUrl;
    checkedServerUrl = normUrl;
    auth = await saveStoredCampaignAuth({
      serverUrl: normUrl,
      token,
      role: me.role,
      userId: me.userId || '',
      username: me.username || '',
      displayName: me.displayName || me.username || '',
      campaignId: preferredCampaignId || me.campaignId || '',
      characterId: me.characterId || '',
      label: me.label || ''
    });
    selectedCampaignId = auth.campaignId || '';
    if (openCharId) {
      window.location.assign(`./#party-tab=server:${encodeURIComponent(selectedCampaignId || me.campaignId || '')}:${encodeURIComponent(openCharId)}`);
      return true;
    }
    if (auth.role === 'player' && auth.characterId) {
      window.location.assign(`./#party-tab=server:${encodeURIComponent(auth.campaignId)}:${encodeURIComponent(auth.characterId)}`);
      return true;
    }
    if (auth.role === 'join' || auth.role === 'viewer') {
      const cParam = selectedCampaignId ? `&c=${encodeURIComponent(selectedCampaignId)}` : '';
      window.location.assign(`./party.html?mode=server${cParam}`);
      return true;
    }
    if (auth.role === 'admin') activeTab = activeTab === 'campaigns' || activeTab === 'users' ? activeTab : 'overview';
    else activeTab = 'campaigns';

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

async function refreshAll({ quiet = false } = {}) {
  if (!auth) return;
  try {
    if (auth.role === 'admin') {
      await refreshOverview({ quiet: true });
      if (auth) await refreshInvites();
    } else {
      const cmpRes = await campaignFetch(auth.serverUrl, '/api/campaigns', { token: auth.token });
      campaigns = Array.isArray(cmpRes?.campaigns) ? cmpRes.campaigns : [];
      if (!selectedCampaignId || !campaigns.some(c => c.id === selectedCampaignId)) {
        selectedCampaignId = auth.campaignId && campaigns.some(c => c.id === auth.campaignId)
          ? auth.campaignId
          : (campaigns[0]?.id || '');
      }
      if (isCampaignManagerRole(auth.role)) {
        await refreshInvites();
      }
    }
    render();
    if (!quiet && auth) setStatus('Refreshed.', 'info');
  } catch (err) {
    if (err.status === 401) {
      const prevUrl = auth?.serverUrl || lastServerUrl;
      await clearStoredCampaignAuth();
      auth = null;
      campaigns = [];
      invites = [];
      overview = null;
      hideCreatedLink();
      await restoreServerUrlAfterSignOut(prevUrl);
      setStatus('Session expired or revoked. Sign in again.', 'warning');
      render();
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
      const prevUrl = auth?.serverUrl || lastServerUrl;
      await clearStoredCampaignAuth();
      auth = null;
      overview = null;
      campaigns = [];
      hideCreatedLink();
      await restoreServerUrlAfterSignOut(prevUrl);
      setStatus('Admin session expired or revoked. Sign in again.', 'warning');
      render();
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
  try {
    const res = await campaignFetch(auth.serverUrl, `/api/campaigns/${encodeURIComponent(selectedCampaignId)}/invites`, {
      token: auth.token
    });
    invites = Array.isArray(res?.invites) ? res.invites : [];
    renderInvites();
  } catch {
    invites = [];
    renderInvites();
  }
}

async function createAndCopyInvite(role, label = '', campaignIdOverride = '', triggerBtn = null) {
  const targetCmpId = campaignIdOverride || selectedCampaignId;
  if (!auth || !isCampaignManagerRole(auth.role) || !targetCmpId) return;
  if (role === 'dm' && auth.role !== 'admin') return;
  await withBusy(triggerBtn, 'Creating…', async () => {
    try {
      const res = await campaignFetch(auth.serverUrl, `/api/campaigns/${encodeURIComponent(targetCmpId)}/invites`, {
        method: 'POST',
        token: auth.token,
        body: { role, label }
      });
      const url = buildServerInviteUrl({
        url: auth.serverUrl,
        token: res.invite.token,
        campaignId: targetCmpId
      }, window.location.href, 'party.html');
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
  if (!canDelete) return;
  if (!confirm(`Delete campaign "${cmp.name}" and all characters inside it?`)) return;
  await withBusy(triggerBtn, 'Deleting…', async () => {
    try {
      await campaignFetch(auth.serverUrl, `/api/campaigns/${encodeURIComponent(cmp.id)}`, {
        method: 'DELETE',
        token: auth.token
      });
      if (selectedCampaignId === cmp.id) selectedCampaignId = '';
      await refreshAll({ quiet: true });
      setStatus(`Deleted campaign "${cmp.name}".`, 'info');
    } catch (err) {
      setStatus(`Delete failed: ${err.message}`, 'error');
    }
  });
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

      const manageBtn = document.createElement('button');
      manageBtn.type = 'button';
      manageBtn.className = 'btn btn-xs';
      manageBtn.textContent = 'Manage';
      manageBtn.addEventListener('click', async () => {
        selectedCampaignId = cmp.id;
        activeTab = 'campaigns';
        updateTabHash('campaigns');
        await refreshInvites();
        render();
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-xs btn-ghost';
      delBtn.style.color = 'var(--accent)';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', () => deleteCampaign(cmp, delBtn));

      act.append(partyLink, manageBtn, delBtn);
      row.append(info, act);
      cmpList.appendChild(row);
    });
  }

  const tokList = $('adminTokensList');
  tokList.innerHTML = '';
  const allTokens = Array.isArray(overview?.tokens) ? overview.tokens : [];
  const revokedTokCount = allTokens.filter(t => Boolean(t.revokedAt)).length;
  $('toggleShowRevokedTokens').checked = showRevokedTokens;
  $('lblShowRevokedTokens').textContent = revokedTokCount > 0 ? `Show revoked (${revokedTokCount})` : 'Show revoked';
  const tokens = showRevokedTokens ? allTokens : allTokens.filter(t => !t.revokedAt);
  if (allTokens.length === 0) {
    tokList.innerHTML = '<div style="font-size:12px;color:var(--text-muted);font-style:italic;">No links or sessions yet.</div>';
  } else if (tokens.length === 0) {
    tokList.innerHTML = '<div style="font-size:12px;color:var(--text-muted);font-style:italic;">No active links or sessions. Check &ldquo;Show revoked&rdquo; to view past entries.</div>';
  } else {
    tokens.forEach(tok => {
      const row = document.createElement('div');
      row.className = `campaign-invite-row${tok.revokedAt ? ' is-revoked' : ''}`;
      const main = document.createElement('div');
      main.className = 'admin-token-main';
      const badge = document.createElement('span');
      badge.className = `admin-role-badge role-${tok.role}`;
      badge.textContent = tok.role;
      const text = document.createElement('span');
      text.textContent = [
        tok.username || tok.label || tok.role,
        tok.campaignName || '',
        tok.createdAt ? formatRelativeTime(tok.createdAt) : '',
        tok.revokedAt ? 'revoked' : ''
      ].filter(Boolean).join(' · ');
      main.append(badge, text);
      row.appendChild(main);

      if (tok.isCurrent) {
        const cur = document.createElement('span');
        cur.style.fontSize = '10.5px';
        cur.style.color = 'var(--text-muted)';
        cur.textContent = 'active';
        row.appendChild(cur);
      } else if (!tok.revokedAt) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-xs btn-ghost';
        btn.style.color = 'var(--accent)';
        btn.textContent = 'Revoke';
        btn.addEventListener('click', () => {
          const target = tok.username || tok.label || '';
          if (!confirm(`Revoke ${tok.role} link/session${target ? ` for "${target}"` : ''}?`)) return;
          withBusy(btn, 'Revoking…', async () => {
            try {
              await campaignFetch(auth.serverUrl, `/api/invites/${encodeURIComponent(tok.id)}`, {
                method: 'DELETE',
                token: auth.token
              });
              await refreshOverview({ quiet: true });
              await refreshInvites();
              setStatus('Revoked link or session.', 'info');
            } catch (err) {
              setStatus(`Could not revoke: ${err.message}`, 'error');
            }
          });
        });
        row.appendChild(btn);
      }
      tokList.appendChild(row);
    });
  }
}

function renderUsers() {
  if (overview?.settings) {
    $('toggleSignupsEnabled').checked = Boolean(overview.settings.signupsEnabled);
  }
  const codesList = $('adminSignupCodesList');
  codesList.innerHTML = '';
  const allCodes = Array.isArray(overview?.signupCodes) ? overview.signupCodes : [];
  const revokedCodeCount = allCodes.filter(sc => Boolean(sc.revokedAt)).length;
  $('toggleShowRevokedCodes').checked = showRevokedCodes;
  $('lblShowRevokedCodes').textContent = revokedCodeCount > 0 ? `Show revoked (${revokedCodeCount})` : 'Show revoked';
  const codes = showRevokedCodes ? allCodes : allCodes.filter(sc => !sc.revokedAt);
  if (allCodes.length === 0) {
    codesList.innerHTML = '<div style="font-size:12px;color:var(--text-muted);font-style:italic;">No signup codes yet. Create one above to invite DMs.</div>';
  } else if (codes.length === 0) {
    codesList.innerHTML = '<div style="font-size:12px;color:var(--text-muted);font-style:italic;">No active signup codes. Check &ldquo;Show revoked&rdquo; to view revoked codes.</div>';
  } else {
    codes.forEach(sc => {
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
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-xs btn-ghost';
        btn.style.color = 'var(--accent)';
        btn.textContent = 'Revoke';
        btn.addEventListener('click', () => {
          if (!confirm(`Revoke signup code "${sc.label || sc.codeHint || 'code'}"?`)) return;
          withBusy(btn, 'Revoking…', async () => {
            try {
              await campaignFetch(auth.serverUrl, `/api/admin/signup-codes/${encodeURIComponent(sc.id)}`, {
                method: 'DELETE',
                token: auth.token
              });
              await refreshOverview({ quiet: true });
              setStatus('Revoked signup code.', 'info');
            } catch (err) {
              setStatus(`Could not revoke code: ${err.message}`, 'error');
            }
          });
        });
        row.appendChild(btn);
      }
      codesList.appendChild(row);
    });
  }

  const usersList = $('adminUsersList');
  usersList.innerHTML = '';
  const users = Array.isArray(overview?.users) ? overview.users : [];
  if (users.length === 0) {
    usersList.innerHTML = '<div style="font-size:12px;color:var(--text-muted);font-style:italic;">No registered accounts yet.</div>';
  } else {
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
      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'btn btn-xs';
      resetBtn.textContent = 'Reset Link';
      resetBtn.addEventListener('click', () => withBusy(resetBtn, 'Creating…', async () => {
        try {
          const res = await campaignFetch(auth.serverUrl, `/api/admin/users/${encodeURIComponent(u.id)}/reset-token`, {
            method: 'POST',
            token: auth.token
          });
          const url = buildPasswordResetUrl({ url: auth.serverUrl, token: res.reset.token, username: u.username }, window.location.href);
          showCreatedLink(`24-Hour Reset Link (${u.username})`, url);
          await copyLink(url, `Copied 24-hour password reset link for ${u.username}.`);
          await refreshOverview({ quiet: true });
        } catch (err) {
          setStatus(`Could not create reset link: ${err.message}`, 'error');
        }
      }));
      act.appendChild(resetBtn);

      if (!u.isCurrent) {
        const disBtn = document.createElement('button');
        disBtn.type = 'button';
        disBtn.className = 'btn btn-xs';
        disBtn.textContent = u.disabledAt ? 'Enable' : 'Disable';
        disBtn.addEventListener('click', () => withBusy(disBtn, 'Saving…', async () => {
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
        }));
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn btn-xs btn-ghost';
        delBtn.style.color = 'var(--accent)';
        delBtn.textContent = 'Delete';
        delBtn.addEventListener('click', () => withBusy(delBtn, 'Deleting…', async () => {
          if (!confirm(`Delete account "${u.username}" and all campaigns they own?`)) return;
          try {
            await campaignFetch(auth.serverUrl, `/api/admin/users/${encodeURIComponent(u.id)}`, {
              method: 'DELETE',
              token: auth.token
            });
            await refreshAll({ quiet: true });
            setStatus(`Deleted account "${u.username}".`, 'info');
          } catch (err) {
            setStatus(`Delete failed: ${err.message}`, 'error');
          }
        }));
        act.append(disBtn, delBtn);
      }
      row.append(info, act);
      usersList.appendChild(row);
    });
  }
}

function renderInvites() {
  const container = $('campaignInviteList');
  container.innerHTML = '';
  const revokedInvCount = invites.filter(inv => Boolean(inv.revokedAt)).length;
  $('toggleShowRevokedInvites').checked = showRevokedInvites;
  $('lblShowRevokedInvites').textContent = revokedInvCount > 0 ? `Show revoked (${revokedInvCount})` : 'Show revoked';
  const visibleInvites = showRevokedInvites ? invites : invites.filter(inv => !inv.revokedAt);
  if (invites.length === 0) {
    container.innerHTML = '<div style="font-size:12px;color:var(--text-muted);font-style:italic;">No invite links created yet.</div>';
    return;
  }
  if (visibleInvites.length === 0) {
    container.innerHTML = '<div style="font-size:12px;color:var(--text-muted);font-style:italic;">No active invite links. Check &ldquo;Show revoked&rdquo; to view revoked links.</div>';
    return;
  }
  visibleInvites.forEach(inv => {
    const row = document.createElement('div');
    row.className = `campaign-invite-row${inv.revokedAt ? ' is-revoked' : ''}`;
    const info = document.createElement('span');
    info.textContent = `${inv.label || inv.role} · ${inv.role.toUpperCase()}${inv.revokedAt ? ' (revoked)' : ''}`;
    row.appendChild(info);
    if (!inv.revokedAt) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-xs btn-ghost';
      btn.style.color = 'var(--accent)';
      btn.textContent = 'Revoke';
      btn.addEventListener('click', () => {
        if (!confirm(`Revoke ${inv.role} invite${inv.label ? ` "${inv.label}"` : ''}?`)) return;
        withBusy(btn, 'Revoking…', async () => {
          try {
            await campaignFetch(auth.serverUrl, `/api/invites/${encodeURIComponent(inv.id)}`, {
              method: 'DELETE',
              token: auth.token
            });
            await refreshInvites();
            if (auth.role === 'admin') await refreshOverview({ quiet: true });
            setStatus('Revoked invite link.', 'info');
          } catch (err) {
            setStatus(`Could not revoke invite: ${err.message}`, 'error');
          }
        });
      });
      row.appendChild(btn);
    }
    container.appendChild(row);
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
    $('btnOpenActiveCampaignParty').href = `./party.html?mode=server&c=${encodeURIComponent(activeCmp.id)}`;
  }
}

function render() {
  $('serverLoadingState').classList.toggle('hidden', initialized);
  $('recoveryCodeBanner').classList.toggle('hidden', !pendingRecoveryCode);
  if (pendingRecoveryCode) {
    $('recoveryCodeValue').textContent = pendingRecoveryCode;
  }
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
    $('btnAuthTabLogin').classList.toggle('active', authTab === 'login');
    $('btnAuthTabLogin').setAttribute('aria-selected', authTab === 'login' ? 'true' : 'false');
    $('btnAuthTabRegister').classList.toggle('active', authTab === 'register');
    $('btnAuthTabRegister').setAttribute('aria-selected', authTab === 'register' ? 'true' : 'false');
    $('campaignLoginPane').classList.toggle('hidden', authTab !== 'login');
    $('campaignRegisterPane').classList.toggle('hidden', authTab !== 'register');
    const signupsPaused = Boolean(lastHealth && lastHealth.initialized === true && lastHealth.signupsEnabled === false);
    $('registerPausedNotice').classList.toggle('hidden', !signupsPaused);
    $('btnCampaignRegisterSubmit').disabled = signupsPaused;
    $('campaignResetPane').classList.toggle('hidden', !resetExpanded);
    $('btnResetTabRecovery').classList.toggle('active', resetMethod === 'recovery');
    $('btnResetTabRecovery').setAttribute('aria-selected', resetMethod === 'recovery' ? 'true' : 'false');
    $('btnResetTabLink').classList.toggle('active', resetMethod === 'link');
    $('btnResetTabLink').setAttribute('aria-selected', resetMethod === 'link' ? 'true' : 'false');
    $('resetModeRecovery').classList.toggle('hidden', resetMethod !== 'recovery');
    $('resetModeLink').classList.toggle('hidden', resetMethod !== 'link');
    $('campaignInvitePasteBox').classList.toggle('hidden', !inviteExpanded);
    return;
  }

  $('campaignConnectedMeta').textContent = auth.username
    ? `${auth.username} (${auth.role.toUpperCase()}) · ${auth.serverUrl}`
    : `${auth.serverUrl} · ${auth.role.toUpperCase()}`;
  $('btnOpenPartyLink').href = selectedCampaignId
    ? `./party.html?mode=server&c=${encodeURIComponent(selectedCampaignId)}`
    : './party.html?mode=server';
  const hasAccount = Boolean(auth.userId);
  $('btnToggleRecoveryManage').classList.toggle('hidden', !hasAccount);
  $('campaignRecoveryManageBox').classList.toggle('hidden', !hasAccount || !recoveryManageExpanded);

  const isAdmin = auth.role === 'admin';
  const isMgr = isCampaignManagerRole(auth.role);
  $('campaignNonManagerPane').classList.toggle('hidden', isMgr);
  if (!isMgr) {
    $('campaignNonManagerText').textContent = `Connected as ${auth.role.toUpperCase()}. Use the Party Dashboard or Character Sheet to play.`;
  }
  $('campaignAdminTabs').classList.toggle('hidden', !isAdmin);
  if (!isAdmin) activeTab = 'campaigns';

  $('btnTabOverview').classList.toggle('active', isAdmin && activeTab === 'overview');
  $('btnTabOverview').setAttribute('aria-selected', isAdmin && activeTab === 'overview' ? 'true' : 'false');
  $('btnTabUsers').classList.toggle('active', isAdmin && activeTab === 'users');
  $('btnTabUsers').setAttribute('aria-selected', isAdmin && activeTab === 'users' ? 'true' : 'false');
  $('btnTabCampaigns').classList.toggle('active', activeTab === 'campaigns');
  $('btnTabCampaigns').setAttribute('aria-selected', activeTab === 'campaigns' ? 'true' : 'false');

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
    const p = new URLSearchParams(window.location.search);
    const nextCmp = p.get('c') || '';
    let nextTab = 'overview';
    if (h === '#users') nextTab = 'users';
    else if (h === '#campaigns') nextTab = 'campaigns';
    activeTab = auth.role === 'admin' ? nextTab : 'campaigns';
    if (nextCmp && campaigns.some(c => c.id === nextCmp)) selectedCampaignId = nextCmp;
    render();
    if (activeTab === 'campaigns') await refreshInvites();
    else if (auth.role === 'admin') await refreshOverview({ quiet: true });
  });

  document.querySelectorAll('[role="tablist"]').forEach(bindTablistKeys);

  document.querySelectorAll('.pass-toggle-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetId = btn.dataset.togglePass;
      const inp = targetId ? $(targetId) : null;
      if (!inp) return;
      setPassToggleState(btn, inp, inp.type === 'password');
    });
  });

  $('btnCopyLastLink').addEventListener('click', async () => {
    const val = $('lastCreatedLinkInput').value;
    if (!val) return;
    await copyLink(val, 'Copied link to clipboard.');
  });
  $('btnDismissLastLink').addEventListener('click', hideCreatedLink);

  $('toggleShowRevokedTokens').addEventListener('change', e => {
    showRevokedTokens = Boolean(e.target.checked);
    renderOverview();
  });
  $('toggleShowRevokedCodes').addEventListener('change', e => {
    showRevokedCodes = Boolean(e.target.checked);
    renderUsers();
  });
  $('toggleShowRevokedInvites').addEventListener('change', e => {
    showRevokedInvites = Boolean(e.target.checked);
    renderInvites();
  });

  $('campaignServerUrlInput').addEventListener('input', e => {
    const norm = normalizeServerUrl(e.target.value);
    if (lastHealth && norm !== checkedServerUrl) {
      lastHealth = null;
      checkedServerUrl = '';
      render();
    }
  });

  $('formCheckServer').addEventListener('submit', e => {
    e.preventDefault();
    withBusy($('btnCampaignCheckServer'), 'Checking…', async () => {
      const url = normalizeServerUrl($('campaignServerUrlInput').value);
      if (!url) {
        setStatus('Enter a valid HTTPS URL (or http://localhost).', 'error');
        return;
      }
      try {
        setStatus('Checking server…', 'info');
        const health = await campaignFetch(url, '/api/health');
        if (normalizeServerUrl($('campaignServerUrlInput').value) !== url) return;
        lastHealth = health;
        checkedServerUrl = url;
        lastServerUrl = url;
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
        if (normalizeServerUrl($('campaignServerUrlInput').value) !== url) return;
        lastHealth = null;
        checkedServerUrl = '';
        setStatus(`Could not reach server: ${err.message}`, 'error');
        render();
      }
    });
  });

  $('btnAuthTabLogin').addEventListener('click', () => { authTab = 'login'; render(); });
  $('btnAuthTabRegister').addEventListener('click', () => { authTab = 'register'; resetExpanded = false; render(); });
  $('btnToggleResetPane').addEventListener('click', () => { resetExpanded = !resetExpanded; render(); });
  $('btnResetTabRecovery').addEventListener('click', () => { resetMethod = 'recovery'; render(); });
  $('btnResetTabLink').addEventListener('click', () => { resetMethod = 'link'; render(); });
  $('btnToggleInvitePaste').addEventListener('click', () => { inviteExpanded = !inviteExpanded; render(); });
  $('btnToggleRecoveryManage').addEventListener('click', () => { recoveryManageExpanded = !recoveryManageExpanded; render(); });
  $('btnCopyRecoveryCode').addEventListener('click', async () => {
    if (!pendingRecoveryCode) return;
    await copyLink(pendingRecoveryCode, 'Copied recovery code. Save it somewhere safe.');
  });
  $('btnDismissRecoveryCode').addEventListener('click', () => {
    pendingRecoveryCode = '';
    $('recoveryCodeValue').textContent = '';
    render();
  });
  $('campaignRecoveryManageBox').addEventListener('submit', e => {
    e.preventDefault();
    withBusy($('btnGenerateRecoveryCode'), 'Generating…', async () => {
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
  });

  $('campaignInvitePasteBox').addEventListener('submit', e => {
    e.preventDefault();
    withBusy($('btnConnectInviteLink'), 'Joining…', async () => {
      const raw = $('campaignInviteLinkInput').value.trim();
      const hashPart = raw.includes('#server=') ? raw.slice(raw.indexOf('#server=')) : raw;
      const inv = decodeServerInviteFragment(hashPart);
      if (!inv) {
        setStatus('That does not look like a valid invite link.', 'error');
        return;
      }
      await connectWithToken(inv.url, inv.token, { preferredCampaignId: inv.campaignId, openCharId: inv.charId });
    });
  });

  $('campaignSetupBox').addEventListener('submit', e => {
    e.preventDefault();
    withBusy($('btnCampaignSetupSubmit'), 'Creating…', async () => {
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
        pendingRecoveryCode = res.recoveryCode || '';
        activeTab = 'overview';
        await connectWithToken(url, res.token, {
          knownMe: {
            role: res.role,
            userId: res.user?.id || '',
            username: res.user?.username || username,
            displayName: res.user?.displayName || displayName || username
          }
        });
      } catch (err) {
        setStatus(`Setup failed: ${err.message}`, 'error');
      }
    });
  });

  $('campaignLoginPane').addEventListener('submit', e => {
    e.preventDefault();
    withBusy($('btnCampaignLoginSubmit'), 'Signing in…', async () => {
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
        activeTab = res.role === 'admin' ? 'overview' : 'campaigns';
        await connectWithToken(url, res.token, {
          knownMe: {
            role: res.role,
            userId: res.user?.id || '',
            username: res.user?.username || username,
            displayName: res.user?.displayName || username
          }
        });
      } catch (err) {
        setStatus(`Sign-in failed: ${err.message}`, 'error');
      }
    });
  });

  $('campaignRegisterPane').addEventListener('submit', e => {
    e.preventDefault();
    withBusy($('btnCampaignRegisterSubmit'), 'Creating…', async () => {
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
        pendingRecoveryCode = res.recoveryCode || '';
        activeTab = 'campaigns';
        await connectWithToken(url, res.token, {
          knownMe: {
            role: res.role,
            userId: res.user?.id || '',
            username: res.user?.username || username,
            displayName: res.user?.displayName || displayName || username
          }
        });
      } catch (err) {
        setStatus(`Registration failed: ${err.message}`, 'error');
      }
    });
  });

  $('resetModeRecovery').addEventListener('submit', e => {
    e.preventDefault();
    withBusy($('btnCampaignRecoverySubmit'), 'Resetting…', async () => {
      const url = normalizeServerUrl($('campaignServerUrlInput').value);
      const username = $('campaignRecoveryUserInput').value.trim();
      const recoveryCode = $('campaignRecoveryCodeInput').value.trim();
      const passphrase = $('campaignRecoveryPassInput').value;
      if (!url || !username || !recoveryCode || passphrase.length < 8) {
        setStatus('Enter server URL, username, 8-word recovery code, and a new passphrase of at least 8 characters.', 'error');
        return;
      }
      try {
        const res = await campaignFetch(url, '/api/auth/reset', {
          method: 'POST',
          body: { username, recoveryCode, passphrase }
        });
        $('campaignRecoveryPassInput').value = '';
        $('campaignRecoveryCodeInput').value = '';
        resetPassVisibility($('resetModeRecovery'));
        resetExpanded = false;
        pendingRecoveryCode = res.recoveryCode || '';
        if (res.disabled || !res.token) {
          setStatus(res.message || 'Passphrase updated, but this account is disabled. Save your new recovery code above.', 'warning');
          render();
          return;
        }
        activeTab = res.role === 'admin' ? 'overview' : 'campaigns';
        await connectWithToken(url, res.token, {
          knownMe: {
            role: res.role,
            userId: res.user?.id || '',
            username: res.user?.username || username,
            displayName: res.user?.displayName || username
          }
        });
      } catch (err) {
        setStatus(`Recovery failed: ${err.message}`, 'error');
      }
    });
  });

  $('resetModeLink').addEventListener('submit', e => {
    e.preventDefault();
    withBusy($('btnCampaignResetSubmit'), 'Setting…', async () => {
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
        if (res.disabled || !res.token) {
          setStatus(res.message || 'Passphrase updated, but this account is disabled.', 'warning');
          render();
          return;
        }
        activeTab = res.role === 'admin' ? 'overview' : 'campaigns';
        await connectWithToken(url, res.token, {
          knownMe: {
            role: res.role,
            userId: res.user?.id || '',
            username: res.user?.username || '',
            displayName: res.user?.displayName || res.user?.username || ''
          }
        });
      } catch (err) {
        setStatus(`Reset failed: ${err.message}`, 'error');
      }
    });
  });

  $('btnCampaignSignOut').addEventListener('click', () => {
    withBusy($('btnCampaignSignOut'), 'Signing out…', async () => {
      const prevUrl = auth?.serverUrl || lastServerUrl;
      if (auth?.serverUrl && auth?.token) {
        try {
          await campaignFetch(auth.serverUrl, '/api/auth/logout', { method: 'POST', token: auth.token });
        } catch { /* ignore */ }
      }
      await clearStoredCampaignAuth();
      auth = null;
      campaigns = [];
      invites = [];
      overview = null;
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
      hideCreatedLink();
      resetPassVisibility(document);
      $('recoveryCodeValue').textContent = '';
      await restoreServerUrlAfterSignOut(prevUrl);
      setStatus('Signed out.', 'info');
      render();
    });
  });

  $('btnTabOverview').addEventListener('click', async () => {
    activeTab = 'overview';
    updateTabHash('overview');
    render();
    await refreshOverview({ quiet: true });
  });
  $('btnTabUsers').addEventListener('click', async () => {
    activeTab = 'users';
    updateTabHash('users');
    render();
    await refreshOverview({ quiet: true });
  });
  $('btnTabCampaigns').addEventListener('click', async () => {
    activeTab = 'campaigns';
    updateTabHash('campaigns');
    render();
    await refreshInvites();
  });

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
      setStatus(`Could not update signup setting: ${err.message}`, 'error');
    }
  });

  $('formCreateSignupCode').addEventListener('submit', e => {
    e.preventDefault();
    withBusy($('btnCreateSignupCode'), 'Creating…', async () => {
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
  });

  $('campaignCreateBox').addEventListener('submit', e => {
    e.preventDefault();
    withBusy($('btnCreateCampaign'), 'Creating…', async () => {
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
  });

  $('campaignSelect').addEventListener('change', async e => {
    selectedCampaignId = e.target.value;
    updateTabHash('campaigns');
    await refreshInvites();
    render();
  });

  $('campaignVisibilitySelect').addEventListener('change', async e => {
    if (!auth || !selectedCampaignId) return;
    try {
      await campaignFetch(auth.serverUrl, `/api/campaigns/${encodeURIComponent(selectedCampaignId)}`, {
        method: 'PATCH',
        token: auth.token,
        body: { partyVisibility: e.target.value }
      });
      await refreshAll({ quiet: true });
      setStatus('Updated teammate visibility.', 'info');
    } catch (err) {
      setStatus(`Update failed: ${err.message}`, 'error');
    }
  });

  $('campaignAllowJoinToggle').addEventListener('change', async e => {
    if (!auth || !selectedCampaignId) return;
    try {
      await campaignFetch(auth.serverUrl, `/api/campaigns/${encodeURIComponent(selectedCampaignId)}`, {
        method: 'PATCH',
        token: auth.token,
        body: { allowPlayerCreate: Boolean(e.target.checked) }
      });
      await refreshAll({ quiet: true });
    } catch (err) {
      setStatus(`Update failed: ${err.message}`, 'error');
    }
  });

  $('btnCopyDmInvite').addEventListener('click', () => {
    const cmp = campaigns.find(c => c.id === selectedCampaignId);
    createAndCopyInvite('dm', cmp ? `${cmp.name} DM Link` : 'Campaign DM Link', '', $('btnCopyDmInvite'));
  });
  $('btnCopyJoinInvite').addEventListener('click', () => createAndCopyInvite('join', 'Campaign Join Link', '', $('btnCopyJoinInvite')));
  $('btnCopyViewerInvite').addEventListener('click', () => createAndCopyInvite('viewer', 'Read-Only Party Link', '', $('btnCopyViewerInvite')));
  $('btnDeleteCampaign').addEventListener('click', () => {
    const cmp = campaigns.find(c => c.id === selectedCampaignId);
    if (cmp) deleteCampaign(cmp, $('btnDeleteCampaign'));
  });

  const runZipExport = async ({ scope, campaignId = '', campaignName = '' }) => {
    if (!auth || exportInFlight) return;
    exportInFlight = true;
    const serverBtn = $('btnDownloadAllSheetsZip');
    const cmpBtn = $('btnDownloadCampaignZip');
    if (serverBtn) serverBtn.disabled = true;
    if (cmpBtn) cmpBtn.disabled = true;
    try {
      setStatus(scope === 'server' ? 'Listing server campaigns…' : 'Listing campaign sheets…', 'info');
      const res = await downloadCampaignSheetsZip({
        serverUrl: auth.serverUrl,
        token: auth.token,
        scope,
        campaignId,
        campaignName,
        onProgress: (done, total) => setStatus(`Exporting ${done} / ${total} character sheets…`, 'info')
      });
      if (res.count === 0) {
        setStatus(
          scope === 'server'
            ? 'No character sheets on this server yet.'
            : `No character sheets in "${campaignName || 'campaign'}" yet.`,
          'info'
        );
      } else {
        setStatus(
          scope === 'server'
            ? `Downloaded ${res.fileName} (${res.count} sheet${res.count === 1 ? '' : 's'} across ${res.campaignCount} campaign${res.campaignCount === 1 ? '' : 's'}).`
            : `Downloaded ${res.fileName} (${res.count} sheet${res.count === 1 ? '' : 's'}).`,
          'info'
        );
      }
    } catch (err) {
      setStatus(`Export failed: ${err.message}`, 'error');
    } finally {
      exportInFlight = false;
      if (serverBtn) serverBtn.disabled = false;
      if (cmpBtn) cmpBtn.disabled = false;
    }
  };

  $('btnDownloadAllSheetsZip').addEventListener('click', () => {
    if (auth?.role !== 'admin') return;
    runZipExport({ scope: 'server' });
  });

  $('btnDownloadCampaignZip').addEventListener('click', () => {
    const cmp = campaigns.find(c => c.id === selectedCampaignId);
    if (!cmp) return;
    runZipExport({ scope: 'campaign', campaignId: cmp.id, campaignName: cmp.name });
  });
}

async function init() {
  $('siteFooter').textContent = `5echar v${APP_VERSION}`;
  bindEvents();

  const params = new URLSearchParams(window.location.search);
  const queryCmp = params.get('c') || '';
  const hash = window.location.hash || '';

  const signup = decodeServerSignupFragment(hash);
  if (signup) {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    await clearStoredCampaignAuth();
    auth = null;
    lastHealth = { ok: true, initialized: true, signupsEnabled: true };
    checkedServerUrl = signup.url;
    lastServerUrl = signup.url;
    authTab = 'register';
    resetExpanded = false;
    $('campaignServerUrlInput').value = signup.url;
    $('campaignRegCodeInput').value = signup.code;
    setStatus('Signup code loaded. Choose a username and passphrase to create your DM account.', 'info');
    initialized = true;
    render();
    $('campaignRegUserInput')?.focus();
    return;
  }

  const reset = decodePasswordResetFragment(hash);
  if (reset) {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    await clearStoredCampaignAuth();
    auth = null;
    lastHealth = { ok: true, initialized: true };
    checkedServerUrl = reset.url;
    lastServerUrl = reset.url;
    authTab = 'login';
    resetExpanded = true;
    resetMethod = 'link';
    $('campaignServerUrlInput').value = reset.url;
    $('campaignResetTokenInput').value = reset.token;
    setStatus(`Enter a new passphrase (8+ characters)${reset.username ? ` for ${reset.username}` : ''}.`, 'info');
    initialized = true;
    render();
    $('campaignResetPassInput')?.focus();
    return;
  }

  const invite = decodeServerInviteFragment(hash);
  if (invite) {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    initialized = true;
    await connectWithToken(invite.url, invite.token, {
      preferredCampaignId: invite.campaignId,
      openCharId: invite.charId
    });
    return;
  }

  if (hash === '#users') activeTab = 'users';
  else if (hash === '#campaigns') activeTab = 'campaigns';
  else activeTab = 'overview';

  auth = await getStoredCampaignAuth();
  if (auth?.serverUrl) lastServerUrl = auth.serverUrl;
  if (queryCmp) selectedCampaignId = queryCmp;
  initialized = true;
  if (auth) {
    await refreshAll({ quiet: true });
  } else {
    render();
  }
}

init();
