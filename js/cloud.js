// Accounts through the pharmacy's own Supabase project: e-mail + password or
// Google sign-in, and which pharmacy (and role) the signed-in person has.
//
// Offline first: the session and the person's role are saved on this device,
// so the till opens and sells without internet. The short-lived access token
// is renewed with the saved refresh token once the internet is back.
//
// Only the public values live here: the Project URL and the publishable key.
// They are safe in a browser because every table is protected by row-level
// security (see cloud-sql.js). A secret key is refused.
import { CLOUD } from './cloud-config.js';

const CFG = 'pharmacy3d.cloud', SESSION = 'pharmacy3d.session', MEMBER = 'pharmacy3d.member';
const read = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch (_) { return null; } };
const write = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch (_) { /* storage full or blocked */ } };

// ---------- keys ----------
// Supabase has two kinds of public key: the new publishable key
// ("sb_publishable_…", not a JWT) and the legacy "anon" key (a JWT, "eyJ…",
// retired in early 2027). Publishable keys only go in the `apikey` header.
const isJwt = (k) => /^eyJ[\w-]*\.[\w-]+\.[\w-]*$/.test(k || '');
function jwtRole(k) { try { return JSON.parse(atob(k.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).role; } catch (_) { return null; } }
// A secret key (sb_secret_… or the legacy service_role JWT) skips every
// security rule; it must never be put into a browser app.
export const isSecretKey = (k) => /^sb_secret_/.test(k || '') || (isJwt(k) && jwtRole(k) === 'service_role');
// Headers for a request with no one signed in.
export const authHeaders = (key) => (isJwt(key) ? { apikey: key, Authorization: `Bearer ${key}` } : { apikey: key });

// ---------- which Supabase project ----------
// The owner's own project (typed in on this device) wins over anything built in
// (7lmiq.md F-04). "Use this device only" hides both until accounts are set up
// again, so a fresh copy can always open the till and the demo without an account.
const LOCAL_ONLY = 'pharmacy3d.localOnly';
const localOnly = () => { try { return localStorage.getItem(LOCAL_ONLY) === '1'; } catch (_) { return false; } };
export const useLocalOnly = () => { try { localStorage.setItem(LOCAL_ONLY, '1'); } catch (_) { /* blocked */ } };
export function cloudConfig() {
  if (localOnly()) return null;
  const saved = read(CFG);
  if (saved?.url && saved?.key && !isSecretKey(saved.key)) return { url: saved.url.replace(/\/+$/, ''), key: saved.key, builtIn: false };
  if (CLOUD.url && CLOUD.key && !isSecretKey(CLOUD.key)) return { url: CLOUD.url.replace(/\/+$/, ''), key: CLOUD.key, builtIn: true };
  return null;
}
export const accountsOn = () => !!cloudConfig();
export function saveCloudConfig(c) {
  write(CFG, c ? { url: c.url.replace(/\/+$/, ''), key: c.key } : null);
  try { localStorage.removeItem(LOCAL_ONLY); } catch (_) { /* blocked */ }
}
// The Content-Security-Policy only allows Supabase's own host and a local
// development server, so accepting any other URL would save a project that can
// never be reached. Self-hosting needs the host added to the CSP first.
export const validUrl = (u) => /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(u) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(u);

// ---------- session ----------
let session = read(SESSION);
const listeners = new Set();
export const onAccountChange = (fn) => listeners.add(fn);
const changed = () => listeners.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } });
export const currentAccount = () => (session?.user ? session.user : null);
export const accountName = (u = currentAccount()) => u?.user_metadata?.full_name || u?.user_metadata?.name || (u?.email || '').split('@')[0];

let sessionGen = 0;
function keepSession(s) {
  sessionGen++;
  session = s && s.access_token ? {
    access_token: s.access_token, refresh_token: s.refresh_token || session?.refresh_token,
    expires_at: Number(s.expires_at) || Math.floor(Date.now() / 1000) + (Number(s.expires_in) || 3600),
    user: s.user || session?.user || null,
  } : null;
  write(SESSION, session);
}

export class AuthError extends Error { constructor(msg, code, status) { super(msg); this.code = code || ''; this.status = status || 0; } }
const here = () => location.origin + location.pathname;

