// Staff logins: pharmacist / cashier accounts with a PIN, a lock screen, and
// pharmacist approval for risky actions. If no staff accounts exist, the app
// works exactly as before (everything allowed, no lock screen).
import { state, staffList, saveStaff, removeStaff, setActor, currentUser, setSetting, logEvent } from './store.js';
import { t, isAr } from './i18n.js';
import { $, $$, esc, toast, openModal, confirmBox } from './ui.js';
import { accountsOn } from './cloud.js';
import { startAccounts, signOutFlow, approveByPassword, openMembers } from './account-ui.js';

const SESSION = 'pharmacy3d.user';
const initials = (n) => String(n || '?').split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
const roleLabel = (r, owner) => (owner ? t('roleOwner') : r === 'pharmacist' ? t('rolePharmacist') : t('roleCashier'));
// With accounts on (cloud.js) everyone signs in with their own account, and the PIN logins below are not used.
export const loginsOn = () => accountsOn() || staffList().some((s) => s.pinHash);
// A cashier may sell and take payments, but medicines, prices, refunds, payouts
// and settings need a pharmacist (7lmiq.md F-02). Accounts mode keeps the
// cashier's own token after an approval, so those actions cannot run as the
// approver; the UI makes that clear instead of failing later at sync.
export const isCashier = () => currentUser()?.role === 'cashier';

// ---------- hashing ----------
// A 4 to 6 digit PIN has very few possible values, so one SHA-256 pass is cheap
// to brute-force if the hash ever leaks (7lmiq.md F-01). New verifiers use a
// salted, slow PBKDF2. Hashes made by older versions (one SHA-256 pass) still
// verify once and are upgraded in place on that successful sign-in, so nobody
// is locked out.
const randHex = (n = 16) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');
const KDF = 'pbkdf2-sha256';
const KDF_ITERATIONS = 210000;
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
async function sha256(salt, pin) {
  const data = new TextEncoder().encode(`${salt}:${pin}`);
  if (crypto.subtle) return hex(await crypto.subtle.digest('SHA-256', data));
  // Fallback for insecure pages: FNV-1a, repeated (weaker, but keeps the app usable).
  let h = 0x811c9dc5; for (let r = 0; r < 2000; r++) for (const b of data) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; }
  return 'f' + h.toString(16);
}
// WebCrypto's subtle interface is missing on a plain-HTTP LAN page (a common way
// to run this till), so PBKDF2 may be unavailable. Sign-in must still work there.
const canPbkdf2 = () => !!(crypto?.subtle?.importKey && crypto?.subtle?.deriveBits);
async function pbkdf2(salt, pin, iterations = KDF_ITERATIONS) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: new TextEncoder().encode(salt), iterations, hash: 'SHA-256' }, key, 256);
  return hex(bits);
}
async function hash(salt, pin, kdf, iterations) {
  if (kdf === KDF) return pbkdf2(salt, pin, iterations);
  if (kdf) throw new Error('unknown password hash');
  return sha256(salt, pin);
}
// New verifier: PBKDF2 where the browser has it, the old one-pass hash where it
// does not (no `kdf`, so it verifies and is never mistaken for PBKDF2).
async function makeVerifier(salt, pin) {
  if (canPbkdf2()) return { hash: await pbkdf2(salt, pin), kdf: KDF, kdfIterations: KDF_ITERATIONS };
  return { hash: await sha256(salt, pin) };
}
async function setPin(member, pin) {
  const salt = randHex(16);
  const v = await makeVerifier(salt, pin);
  return { ...member, salt, pinHash: v.hash, kdf: v.kdf, kdfIterations: v.kdfIterations, pinLen: pin.length };
}
// True when `pin` matches `rec` ({ salt, hash, kdf?, kdfIterations? }).
async function verifyHash(rec, pin) {
  if (!rec?.hash) return false;
  try { return (await hash(rec.salt, pin, rec.kdf, rec.kdfIterations)) === rec.hash; } catch (_) { return false; }
}
async function checkPin(m, pin) {
  let got;
  try { got = await hash(m.salt, pin, m.kdf, m.kdfIterations); } catch (_) { return false; }
  if (!m.pinHash || got !== m.pinHash) return false;
  if (!m.kdf && canPbkdf2()) {
    // Legacy hash matched: replace it with PBKDF2 and save it on this device.
    try {
      const up = await setPin(m, pin);
      Object.assign(m, up);
      saveStaff(up);
    } catch (_) { /* keep the working legacy verifier */ }
  }
  return true;
}

