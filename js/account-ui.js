// Sign-in screen, choosing / creating the pharmacy, the owner's staff screen,
// and pharmacist approval by password — for when accounts are on (cloud.js).
import { state, emit, tab, isDemoData, startEmpty, exportJSON, localDay } from './store.js';
import { t } from './i18n.js';
import { $, esc, toast, openModal, confirmBox, download } from './ui.js';
import {
  cloudConfig, currentAccount, accountName, onAccountChange, signInEmail, signUpEmail, signInGoogle, sendPasswordReset,
  setNewPassword, signOutAccount, takeRedirect, myMember, useMembership, myShops, createShop, redeemTrial, providers, useLocalOnly,
  listMembers, listInvites, invite, addStaff, setStaffPassword, cancelInvite, setMemberRole, removeMember, verifyPharmacist,
} from './cloud.js';
import { connect, cloudHasData, linkedShop, startSync, stopSync } from './sync.js';
import { actAs, clearActor } from './staff.js';
import { backupNow } from './backup.js';

const roleName = (r) => t(r === 'owner' ? 'roleOwner' : r === 'pharmacist' ? 'rolePharmacist' : 'roleCashier');
// Matches p3d_password_ok in supabase/schema.sql (7lmiq.md F-15).
const passwordOk = (v) => String(v || '').length >= 10 && /[A-Za-z]/.test(v) && /[0-9]/.test(v);
const trialOver = (m) => !!(m?.trialStatus === 'active' && m?.trialEndsAt && (m.trialExpired || Date.parse(m.trialEndsAt) <= Date.now()));
const initials = (n) => String(n || '?').split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
const errText = (e) => {
  const m = String(e?.message || e || '');
  if (e?.code === 'offline') return t('needInternet');
  if (/invalid login credentials|invalid_credentials/i.test(m + e?.code)) return t('wrongLogin');
  if (/email not confirmed|email_not_confirmed/i.test(m + e?.code)) return t('confirmEmailFirst');
  if (/already registered|user_already_exists/i.test(m + e?.code)) return t('emailTaken');
  // Supabase's own e-mail service sends only a few e-mails an hour.
  if (/over_email_send_rate_limit|email rate limit/i.test(m + e?.code)) return t('emailLimit');
  if (/over_request_rate_limit|only request this after/i.test(m + e?.code)) return t('tooFast');
  if (/too many pharmacies/i.test(m)) return t('tooManyPharmacies');
  if (/already used its trial/i.test(m)) return t('trialUsed');
  if (/no such trial code/i.test(m)) return t('trialBadCode');
  if (/trial code has expired/i.test(m)) return t('trialCodeExpired');
  if (/for another e-mail/i.test(m)) return t('trialWrongEmail');
  if (/confirm your e-mail before using a trial code/i.test(m)) return t('confirmEmailFirst');
  if (/trial limit/i.test(m)) return t('trialLimit');
  if (/password/i.test(m) && /(short|least|weak)/i.test(m)) return t('passwordRule');
  return m.replace(/^\d{3}\s+/, ''); // "400 that e-mail already has an account" → the message
};

// ---------- start ----------
let started = false;
export async function startAccounts() {
  const back = await takeRedirect(); // returning from Google / an e-mail link
  if (!started) {
    started = true;
    // Signed out somewhere else, or the account was removed: back to the sign-in screen.
    onAccountChange(() => { if (!currentAccount()) { stopSync(); clearActor(); if (!$('#accountGate')) showGate(); } });
  }
  if (back?.error) toast(back.error, 'error', 6000);
  await gate();
  if (back?.type === 'recovery') openNewPassword();
}

// Roles and membership are the server's to decide (7lmiq.md F-05). When online,
// ask p3d_my_shops() on every start so a stale cache cannot keep a removed person
// signed in or a demoted owner acting as owner. Offline, the last known member
// is the only thing available, so it is used.
async function gate() {
  if (!currentAccount()) { showGate(); return; }
  const cached = myMember();
  try {
    const rows = await myShops();
    const row = (cached && rows.find((r) => r.shop_id === cached.shop)) || (rows.length === 1 ? rows[0] : null);
    if (row) return enter(useMembership(row));
    // The cached pharmacy is gone (or there are several): let the person choose.
  } catch (e) {
    // The cached role is a fallback for a real network failure only. A server
    // that answered 401/403 means the session or membership is gone; anything
    // else is an error to retry, never a reason to trust the cache (F-05).
    if (e?.code === 'offline') {
      if (cached) return enter(cached);
      showGate();
      msg(t('needInternet'), true);
      return;
    }
    if (e?.status === 401 || e?.status === 403) {
      await signOutAccount().catch(() => { /* offline is fine */ });
      showGate();
      msg(t('sessionExpired'), true);
      return;
    }
    console.warn('could not check membership', e);
    showGate();
    msg(t('serverBusy'), true);
    const retry = $('#accountGate [data-gate-retry]');
    if (retry) retry.hidden = false;
    return;
  }
  showGate();
  await pickShop();
}

