// Sync between devices through the pharmacy's own Supabase project, as the
// signed-in staff member (see cloud.js for accounts).
//
// How it works, in short:
// - Medicines go to the p3d_drugs table, everything else (sales, customers, …)
//   to p3d_records, whenever they change. The server numbers each change in
//   order; the newest change to a record wins.
// - Stock is NOT copied as a number (two tills selling at once would overwrite
//   each other). Each device uploads only how much each batch went up or down
//   ("moves"), and every device adds up everyone's moves.
// - A shadow copy of what was last in sync tells us what changed locally.
// - Offline, everything keeps working on this device and is sent later.
import { state, emit, subscribe, normalize, derive, tab, sanitizeDrug, sanitizeLayout, sanitizeSettings, cleanCodes, savedSyncMeta, setSyncMeta, savedOk, damagedData, changeCount, markChanged } from './store.js';
import { cloudConfig, myMember, rest, rpc } from './cloud.js';
import { t } from './i18n.js';
import { toast } from './ui.js';
export { isSecretKey, authHeaders } from './cloud.js';
export { SETUP_SQL } from './cloud-sql.js';

// PIN salts, PIN hashes and the recovery hash never leave the device that uses
// them (7lmiq.md F-01), so neither `staff` nor `recovery` is listed here.
const SHARED_SETTINGS = ['shopName', 'shopNameAr', 'shopAddress', 'shopPhone', 'shopLogo', 'receiptNote', 'receiptBoth', 'expiryDays', 'lockMinutes', 'quickPins', 'defaultFloat'];
const LISTS = { sale: 'sales', customer: 'customers', ledger: 'ledger', supplier: 'suppliers', order: 'orders', writeoff: 'writeoffs', closing: 'closings', invoice: 'invoices' };
const DRUG_DERIVED = ['batches', 'qty', 'expiry', 'batch'];
const OVERLAP = 50; // re-read a few rows each time in case one committed late

// ---------- local sync settings ----------
// Kept by the store, in the same IndexedDB write as the data (see store.js):
// the bookkeeping can never be on disk ahead of the records it describes.
let meta = savedSyncMeta() || {};
const saveMeta = () => setSyncMeta(meta);
// Waits until the bookkeeping (and the data with it) is really on disk.
async function saveMetaNow() {
  saveMeta();
  if (!(await savedOk())) { const e = new Error('could not save on this device'); e.code = 'save'; throw e; }
}
// The pharmacy the signed-in person works in, if any.
export function syncConfig() {
  const c = cloudConfig(), m = myMember();
  return c && m ? { url: c.url, key: c.key, shop: m.shop } : null;
}
// This device's data belongs to that pharmacy (it was uploaded or downloaded).
export const linkedShop = () => meta.shop || null;
export const syncOn = () => !!syncConfig() && meta.shop === syncConfig().shop && !meta.paused;

// ---------- status ----------
const status = { state: 'off', at: 0, error: '' };
const statusListeners = new Set();
export const onSyncStatus = (fn) => statusListeners.add(fn);
export const syncStatus = () => ({ ...status });
function setStatus(s, error = '') { status.state = s; status.error = error; if (s === 'ok') status.at = Date.now(); statusListeners.forEach((fn) => fn(syncStatus())); }