// ---------- session ----------
function signIn(m) {
  setActor({ id: m.id, name: m.name, role: m.role });
  try { sessionStorage.setItem(SESSION, m.id); } catch (_) { /* private mode */ }
  logEvent('login', `${m.name} (${m.role})`);
  document.documentElement.dataset.role = m.role;
  listeners.forEach((fn) => fn());
}
// Signed in with an account (account-ui.js).
export function actAs(a) {
  setActor(a);
  logEvent('login', `${a.name} (${a.owner ? 'owner' : a.role})`);
  document.documentElement.dataset.role = a.role;
  listeners.forEach((fn) => fn());
}
export function clearActor() {
  const u = currentUser();
  if (u) logEvent('logout', u.name);
  setActor(null);
  delete document.documentElement.dataset.role;
  listeners.forEach((fn) => fn());
}
export function signOut() {
  if (accountsOn()) return signOutFlow();
  const u = currentUser();
  if (u) logEvent('logout', u.name);
  setActor(null);
  try { sessionStorage.removeItem(SESSION); } catch (_) { /* */ }
  delete document.documentElement.dataset.role;
  listeners.forEach((fn) => fn());
  showLock();
}
const listeners = new Set();
export const onUserChange = (fn) => listeners.add(fn);

// Called once at start: restores this tab's signed-in user or shows the lock screen.
export function startStaff() {
  if (accountsOn()) return startAccounts();
  if (!loginsOn()) { setActor(null); return; }
  let id = null; try { id = sessionStorage.getItem(SESSION); } catch (_) { /* */ }
  // The id kept for this tab is only a hint of who was working: anyone can edit
  // it in the browser, so trusting it signed people in as a pharmacist without
  // a PIN. After a reload the same person just types their PIN again.
  const m = id && staffList().find((s) => s.id === id && s.pinHash);
  showLock(m);
  armIdleLock();
}

// ---------- idle lock ----------
let idleTimer = null;
function armIdleLock() {
  const reset = () => {
    clearTimeout(idleTimer);
    const mins = Number(state.settings.lockMinutes || 0);
    if (!mins || accountsOn() || !loginsOn() || !currentUser()) return;
    idleTimer = setTimeout(() => { if (currentUser()) { toast(t('lockedIdle'), 'info'); signOut(); } }, mins * 60000);
  };
  if (!armIdleLock.bound) {
    armIdleLock.bound = true;
    ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach((ev) => window.addEventListener(ev, reset, { passive: true, capture: true }));
    onUserChange(reset);
  }
  reset();
}

// ---------- PIN pad ----------
// Renders a keypad into `box`; calls onPin(pin) when `len` digits are typed.
function pinPad(box, len, onPin) {
  let pin = '';
  box.innerHTML = `<div class="pin-dots">${Array.from({ length: len }, () => '<i></i>').join('')}</div>
    <div class="pin-keys">${[1, 2, 3, 4, 5, 6, 7, 8, 9, '', 0, '⌫'].map((k) => k === '' ? '<span></span>' : `<button type="button" data-k="${k}">${k}</button>`).join('')}</div>`;
  const dots = $$('.pin-dots i', box);
  const draw = () => dots.forEach((d, i) => d.classList.toggle('on', i < pin.length));
  const press = async (k) => {
    if (k === '⌫') pin = pin.slice(0, -1);
    else if (pin.length < len) pin += k;
    draw();
    if (pin.length === len) {
      const p = pin; pin = '';
      const ok = await onPin(p);
      if (!ok) { box.classList.remove('shake'); void box.offsetWidth; box.classList.add('shake'); navigator.vibrate?.(80); }
      draw();
    }
  };
  box.addEventListener('click', (e) => { const b = e.target.closest('[data-k]'); if (b) press(b.dataset.k); });
  const onKey = (e) => {
    if (!box.isConnected) { window.removeEventListener('keydown', onKey, true); return; }
    if (/^\d$/.test(e.key)) { e.preventDefault(); e.stopPropagation(); press(e.key); }
    else if (e.key === 'Backspace') { e.preventDefault(); e.stopPropagation(); press('⌫'); }
  };
  window.addEventListener('keydown', onKey, true);
  return () => window.removeEventListener('keydown', onKey, true);
}