// Signed in and in a pharmacy: the till opens. The first time on this device the
// sign-in screen stays up until the device holds that pharmacy's data, so nobody
// ever sees (or uploads) another pharmacy's data left on a shared computer.
function enter(m) {
  // The server already refuses everything for an expired trial. Show the way
  // out (export) instead of opening a till whose writes will all be refused.
  if (trialOver(m)) return showTrialEnded();
  actAs({ id: m.user, name: m.name || accountName(), role: m.role === 'owner' ? 'pharmacist' : m.role, owner: m.role === 'owner', email: m.email, account: true });
  if (!tab.owner || linkedShop() === m.shop) { closeGate(); if (tab.owner) startSync(); return; }
  showGate();
  return linkData(m);
}

// A pharmacy made from the sign-in screen starts empty (remembered across a reload).
const FRESH = 'pharmacy3d.freshShop';
const isFresh = (shop) => { try { return localStorage.getItem(FRESH) === shop; } catch (_) { return false; } };
const setFresh = (shop) => { try { if (shop) localStorage.setItem(FRESH, shop); else localStorage.removeItem(FRESH); } catch (_) { /* */ } };

// First sign-in to this pharmacy on this device:
// - the pharmacy already has data → this device takes it (its own data is backed up first);
// - a pharmacy just made from the sign-in screen → it starts empty;
// - an empty pharmacy made by the owner's SQL (supabase/admin.sql) → it is filled
//   with this device's medicine list, unless the device belongs to another pharmacy.
let linking = false;
async function linkData(m) {
  if (linking) return; linking = true;
  const box = shopsStep();
  const say = (text) => { if (box) box.innerHTML = `<div class="empty-note">${esc(text)}</div>`; msg(''); };
  try {
    if (linkedShop() === m.shop) { closeGate(); startSync(); return; } // a retry after the upload had started
    say(t('preparingDevice'));
    const hasData = await cloudHasData(m.shop);
    const otherShop = !!linkedShop() && linkedShop() !== m.shop;
    const realLocal = state.drugs.length > 0 && !isDemoData();
    if (realLocal && (hasData || otherShop || isFresh(m.shop))) await backupNow(); // keep a copy of this device's data first
    if (hasData) {
      say(t('downloading'));
      await connect('download');
      toast(t('syncReadyJoin'), 'ok');
    } else {
      const empty = isFresh(m.shop) || otherShop;
      if (empty) startEmpty(m.shopName);
      else if (isDemoData()) {
        // Only the medicines, shelves and settings go up: the demo's made-up sales and customers stay out.
        ['sales', 'customers', 'ledger', 'orders', 'writeoffs', 'closings', 'parked'].forEach((k) => { state[k] = []; });
        emit('reset');
      }
      say(t('uploading'));
      await connect('upload');
      toast(empty ? t('pharmacyEmptyReady') : `${t('cloudSeeded')} (${state.drugs.length})`, 'ok', 5000);
    }
    setFresh(null);
    closeGate();
  } catch (e) {
    console.warn('link failed', e);
    if (box) { box.innerHTML = `<button class="btn" type="button" data-retry>${t('tryAgain')}</button>`; $('[data-retry]', box).onclick = () => linkData(m); }
    msg(`${t('cantConnect')}: ${errText(e)}`, true);
  } finally { linking = false; }
}
function shopsStep() {
  const el = $('#accountGate'); if (!el) return null;
  const box = $('[data-step="shops"]', el);
  el.querySelectorAll('[data-step]').forEach((s) => { s.hidden = s !== box; });
  whoLine();
  return box;
}

// ---------- the sign-in screen ----------
function closeGate() { const el = $('#accountGate'); if (!el) return; el.removeAttribute('id'); el.classList.remove('open'); setTimeout(() => el.remove(), 250); }