// ---------- helpers ----------
function hashStr(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(36) + ':' + s.length; }
// PostgreSQL jsonb does not keep the key order JSON was written in, so the same
// object can stringify two ways. Sort keys at every level before hashing or the
// shadow looks different from the server copy and the row is re-applied forever
// (7lmiq.md F-07).
function canonical(v) {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = canonical(v[k]);
    return out;
  }
  return v;
}
const hashOf = (v) => hashStr(JSON.stringify(canonical(v)));
// Sales, credit lines, closings, write-offs, invoices and audit lines are not
// changed in place once stored (a refund swaps in a new sale object, a pulled
// row replaces the old one), so their hash is kept per object instead of being
// recomputed for every record on every sync. A full recheck still runs every
// few minutes in case anything slipped through.
const FIXED_KINDS = new Set(['sale', 'ledger', 'closing', 'writeoff', 'invoice', 'audit']);
let hashCache = new WeakMap(), hashCacheAt = Date.now();
function recHash(kind, v) {
  if (!FIXED_KINDS.has(kind) || !v || typeof v !== 'object') return hashOf(v);
  if (Date.now() - hashCacheAt > 5 * 60e3) { hashCache = new WeakMap(); hashCacheAt = Date.now(); }
  let h = hashCache.get(v);
  if (h === undefined) { h = hashOf(v); hashCache.set(v, h); }
  return h;
}
const rid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const deviceId = () => (meta.device ||= 'dev-' + rid());
// Every device stores the same shape for a drug. Linked codes are cleaned the
// same way the store cleans them, and an empty list is left out entirely, so a
// drug with no extra codes hashes the same here and on a device that never had
// the field. That keeps the canonical hash stable and avoids a re-push loop
// (7lmiq.md F10, and the hash rule from F-07).
const drugMeta = (d) => {
  const o = { ...d };
  DRUG_DERIVED.forEach((k) => delete o[k]);
  const codes = cleanCodes(o.barcodes, o.barcode);
  if (codes && codes.length) o.barcodes = codes;
  else delete o.barcodes;
  return o;
};
const shared = () => Object.fromEntries(SHARED_SETTINGS.filter((k) => state.settings[k] !== undefined).map((k) => [k, state.settings[k]]));
const sharedOf = (data) => Object.fromEntries(SHARED_SETTINGS.filter((k) => data && Object.prototype.hasOwnProperty.call(data, k)).map((k) => [k, data[k]]));
// Hash a server row the way this device will actually store it. A new medicine
// is stored without its batch list (the moves rebuild it), and sanitising can
// add defaults such as a colour, so hashing the raw jsonb made an unchanged row
// look different and be re-applied (7lmiq.md F-07).
function remoteHashOf(r) {
  if (r.deleted) return null;
  if (r.kind === 'drug') {
    const exists = state.drugs.some((d) => d.id === r.id);
    const data = { ...(r.data || {}) };
    data.batches = exists && Array.isArray(data.batches) ? data.batches : [];
    sanitizeDrug(data);
    return hashOf(drugMeta(data));
  }
  if (r.kind === 'settings') return hashOf(sharedOf(r.data));
  return hashOf(r.data);
}

// Every syncable record as kind|id → data.
function currentRecords() {
  const out = new Map();
  for (const d of state.drugs) out.set(`drug|${d.id}`, drugMeta(d));
  for (const [kind, key] of Object.entries(LISTS)) for (const r of state[key] || []) if (r && r.id) out.set(`${kind}|${r.id}`, r);
  out.set('layout|main', state.layout);
  out.set('settings|shared', shared());
  for (const a of (state.audit || []).slice(-300)) { a.id ||= 'a' + hashStr(a.at + a.action + a.detail).replace(':', ''); out.set(`audit|${a.id}`, a); }
  return out;
}
function currentBatches() {
  const out = new Map();
  for (const d of state.drugs) for (const b of d.batches || []) out.set(`${d.id}|${b.id}`, { qty: b.qty, batch: b.batch, expiry: b.expiry });
  return out;
}
function snapshotShadow() {
  meta.shadow = {
    rec: Object.fromEntries([...currentRecords()].map(([k, v]) => [k, recHash(k.split('|')[0], v)])),
    bat: Object.fromEntries([...currentBatches()].map(([k, v]) => [k, v.qty])),
  };
}

// ---------- REST ----------
async function fetchSince(table, cursor) {
  const shop = encodeURIComponent(meta.shop);
  const all = [];
  let from = Math.max(0, cursor - OVERLAP);
  for (;;) {
    const rows = await rest(`${table}?shop=eq.${shop}&seq=gt.${from}&order=seq.asc&limit=1000`);
    all.push(...rows);
    if (rows.length < 1000) break;
    from = rows[rows.length - 1].seq;
  }
  return all;
}

