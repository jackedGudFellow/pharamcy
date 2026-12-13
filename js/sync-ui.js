// Settings → "Accounts & sync": connecting the pharmacy's Supabase project once,
// the signed-in person, sync status, and the status chip in the top bar.
import { syncConfig, syncOn, syncStatus, onSyncStatus, syncNow, setPaused, linkText, parseLink, SETUP_SQL } from './sync.js';
import { cloudConfig, saveCloudConfig, isSecretKey, authHeaders, validUrl, myMember } from './cloud.js';
import { t, isAr } from './i18n.js';
import { $, esc, toast, openModal } from './ui.js';
import { qrSvg } from './receipt.js';
import { openCameraScanner } from './scanner.js';
import { requirePharmacist, signOut, openStaffManager } from './staff.js';
import { startAccounts, accountCard } from './account-ui.js';

const ago = (ms) => {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 10) return t('justNow');
  if (s < 60) return `${s} ${t('secAgo')}`;
  const m = Math.round(s / 60); return m < 60 ? `${m} ${t('minAgo')}` : new Date(ms).toLocaleTimeString(isAr() ? 'ar-IQ' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
};
// A quota refusal is a limit the customer can act on, not a raw server string.
const syncError = (e) => (/trial limit:/i.test(String(e || '')) ? t('trialLimit') : e);

// Top-bar chip: "Saved on this device" / "Synced · 5s ago" / "Sync problem".
export function bindSyncChip(chip) {
  const draw = () => {
    const s = syncStatus();
    const span = chip.querySelector('span');
    chip.classList.remove('off', 'sync-ok', 'sync-err', 'sync-busy');
    if (!navigator.onLine) { chip.classList.add('off'); span.textContent = t('offline'); return; }
    if (!syncConfig() || s.state === 'off') { span.textContent = t('savedLocal'); return; }
    if (s.state === 'paused') { span.textContent = t('syncPaused'); return; }
    if (s.state === 'error') { chip.classList.add('sync-err'); span.textContent = t('syncProblem'); chip.title = syncError(s.error); return; }
    if (s.state === 'syncing' && !s.at) { chip.classList.add('sync-busy'); span.textContent = t('syncing'); return; }
    chip.classList.add('sync-ok'); span.textContent = `${t('synced')} · ${s.at ? ago(s.at) : '…'}`; chip.title = '';
  };
  onSyncStatus(draw);
  setInterval(draw, 10000);
  window.addEventListener('online', draw); window.addEventListener('offline', draw);
  chip.style.cursor = 'pointer';
  chip.addEventListener('click', () => (syncConfig() ? syncNow() : cloudConfig() ? null : openSyncSetup()));
  draw();
}

// Section inside Settings.
export function syncSection() {
  if (!cloudConfig()) return `<div class="set-section"><h4>${t('accountsTitle')}</h4><p class="note" style="margin:0 0 8px">${t('accountsIntro')}</p><button class="btn" data-sync-setup>🔐 ${t('accountsSetUp')}</button></div>`;
  const s = syncStatus(), m = myMember();
  return `<div class="set-section"><h4>${t('accountsTitle')}</h4>${accountCard()}
    ${syncConfig() ? `<div class="sync-state ${s.state}"><b>${s.state === 'error' ? '⚠ ' + t('syncProblem') : !syncOn() ? '⏸ ' + t('syncPaused') : '✓ ' + t('syncOnLabel')}</b><small>${s.state === 'error' ? esc(syncError(s.error)) : s.at ? `${t('lastSynced')} ${ago(s.at)}` : ''}</small></div>` : ''}
    <div class="detail-actions"><button class="btn" data-sync-now>${t('syncNowBtn')}</button>
      ${m ? `<button class="btn" data-members>👥 ${t('staffAccounts')}</button>` : ''}
      ${cloudConfig().builtIn ? '' : `<button class="btn" data-sync-link>📱 ${t('linkDevice')}</button>`}
      ${m?.role === 'cashier' ? '' : `<button class="btn ghost" data-sync-pause>${syncOn() ? t('pause') : t('resume')}</button>`}<button class="btn ghost danger" data-signout>${t('signOut')}</button></div></div>`;
}

export function bindSyncSection(root, reopen) {
  root.querySelector('[data-sync-setup]')?.addEventListener('click', () => openSyncSetup(reopen));
  root.querySelector('[data-sync-now]')?.addEventListener('click', async () => { await syncNow(); if (root.isConnected) reopen?.(); });
  root.querySelector('[data-sync-link]')?.addEventListener('click', openLinkQr);
  root.querySelector('[data-members]')?.addEventListener('click', () => openStaffManager());
  root.querySelector('[data-sync-pause]')?.addEventListener('click', () => { if (myMember()?.role === 'cashier') return; setPaused(syncOn()); if (root.isConnected) reopen?.(); });
  root.querySelector('[data-signout]')?.addEventListener('click', () => { document.querySelectorAll('.modal-wrap [data-close]').forEach((b) => b.click()); signOut(); });
}

// QR another device scans to use the same Supabase project (it then signs in).
function openLinkQr() {
  const text = linkText();
  openModal({
    title: t('linkDevice'),
    body: `<p style="margin-top:0">${t('linkHelp')}</p><div class="link-qr">${qrSvg(text, 220)}</div>
      <details style="margin-top:10px"><summary>${t('linkCopyInstead')}</summary><textarea readonly class="link-text" rows="3">${esc(text)}</textarea></details>
      <p class="note">${t('linkPublic')}</p>`,
    footer: `<button class="btn primary" data-close>${t('done')}</button>`,
  });
}