export function showGate() {
  if ($('#accountGate')) return;
  const el = document.createElement('div');
  el.id = 'accountGate'; el.className = 'lock-screen account-gate';
  const shop = state.settings.shopName || t('appName');
  el.innerHTML = `<div class="lock-card">
    <div class="lock-brand"><span class="brand-ic">✚</span><b>${esc(shop)}</b><small data-sub>${t('signInToContinue')}</small></div>
    <div data-step="signin">
      <button class="btn google-btn" type="button" data-google hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.8z"/><path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.1 0-5.8-2.1-6.7-5H1.3v3.1A12 12 0 0 0 12 24z"/><path fill="#FBBC05" d="M5.3 14.3a7.2 7.2 0 0 1 0-4.6V6.6H1.3a12 12 0 0 0 0 10.8z"/><path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.3 6.6l4 3.1c.9-2.8 3.6-4.9 6.7-4.9z"/></svg>${t('withGoogle')}</button>
      <div class="gate-or" data-google-or hidden><span>${t('or')}</span></div>
      <form data-form="signin" class="gate-form" novalidate>
        <label>${t('email')}<input name="email" type="email" autocomplete="username" required /></label>
        <label>${t('password')}<input name="password" type="password" autocomplete="current-password" required /></label>
        <button class="btn primary" type="submit">${t('signIn')}</button>
      </form>
      <div class="gate-links"><button class="link-btn" type="button" data-go="signup">${t('createAccount')}</button><button class="link-btn" type="button" data-go="forgot">${t('forgotPassword')}</button></div>
      <button class="link-btn gate-offline" type="button" data-gate-retry hidden>${t('tryAgain')}</button>
      <button class="link-btn gate-offline" type="button" data-local>${t('useOffline')}</button>
    </div>
    <div data-step="signup" hidden>
      <form data-form="signup" class="gate-form" novalidate>
        <label>${t('yourName')}<input name="name" autocomplete="name" required /></label>
        <label>${t('email')}<input name="email" type="email" autocomplete="username" required /></label>
        <label>${t('password')}<input name="password" type="password" autocomplete="new-password" minlength="10" placeholder="${t('min10')}" required /></label>
        <button class="btn primary" type="submit">${t('createAccount')}</button>
      </form>
      <div class="gate-links"><button class="link-btn" type="button" data-go="signin">← ${t('haveAccount')}</button></div>
    </div>
    <div data-step="forgot" hidden>
      <form data-form="forgot" class="gate-form" novalidate>
        <p class="note">${t('resetHelp')}</p>
        <label>${t('email')}<input name="email" type="email" autocomplete="username" required /></label>
        <button class="btn primary" type="submit">${t('sendResetLink')}</button>
      </form>
      <div class="gate-links"><button class="link-btn" type="button" data-go="signin">← ${t('back')}</button></div>
    </div>
    <div data-step="shops" hidden></div>
    <div class="gate-msg" data-msg role="status" aria-live="polite"></div>
    <div class="gate-who" data-who hidden></div>
  </div>`;
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add('open'));
  const step = (name) => {
    el.querySelectorAll('[data-step]').forEach((s) => { s.hidden = s.dataset.step !== name; });
    msg('');
    setTimeout(() => el.querySelector(`[data-step="${name}"] input`)?.focus(), 50);
  };
  el.step = step;
  // Show the Google button only when Google sign-in is turned on in the project.
  providers().then((p) => { if (p?.google) { $('[data-google]', el).hidden = false; $('[data-google-or]', el).hidden = false; } }).catch(() => {});
  el.addEventListener('click', async (e) => {
    const go = e.target.closest('[data-go]'); if (go) return step(go.dataset.go);
    if (e.target.closest('[data-gate-retry]')) { e.target.closest('[data-gate-retry]').hidden = true; return gate(); }
    if (e.target.closest('[data-google]')) { if (!navigator.onLine) return msg(t('needInternet'), true); return signInGoogle(); }
    if (e.target.closest('[data-signout]')) { await signOutAccount(); whoLine(); step('signin'); return; }
    // A fresh copy can always use the till offline (7lmiq.md F-04): no account,
    // no network, no owner setup needed. Accounts stay available in Settings.
    if (e.target.closest('[data-local]')) {
      // On a device that already synced a pharmacy, make the loss of the sign-in
      // gate explicit, and clear the account session before opening local data.
      if (linkedShop() && !(await confirmBox(t('offlineWarn'), t('useOffline')))) return;
      if (currentAccount()) await signOutAccount().catch(() => { /* offline is fine */ });
      stopSync(); clearActor(); useLocalOnly(); location.reload();
    }
  });
  el.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target, kind = f.dataset.form, v = (n) => f.elements[n]?.value.trim() || '';
    const btn = f.querySelector('[type="submit"]');
    const email = v('email');
    if (kind !== 'shop' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { f.elements.email.focus(); return msg(t('badEmail'), true); }
    btn.disabled = true; msg(t('pleaseWait'));
    try {
      if (kind === 'signin') { await signInEmail(email, f.elements.password.value); await pickShop(); }
      else if (kind === 'signup') {
        if (!v('name')) { f.elements.name.focus(); return msg(t('needName'), true); }
        if (!passwordOk(f.elements.password.value)) { f.elements.password.focus(); return msg(t('passwordRule'), true); }
        const r = await signUpEmail(email, f.elements.password.value, v('name'));
        if (r === 'confirm') { step('signin'); el.querySelector('[data-form="signin"]').elements.email.value = email; msg(t('checkInbox')); }
        else await pickShop();
      } else if (kind === 'forgot') { await sendPasswordReset(email); msg(t('resetSent')); }
    } catch (err) { msg(errText(err), true); } finally { btn.disabled = false; }
  });
  whoLine();
}