// ---------- push ----------
// A cashier may still sell and take payments, but not change medicines, prices,
// settings or records that need a pharmacist (7lmiq.md F-02). The server checks
// this too; filtering here keeps a till from retrying writes it cannot make.
const CASHIER_KINDS = new Set(['sale', 'customer', 'ledger', 'closing', 'audit']);
// A cashier deletes nothing on the server: removing a customer could wipe what
// they owe, so it needs a pharmacist like every other delete.
const CASHIER_DELETE_KINDS = new Set();
// The only credit lines a till makes: a sale on credit (positive) and a payment
// against it (negative). Refunds, payouts and hand-made adjustments need a
// pharmacist (R1 review; see the decision in logs/w1-security.md).
const cashierMayWrite = (kind, data) => {
  if (!CASHIER_KINDS.has(kind) || data?.type === 'refund' || data?.type === 'payout') return false;
  if (kind !== 'ledger') return true;
  if (data?.type === 'credit') return Number(data.amount) > 0;
  if (data?.type === 'payment') return Number(data.amount) < 0;
  return false;
};
// A filtered write stays on this device and will never reach the shared
// pharmacy, so say so once instead of failing silently (R1b review).
let refusalShown = false;
function notifyDropped(n) {
  if (!n || refusalShown) return;
  refusalShown = true;
  toast(t('notSyncedPharmacist'), 'warn', 6000);
}
let pushedAt = -1; // change count at the last push that sent everything
async function push() {
  // Nothing changed since everything was sent: skip the record walk entirely.
  if (pushedAt === changeCount() && !(meta.outbox || []).length) return 0;
  const startedAt = changeCount();
  const shadow = meta.shadow || { rec: {}, bat: {} };
  const recs = currentRecords();
  const role = myMember()?.role;
  const cashier = role === 'cashier';
  let dropped = 0;
  const rows = [], newRec = {};
  for (const [k, v] of recs) {
    const [kind, ...rest] = k.split('|');
    const h = recHash(kind, v);
    if (shadow.rec[k] === h) continue;
    if (cashier && (kind === 'drug' || !cashierMayWrite(kind, v))) { dropped++; continue; }
    rows.push({ shop: meta.shop, kind, id: rest.join('|'), data: v, deleted: false, device: deviceId() });
    newRec[k] = h;
  }
  for (const k of Object.keys(shadow.rec)) {
    if (recs.has(k) || k.startsWith('audit|')) continue; // audit is trimmed locally, never deleted
    const [kind, ...rest] = k.split('|');
    if (cashier && (kind === 'drug' || !CASHIER_DELETE_KINDS.has(kind))) { dropped++; continue; }
    rows.push({ shop: meta.shop, kind, id: rest.join('|'), data: null, deleted: true, device: deviceId() });
    newRec[k] = null;
  }
  const bats = currentBatches();
  const moves = [], newBat = {};
  const keys = new Set([...bats.keys(), ...Object.keys(shadow.bat)]);
  for (const k of keys) {
    const now = bats.get(k)?.qty ?? 0, was = shadow.bat[k] ?? 0;
    if (now === was) continue;
    // A cashier's sale takes stock out. Adding stock needs a pharmacist, so
    // leave a positive difference for them instead of retrying a refused write.
    if (cashier && now > was) { dropped++; continue; }
    const [drug, bkey] = k.split('|');
    const b = bats.get(k);
    moves.push({ shop: meta.shop, id: `${deviceId()}-${rid()}`, drug, bkey, meta: b ? { batch: b.batch, expiry: b.expiry } : null, delta: now - was, device: deviceId() });
    newBat[k] = now;
  }
  // Stock moves go through an outbox. The new moves and the shadow that
  // accounts for them are saved together BEFORE anything is sent; after a
  // failure or a restart the same moves (same ids) are sent again, and the
  // server ignores ids it already has. Before, moves sent but not yet noted
  // on disk were made again with new ids after a restart: stock counted twice.
  if (moves.length) {
    for (const [k, q] of Object.entries(newBat)) { if (q === 0) delete shadow.bat[k]; else shadow.bat[k] = q; }
    meta.shadow = shadow;
    meta.outbox = [...(meta.outbox || []), ...moves];
    await saveMetaNow();
  }
  const outbox = meta.outbox || [];
  if (!rows.length && !outbox.length) { notifyDropped(dropped); if (!dropped) pushedAt = startedAt; return 0; }
  // Medicines first, so other devices never get stock for a drug they don't know yet.
  // Writes go through the database functions that check the caller's real role.
  const drugs = rows.filter((r) => r.kind === 'drug').map(({ kind, ...r }) => r);
  const others = rows.filter((r) => r.kind !== 'drug');
  const commitRecs = (onlyDrugs) => {
    for (const [k, h] of Object.entries(newRec)) {
      if ((k.split('|')[0] === 'drug') !== onlyDrugs) continue;
      if (h === null) delete shadow.rec[k]; else shadow.rec[k] = h;
    }
  };
  let failure = null;
  if (drugs.length) {
    try {
      for (let i = 0; i < drugs.length; i += 400) await rpc('p3d_push_drugs', { p_rows: drugs.slice(i, i + 400) });
      commitRecs(true);
    } catch (e) { failure = e; }
  }
  if (outbox.length) {
    try {
      while ((meta.outbox || []).length) {
        const part = meta.outbox.slice(0, 400);
        await rpc('p3d_push_moves', { p_moves: part });
        const sent = new Set(part.map((m) => m.id));
        meta.outbox = meta.outbox.filter((m) => !sent.has(m.id));
        saveMeta();
      }
    } catch (e) { failure ||= e; }
  }
  if (others.length) {
    try {
      for (let i = 0; i < others.length; i += 400) await rpc('p3d_push_records', { p_rows: others.slice(i, i + 400) });
      commitRecs(false);
    } catch (e) { failure ||= e; }
  }
  // Only what was sent is marked as synced; a refused group is retried next time.
  meta.shadow = shadow; saveMeta();
  notifyDropped(dropped);
  if (failure) throw failure;
  if (!dropped) pushedAt = startedAt;
  return rows.length + moves.length;
}