async function gotrue(path, { method = 'POST', body, token } = {}) {
  const c = cloudConfig();
  if (!c) throw new AuthError('not set up', 'no_config');
  let res;
  try {
    res = await fetch(`${c.url}/auth/v1/${path}`, {
      method,
      headers: { ...(token ? { apikey: c.key, Authorization: `Bearer ${token}` } : authHeaders(c.key)), 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (_) { throw new AuthError('offline', 'offline'); }
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new AuthError(j.msg || j.error_description || j.message || j.error || `HTTP ${res.status}`, j.error_code || j.code || j.error, res.status);
  return j;
}

export async function signInEmail(email, password) {
  const j = await gotrue('token?grant_type=password', { body: { email: email.trim().toLowerCase(), password } });
  keepSession(j); changed();
  return j.user;
}

// Returns 'signedIn', or 'confirm' when Supabase sent a confirmation e-mail first.
export async function signUpEmail(email, password, name) {
  const j = await gotrue(`signup?redirect_to=${encodeURIComponent(here())}`, { body: { email: email.trim().toLowerCase(), password, data: name ? { full_name: name } : {} } });
  if (j.access_token) { keepSession(j); changed(); return 'signedIn'; }
  return 'confirm';
}

// Leaves for Google's sign-in page; comes back to this page with the session.
export function signInGoogle() {
  const c = cloudConfig();
  location.assign(`${c.url}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(here())}`);
}

export const sendPasswordReset = (email) => gotrue(`recover?redirect_to=${encodeURIComponent(here())}`, { body: { email: email.trim().toLowerCase() } });
export async function setNewPassword(password) {
  const tok = await accessToken();
  const u = await gotrue('user', { method: 'PUT', token: tok, body: { password } });
  keepSession({ ...session, user: u });
}

export async function signOutAccount() {
  const tok = session?.access_token;
  keepSession(null); write(MEMBER, null);
  if (tok && navigator.onLine) gotrue('logout?scope=local', { token: tok }).catch(() => {});
  changed();
}

// A valid access token, renewed if it runs out within a minute. Offline the
// old token is returned (requests will fail and be retried later).
let refreshing = null;
export async function accessToken() {
  if (!session) return null;
  if (session.expires_at - 60 > Date.now() / 1000 || !navigator.onLine) return session.access_token;
  if (!session.refresh_token) return session.expires_at > Date.now() / 1000 ? session.access_token : null;
  const gen = sessionGen;
  return (refreshing ||= gotrue('token?grant_type=refresh_token', { body: { refresh_token: session.refresh_token } })
    .then((j) => {
      if (gen !== sessionGen) return null;
      keepSession(j);
      return session.access_token;
    })
    .catch((e) => {
      if (gen !== sessionGen) return null;
      // The refresh token was revoked (signed out elsewhere, user deleted): sign in again.
      if (e.status === 400 || e.status === 401 || e.status === 403) { keepSession(null); write(MEMBER, null); changed(); return null; }
      return session?.access_token || null;
    })
    .finally(() => { refreshing = null; }));
}

// Coming back from Google, an e-mail confirmation or a password-reset link:
// the session is in the address (#access_token=…). Returns the link type
// ('recovery', 'signup', …), or an error message.
export async function takeRedirect() {
  if (!/[#&](access_token|error_description)=/.test(location.hash)) return null;
  const h = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', location.pathname + location.search);
  if (h.get('error_description')) return { error: h.get('error_description').replace(/\+/g, ' ') };
  const s = { access_token: h.get('access_token'), refresh_token: h.get('refresh_token'), expires_at: h.get('expires_at'), expires_in: h.get('expires_in') };
  try { s.user = await gotrue('user', { method: 'GET', token: s.access_token }); } catch (e) { return { error: e.message }; }
  keepSession(s); changed();
  return { type: h.get('type') || 'signin' };
}

// Which sign-in methods the project has turned on ({ email, google }).
export async function providers() {
  const c = cloudConfig(); if (!c) return null;
  const cached = read(`${CFG}.providers`);
  if (!navigator.onLine) return cached;
  try { const j = await gotrue('settings', { method: 'GET' }); const p = { email: !!j.external?.email, google: !!j.external?.google }; write(`${CFG}.providers`, p); return p; } catch (_) { return cached; }
}

// ---------- database calls as the signed-in person ----------
export async function rest(path, { method = 'GET', body, prefer, token } = {}) {
  const c = cloudConfig();
  const tok = token || (await accessToken());
  if (!c || !tok) throw new AuthError('signed out', 'signed_out', 401);
  let res;
  try {
    res = await fetch(`${c.url}/rest/v1/${path}`, {
      method,
      headers: { apikey: c.key, Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (_) { throw new AuthError('offline', 'offline'); }
  if (!res.ok) {
    let msg = `${res.status}`, code = '';
    try { const j = await res.json(); code = j.code || ''; msg += ' ' + (j.message || j.hint || JSON.stringify(j)); } catch (_) { /* */ }
    throw new AuthError(msg, code, res.status);
  }
  const txt = await res.text();
  return txt ? JSON.parse(txt) : null;
}
export const rpc = (fn, args = {}) => rest(`rpc/${fn}`, { method: 'POST', body: args });

// ---------- the pharmacy this person works in ----------
// { shop, shopName, role: 'owner' | 'pharmacist' | 'cashier', name, user }
export const myMember = () => { const m = read(MEMBER); return m && session?.user && m.user === session.user.id ? m : null; };
export function useMembership(row) {
  const m = {
    shop: row.shop_id, shopName: row.shop_name || '', role: row.my_role, name: row.my_name || accountName(), user: session.user.id, email: session.user.email,
    trialEndsAt: row.trial_ends_at || null, trialStatus: row.trial_status || null,
    trialDaysLeft: row.trial_days_left ?? null, trialExpired: row.trial_expired === true,
  };
  write(MEMBER, m); changed();
  return m;
}
export const myShops = () => rpc('p3d_my_shops');
export const createShop = (name, code) => rpc('p3d_create_shop', { shop_name: name || '', code: code || null });
// A trial is issued by an operator as a one-time code bound to this e-mail.
export const redeemTrial = (code) => rpc('p3d_redeem_trial', { p_code: code || '' });

// The owner's staff screen.
const q = encodeURIComponent;
export const listMembers = (shop) => rest(`p3d_members?shop=eq.${q(shop)}&select=user_id,email,name,role&order=added_at`);
export const listInvites = (shop) => rest(`p3d_invites?shop=eq.${q(shop)}&select=email,name,role&order=invited_at`);
export const invite = (shop, email, name, role) => rest('p3d_invites?on_conflict=shop,email', { method: 'POST', body: [{ shop, email: email.trim().toLowerCase(), name, role }], prefer: 'resolution=merge-duplicates,return=minimal' });
// The owner makes a ready-to-use account for staff ('created'), or adds an existing one ('added').
export const addStaff = (shop, email, password, name, role) => rpc('p3d_add_staff', { p_shop: shop, p_email: email.trim().toLowerCase(), p_password: password || '', p_name: name || '', p_role: role });
export const setStaffPassword = (shop, user, password) => rpc('p3d_set_staff_password', { p_shop: shop, p_user: user, p_password: password });
export const cancelInvite = (shop, email) => rest(`p3d_invites?shop=eq.${q(shop)}&email=eq.${q(email)}`, { method: 'DELETE' });
export const setMemberRole = (shop, user, role) => rest(`p3d_members?shop=eq.${q(shop)}&user_id=eq.${q(user)}`, { method: 'PATCH', body: { role } });
export const removeMember = (shop, user) => rest(`p3d_members?shop=eq.${q(shop)}&user_id=eq.${q(user)}`, { method: 'DELETE' });

// A pharmacist approves a cashier's action with their own e-mail and password.
// Checked with Supabase; the cashier stays signed in. Needs internet.
export async function verifyPharmacist(email, password, shop) {
  const j = await gotrue('token?grant_type=password', { body: { email: email.trim().toLowerCase(), password } });
  try {
    const rows = await rest(`p3d_members?shop=eq.${q(shop)}&user_id=eq.${q(j.user.id)}&select=name,role`, { token: j.access_token });
    const r = rows?.[0];
    if (!r || (r.role !== 'owner' && r.role !== 'pharmacist')) return null;
    return { id: j.user.id, name: r.name || accountName(j.user), role: 'pharmacist' };
  } finally {
    gotrue('logout?scope=local', { token: j.access_token }).catch(() => {});
  }
}