function msg(text, bad = false) {
  const box = $('#accountGate [data-msg]'); if (!box) return;
  box.textContent = text || ''; box.classList.toggle('bad', !!bad);
}
function whoLine() {
  const el = $('#accountGate [data-who]'); if (!el) return;
  const u = currentAccount();
  el.hidden = !u;
  el.innerHTML = u ? `${t('signedInAs')} <b>${esc(u.email || '')}</b> · <button class="link-btn" type="button" data-signout>${t('signOut')}</button>` : '';
}

// After signing in: which pharmacy? (none yet → create one or wait for an invite)
async function pickShop() {
  whoLine();
  const el = $('#accountGate'); if (!el) return;
  const box = $('[data-step="shops"]', el);
  el.querySelectorAll('[data-step]').forEach((s) => { s.hidden = s !== box; });
  box.innerHTML = `<div class="empty-note">${t('pleaseWait')}</div>`; msg('');
  let rows;
  try { rows = await myShops(); } catch (e) { box.innerHTML = `<button class="btn" type="button" data-retry>${t('tryAgain')}</button>`; msg(errText(e), true); $('[data-retry]', box).onclick = pickShop; return; }
  if (rows.length === 1) return enter(useMembership(rows[0]));
  const mail = esc(currentAccount()?.email || '');
  box.innerHTML = rows.length
    ? `<p class="note">${t('choosePharmacy')}</p><div class="gate-shops">${rows.map((r, i) => `<button class="lock-person" type="button" data-shop="${i}"><span class="avatar ${r.my_role === 'cashier' ? 'cashier' : 'pharmacist'}">${esc(initials(r.shop_name))}</span><b>${esc(r.shop_name || r.shop_id)}</b><small>${roleName(r.my_role)}</small></button>`).join('')}</div>`
    : `<div class="gate-none"><b>${t('noPharmacyYet')}</b>
        <form data-form="shop" class="gate-form" novalidate><p class="note">${t('ownerCreates')}</p>
          <label>${t('pharmacyName')}<input name="name" value="${esc(state.settings.shopName || '')}" required /></label>
          <button class="btn primary" type="submit">${t('createPharmacy')}</button></form>
        <button class="link-btn" type="button" data-trial-open>${t('trialHaveCode')}</button>
        <form data-form="trial" class="gate-form" novalidate hidden>
          <p class="note">${t('trialRedeemNote')}</p>
          <label>${t('trialCode')}<input name="code" autocomplete="off" spellcheck="false" placeholder="trial-xxxx-xxxx-xxxx-xxxx-xxxx" required /></label>
          <button class="btn" type="submit">${t('trialRedeem')}</button>
        </form>
        <p class="note">${t('staffWaits').replace('{email}', `<b>${mail}</b>`)}</p>
        <button class="btn" type="button" data-retry>${t('checkAgain')}</button>
        <button class="link-btn" type="button" data-local>${t('useOffline')}</button></div>`;
  box.querySelectorAll('[data-shop]').forEach((b) => { b.onclick = () => enter(useMembership(rows[Number(b.dataset.shop)])); });
  $('[data-retry]', box)?.addEventListener('click', pickShop);
  const f = $('[data-form="shop"]', box);
  f?.addEventListener('submit', async (e) => {
    e.preventDefault(); e.stopPropagation();
    const name = f.elements.name.value.trim();
    if (!name) { f.elements.name.focus(); return msg(t('needName'), true); }
    f.querySelector('button').disabled = true; msg(t('pleaseWait'));
    try {
      const sid = await createShop(name);
      setFresh(sid); // a new pharmacy starts empty
      const again = await myShops();
      const mine = again.find((r) => r.shop_id === sid) || again.find((r) => r.my_role === 'owner' && r.shop_name === name) || again[0];
      await enter(useMembership(mine));
      toast(t('pharmacyCreated'), 'ok', 5000);
    } catch (err) { msg(errText(err), true); f.querySelector('button').disabled = false; }
  });
  const tf = $('[data-form="trial"]', box);
  $('[data-trial-open]', box)?.addEventListener('click', () => {
    if (!tf) return;
    tf.hidden = !tf.hidden;
    msg('');
    if (!tf.hidden) setTimeout(() => tf.elements.code.focus(), 30);
  });
  tf?.addEventListener('submit', async (e) => {
    e.preventDefault(); e.stopPropagation();
    const code = tf.elements.code.value.trim();
    if (!code) { tf.elements.code.focus(); return msg(t('trialBadCode'), true); }
    const btn = tf.querySelector('[type="submit"]'); btn.disabled = true; msg(t('pleaseWait'));
    try {
      const sid = await redeemTrial(code);
      const again = await myShops();
      const row = again.find((r) => r.shop_id === sid);
      if (!row) throw new Error('trial pharmacy not listed');
      await enter(useMembership(row));
      toast(t('trialStarted'), 'ok', 6000);
    } catch (err) { msg(errText(err), true); btn.disabled = false; }
  });
}