// Is this the project, with the tables made? Returns null if fine, or what's wrong.
async function checkProject(cfg) {
  try {
    const set = await fetch(`${cfg.url}/auth/v1/settings`, { headers: authHeaders(cfg.key) });
    if (set.status === 401 || set.status === 403) return t('badKey');
    if (!set.ok) return `${t('cantConnect')} (${set.status})`;
    const r = await fetch(`${cfg.url}/rest/v1/p3d_shops?select=id&limit=1`, { headers: authHeaders(cfg.key) });
    if (r.status === 404) return t('sqlNotRun');
    if (!r.ok) { const j = await r.json().catch(() => ({})); if (/PGRST205|42P01/.test(j.code || '')) return t('sqlNotRun'); }
    return null;
  } catch (_) { return t('needInternet'); }
}

// Setup on the first device: Supabase project → SQL → sign-in settings → URL + key.
// Other devices scan the link code (or, with the values built into the app, just sign in).
export async function openSyncSetup(after) {
  if (!(await requirePharmacist('reasonSync'))) return;
  const site = esc(location.origin + location.pathname);
  const body = document.createElement('div');
  body.className = 'sync-setup';
  body.innerHTML = `
    <div class="sync-choice">
      <button class="sync-opt" data-path="first"><b>🏥 ${t('syncFirst')}</b><small>${t('accountsFirstHelp')}</small></button>
      <button class="sync-opt" data-path="join"><b>📱 ${t('syncJoin')}</b><small>${t('syncJoinHelp')}</small></button>
    </div>
    <div data-first hidden>
      <ol class="steps">
        <li>${t('syncStep1')} <a href="https://supabase.com/dashboard/new" target="_blank" rel="noopener">supabase.com</a></li>
        <li>${t('syncStep2')}<div class="sql-box"><pre>${esc(SETUP_SQL)}</pre><button class="btn sm" data-copy-sql>${t('copySql')}</button></div></li>
        <li>${t('authStepUrl')} <code class="copy-me">${site}</code></li>
        <li>${t('authStepGoogle')}</li>
        <li>${t('syncStep3')}</li>
      </ol>
      <div class="fields">
        <div class="field full"><label>${t('projectUrl')}</label><input data-url placeholder="https://abcd1234.supabase.co" spellcheck="false" autocomplete="off" /></div>
        <div class="field full"><label>${t('anonKey')}</label><input data-key placeholder="sb_publishable_…" spellcheck="false" autocomplete="off" /></div>
      </div>
    </div>
    <div data-join hidden>
      <p style="margin-top:0">${t('joinHelp')}</p>
      <div class="detail-actions"><button class="btn primary" data-scan-link>📷 ${t('scanLinkQr')}</button></div>
      <div class="field full" style="margin-top:10px"><label>${t('orPasteLink')}</label><textarea data-link rows="2" spellcheck="false" placeholder="P3D-LINK:…"></textarea></div>
    </div>
    <div class="sync-result" data-result></div>`;
  const m = openModal({ title: t('accountsTitle'), body, wide: true, footer: `<button class="btn ghost" data-close>${t('cancel')}</button><button class="btn primary" data-go hidden>${t('connectBtn')}</button>` });
  let path = null;
  const go = $('[data-go]', m.el);
  const result = (html) => { $('[data-result]', body).innerHTML = html; };
  body.addEventListener('click', async (e) => {
    const p = e.target.closest('[data-path]');
    if (p) {
      path = p.dataset.path;
      body.querySelectorAll('[data-path]').forEach((x) => x.classList.toggle('on', x === p));
      $('[data-first]', body).hidden = path !== 'first'; $('[data-join]', body).hidden = path !== 'join';
      go.hidden = false;
    }
    if (e.target.closest('[data-copy-sql]')) { try { await navigator.clipboard.writeText(SETUP_SQL); toast(t('copied'), 'ok'); } catch (_) { toast(t('copyBlocked'), 'warn'); } }
    if (e.target.closest('[data-scan-link]')) {
      openCameraScanner((code) => { const c = parseLink(code); if (c) { $('[data-link]', body).value = code; toast(t('linkRead'), 'ok'); } else toast(t('notALink'), 'warn'); }, { title: t('scanLinkQr') });
    }
  });
  go.addEventListener('click', async () => {
    let cfg;
    if (path === 'join') {
      cfg = parseLink($('[data-link]', body).value);
      if (!cfg) { toast(t('notALink'), 'warn'); return; }
    } else {
      const url = $('[data-url]', body).value.trim().replace(/\/+$/, ''), key = $('[data-key]', body).value.trim();
      if (!validUrl(url) || key.length < 10) { toast(t('needUrlKey'), 'warn'); return; }
      cfg = { url, key };
    }
    // Never a secret key in the browser: it ignores every security rule.
    if (isSecretKey(cfg.key)) { result(`<div class="warn-box high"><span class="warn-ic">⚠</span><div><b>${t('secretKeyNo')}</b>${t('secretKeyHelp')}</div></div>`); return; }
    go.disabled = true; result(`<div class="empty-note">${t('checking')}</div>`);
    const problem = await checkProject(cfg);
    if (!body.isConnected) return;
    go.disabled = false;
    if (problem) { result(`<div class="warn-box high"><span class="warn-ic">⚠</span><div><b>${t('cantConnect')}</b>${esc(problem)}<br><small>${t('cantConnectHelp')}</small></div></div>`); return; }
    saveCloudConfig(cfg);
    m.close();
    document.querySelectorAll('.modal-wrap [data-close]').forEach((b) => b.click());
    toast(t('accountsReady'), 'ok', 5000);
    startAccounts(); // → the sign-in screen
  });
}