// Five wrong PINs in a row for one person → a wait of 30 s, doubling each time
// it happens again (up to 15 min). Counted per staff member and kept in browser
// storage: before, reloading the page or any correct login reset the counter,
// so a 4-digit PIN could be guessed.
const TRIES = 'pharmacy3d.pinTries';
const loadTries = () => { try { return JSON.parse(localStorage.getItem(TRIES)) || {}; } catch (_) { return {}; } };
const saveTries = (all) => { try { localStorage.setItem(TRIES, JSON.stringify(all)); } catch (_) { /* */ } };
async function tryPin(m, pin) {
  const all = loadTries(), me = all[m.id] || { n: 0, until: 0, locks: 0 };
  if (Date.now() < me.until) { toast(`${t('tooManyTries')} ${Math.ceil((me.until - Date.now()) / 1000)}s`, 'warn'); return false; }
  if (await checkPin(m, pin)) { delete all[m.id]; saveTries(all); return true; }
  if (++me.n >= 5) {
    me.n = 0; me.locks = (me.locks || 0) + 1;
    me.until = Date.now() + Math.min(15 * 60e3, 30e3 * 2 ** (me.locks - 1));
    logEvent('login-failed', `${m.name}: 5 wrong PINs (lock ${me.locks})`);
  }
  all[m.id] = me; saveTries(all);
  return false;
}

// ---------- lock screen ----------
export function showLock(who) {
  if ($('#lockScreen')) return;
  const el = document.createElement('div');
  el.id = 'lockScreen'; el.className = 'lock-screen';
  const shop = state.settings.shopName || t('appName');
  const people = staffList().filter((s) => s.pinHash);
  el.innerHTML = `<div class="lock-card">
      <div class="lock-brand"><span class="brand-ic">✚</span><b>${esc(shop)}</b><small>${t('whoIsWorking')}</small></div>
      <div class="lock-people">${people.map((m) => `<button class="lock-person" data-uid="${esc(m.id)}"><span class="avatar ${esc(m.role)}">${esc(initials(m.name))}</span><b>${esc(m.name)}</b><small>${roleLabel(m.role)}</small></button>`).join('')}</div>
      <div class="lock-pin" hidden><button class="link-btn" data-back>← ${t('back')}</button><div class="lock-who"></div><div class="pin-box"></div>
        <button class="link-btn lock-forgot" data-forgot>${t('forgotPin')}</button></div>
    </div>`;
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add('open'));
  let stop = null;
  const pick = (m) => {
    $('.lock-people', el).hidden = true; $('.lock-pin', el).hidden = false;
    $('.lock-who', el).innerHTML = `<span class="avatar ${esc(m.role)}">${esc(initials(m.name))}</span><b>${esc(m.name)}</b><small>${roleLabel(m.role)} · ${t('enterPin')}</small>`;
    stop?.();
    stop = pinPad($('.pin-box', el), m.pinLen || 4, async (pin) => {
      if (!(await tryPin(m, pin))) return false;
      stop?.(); signIn(m); el.classList.remove('open'); setTimeout(() => el.remove(), 250);
      toast(`${t('hello')}, ${m.name}`, 'ok');
      return true;
    });
  };
  el.addEventListener('click', (e) => {
    const p = e.target.closest('[data-uid]'); if (p) return pick(staffList().find((s) => s.id === p.dataset.uid));
    if (e.target.closest('[data-back]')) { stop?.(); $('.lock-people', el).hidden = false; $('.lock-pin', el).hidden = true; }
    if (e.target.closest('[data-forgot]')) openRecovery();
  });
  if (who && people.some((p) => p.id === who.id)) pick(who);
  else if (people.length === 1) pick(people[0]);
}

// Recovery code shown once when logins were turned on.
const REC_TRIES = 'pharmacy3d.recoveryTries';
function openRecovery() {
  const m = openModal({
    title: t('forgotPin'),
    body: `<p style="margin-top:0">${t('forgotPinHelp')}</p><div class="field full"><label>${t('recoveryCode')}</label><input name="code" autocomplete="off" spellcheck="false" style="text-transform:uppercase;letter-spacing:.15em" /></div>`,
    footer: `<button class="btn ghost" data-close>${t('cancel')}</button><button class="btn primary" data-ok>${t('unlock')}</button>`,
  });
  const inp = $('input', m.body); setTimeout(() => inp.focus(), 60);
  const ok = async () => {
    const info = (() => { try { return JSON.parse(localStorage.getItem(REC_TRIES) || '{}'); } catch (_) { return {}; } })();
    if (info.until && Date.now() < info.until) {
      toast(`${t('pinLocked')} ${Math.ceil((info.until - Date.now()) / 1000)}s`, 'warn');
      return;
    }
    const code = inp.value.replace(/[\s-]/g, '').toUpperCase();
    const rec = state.settings.recovery;
    if (!(await verifyHash(rec, code))) {
      const n = (info.n || 0) + 1;
      const wait = n >= 5 ? Math.min(300, 15 * 2 ** (n - 5)) * 1000 : 0;
      try { localStorage.setItem(REC_TRIES, JSON.stringify({ n, until: wait ? Date.now() + wait : 0 })); } catch (_) {}
      logEvent('recovery-failed', `attempt ${n}`);
      toast(wait ? `${t('pinLocked')} ${Math.round(wait / 1000)}s` : t('wrongCode'), 'error');
      return;
    }
    try { localStorage.removeItem(REC_TRIES); } catch (_) {}
    const ph = staffList().find((s) => s.role === 'pharmacist' && s.pinHash);
    m.close();
    if (ph) { signIn(ph); $('#lockScreen')?.remove(); toast(t('recoveredSetPin'), 'warn', 6000); openStaffManager(); }
  };
  $('[data-ok]', m.el).addEventListener('click', ok);
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); });
}