// ---------- signing out ----------
export async function signOutFlow() {
  if (!(await confirmBox(navigator.onLine ? t('signOutQ') : t('signOutOfflineQ'), t('signOut')))) return;
  stopSync(); clearActor();
  await signOutAccount();
  showGate();
}

// The trial is over: the server has already closed the shop to every read and
// write. The one useful thing left is a copy of the data still on this device.
export function showTrialEnded() {
  const old = $('#accountGate');
  if (old?.querySelector('.trial-ended')) return;
  old?.remove();
  stopSync();
  const m = myMember();
  const el = document.createElement('div');
  el.id = 'accountGate'; el.className = 'lock-screen account-gate';
  el.innerHTML = `<div class="lock-card trial-ended">
    <div class="lock-brand"><span class="brand-ic">⏳</span><b>${esc(m?.shopName || state.settings.shopName || t('appName'))}</b><small>${t('trialEndedTitle')}</small></div>
    <p class="note">${t('trialEndedText')}</p>
    <button class="btn primary big" type="button" data-trial-export>⬇ ${t('trialExport')}</button>
    <div class="gate-links"><button class="link-btn" type="button" data-trial-signout>${t('signOut')}</button></div>
    <div class="gate-msg" data-msg role="status" aria-live="polite"></div>
  </div>`;
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add('open'));
  $('[data-trial-export]', el).addEventListener('click', () => {
    download(`pharmacy-trial-${localDay()}.json`, exportJSON());
    msg(t('trialExported'));
  });
  $('[data-trial-signout]', el).addEventListener('click', async () => {
    stopSync(); clearActor();
    await signOutAccount().catch(() => { /* offline is fine */ });
    el.remove(); showGate();
  });
}

// ---------- a new password, after the reset e-mail ----------
function openNewPassword() {
  const m = openModal({
    title: t('newPassword'),
    body: `<div class="field full"><label>${t('newPassword')}</label><input name="pw" type="password" autocomplete="new-password" minlength="10" placeholder="${t('min10')}" /></div>`,
    footer: `<button class="btn ghost" data-close>${t('cancel')}</button><button class="btn primary" data-ok>${t('save')}</button>`,
  });
  const inp = $('input', m.body); setTimeout(() => inp.focus(), 60);
  $('[data-ok]', m.el).addEventListener('click', async () => {
    if (!passwordOk(inp.value)) { toast(t('passwordRule'), 'warn'); return; }
    try { await setNewPassword(inp.value); m.close(); toast(t('passwordChanged'), 'ok'); } catch (e) { toast(errText(e), 'error'); }
  });
}