// ---------- pull ----------
function applyRecord(kind, id, data, deleted) {
  if (kind === 'drug') {
    const i = state.drugs.findIndex((d) => d.id === id);
    if (deleted) { if (i >= 0) state.drugs.splice(i, 1); return; }
    const clean = drugMeta(data);
    if (i >= 0) { const d = state.drugs[i]; Object.keys(d).forEach((k) => { if (!DRUG_DERIVED.includes(k) && !(k in clean)) delete d[k]; }); Object.assign(d, clean); sanitizeDrug(d); derive(d); }
    else state.drugs.push(normalize({ ...clean, batches: [] }));
    return;
  }
  // Colours / images from other devices go into HTML attributes: checked first.
  if (kind === 'layout') { if (!deleted && data?.units) state.layout = sanitizeLayout(data); return; }
  if (kind === 'settings') {
    if (!deleted && data) {
      // Rows written by older versions can still carry the recovery hash. It is
      // never used from the cloud: drop it on arrival (7lmiq.md F-01).
      const clean = { ...data };
      delete clean.recovery;
      Object.assign(state.settings, sanitizeSettings(clean));
    }
    return;
  }
  if (kind === 'audit') { if (!deleted && data && !state.audit.some((a) => a.id === id)) { state.audit.push(data); state.audit.sort((a, b) => (a.at < b.at ? -1 : 1)); markChanged('audit', data); } return; }
  const key = LISTS[kind]; if (!key) return;
  const list = (state[key] ||= []);
  const i = list.findIndex((r) => r.id === id);
  if (kind === 'sale') { markChanged('sales', i >= 0 ? list[i] : null); markChanged('sales', data); }
  if (deleted) { if (i >= 0) list.splice(i, 1); return; }
  if (i >= 0) list[i] = data; else list.push(data);
  if (kind === 'sale' || kind === 'ledger') list.sort((a, b) => (a.at < b.at ? -1 : 1));
}

// Applies another device's stock change. Returns [[batchId, delta], …] actually applied,
// or null if the drug hasn't arrived yet.
function applyMove(m) {
  const d = state.drugs.find((x) => x.id === m.drug);
  if (!d) return null;
  const changes = [];
  let b = d.batches.find((x) => x.id === m.bkey);
  if (m.delta > 0 || (b && b.qty >= -m.delta)) {
    if (!b) { b = { id: m.bkey, batch: m.meta?.batch || '', expiry: m.meta?.expiry || '', qty: 0 }; d.batches.push(b); }
    b.qty += m.delta; changes.push([b.id, m.delta]);
  } else {
    // That batch is already used up here (both tills sold the last units): take the
    // rest from the next batches, earliest expiry first, and never go below zero.
    let left = -m.delta;
    if (b && b.qty > 0) { const t = b.qty; b.qty = 0; left -= t; changes.push([b.id, -t]); }
    for (const x of [...d.batches].sort((p, q) => String(p.expiry || '9').localeCompare(String(q.expiry || '9')))) {
      if (left <= 0) break; if (x === b || x.qty <= 0) continue;
      const t = Math.min(x.qty, left); x.qty -= t; left -= t; changes.push([x.id, -t]);
    }
  }
  derive(d);
  return changes;
}