// ---------- pharmacist approval ----------
// Resolves to the approving staff member (or true when logins are off), or null.
export function requirePharmacist(reasonKey) {
  if (!loginsOn()) return Promise.resolve(true);
  const u = currentUser();
  if (u?.role === 'pharmacist') return Promise.resolve(u);
  if (accountsOn()) return approveByPassword(reasonKey);
  const phs = staffList().filter((s) => s.role === 'pharmacist' && s.pinHash);
  return new Promise((resolve) => {
    let done = false, stop = null;
    const body = document.createElement('div');
    body.className = 'approve';
    body.innerHTML = `<p class="approve-why">🔒 ${esc(t(reasonKey))}</p><p style="margin:0 0 10px;color:var(--muted)">${t('approveHelp')}</p>
      <div class="lock-people small">${phs.map((m) => `<button class="lock-person" data-uid="${esc(m.id)}"><span class="avatar pharmacist">${esc(initials(m.name))}</span><b>${esc(m.name)}</b></button>`).join('')}</div>
      <div class="pin-box" hidden></div>`;
    const md = openModal({ title: t('needPharmacist'), body, footer: `<button class="btn ghost" data-close>${t('cancel')}</button>`, onClose: () => { stop?.(); if (!done) resolve(null); } });
    const pick = (m) => {
      $('.lock-people', body).hidden = true; const pb = $('.pin-box', body); pb.hidden = false;
      stop = pinPad(pb, m.pinLen || 4, async (pin) => {
        if (!(await tryPin(m, pin))) return false;
        done = true; logEvent('approved', `${m.name} approved for ${u?.name || '?'}: ${t(reasonKey)}`);
        resolve({ id: m.id, name: m.name, role: m.role }); md.close(); return true;
      });
    };
    body.addEventListener('click', (e) => { const p = e.target.closest('[data-uid]'); if (p) pick(phs.find((s) => s.id === p.dataset.uid)); });
    if (phs.length === 1) pick(phs[0]);
  });
}

// ---------- staff manager (in Settings) ----------
export async function openStaffManager() {
  if (accountsOn()) return openMembers();
  if (loginsOn() && !(await requirePharmacist('reasonStaff'))) return;
  const draw = () => {
    const list = staffList();
    return `<p style="margin-top:0;color:var(--muted)">${loginsOn() ? t('staffHelpOn') : t('staffHelpOff')}</p>
      <div class="list" style="padding:0">${list.map((m) => `<div class="list-row"><span class="avatar ${esc(m.role)}">${esc(initials(m.name))}</span><div class="grow"><b>${esc(m.name)}</b><br><small>${roleLabel(m.role)}${currentUser()?.id === m.id ? ' · ' + t('you') : ''}</small></div>
        <button class="btn sm ghost" data-pin="${esc(m.id)}">${t('changePin')}</button>${list.length > 1 ? `<button class="btn sm ghost danger" data-rm="${esc(m.id)}">${t('delete')}</button>` : ''}</div>`).join('') || ''}</div>
      <div class="detail-actions"><button class="btn primary" data-add>${loginsOn() ? t('addStaff') : t('turnOnLogins')}</button></div>
      ${loginsOn() ? `<div class="set-section" style="margin-top:14px"><h4>${t('autoLock')}</h4><div class="seg" data-lock>${[0, 5, 10, 30].map((n) => `<button data-min="${n}" class="${Number(state.settings.lockMinutes || 0) === n ? 'on' : ''}">${n ? `${n} ${t('min')}` : t('never')}</button>`).join('')}</div>
        <p class="note">${t('loginsNote')}</p></div>` : ''}`;
  };
  const m = openModal({ title: t('staffLogins'), body: draw(), wide: true, footer: `<button class="btn primary" data-close>${t('done')}</button>` });
  const redraw = () => { m.body.innerHTML = draw(); };
  m.body.addEventListener('click', async (e) => {
    if (e.target.closest('[data-add]')) { const first = !loginsOn(); const r = await staffForm({ firstTime: first }); if (r) redraw(); return; }
    const pinB = e.target.closest('[data-pin]');
    if (pinB) { const s = staffList().find((x) => x.id === pinB.dataset.pin); if (await staffForm({ member: s })) redraw(); return; }
    const rm = e.target.closest('[data-rm]');
    if (rm) {
      const s = staffList().find((x) => x.id === rm.dataset.rm);
      const others = staffList().filter((x) => x.id !== s.id && x.role === 'pharmacist' && x.pinHash);
      if (s.role === 'pharmacist' && !others.length) { toast(t('keepOnePharmacist'), 'warn'); return; }
      if (await confirmBox(`${t('delete')} ${s.name}?`, t('delete'))) { removeStaff(s.id); if (currentUser()?.id === s.id) signOut(); redraw(); }
      return;
    }
    const lk = e.target.closest('[data-min]'); if (lk) { setSetting('lockMinutes', Number(lk.dataset.min)); armIdleLock(); redraw(); }
  });
}

