// Trial and licence links. A link carries a small signed note:
//   { v: 1, k: 'trial' | 'licence', exp, iat, name, contact, id, kid }
// signed with ECDSA P-256 by whoever holds the private key (make-trial.html).
// The app checks the signature with the public keys in licence-config.js, so a
// link cannot be made up or stretched: the end date is inside the signature.
// Clearing the browser does not restart a trial either, because the end date
// is fixed when the link is made, not when it is first opened.
//
// Who needs a link: only a NEW browser. One that already had the app before
// links existed (saved data, or a cloud account set up) is marked "legacy" on
// its first start with this code and keeps working, so no pharmacy already
// using the till is locked out. On localhost nothing is checked (development
// and tests) unless localStorage 'pharmacy3d.licenceForce' is set.
import { LICENCE_REQUIRED } from './licence-config.js';
import { verifyToken } from './licence-verify.js';
export { verifyToken };
import { isFirstRun, exportJSON, localDay } from './store.js';
import { t } from './i18n.js';
import { esc, download, toast, $ } from './ui.js';

const KEY = 'pharmacy3d.licence';
const SEEN = 'pharmacy3d.licenceSeen';
const DAY = 864e5;

const get = (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } };
const set = (k, v) => { try { localStorage.setItem(k, v); } catch (_) { /* private mode: checked again next start */ } };

// "Now", never earlier than the latest time this browser has seen: turning the
// device clock back does not give a trial more days.
function now() {
  const seen = Number(get(SEEN)) || 0;
  const n = Math.max(Date.now(), seen);
  if (n > seen) set(SEEN, String(n));
  return n;
}

const isLocal = () => ['localhost', '127.0.0.1', '[::1]', ''].includes(location.hostname);

function describe(p, token) {
  const left = p.exp - now();
  return { kind: left > 0 ? p.k : 'expired', was: p.k, token, exp: p.exp, days: Math.max(0, Math.ceil(left / DAY)), name: p.name || '', contact: p.contact || '' };
}

let current = { kind: 'off' };
export const licence = () => current;

// Decides at start-up whether this browser may open the till.
// kind: off | legacy | trial | licence | expired | none
export async function checkLicence() {
  const forced = isLocal() && !!get('pharmacy3d.licenceForce');
  if (!LICENCE_REQUIRED || (isLocal() && !forced)) return (current = { kind: 'off' });

  // A link just opened: ?key=<token>. Taken off the address bar either way.
  const url = new URL(location.href);
  const fromUrl = url.searchParams.get('key');
  let notice = '';
  if (fromUrl !== null) {
    url.searchParams.delete('key');
    history.replaceState(null, '', url.pathname + (url.search || '') + url.hash);
  }
  const stored = get(KEY);
  if (fromUrl) {
    const p = await verifyToken(fromUrl);
    if (!p) notice = 'licenceBadLink';
    else if (stored === 'legacy') notice = 'licenceAlreadyFull';
    else {
      // A newer link (a licence after a trial, or a fresh trial) replaces the
      // old one only if it runs longer.
      const old = stored && stored !== 'none' ? await verifyToken(stored) : null;
      if (!old || p.exp > old.exp) set(KEY, fromUrl);
    }
  }

  const saved = get(KEY);
  if (saved === 'legacy') return (current = { kind: 'legacy', notice });
  if (saved && saved !== 'none') {
    const p = await verifyToken(saved);
    if (p) return (current = { ...describe(p, saved), notice });
  }
  // Never decided before: a browser that already holds pharmacy data (or a
  // cloud account) was using the app before links existed.
  if (!saved && (!isFirstRun() || get('pharmacy3d.cloud'))) { set(KEY, 'legacy'); return (current = { kind: 'legacy', notice }); }
  // From here on this browser can only open with a link, even after it has
  // saved the demo data in the background.
  set(KEY, 'none');
  return (current = { kind: 'none', notice });
}

// ---------- what the person sees ----------

export function licenceBar() {
  const c = current;
  if (c.kind !== 'trial' && !(c.kind === 'licence' && c.days <= 14)) return '';
  const label = `${c.days} ${t(c.days === 1 ? 'trialDayLeft' : 'trialDaysLeft')}`;
  return `<span class="tb-ic" aria-hidden="true">◷</span>
    <span class="tb-text"><b>${esc(t(c.kind === 'trial' ? 'licenceTrial' : 'licenceRenew'))} · ${esc(label)}</b>${c.contact ? `<small>${esc(t('licenceBuy'))} ${esc(c.contact)}</small>` : ''}</span>`;
}
export const licenceBarClass = () => `trial-bar${current.days <= 2 ? ' soon' : ''}`;

export function showLicenceLock() {
  const c = current;
  if (!['expired', 'none'].includes(c.kind)) return;
  document.getElementById('licenceGate')?.remove();
  const ended = c.kind === 'expired';
  const el = document.createElement('div');
  el.id = 'licenceGate'; el.className = 'lock-screen account-gate open';
  el.innerHTML = `<div class="lock-card trial-ended">
    <div class="lock-brand"><span class="brand-ic">${ended ? '⏳' : '🔒'}</span><b>${esc(t('appName'))}</b><small>${esc(t(ended ? 'licenceEndedTitle' : 'licenceNeedTitle'))}</small></div>
    <p class="note">${esc(t(ended ? (c.was === 'licence' ? 'licenceEndedLicence' : 'licenceEndedText') : 'licenceNeedText'))}</p>
    ${c.contact ? `<p class="note"><b>${esc(t('licenceBuy'))}</b> ${esc(c.contact)}</p>` : ''}
    ${ended ? `<button class="btn primary big" type="button" data-lic-export>⬇ ${esc(t('trialExport'))}</button>` : ''}
    <div class="gate-msg" data-msg role="status" aria-live="polite">${c.notice ? esc(t(c.notice)) : ''}</div>
  </div>`;
  document.body.appendChild(el);
  el.querySelector('[data-lic-export]')?.addEventListener('click', () => {
    download(`pharmacy-trial-${localDay()}.json`, exportJSON());
    el.querySelector('[data-msg]').textContent = t('trialExported');
  });
}

// Called once the till is on screen: the lock, a notice, and a check every
// minute so a trial that runs out while open closes then, not at next start.
export function applyLicence(onChange) {
  const c = current;
  if (c.notice && !['expired', 'none'].includes(c.kind)) toast(t(c.notice), c.notice === 'licenceBadLink' ? 'warn' : 'ok', 7000);
  showLicenceLock();
  if (c.kind === 'trial' || c.kind === 'licence') {
    const timer = setInterval(async () => {
      const p = await verifyToken(c.token);
      if (!p) return;
      current = { ...describe(p, c.token) };
      onChange?.();
      if (current.kind === 'expired') { clearInterval(timer); showLicenceLock(); }
    }, 60e3);
  }
}