const maxSeq = (cur, rows) => rows.reduce((m, r) => (r.seq > m ? r.seq : m), cur || 0);
function liveHashOf(kind, id) {
  if (kind === 'drug') { const d = state.drugs.find((x) => x.id === id); return d ? hashOf(drugMeta(d)) : undefined; }
  if (kind === 'layout') return hashOf(state.layout);
  if (kind === 'settings') return hashOf(shared());
  if (kind === 'audit') { const a = (state.audit || []).find((x) => x.id === id); return a ? recHash('audit', a) : undefined; }
  const key = LISTS[kind];
  if (key) { const x = (state[key] || []).find((i) => i.id === id); return x ? recHash(kind, x) : undefined; }
  return undefined;
}

async function pull() {
  const me = deviceId();
  let changed = 0;
  // Records: for each record keep only the newest row; skip it if this device wrote it.
  const drugRows = await fetchSince('p3d_drugs', meta.curDrug || 0);
  const recRows = await fetchSince('p3d_records', meta.curRec || 0);
  const last = new Map();
  for (const r of drugRows) last.set(`drug|${r.id}`, { ...r, kind: 'drug' });
  for (const r of recRows) if (r.kind !== 'drug') last.set(`${r.kind}|${r.id}`, r);
  // Drugs first so their stock moves have somewhere to go.
  for (const r of last.values()) {
    if (r.device === me) continue;
    const k = `${r.kind}|${r.id}`;
    const localHash = meta.shadow?.rec?.[k];
    const remoteHash = remoteHashOf(r);
    if (localHash === remoteHash) continue;
    // Preserve concurrent local edits made while fetchSince was in flight.
    if (localHash !== undefined && liveHashOf(r.kind, r.id) !== localHash) continue;
    applyRecord(r.kind, r.id, r.data, r.deleted);
    meta.shadow ||= { rec: {}, bat: {} };
    // What we took from the server is in sync; any local edit made meanwhile still differs and gets sent.
    if (r.deleted) delete meta.shadow.rec[k];
    else if (r.kind === 'drug') {
      const d = state.drugs.find((x) => x.id === r.id);
      meta.shadow.rec[k] = d ? hashOf(drugMeta(d)) : remoteHash;
    } else meta.shadow.rec[k] = remoteHash;
    changed++;
  }
  if (drugRows.length) meta.curDrug = maxSeq(meta.curDrug, drugRows);
  if (recRows.length) meta.curRec = maxSeq(meta.curRec, recRows);

  // The records applied above and the bookkeeping that notes them must reach
  // disk together: mark it before waiting on the network, so any save that
  // happens meanwhile writes both.
  saveMeta();
  // Stock moves from other devices, each applied exactly once.
  const moveRows = await fetchSince('p3d_moves', meta.curMove || 0);
  const applied = new Set(meta.applied || []);
  const pending = [...(meta.pendingMoves || [])];
  for (const m of [...pending.splice(0), ...moveRows]) {
    if (m.device === me || applied.has(m.id)) continue;
    const done = applyMove(m);
    if (!done) { pending.push(m); continue; }
    applied.add(m.id); changed++;
    meta.shadow ||= { rec: {}, bat: {} };
    for (const [bid, delta] of done) {
      const k = `${m.drug}|${bid}`;
      const v = (meta.shadow.bat[k] || 0) + delta;
      if (v) meta.shadow.bat[k] = v; else delete meta.shadow.bat[k];
    }
  }
  meta.pendingMoves = pending.slice(-2000);
  meta.applied = [...applied].slice(-20000);
  if (moveRows.length) meta.curMove = maxSeq(meta.curMove, moveRows);

  saveMeta();
  return changed;
}

// ---------- the loop ----------
let busy = false, again = false, timer = null, pushTimer = null, started = false;
export async function syncNow() {
  if (!tab.owner) return; // only the tab that is the till syncs (others hold an old copy)
  // Saved data could not be read and the till is showing the demo instead:
  // comparing that with the bookkeeping would delete the pharmacy's records.
  if (damagedData()) { setStatus('error', 'local data unreadable'); return; }
  if (!syncOn()) { setStatus(!syncConfig() ? 'off' : meta.paused ? 'paused' : 'off'); return; }
  if (busy) { again = true; return; }
  if (!navigator.onLine) { setStatus('offline'); return; }
  busy = true; setStatus('syncing');
  try {
    await push();
    const n = await pull();
    if (n) { applying = true; emit('sync', { changed: n }); applying = false; }
    setStatus('ok');
  } catch (e) {
    applying = false;
    console.warn('sync failed', e);
    if (e.code === 'save') pushedAt = -1;
    setStatus(e.code === 'offline' ? 'offline' : 'error', String(e.message || e));
  } finally {
    busy = false;
    if (again) { again = false; setTimeout(syncNow, 300); }
  }
}
let applying = false;