function staffForm({ member, firstTime } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const body = `${firstTime ? `<p style="margin-top:0">${t('firstPharmacist')}</p>` : ''}
      <div class="fields">
        <div class="field"><label>${t('name')} *</label><input name="name" value="${esc(member?.name || '')}" ${member ? 'readonly' : ''} /></div>
        <div class="field"><label>${t('role')}</label><select name="role" ${firstTime || member ? 'disabled' : ''}><option value="cashier">${t('roleCashier')}</option><option value="pharmacist" ${firstTime || member?.role === 'pharmacist' ? 'selected' : ''}>${t('rolePharmacist')}</option></select></div>
        <div class="field"><label>${t('newPin')} *</label><input name="pin" type="password" inputmode="numeric" maxlength="6" autocomplete="new-password" placeholder="4–6" /></div>
        <div class="field"><label>${t('repeatPin')} *</label><input name="pin2" type="password" inputmode="numeric" maxlength="6" autocomplete="new-password" /></div>
      </div>`;
    const md = openModal({ title: member ? `${t('changePin')} · ${member.name}` : t('addStaff'), body, footer: `<button class="btn ghost" data-close>${t('cancel')}</button><button class="btn primary" data-ok>${t('save')}</button>`, onClose: () => { if (!done) resolve(null); } });
    const f = (n) => md.body.querySelector(`[name="${n}"]`);
    setTimeout(() => (member ? f('pin') : f('name')).focus(), 60);
    $('[data-ok]', md.el).addEventListener('click', async () => {
      const name = f('name').value.trim(), pin = f('pin').value, pin2 = f('pin2').value;
      if (!name) return f('name').focus();
      if (!/^\d{4,6}$/.test(pin)) { toast(t('pinRule'), 'warn'); return f('pin').focus(); }
      if (pin !== pin2) { toast(t('pinMismatch'), 'warn'); return f('pin2').focus(); }
      const role = firstTime ? 'pharmacist' : member ? member.role : f('role').value;
      const saved = saveStaff(await setPin(member ? { ...member } : { name, role }, pin));
      done = true; md.close();
      if (firstTime) {
        // Recovery code, shown once, in case every pharmacist forgets their PIN.
        const code = randHex(5).toUpperCase().slice(0, 8);
        const salt = randHex(16);
        setSetting('recovery', { salt, ...(await makeVerifier(salt, code)) });
        signIn(saved);
        openModal({ title: t('recoveryCode'), body: `<p style="margin-top:0">${t('recoveryShow')}</p><div class="recovery-code">${code.slice(0, 4)}-${code.slice(4)}</div>`, footer: `<button class="btn primary" data-close>${t('wroteItDown')}</button>` });
      } else toast(t('saved'), 'ok');
      resolve(saved);
    });
  });
}

// ---------- user chip in the top bar ----------
export function renderUserChip(el) {
  const u = currentUser();
  el.hidden = !loginsOn();
  if (!u) { el.innerHTML = ''; return; }
  el.innerHTML = `<span class="avatar ${esc(u.role)}">${esc(initials(u.name))}</span><span class="uc-text"><b>${esc(u.name)}</b><small>${roleLabel(u.role, u.owner)}</small></span><svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>`;
  el.title = t('lockNow');
}