// ---------- pharmacist approval (a cashier is signed in) ----------
export function approveByPassword(reasonKey) {
  return new Promise((resolve) => {
    let done = false;
    const md = openModal({
      title: t('needPharmacist'),
      body: `<p class="approve-why">🔒 ${esc(t(reasonKey))}</p><p style="margin:0 0 10px;color:var(--muted)">${t('approveByLogin')}</p>
        <div class="fields"><div class="field full"><label>${t('email')}</label><input name="email" type="email" autocomplete="off" /></div>
        <div class="field full"><label>${t('password')}</label><input name="password" type="password" autocomplete="off" /></div></div>
        <div class="gate-msg" data-msg></div>`,
      footer: `<button class="btn ghost" data-close>${t('cancel')}</button><button class="btn primary" data-ok>${t('approve')}</button>`,
      onClose: () => { if (!done) resolve(null); },
    });
    const f = (n) => md.body.querySelector(`[name="${n}"]`), out = $('[data-msg]', md.body);
    setTimeout(() => f('email').focus(), 60);
    const ok = async () => {
      if (!navigator.onLine) { out.textContent = t('approveNeedsInternet'); out.classList.add('bad'); return; }
      const btn = $('[data-ok]', md.el); btn.disabled = true; out.textContent = t('pleaseWait'); out.classList.remove('bad');
      try {
        const who = await verifyPharmacist(f('email').value, f('password').value, myMember()?.shop);
        if (!who) { out.textContent = t('notAPharmacist'); out.classList.add('bad'); return; }
        done = true; resolve(who); md.close();
      } catch (e) { out.textContent = errText(e); out.classList.add('bad'); } finally { btn.disabled = false; }
    };
    $('[data-ok]', md.el).addEventListener('click', ok);
    f('password').addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); });
  });
}