export function startSync() {
  if (!started) {
    started = true;
    subscribe((type) => {
      if (applying || !syncOn() || type === 'storageFull' || type === 'sync') return;
      clearTimeout(pushTimer); pushTimer = setTimeout(syncNow, 1200);
    });
    window.addEventListener('online', () => syncNow());
    document.addEventListener('visibilitychange', () => { if (!document.hidden) syncNow(); });
  }
  clearInterval(timer);
  timer = setInterval(() => { if (!document.hidden) syncNow(); }, 7000);
  syncNow();
}
export function stopSync() { clearInterval(timer); timer = null; setStatus('off'); }

// ---------- joining a pharmacy ----------
// Does the pharmacy already hold data in the cloud?
export async function cloudHasData(shop) {
  const s = encodeURIComponent(shop);
  const [d, r] = await Promise.all([rest(`p3d_drugs?shop=eq.${s}&select=seq&limit=1`), rest(`p3d_records?shop=eq.${s}&select=seq&limit=1`)]);
  return d.length > 0 || r.length > 0;
}

// mode 'upload': this device's data becomes the pharmacy's data (the cloud is empty).
// mode 'download': this device takes the pharmacy's data (its own data is replaced).
export async function connect(mode) {
  const c = syncConfig();
  if (!c) throw new Error('signed out');
  const prevMeta = JSON.parse(JSON.stringify(meta));
  // Downloading gets a fresh device name so rows this browser wrote before aren't skipped.
  meta = { device: mode === 'download' || !meta.device ? 'dev-' + rid() : meta.device, shop: c.shop, curDrug: 0, curRec: 0, curMove: 0, applied: [], pendingMoves: [], outbox: [], shadow: { rec: {}, bat: {} }, paused: false, since: new Date().toISOString() };
  pushedAt = -1;
  if (mode === 'download') {
    // Keep a rollback copy so a failed pull never wipes the till's local data.
    const prev = { drugs: state.drugs, audit: state.audit, parked: state.parked, lists: Object.fromEntries(Object.values(LISTS).map((k) => [k, state[k]])) };
    state.drugs = []; Object.values(LISTS).forEach((k) => { state[k] = []; }); state.audit = []; state.parked = [];
    try {
      await pull();
    } catch (err) {
      state.drugs = prev.drugs; state.audit = prev.audit; state.parked = prev.parked;
      for (const [k, v] of Object.entries(prev.lists)) state[k] = v;
      meta = prevMeta;
      saveMeta();
      throw err;
    }
    for (const d of state.drugs) derive(d);
    snapshotShadow();
    saveMeta();
    applying = true; emit('reset'); applying = false;
  } else {
    saveMeta();
    await push(); // shadow is empty, so everything is uploaded, stock as one move per batch
    await pull();
  }
  setStatus('ok');
  startSync();
}

// Forget this device's link to the shared pharmacy without touching the server.
// Used when local data was lost: comparing it with the old shadow would read as
// "everything was deleted" and wipe the pharmacy for every till.
export function unlinkLocal() { stopSync(); meta = { device: meta.device }; saveMeta(); }

export function setPaused(p) { meta.paused = !!p; saveMeta(); syncNow(); }

// A code another device scans to use the same Supabase project (public values only).
export const linkText = () => { const c = cloudConfig(); return c ? `P3D-LINK:${btoa(unescape(encodeURIComponent(JSON.stringify({ url: c.url, key: c.key }))))}` : ''; };
export function parseLink(text) {
  const m = /^P3D-LINK:(.+)$/.exec(String(text || '').trim()); if (!m) return null;
  try { const c = JSON.parse(decodeURIComponent(escape(atob(m[1])))); return c.url && c.key ? { url: c.url, key: c.key } : null; } catch (_) { return null; }
}