// ---------- the owner's staff screen ----------
export async function openMembers() {
  const me = myMember();
  if (!me) return;
  const owner = me.role === 'owner';
  const m = openModal({ title: t('staffAccounts'), body: `<div class="empty-note">${t('pleaseWait')}</div>`, wide: true, footer: `<button class="btn primary" data-close>${t('done')}</button>` });
  const roleSel = (name, cur) => `<select ${name}><option value="cashier" ${cur === 'cashier' ? 'selected' : ''}>${t('roleCashier')}</option><option value="pharmacist" ${cur === 'pharmacist' ? 'selected' : ''}>${t('rolePharmacist')}</option></select>`;
  const draw = async () => {
    let members, invites = [];
    try { [members, invites] = await Promise.all([listMembers(me.shop), owner ? listInvites(me.shop) : []]); } catch (e) { m.body.innerHTML = `<div class="warn-box"><span class="warn-ic">⚠</span><div>${esc(errText(e))}</div></div>`; return; }
    m.body.innerHTML = `<p style="margin-top:0;color:var(--muted)">${t('staffAccountsHelp')}</p>
      <div class="list" style="padding:0">${members.map((p) => `<div class="list-row"><span class="avatar ${p.role === 'cashier' ? 'cashier' : 'pharmacist'}">${esc(initials(p.name || p.email))}</span>
        <div class="grow"><b>${esc(p.name || p.email)}</b><br><small>${esc(p.email || '')}${p.user_id === me.user ? ' · ' + t('you') : ''}</small></div>
        ${owner && p.role !== 'owner' ? `${roleSel(`data-role="${esc(p.user_id)}"`, p.role)}<button class="btn sm ghost" data-pw="${esc(p.user_id)}">${t('setPassword')}</button><button class="btn sm ghost danger" data-rm="${esc(p.user_id)}">${t('delete')}</button>` : `<small>${roleName(p.role)}</small>`}</div>`).join('')}</div>
      ${invites.length ? `<h4 style="margin:14px 0 6px">${t('invitedWaiting')}</h4><div class="list" style="padding:0">${invites.map((i) => `<div class="list-row"><span class="avatar ${i.role}">${esc(initials(i.name || i.email))}</span><div class="grow"><b>${esc(i.name || i.email)}</b><br><small>${esc(i.email)} · ${roleName(i.role)}</small></div><button class="btn sm ghost danger" data-cancel="${esc(i.email)}">${t('cancel')}</button></div>`).join('')}</div>` : ''}
      ${owner ? `<form class="set-section" data-add style="margin-top:14px"><h4>${t('addStaff')}</h4><div class="fields">
        <div class="field"><label>${t('name')}</label><input name="name" /></div>
        <div class="field"><label>${t('email')} *</label><input name="email" type="email" autocomplete="off" /></div>
        <div class="field"><label>${t('role')}</label>${roleSel('name="role"', 'cashier')}</div>
        <div class="field"><label>${t('password')}</label><input name="password" type="text" autocomplete="off" spellcheck="false" placeholder="${t('min10')}" /></div></div>
        <div class="detail-actions"><button class="btn primary" type="submit">${t('addStaff')}</button></div><p class="note">${t('addStaffNote')}</p></form>` : ''}`;
  };
  await draw();
  m.body.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target, email = f.elements.email.value.trim().toLowerCase(), pw = f.elements.password.value;
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { toast(t('badEmail'), 'warn'); return f.elements.email.focus(); }
    if (pw && !passwordOk(pw)) { toast(t('passwordRule'), 'warn'); return f.elements.password.focus(); }
    const btn = f.querySelector('[type="submit"]'); btn.disabled = true;
    try {
      if (pw) {
        const r = await addStaff(me.shop, email, pw, f.elements.name.value.trim(), f.elements.role.value);
        toast(r === 'created' ? t('staffCreated') : t('staffAdded'), 'ok', 6000);
      } else {
        await invite(me.shop, email, f.elements.name.value.trim(), f.elements.role.value);
        toast(t('invited'), 'ok');
      }
      await draw();
    } catch (err) { toast(errText(err), 'error', 6000); btn.disabled = false; }
  });
  m.body.addEventListener('change', async (e) => {
    const s = e.target.closest('[data-role]'); if (!s) return;
    try { await setMemberRole(me.shop, s.dataset.role, s.value); toast(t('saved'), 'ok'); } catch (err) { toast(errText(err), 'error'); await draw(); }
  });
  m.body.addEventListener('click', async (e) => {
    const rm = e.target.closest('[data-rm]'), cn = e.target.closest('[data-cancel]'), pw = e.target.closest('[data-pw]');
    if (pw) { newStaffPassword(me.shop, pw.dataset.pw); return; }
    try {
      if (rm && (await confirmBox(t('removeStaffQ'), t('delete')))) { await removeMember(me.shop, rm.dataset.rm); await draw(); }
      if (cn) { await cancelInvite(me.shop, cn.dataset.cancel); await draw(); }
    } catch (err) { toast(errText(err), 'error'); }
  });
}

// The owner gives a member of staff a new password (accounts the pharmacy made).
function newStaffPassword(shop, user) {
  const m = openModal({
    title: t('setPassword'),
    body: `<div class="field full"><label>${t('newPassword')}</label><input name="pw" type="text" autocomplete="off" spellcheck="false" placeholder="${t('min8')}" /></div>`,
    footer: `<button class="btn ghost" data-close>${t('cancel')}</button><button class="btn primary" data-ok>${t('save')}</button>`,
  });
  const inp = $('input', m.body); setTimeout(() => inp.focus(), 60);
  $('[data-ok]', m.el).addEventListener('click', async () => {
    if (!passwordOk(inp.value)) { toast(t('passwordRule'), 'warn'); return; }
    try { await setStaffPassword(shop, user, inp.value); m.close(); toast(t('passwordChanged'), 'ok'); } catch (e) { toast(errText(e), 'error', 6000); }
  });
}

// The person shown in Settings.
export function accountCard() {
  const u = currentAccount(), m = myMember();
  if (!u) return '';
  return `<div class="list-row acct-card"><span class="avatar ${m?.role === 'cashier' ? 'cashier' : 'pharmacist'}">${esc(initials(m?.name || accountName(u)))}</span>
    <div class="grow"><b>${esc(m?.name || accountName(u))}</b><br><small>${esc(u.email || '')}${m ? ` · ${roleName(m.role)} · ${esc(m.shopName || '')}` : ''}</small></div></div>`;
}
