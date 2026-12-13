// Central state, saved in IndexedDB (localStorage only as a fallback), and a tiny pub/sub.
import { LAYOUT, sampleDrugs, sampleSales, sampleCustomers, sampleSuppliers, makeSale, INTERACTIONS, NEW_DEMO_UNITS, DEMO_VERSION, PHOTO_UNITS, photoDrugs, packPhoto } from './sample-data.js';
import { productCode, normCode } from './gs1.js';

const KEY = 'pharmacy3d.v1';
const listeners = new Set();
// Bumped on every change so the barcode index can be rebuilt only when needed.
let dataVersion = 0;
const clone = (o) => JSON.parse(JSON.stringify(o));
const uid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);

const EMPTY = { sales: [], audit: [], settings: {}, customers: [], ledger: [], suppliers: [], orders: [], writeoffs: [], parked: [], staff: [], closings: [], invoices: [] };
// The audit trail is kept, not trimmed to the last few hundred entries. This cap
// only stops it growing without limit on a very busy till.
const AUDIT_KEEP = 50000;

// ---------- saving ----------
// IndexedDB has no 5 MB cap like localStorage. Drug photos live in their own store,
// so saving a sale doesn't rewrite every picture, only photos that changed.
const IDB = 'pharmacy3d-data', MAIN = 'main', PHOTOS = 'photos';
let db = null;
let savedPhotos = new Map(); // photo key -> data URL as last written
// Invoice photos staged during a review. They reach the photos store with the
// invoice, in the same save, so a cancelled review leaves nothing behind.
const pendingInvoicePhotos = new Map();

function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(IDB, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore(MAIN); r.result.createObjectStore(PHOTOS); };
    r.onsuccess = () => { r.result.onversionchange = () => r.result.close(); res(r.result); };
    r.onerror = () => rej(r.error);
    r.onblocked = () => rej(new Error('IndexedDB blocked'));
  });
}
function readLS() {
  let raw = null;
  try { raw = localStorage.getItem(KEY); } catch (_) { return null; }
  if (!raw) return null;
  try { return { ok: true, data: JSON.parse(raw) }; } catch (_) { return { ok: false, raw }; }
}
const reqDone = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

// ---------- history in monthly pieces ----------
// Sales and the audit trail grow every day. Rewriting all of them on every
// sale made each save slower as the months went by, so they are stored as one
// record per month ("sales:2026-12", "audit:2026-12"). A save writes only the
// months that changed; the rest of the state is one small record as before.
const CHUNKED = ['sales', 'audit'];
const monthOf = (x) => (typeof x?.at === 'string' && /^\d{4}-\d{2}/.test(x.at) ? x.at.slice(0, 7) : 'none');
const chunkKey = (list, x) => `${list}:${monthOf(x)}`;
const isChunkKey = (k) => typeof k === 'string' && CHUNKED.some((l) => k.startsWith(l + ':'));
const tag = (x) => (x ? x.id || x.at || '' : '');
const chunkSig = (rows) => `${rows.length}|${tag(rows[0])}|${tag(rows[rows.length - 1])}`;
let savedChunks = new Map(); // chunk key -> signature as last written
let dirtyChunks = new Set(); // chunk keys whose rows changed in place since the last write
let allChunksDirty = false;
function groupChunks(list, rows) {
  const out = new Map();
  for (const r of rows || []) { const k = chunkKey(list, r); if (!out.has(k)) out.set(k, []); out.get(k).push(r); }
  return out;
}
// A sale or audit line changed in place (a refund marks its sale, a synced
// edit replaces one). New rows change the month's signature by themselves.
export function markChanged(list, row) { if (row) dirtyChunks.add(chunkKey(list, row)); }
const markAllChunks = () => { allChunksDirty = true; };

// ---------- sync bookkeeping ----------
// What this device last sent and received (sync.js) is saved in the same
// IndexedDB transaction as the data it describes. Kept apart, a save that
// failed or a tab that closed between the two left the bookkeeping ahead of
// the data, and the next sync read the missing records as deleted and removed
// them for every till.
let syncMeta = null, syncDirty = false, legacySyncKey = false;
const LEGACY_SYNC = 'pharmacy3d.sync';
export const savedSyncMeta = () => syncMeta;
// Every change to the bookkeeping goes through here before the next await, so
// whichever save runs next carries it together with the data it describes.
export function setSyncMeta(m) { syncMeta = m; syncDirty = true; persist(); }

async function readSaved() {
  try {
    db = await openDB();
    const tx = db.transaction([MAIN, PHOTOS]);
    const [data, mainKeys, sync, keys, photos] = await Promise.all([
      reqDone(tx.objectStore(MAIN).get('state')),
      reqDone(tx.objectStore(MAIN).getAllKeys()),
      reqDone(tx.objectStore(MAIN).get('sync')),
      reqDone(tx.objectStore(PHOTOS).getAllKeys()),
      reqDone(tx.objectStore(PHOTOS).getAll()),
    ]);
    if (data) {
      savedPhotos = new Map(keys.map((k, i) => [k, photos[i]]));
      if (Array.isArray(data.drugs)) data.drugs.forEach((d) => { const p = d && savedPhotos.get(d.id); if (p) d.photo = p; });
      const ck = mainKeys.filter(isChunkKey).sort();
      if (ck.length && typeof data === 'object') {
        const t2 = db.transaction([MAIN]);
        const rows = await Promise.all(ck.map((k) => reqDone(t2.objectStore(MAIN).get(k))));
        const fromChunks = Object.fromEntries(CHUNKED.map((l) => [l, []]));
        ck.forEach((k, i) => {
          const list = k.slice(0, k.indexOf(':'));
          if (Array.isArray(rows[i])) { fromChunks[list].push(...rows[i]); savedChunks.set(k, chunkSig(rows[i])); }
        });
        // Normally the months are the whole history. If an older copy of the app
        // saved after them (it keeps sales inside the main record), keep both:
        // rows from either place, the months' copy of any row in both.
        for (const l of CHUNKED) {
          const inline = data.chunked ? [] : (Array.isArray(data[l]) ? data[l] : []);
          if (!inline.length) { data[l] = fromChunks[l]; continue; }
          const seen = new Set(fromChunks[l].map((r) => tag(r) + '|' + (r?.at || '')));
          data[l] = [...fromChunks[l], ...inline.filter((r) => !seen.has(tag(r) + '|' + (r?.at || '')))].sort((a, b) => (String(a?.at) < String(b?.at) ? -1 : 1));
          markAllChunks();
        }
      }
      // No month saved yet (an empty till) still means an empty list, not none.
      if (data.chunked) for (const l of CHUNKED) if (!Array.isArray(data[l])) data[l] = [];
      delete data.chunked;
      if (sync && typeof sync === 'object') syncMeta = sync;
      // A session that could not open IndexedDB saved to localStorage instead.
      // If that copy is newer, it is the real one: take it (it then moves to IndexedDB).
      const ls = readLS();
      if (ls && ls.ok && ls.data?.savedAt && (!data.savedAt || ls.data.savedAt > data.savedAt)) {
        if (ls.data.sync) syncMeta = ls.data.sync;
        delete ls.data.sync;
        savedChunks = new Map();
        return { data: ls.data, from: 'ls' };
      }
      return { data, from: 'idb' };
    }
  } catch (err) { db = null; console.warn('IndexedDB unavailable, using localStorage', err); }
  const ls = readLS();
  if (ls?.ok && ls.data?.sync) { syncMeta = ls.data.sync; delete ls.data.sync; }
  if (ls) return ls.ok ? { data: ls.data, from: 'ls' } : { data: ls.raw, from: 'ls', unreadable: true };
  return null;
}
// Older versions kept the sync bookkeeping in localStorage. Taken once, then
// removed after it has been saved next to the data.
function readLegacySync() {
  if (syncMeta) return;
  try {
    const raw = localStorage.getItem(LEGACY_SYNC);
    if (!raw) return;
    const m = JSON.parse(raw);
    if (m && typeof m === 'object') { syncMeta = m; syncDirty = true; legacySyncKey = true; }
  } catch (_) { /* unreadable: start without it */ }
}

let loadedFrom = null;
// Set when saved data exists but cannot be read. The app then starts on the demo
// catalogue but saving stays OFF, so the unreadable data is never overwritten,
// until the person has seen the warning and chosen what to do.
let damaged = null;
export const damagedData = () => damaged;
// Nothing was saved on this device before: the person has not chosen demo or real data yet.
export const isFirstRun = () => !loadedFrom && !damaged;
async function load() {
  const saved = await readSaved();
  loadedFrom = saved?.from || null;
  if (saved?.unreadable) { damaged = { data: saved.data, from: saved.from, error: 'unreadable JSON' }; return fresh(); }
  try {
    if (saved) {
      const s = saved.data;
      if (s && Array.isArray(s.drugs)) {
        s.drugs.forEach(normalize);
        const st = { ...EMPTY, ...s };
        if (!Array.isArray(st.invoices)) st.invoices = [];
        st.layout = s.layout && Array.isArray(s.layout.units) ? s.layout : clone(LAYOUT);
        if (!s.suppliers) st.suppliers = sampleSuppliers();
        sanitizeLayout(st.layout); sanitizeSettings(st.settings);
        upgradeDemo(st);
        return st;
      }
      damaged = { data: saved.data, from: saved.from, error: 'no drug list' };
    }
  } catch (err) {
    if (saved) damaged = { data: saved.data, from: saved.from, error: String(err?.message || err) };
  }
  return fresh();
}

// Keeps a copy of unreadable data under its own key, which nothing ever
// overwrites or deletes, then turns saving back on. Called only after the
// person has chosen to start again.
export async function acceptDamaged() {
  if (!damaged) return;
  const copy = typeof damaged.data === 'string' ? damaged.data : JSON.stringify(damaged.data);
  const key = 'state-damaged-' + new Date().toISOString();
  if (db) {
    const tx = db.transaction([MAIN], 'readwrite');
    tx.objectStore(MAIN).put(copy, key);
    await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = tx.onabort = () => rej(tx.error); });
  } else {
    localStorage.setItem(KEY + '.damaged', copy);
  }
  damaged = null;
  persist();
}
// Restoring a backup or starting over is the person's answer to unreadable data:
// keep the copy, then let saving resume.
function keepDamagedThenSave() { if (damaged) acceptDamaged().catch(saveFailed); }
export const damagedText = () => (damaged ? (typeof damaged.data === 'string' ? damaged.data : JSON.stringify(damaged.data, null, 1)) : '');

function fresh() {
  const drugs = sampleDrugs().map(normalize);
  const sales = sampleSales(drugs);
  const { customers, ledger } = sampleCustomers(sales);
  return {
    ...clone(EMPTY), drugs, sales, customers, ledger, suppliers: sampleSuppliers(), layout: clone(LAYOUT),
    // "auto" = Coral studio, or Night teal while the device is in dark mode.
    settings: { lang: 'en', theme: 'auto', expiryDays: 60, staff: '', demoVersion: DEMO_VERSION },
  };
}

// Saved data that is still the untouched demo catalogue gets the newer demo
// shelves and drugs. Anything the user added themselves (their own drug ids)
// means it's real data, so it is left exactly as it is.
function upgradeDemo(st) {
  if ((st.settings.demoVersion || 1) >= DEMO_VERSION) return;
  st.settings.demoVersion = DEMO_VERSION;
  if (!st.drugs.every((d) => /^d\d{2,3}$/.test(d.id))) return;
  const have = new Set(st.drugs.map((d) => d.id));
  sampleDrugs().filter((d) => !have.has(d.id)).forEach((d) => st.drugs.push(normalize(d)));
  const unitIds = new Set(st.layout.units.map((u) => u.id));
  LAYOUT.units.filter((u) => NEW_DEMO_UNITS.includes(u.id) && !unitIds.has(u.id)).forEach((u) => st.layout.units.push(clone(u)));
  // Drop places on shelves that don't exist in this layout.
  const units = new Map(st.layout.units.map((u) => [u.id, u]));
  st.drugs.forEach((d) => { const u = d.loc && units.get(d.loc.unit); if (d.loc && (!u || d.loc.level >= u.levels || d.loc.slot >= u.slots)) d.loc = null; });
}

// ---------- batches ----------
// Each drug keeps its stock as batches {id, batch, expiry, qty}. qty, expiry and
// batch on the drug itself are derived: total stock and the earliest-expiring
// batch that still has stock (sold first: first-expiry-first-out).
// ---------- values that end up inside HTML attributes ----------
// Colours, photos and the shop logo are written into style="" and src="" in
// many places. They normally come from the app's own forms, but a restored
// backup or synced data could carry anything; so they are checked where data
// comes in (load, restore, sync) instead of trusting them everywhere they're used.
const SAFE_COLOR = /^#[0-9a-f]{3,8}$/i;
const SAFE_IMAGE = /^(data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+|img\/[\w./-]+\.(png|jpe?g|webp|gif))$/i;
export const safeColor = (c, fallback = '#64748b') => (SAFE_COLOR.test(String(c ?? '')) ? c : fallback);
export const safeImage = (u) => (typeof u === 'string' && SAFE_IMAGE.test(u) ? u : undefined);
export function sanitizeDrug(d) {
  if (!d) return d;
  d.color = safeColor(d.color, '#0f766e');
  if (d.photo !== undefined) { const p = safeImage(d.photo); if (p) d.photo = p; else delete d.photo; }
  return d;
}
export function sanitizeSettings(s) {
  if (s && s.shopLogo) s.shopLogo = safeImage(s.shopLogo) || '';
  return s;
}
export function sanitizeLayout(l) {
  for (const u of l?.units || []) if (u.color !== undefined) u.color = safeColor(u.color);
  return l;
}

// A drug can carry more than one code: the till barcode plus the same pack's
// GTIN-14, an inner code, or an older label. The main `barcode` stays the one
// printed first, so older data and the rest of the app keep working.
export const cleanCodes = (codes, primary) => {
  if (codes === undefined) return undefined;
  const list = Array.isArray(codes) ? codes : [codes];
  const seen = new Set();
  return list.map((c) => String(c ?? '').trim()).filter((c) => {
    if (!c || c === String(primary ?? '').trim() || seen.has(c)) return false;
    seen.add(c);
    return true;
  });
};

export const drugCodes = (d) => [...new Set([d?.barcode, ...(Array.isArray(d?.barcodes) ? d.barcodes : [])].map((c) => String(c ?? '').trim()).filter(Boolean))];

export function normalize(d) {
  sanitizeDrug(d);
  const codes = cleanCodes(d.barcodes, d.barcode);
  if (codes !== undefined) d.barcodes = codes;
  if (!Array.isArray(d.batches)) d.batches = [{ id: 'b' + Math.random().toString(36).slice(2, 8), batch: d.batch || 'B1', expiry: d.expiry || '', qty: Number(d.qty) || 0 }];
  derive(d);
  return d;
}

// Dates like "2026-11-29" are calendar days in the pharmacy's own time zone.
// (new Date('2026-11-29') is midnight UTC — a different moment in every time
// zone — so west of UTC a batch expired a day early.) A batch can be sold on
// its expiry date and counts as expired from the next day.
const pad2 = (n) => String(n).padStart(2, '0');
export const dayStart = (s) => { const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(String(s || '')); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(NaN); };
export const localDay = (d = new Date()) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const expKey = (b) => (b.expiry ? dayStart(b.expiry).getTime() || Infinity : Infinity);

export function derive(d) {
  d.batches.sort((a, b) => expKey(a) - expKey(b));
  const live = d.batches.filter((b) => b.qty > 0);
  if (live.length) d.batches = live;
  else d.batches = d.batches.slice(-1);
  d.qty = d.batches.reduce((s, b) => s + (b.qty > 0 ? b.qty : 0), 0);
  const first = live[0] || d.batches[0];
  d.expiry = first ? first.expiry : '';
  d.batch = first ? first.batch : '';
}

// ---------- one till per browser ----------
// Every tab keeps its own copy of the data and saves the whole copy, so two
// tabs selling at once would overwrite each other's sales. Only the tab that
// holds this lock saves (and syncs); any other tab is read-only and offers to
// move the till to itself.
const TAB_LOCK = 'pharmacy3d-till';
export const tab = { owner: true };
let releaseTab = null;
const tabChannel = 'BroadcastChannel' in self ? new BroadcastChannel('pharmacy3d-tabs') : null;
function claimTab() {
  if (!navigator.locks) return Promise.resolve(true); // very old browser: behave as before
  return new Promise((resolve) => {
    navigator.locks.request(TAB_LOCK, { ifAvailable: true }, (lock) => {
      if (!lock) { resolve(false); return undefined; }
      resolve(true);
      return new Promise((release) => { releaseTab = release; }); // held until this tab closes or hands over
    }).catch(() => resolve(true));
  });
}
tab.owner = await claimTab();
if (tabChannel) {
  tabChannel.onmessage = async (e) => {
    if (e.data !== 'takeover' || !tab.owner) return;
    await saved();                  // finish writing this tab's last changes first
    tab.owner = false;
    releaseTab?.(); releaseTab = null;
    listeners.forEach((fn) => fn('tabLost'));
  };
}
// Moves the till to this tab: the other tab saves and steps back, then this
// page reloads so it starts from the latest saved data.
export async function takeOverTab() {
  if (!navigator.locks || !tabChannel) { location.reload(); return; }
  tabChannel.postMessage('takeover');
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 6000);
  // Granted once the other tab has saved and let go; given up after 6 s.
  const got = await navigator.locks.request(TAB_LOCK, { signal: stop.signal }, () => true).catch(() => false);
  clearTimeout(timer);
  if (got) location.reload();
  return got;
}

export const state = await load();
readLegacySync();
migrate();
// Data saved by older versions in localStorage moves to IndexedDB once.
if (db && loadedFrom === 'ls' && tab.owner && !damaged) {
  writeNow().then(() => { try { localStorage.removeItem(KEY); } catch (_) { /* */ } }).catch(saveFailed);
}

// One-time additions to saved data. Each runs once per browser.
function migrate() {
  const done = new Set(state.settings.migrations || []);
  if (!done.has('photo-cabinets-1')) {
    for (const u of PHOTO_UNITS) if (!state.layout.units.some((x) => x.id === u.id)) state.layout.units.push(clone(u));
    for (const d of photoDrugs()) if (!state.drugs.some((x) => x.id === d.id)) state.drugs.push(normalize(d));
    done.add('photo-cabinets-1');
  }
  if (!done.has('pack-photos-1')) {
    // Pictures cut from the shelf photo, for drugs that don't have one of their own yet.
    for (const d of state.drugs) { const p = !d.photo && packPhoto(d.id); if (p) d.photo = p; }
    done.add('pack-photos-1');
  }
  if (!done.has('theme-coral-1')) {
    // The new layout ships with the coral theme; anyone still on the old default moves to it once.
    if (!state.settings.theme || state.settings.theme === 'mint' || state.settings.theme === 'light') state.settings.theme = 'coral';
    done.add('theme-coral-1');
  }
  state.settings.migrations = [...done];
}

// Everything except settings is part of a backup snapshot.
export function snapshot() {
  return {
    drugs: state.drugs, sales: state.sales, settings: state.settings, audit: state.audit, customers: state.customers,
    ledger: state.ledger, suppliers: state.suppliers, orders: state.orders, writeoffs: state.writeoffs, layout: state.layout,
    parked: state.parked || [], staff: state.staff || [], closings: state.closings || [], invoices: state.invoices || [],
  };
}

let lastSaveError = null;
function saveFailed(e) {
  lastSaveError = e || new Error('save failed');
  console.error('Save failed', e);
  if (e && (e.name === 'QuotaExceededError' || /quota/i.test(e.message || ''))) listeners.forEach((fn) => fn('storageFull'));
  else listeners.forEach((fn) => fn('saveFailed'));
}

async function writeNow() {
  if (!tab.owner) return; // read-only tab: another tab is the till
  if (damaged) return;    // unreadable saved data is waiting for a decision: never write over it
  const snap = snapshot();
  const metaNow = syncDirty, legacyNow = legacySyncKey;
  if (!db) {
    syncDirty = false;
    try { localStorage.setItem(KEY, JSON.stringify({ ...snap, savedAt: new Date().toISOString(), ...(syncMeta ? { sync: syncMeta } : {}) })); }
    catch (e) { if (metaNow) syncDirty = true; throw e; }
    lastSaveError = null; return;
  }
  // Months to write: new or changed ones (their signature differs, or a row in
  // them changed in place). Months that no longer hold anything are deleted.
  const dirtyNow = dirtyChunks, allNow = allChunksDirty;
  dirtyChunks = new Set(); allChunksDirty = false; syncDirty = false;
  const chunkPuts = [], chunkSigs = new Map();
  for (const list of CHUNKED) {
    for (const [k, rows] of groupChunks(list, snap[list])) {
      const sig = chunkSig(rows);
      chunkSigs.set(k, sig);
      if (allNow || dirtyNow.has(k) || savedChunks.get(k) !== sig) chunkPuts.push([k, rows]);
    }
  }
  const chunkGone = [...savedChunks.keys()].filter((k) => !chunkSigs.has(k));
  const changed = [], keep = new Set(), invoiceKeys = new Set();
  const drugs = snap.drugs.map(({ photo, ...d }) => {
    if (photo) { keep.add(d.id); if (savedPhotos.get(d.id) !== photo) changed.push([d.id, photo]); }
    return d;
  });
  for (const inv of snap.invoices) for (const k of inv.photoKeys || []) invoiceKeys.add(k);
  for (const [k, v] of pendingInvoicePhotos) if (savedPhotos.get(k) !== v) changed.push([k, v]);
  // Photo keys are drug ids and invoice photo keys. Anything else is gone: the
  // drug was deleted or the invoice no longer lists the photo.
  const gone = [...savedPhotos.keys()].filter((k) => !keep.has(k) && !invoiceKeys.has(k));
  try {
    const tx = db.transaction([MAIN, PHOTOS], 'readwrite');
    const ms = tx.objectStore(MAIN);
    const { sales: _s, audit: _a, ...rest } = snap;
    ms.put({ ...rest, drugs, chunked: 1, savedAt: new Date().toISOString() }, 'state');
    chunkPuts.forEach(([k, rows]) => ms.put(rows, k));
    chunkGone.forEach((k) => ms.delete(k));
    // Same transaction: the bookkeeping is on disk exactly when the data is.
    if (syncMeta && (metaNow || allNow)) ms.put(syncMeta, 'sync');
    const ps = tx.objectStore(PHOTOS);
    changed.forEach(([k, v]) => ps.put(v, k));
    gone.forEach((k) => ps.delete(k));
    await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = tx.onabort = () => rej(tx.error); });
  } catch (e) {
    // Nothing of this save landed: write the same months and bookkeeping next time.
    dirtyNow.forEach((k) => dirtyChunks.add(k));
    chunkPuts.forEach(([k]) => dirtyChunks.add(k));
    if (allNow) allChunksDirty = true;
    if (metaNow) syncDirty = true;
    throw e;
  }
  chunkPuts.forEach(([k]) => savedChunks.set(k, chunkSigs.get(k)));
  chunkGone.forEach((k) => savedChunks.delete(k));
  if (legacyNow) { legacySyncKey = false; try { localStorage.removeItem(LEGACY_SYNC); } catch (_) { /* */ } }
  changed.forEach(([k, v]) => savedPhotos.set(k, v));
  for (const [k, v] of pendingInvoicePhotos) if (savedPhotos.get(k) === v) pendingInvoicePhotos.delete(k);
  gone.forEach((k) => savedPhotos.delete(k));
  lastSaveError = null;
}

// Several changes in one go (one click, one sale) are saved as a single write.
// Writes run one after another so an older save never lands after a newer one.
let queued = false, chain = Promise.resolve();
function persist() {
  if (queued) return;
  queued = true;
  queueMicrotask(() => { queued = false; chain = chain.then(writeNow).catch(saveFailed); });
}
// Resolves once everything changed so far is on disk.
export const saved = () => new Promise((res) => queueMicrotask(() => chain.then(res, res)));
// True once everything changed so far is really on disk. A sale is not done
// until this says so: the receipt must never promise a sale the device lost.
export async function savedOk() { await saved(); return !damaged && !lastSaveError; }
// Tries to write the current state again after a failed save.
export function retrySave() { persist(); return savedOk(); }

let velCache = null;
export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function emit(type, payload) {
  dataVersion++; velCache = null;
  if (type === 'reset') markAllChunks();
  else if (type === 'sale' && payload) markChanged('sales', payload);
  persist(); listeners.forEach((fn) => fn(type, payload));
}
// Bumped on every change: lets sync skip work when nothing changed.
export const changeCount = () => dataVersion;

// Who is doing things: the signed-in staff member if logins are on, else the name in Settings.
let actor = null;
export function setActor(a) { actor = a || null; }
export const currentUser = () => actor;
const who = () => actor?.name || state.settings.staff || '';
function log(action, detail) {
  state.audit.push({ at: new Date().toISOString(), action, detail, by: who() });
  // Trimmed in batches, so a full trail does not rewrite every month on each line.
  if (state.audit.length > AUDIT_KEEP + 500) state.audit.splice(0, state.audit.length - AUDIT_KEEP);
}

export const getDrug = (id) => state.drugs.find((x) => x.id === id);

// Local code index: one map from every linked code to its drug, built from
// state.drugs and rebuilt after any change. No network and no dependency.
let codeIndex = null, codeIndexVersion = -1, codeIndexDrugs = null;
function buildCodeIndex() {
  const map = new Map();
  for (const d of state.drugs) {
    for (const c of drugCodes(d)) {
      for (const k of [c, normCode(c)]) if (!map.has(k)) map.set(k, d.id);
    }
  }
  codeIndex = map; codeIndexVersion = dataVersion; codeIndexDrugs = state.drugs;
  return map;
}
// Accepts plain barcodes and GS1 DataMatrix scans; EAN-13 / UPC-A / GTIN-14 of one item match each other.
export const byBarcode = (code) => {
  const c = productCode(code); if (!c) return undefined;
  const map = codeIndex && codeIndexVersion === dataVersion && codeIndexDrugs === state.drugs
    ? codeIndex : buildCodeIndex();
  const id = map.get(c) ?? map.get(normCode(c));
  return id ? getDrug(id) : undefined;
};

function notePrice(d, before, ref) {
  if (before.cost === d.cost && before.price === d.price) return;
  const row = { at: new Date().toISOString(), cost: d.cost, price: d.price, oldCost: before.cost, oldPrice: before.price, by: who() };
  if (ref?.invoice) Object.assign(row, { invoice: ref.invoice, invoiceNumber: ref.number || '', supplier: ref.supplier || '' });
  (d.priceHistory ||= []).push(row);
  log('price', `${d.name}: ${before.cost}/${before.price} → ${d.cost}/${d.price}${ref?.number ? ` · ${ref.number}` : ''}`);
}

// Receiving a delivery. `price` is optional: a supplier invoice can carry the
// sale price printed on it, and the existing manual receive leaves it alone.
// `ref` names the invoice that set the cost, so the drug's price history can
// show where each price came from.
export function receiveStock(id, { batch, expiry, qty, cost, price }, quiet, ref) {
  const d = getDrug(id); if (!d) return;
  const before = { cost: d.cost, price: d.price };
  const same = d.batches.find((b) => b.batch === batch && b.expiry === expiry);
  if (same) same.qty += qty; else d.batches.push({ id: 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 4), batch, expiry, qty });
  if (cost > 0) d.cost = cost;
  if (price > 0) d.price = price;
  derive(d); notePrice(d, before, ref);
  log('receive', `${d.name}: +${qty} (${batch}, ${expiry || '—'})`);
  if (!quiet) emit('drugs', { updated: id });
}

export function addDrug(data) {
  const drug = normalize({ id: uid('d'), minStock: 5, rx: false, fridge: false, ...data, batches: data.batches });
  state.drugs.push(drug);
  log('add', drug.name);
  emit('drugs', { added: drug.id });
  return drug;
}

// A counted stock total (edit form, shelf scan count, spreadsheet import).
// Units that went missing are taken from the oldest batches first (they sell
// first), so newer batches keep their own expiry dates. Before, a count below
// the other batches' total merged everything into the earliest batch, which
// could be an expired one, making good stock unsellable.
// Extra units go to the earliest batch that can still be sold.
export function setStockTotal(d, qty, { expiry, batch } = {}) {
  qty = Math.max(0, Math.round(Number(qty) || 0));
  derive(d);
  const total = d.batches.reduce((s, b) => s + Math.max(0, b.qty), 0);
  if (qty > total) {
    const add = qty - total;
    const same = expiry !== undefined && d.batches.find((b) => b.expiry === expiry && (batch === undefined || b.batch === batch));
    if (expiry && !same) d.batches.push({ id: 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 4), batch: batch || 'COUNT', expiry, qty: add });
    else {
      const target = same || d.batches.find((b) => !isExpired(b)) || d.batches[d.batches.length - 1];
      if (target) target.qty += add;
      else d.batches.push({ id: uid('b'), batch: batch || 'COUNT', expiry: expiry || '', qty: add });
    }
  } else if (qty < total) {
    let remove = total - qty;
    for (const b of d.batches) { const take = Math.min(Math.max(0, b.qty), remove); b.qty -= take; remove -= take; if (!remove) break; }
  }
  derive(d);
}

export function updateDrug(id, patch) {
  const drug = getDrug(id);
  if (!drug) return;
  const before = { cost: drug.cost, price: drug.price };
  const changes = Object.keys(patch).filter((k) => JSON.stringify(drug[k]) !== JSON.stringify(patch[k]));
  const { qty, expiry, batch, batches, ...rest } = patch;
  if ('barcodes' in rest) rest.barcodes = cleanCodes(rest.barcodes, rest.barcode ?? drug.barcode);
  Object.assign(drug, rest);
  sanitizeDrug(drug);
  if (batches) drug.batches = batches;
  else if (qty !== undefined || expiry !== undefined || batch !== undefined) {
    // Expiry / batch from the form describe the earliest batch (the one it shows).
    if (!drug.batches.length) drug.batches.push({ id: uid('b'), batch: batch || 'B1', expiry: expiry || '', qty: 0 });
    const first = drug.batches[0];
    if (expiry !== undefined) first.expiry = expiry;
    if (batch !== undefined) first.batch = batch;
    derive(drug);
    if (qty !== undefined) setStockTotal(drug, qty);
  }
  derive(drug); notePrice(drug, before);
  if (changes.length) log('edit', `${drug.name}: ${changes.join(', ')}`);
  emit('drugs', { updated: id });
}

export function removeDrug(id) {
  const i = state.drugs.findIndex((x) => x.id === id);
  if (i < 0) return;
  log('delete', state.drugs[i].name);
  state.drugs.splice(i, 1);
  emit('drugs', { removed: id });
}

export function setLocation(id, loc) {
  const drug = getDrug(id);
  if (!drug) return;
  drug.loc = loc;
  log('move', `${drug.name} → ${locLabel(loc)}`);
  emit('drugs', { moved: id });
}

// ---------- sales, returns, customers ----------
// How much of each drug the cart asks for, against what can still be sold now.
// Stock can fall between adding to the cart and checkout (another till, a sync
// pull, an expiry, a return), so checkout checks this again just before it books.
export function stockShortages(cart) {
  const want = new Map();
  for (const c of cart || []) want.set(c.id, (want.get(c.id) || 0) + Math.max(0, Number(c.qty) || 0));
  const out = [];
  for (const [id, qty] of want) {
    const d = getDrug(id);
    const have = d ? sellable(d) : 0;
    if (qty > have) out.push({ id, name: d ? d.name : id, want: qty, have });
  }
  return out;
}

// A sale never books more than the stock it actually took. A short line stops
// the whole checkout (no partial sale, no negative stock) so the cashier can
// correct the quantity; nothing is recorded.
export function checkout(cart, discount = 0, extra = {}) {
  const short = stockShortages(cart);
  if (short.length) {
    const err = new Error('Not enough stock');
    err.code = 'INSUFFICIENT_STOCK';
    err.shortages = short;
    throw err;
  }
  const items = cart.map((c) => {
    const dr = getDrug(c.id);
    let left = c.qty; const used = [];
    for (const b of dr.batches) {
      if (isExpired(b)) continue; // expired stock is never sold
      if (!left) break;
      const take = Math.min(b.qty, left);
      if (take > 0) { b.qty -= take; left -= take; used.push({ batch: b.batch, expiry: b.expiry, qty: take }); }
    }
    derive(dr);
    return { id: dr.id, name: dr.name, qty: c.qty, price: dr.price, cost: dr.cost, batches: used };
  });
  const sale = makeSale(items);
  if (extra.rx) sale.rx = extra.rx;
  if (extra.paid) sale.paid = extra.paid;
  if (extra.method === 'card') { sale.method = 'card'; delete sale.paid; }
  if (extra.override) sale.interactionOverride = extra.override;
  // A discount is never negative (that would be a hidden surcharge) and never more than the bill.
  sale.discount = Math.max(0, Math.min(Math.round(Number(discount) || 0), sale.total));
  sale.total -= sale.discount;
  sale.profit -= sale.discount;
  sale.by = who(); sale.till = tillId();
  if (extra.customerId) {
    sale.customerId = extra.customerId;
    const credit = Math.max(0, Math.min(sale.total, extra.credit || 0));
    if (credit) { sale.credit = credit; addLedger(extra.customerId, 'credit', credit, sale.id); }
  }
  state.sales.push(sale);
  log('sale', `${sale.id} · ${items.length} items${sale.discount ? ` · discount ${sale.discount}${extra.discountBy ? ` (approved by ${extra.discountBy})` : ''}` : ''}${sale.rx ? ` · Rx: ${sale.rx.doctor}` : ''}${sale.credit ? ` · on account ${sale.credit}` : ''}${sale.interactionOverride ? ` · INTERACTION OVERRIDE: ${sale.interactionOverride}` : ''}`);
  emit('sale', sale);
  return sale;
}

export const getSale = (id) => state.sales.find((s) => s.id === id);
export const returnedQty = (sale, drugId) => (sale.returned && sale.returned[drugId]) || 0;
// What can still be refunded on a sale: what was paid minus what was already
// refunded. Unit prices after a discount are rounded, so without this cap
// returning everything could pay back a dinar or so more than was paid.
export const refundLimit = (sale) => Math.max(0, sale.total + state.sales.filter((x) => x.refundOf === sale.id).reduce((s, x) => s + x.total, 0));

// Returns put stock back into the batch it was sold from and record a refund
// (a negative sale) so every total and report stays correct.
// How much of a refund on a pay-later sale cancels what the customer still owes
// (the rest is cash back). Limited to the unpaid part of that sale and to the
// customer's current balance: once they have paid it off, it's all cash back.
export function refundToAccount(sale, amount) {
  if (!sale?.customerId || !sale.credit || !(amount > 0)) return 0;
  const left = sale.credit - (sale.creditRefunded || 0);
  return Math.max(0, Math.min(left, amount, balanceOf(sale.customerId)));
}

export function refundSale(saleId, lines, reason = '') {
  const orig = getSale(saleId); if (!orig) return null;
  // Work on a copy and swap it in at the end: a stored sale is never changed in
  // place, so sync can trust that an unchanged object needs no new upload.
  const sale = { ...orig, returned: { ...(orig.returned || {}) } };
  const factor = sale.total + (sale.discount || 0) ? sale.total / (sale.total + (sale.discount || 0)) : 1;
  const items = [];
  for (const { id, qty } of lines) {
    const it = sale.items.find((i) => i.id === id);
    const can = it ? it.qty - returnedQty(sale, id) : 0;
    const q = Math.min(qty, can);
    if (!it || q <= 0) continue;
    const d = getDrug(id);
    if (d) {
      let skip = returnedQty(sale, id), left = q;
      for (const ub of [...(it.batches || [])].reverse()) {
        const avail = Math.max(0, ub.qty - skip);
        skip = Math.max(0, skip - ub.qty);
        const put = Math.min(left, avail); if (!put) continue;
        const b = d.batches.find((x) => x.batch === ub.batch && x.expiry === ub.expiry);
        if (b) b.qty += put; else d.batches.push({ id: uid('b'), batch: ub.batch, expiry: ub.expiry, qty: put });
        left -= put;
      }
      if (left > 0) d.batches[0] ? (d.batches[0].qty += left) : d.batches.push({ id: uid('b'), batch: 'RET', expiry: '', qty: left });
      derive(d);
    }
    sale.returned[id] = returnedQty(sale, id) + q;
    items.push({ id, name: it.name, qty: -q, price: Math.round(it.price * factor), cost: it.cost });
  }
  if (!items.length) return null;
  const at = state.sales.indexOf(orig);
  if (at >= 0) state.sales[at] = sale;
  markChanged('sales', sale);
  const limit = refundLimit(sale);
  let total = items.reduce((s, i) => s + i.price * i.qty, 0);
  const rounding = Math.max(0, -total - limit);
  if (rounding) total += rounding; // never pay back more than was paid for the sale
  const cost = items.reduce((s, i) => s + i.cost * i.qty, 0);
  const refund = { id: uid('R').toUpperCase(), type: 'refund', refundOf: saleId, at: new Date().toISOString(), items, total, cost, profit: total - cost, discount: 0, reason, by: who(), till: tillId(), ...(rounding ? { rounding } : {}), ...(sale.method === 'card' ? { method: 'card' } : {}) };
  if (sale.customerId) {
    refund.customerId = sale.customerId;
    const owed = refundToAccount(sale, -total);
    if (owed > 0) { addLedger(sale.customerId, 'refund', -owed, refund.id); sale.creditRefunded = (sale.creditRefunded || 0) + owed; refund.creditReduced = owed; }
  }
  state.sales.push(refund);
  log('return', `${refund.id} for ${saleId}: ${items.map((i) => `${-i.qty}× ${i.name}`).join(', ')}`);
  emit('sale', refund);
  return refund;
}

export const getCustomer = (id) => state.customers.find((c) => c.id === id);
export function balanceOf(id) { return state.ledger.filter((l) => l.customerId === id).reduce((s, l) => s + l.amount, 0); }
function addLedger(customerId, type, amount, ref) { state.ledger.push({ id: uid('L'), at: new Date().toISOString(), customerId, type, amount, ref, by: who(), till: tillId() }); }

// Which till (browser) recorded a sale, refund or payment. With sync on, every
// till holds every till's records; the cash count must only add up its own.
const TILL = 'pharmacy3d.till';
let tillCache = null;
export function tillId() {
  if (tillCache) return tillCache;
  try { tillCache = localStorage.getItem(TILL); if (!tillCache) { tillCache = 'till-' + Math.random().toString(36).slice(2, 10); localStorage.setItem(TILL, tillCache); } }
  catch (_) { tillCache = 'till-local'; }
  return tillCache;
}
const mine = (x) => !x.till || x.till === tillId(); // older records have no till: count them here

export function saveCustomer(data) {
  let c = data.id && getCustomer(data.id);
  if (c) Object.assign(c, data);
  else { c = { id: uid('c'), createdAt: new Date().toISOString(), ...data }; state.customers.push(c); log('customer', c.name); }
  emit('customers'); return c;
}
export function recordPayment(customerId, amount) {
  if (!(amount > 0)) return;
  addLedger(customerId, 'payment', -amount);
  log('payment', `${getCustomer(customerId)?.name}: ${amount}`);
  emit('customers');
}
// Hands store credit back in cash (the shop owed the customer money).
export function payOutCredit(customerId, amount) {
  const credit = Math.max(0, -balanceOf(customerId));
  const a = Math.min(Math.round(amount), credit);
  if (!(a > 0)) return 0;
  addLedger(customerId, 'payout', a);
  log('credit-payout', `${getCustomer(customerId)?.name}: ${a}`);
  emit('customers');
  return a;
}
// A customer who still owes money (or is owed store credit) cannot be deleted:
// the balance would vanish from "total owed" with no trace. Settle it first.
export function removeCustomer(id) {
  const c = getCustomer(id); if (!c) return false;
  if (Math.round(balanceOf(id)) !== 0) return false;
  state.customers = state.customers.filter((x) => x.id !== id);
  log('customer-delete', c.name || id);
  emit('customers');
  return true;
}

// ---------- suppliers & orders ----------
export const getSupplier = (id) => state.suppliers.find((s) => s.id === id);
export function saveSupplier(data) {
  let s = data.id && getSupplier(data.id);
  if (s) Object.assign(s, data); else { s = { id: uid('s'), ...data }; state.suppliers.push(s); }
  emit('orders'); return s;
}
export const getOrder = (id) => state.orders.find((o) => o.id === id);
// Next free order number: one past the highest so far. (It used to be the count
// of orders + 1001, so deleting an order made the next one reuse a number.)
function nextOrderId() {
  const top = state.orders.reduce((m, o) => Math.max(m, Number(String(o.id).replace(/^PO-/, '')) || 0), 1000);
  let n = top + 1;
  while (getOrder('PO-' + n)) n++;
  return 'PO-' + n;
}
export function saveOrder(order) {
  let o = order.id && getOrder(order.id);
  if (o) Object.assign(o, order);
  else { o = { id: nextOrderId(), createdAt: new Date().toISOString(), status: 'draft', by: who(), ...order }; state.orders.push(o); log('order', `${o.id} · ${getSupplier(o.supplierId)?.name || ''}`); }
  emit('orders'); return o;
}
export function removeOrder(id) { state.orders = state.orders.filter((o) => o.id !== id); emit('orders'); }
export function receiveOrder(id, lines) {
  const o = getOrder(id); if (!o) return false;
  if (o.status === 'received') return false; // a delivery is only booked once (double-click, second device)
  for (const l of lines) if (l.qty > 0) receiveStock(l.drugId, { batch: l.batch || o.id, expiry: l.expiry, qty: l.qty, cost: l.cost }, true);
  o.status = 'received'; o.receivedAt = new Date().toISOString(); o.received = lines;
  log('received', `${o.id}: ${lines.reduce((s, l) => s + (l.qty || 0), 0)} units`);
  emit('drugs', {});
  return true;
}

// ---------- supplier invoices ----------
// A supplier invoice is its own record, not an order: the pharmacist photographs
// the paper, checks the lines, and only then books them through receiveStock.
// The record keeps the supplier, number, date, totals, line list and photo keys;
// the photos themselves live in the photos store like drug photos.
const invoiceText = (v, max = 160) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const invoiceName = (v) => invoiceText(v, 120).toLowerCase()
  .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
  .replace(/[^\w\u0600-\u06ff]+/g, ' ').trim();
const invoiceCode = (v) => String(v ?? '')
  .replace(/[٠-٩]/g, (c) => '٠١٢٣٤٥٦٧٨٩'.indexOf(c))
  .replace(/[۰-۹]/g, (c) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(c))
  .toUpperCase().replace(/[^A-Z0-9]/g, '');
export const getInvoice = (id) => (state.invoices || []).find((i) => i.id === id);
export const invoiceLinesTotal = (lines) => (lines || []).reduce((sum, l) => (l?.skip ? sum : sum + Math.max(0, Number(l.qty) || 0) * Math.max(0, Number(l.cost) || 0)), 0);
export const invoiceLinesSale = (lines) => (lines || []).reduce((sum, l) => (l?.skip ? sum : sum + Math.max(0, Number(l.qty) || 0) * Math.max(0, Number(l.price) || 0)), 0);

// Same supplier and number (punctuation and letter variants ignored). This is
// the duplicate check the review screen runs before booking a second delivery.
export function findInvoiceDuplicate(supplierName, number) {
  const name = invoiceName(supplierName), code = invoiceCode(number);
  if (!name || !code) return null;
  return (state.invoices || []).find((i) => invoiceName(i.supplierName) === name && invoiceCode(i.number) === code) || null;
}

export function getInvoicePhoto(key) {
  return pendingInvoicePhotos.get(key) || savedPhotos.get(key) || '';
}

function stageInvoicePhotos(id, photos) {
  const keys = [];
  (photos || []).forEach((p, n) => {
    const src = safeImage(p);
    if (!src) return;
    const key = `invoice:${id}:${n}`;
    pendingInvoicePhotos.set(key, src);
    keys.push(key);
  });
  return keys;
}

// Prices an invoice would set that deserve a second look before booking. A
// misread "2,500" for "25,000" used to change the shelf price without a word.
// Returns [{ line, name, kind: 'cost'|'price'|'loss', from, to }].
export const PRICE_JUMP = 0.3; // more than 30% up or down
export function invoicePriceChecks(lines) {
  const out = [];
  const jump = (from, to) => from > 0 && to > 0 && Math.abs(to - from) / from > PRICE_JUMP;
  (lines || []).forEach((l, line) => {
    if (l.skip || !(Number(l.qty) > 0)) return;
    const drug = (l.drugId && getDrug(l.drugId)) || (l.barcode && byBarcode(l.barcode)) || null;
    const cost = Math.max(0, Number(l.cost) || 0), price = Math.max(0, Number(l.price) || 0);
    const name = drug?.name || l.name || l.barcode || '';
    if (drug && jump(drug.cost, cost)) out.push({ line, name, kind: 'cost', from: drug.cost, to: cost });
    if (drug && jump(drug.price, price)) out.push({ line, name, kind: 'price', from: drug.price, to: price });
    const sell = price || drug?.price || 0;
    if (cost > 0 && sell > 0 && sell < cost) out.push({ line, name, kind: 'loss', from: cost, to: sell });
  });
  return out;
}

// Books a reviewed invoice. Returns { ok, invoice } or { ok:false, error }.
// `allowDuplicate` is only set after the person has seen the duplicate warning,
// `pricesChecked` after they have seen the price warnings (invoicePriceChecks).
export function confirmInvoice(draft, { allowDuplicate = false, pricesChecked = false } = {}) {
  if (currentUser()?.role === 'cashier') return { ok: false, error: 'forbidden' };
  const supplierName = invoiceText(draft.supplierName);
  const number = invoiceText(draft.number, 60);
  if (!supplierName || !number) return { ok: false, error: 'fields' };
  const duplicate = findInvoiceDuplicate(supplierName, number);
  if (duplicate && !allowDuplicate) return { ok: false, duplicate, error: 'duplicate' };

  const rows = (draft.lines || []).map((l) => ({
    name: invoiceText(l.name),
    nameAr: invoiceText(l.nameAr),
    barcode: invoiceText(l.barcode, 40).replace(/[^\d]/g, ''),
    qty: Math.round(Number(l.qty) || 0),
    cost: Math.max(0, Number(l.cost) || 0),
    price: Math.max(0, Number(l.price) || 0),
    batch: invoiceText(l.batch, 40),
    expiry: /^\d{4}-\d{2}-\d{2}$/.test(String(l.expiry || '')) ? l.expiry : '',
    drugId: l.drugId || '',
    skip: !!l.skip,
  })).filter((l) => !l.skip && l.qty > 0);
  if (!rows.length) return { ok: false, error: 'lines' };
  if (rows.some((l) => !l.name && !l.drugId && !l.barcode)) return { ok: false, error: 'names' };
  // A new medicine needs its sale price. Without one it used to be priced at
  // cost and sold at no profit.
  const isNew = (l) => !(l.drugId && getDrug(l.drugId)) && !(l.barcode && byBarcode(l.barcode));
  const noPrice = rows.filter((l) => isNew(l) && !l.price);
  if (noPrice.length) return { ok: false, error: 'newPrice', lines: noPrice.map((l) => l.name || l.barcode) };
  if (!pricesChecked) {
    const warnings = invoicePriceChecks(rows);
    if (warnings.length) return { ok: false, error: 'prices', warnings };
  }

  const id = uid('i');
  let supplier = state.suppliers.find((s) => invoiceName(s.name) === invoiceName(supplierName));
  if (!supplier) {
    supplier = { id: uid('s'), name: supplierName, phone: '', note: '' };
    state.suppliers.push(supplier);
  }

  const booked = [];
  for (const line of rows) {
    let drug = line.drugId ? getDrug(line.drugId) : undefined;
    if (!drug && line.barcode) drug = byBarcode(line.barcode);
    if (!drug) {
      drug = addDrug({
        name: line.name || line.barcode,
        nameAr: line.nameAr || (/[\u0600-\u06ff]/.test(line.name) ? line.name : ''),
        barcode: line.barcode,
        barcodes: line.barcode ? [line.barcode] : [],
        cost: 0,
        price: line.price,
        qty: 0,
      });
    }
    const batch = line.batch || number;
    receiveStock(drug.id, {
      batch,
      expiry: line.expiry,
      qty: line.qty,
      cost: line.cost,
      // Only set a sale price when the paper showed one. A missing price must
      // not silently become zero on an existing drug.
      price: line.price || 0,
    }, true, { invoice: id, number, supplier: supplierName });
    booked.push({ ...line, drugId: drug.id, drugName: drug.name });
  }

  const invoice = {
    id,
    at: new Date().toISOString(),
    supplierId: supplier.id,
    supplierName,
    number,
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(draft.date || '')) ? draft.date : localDay(),
    total: invoiceLinesTotal(booked),
    saleTotal: invoiceLinesSale(booked),
    lines: booked,
    photoKeys: stageInvoicePhotos(id, draft.photos),
    source: draft.source === 'manual' ? 'manual' : 'photo',
    receivedAt: new Date().toISOString(),
    by: who(),
    duplicateOf: duplicate?.id || '',
  };
  state.invoices.push(invoice);
  log('invoice', `${number} · ${supplierName} · ${booked.length} lines · ${invoice.total}`);
  emit('invoices', { added: id });
  emit('drugs', {});
  return { ok: true, invoice };
}

// ---------- write-offs ----------
export function writeOff(drugId, batchId, qty, reason = 'expired') {
  const d = getDrug(drugId); if (!d) return;
  const b = batchId ? d.batches.find((x) => x.id === batchId) : d.batches[0]; if (!b) return;
  const q = Math.min(qty ?? b.qty, b.qty); if (q <= 0) return;
  b.qty -= q;
  state.writeoffs.push({ id: uid('W'), at: new Date().toISOString(), drugId, name: d.name, batch: b.batch, expiry: b.expiry, qty: q, cost: d.cost, value: q * d.cost, reason, by: who() });
  derive(d);
  log('write-off', `${d.name}: ${q} (${b.batch}, ${reason})`);
  emit('drugs', { updated: drugId });
}
// True while every drug is still one from the demo catalogue (nothing added or imported).
export const isDemoData = () => state.drugs.length > 0 && state.drugs.every((d) => /^(d\d{2,3}|[pq]\d{2})$/.test(d.id));

export function expiredBatches() {
  const today = new Date(new Date().toDateString());
  const out = [];
  for (const d of state.drugs) for (const b of d.batches) if (b.qty > 0 && b.expiry && dayStart(b.expiry) < today) out.push({ d, b });
  return out;
}
export function writeOffAllExpired() {
  const list = expiredBatches();
  for (const { d, b } of list) {
    state.writeoffs.push({ id: uid('W'), at: new Date().toISOString(), drugId: d.id, name: d.name, batch: b.batch, expiry: b.expiry, qty: b.qty, cost: d.cost, value: b.qty * d.cost, reason: 'expired', by: who() });
    b.qty = 0; derive(d);
  }
  if (list.length) { log('write-off', `${list.length} expired batches`); emit('drugs', {}); }
  return list.length;
}

// ---------- layout ----------
export const unitById = (id) => state.layout.units.find((u) => u.id === id);
export function updateUnit(id, patch) { const u = unitById(id); if (!u) return; Object.assign(u, patch); emit('layout', { id }); }
export function addUnit(type) {
  const used = new Set(state.layout.units.map((u) => u.id));
  const id = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').find((c) => !used.has(c)); if (!id) return null;
  const base = { cabinet: { width: 1.9, levels: 6, slots: 5, glass: 3, color: '#1f3fbf' }, shelf: { width: 3, levels: 5, slots: 6, color: '#0ea5e9' }, gondola: { width: 3.2, levels: 4, slots: 6, color: '#db2777' }, fridge: { width: 1.6, levels: 4, slots: 3, color: '#0891b2' } }[type];
  const u = { id, name: 'New ' + type, nameAr: 'رف جديد', type, x: 0, z: 0.4, rot: 0, ...base };
  state.layout.units.push(u);
  log('layout', `added ${id}`); emit('layout', { id }); return u;
}
export function removeUnit(id) {
  state.drugs.forEach((d) => { if (d.loc?.unit === id) d.loc = null; });
  state.layout.units = state.layout.units.filter((u) => u.id !== id);
  log('layout', `removed ${id}`); emit('layout', {});
}
export function resetLayout() {
  state.layout = clone(LAYOUT);
  for (const d of state.drugs) {
    if (!d.loc) continue;
    const u = state.layout.units.find((x) => x.id === d.loc.unit);
    if (!u || d.loc.level < 0 || d.loc.level >= u.levels || d.loc.slot < 0 || d.loc.slot >= u.slots) d.loc = null;
  }
  emit('layout', {});
}

export function upsertMany(rows) {
  let added = 0, updated = 0, skipped = 0;
  for (const r of rows || []) {
    // A row is identified by its name; skip (and count) anything without one
    // instead of crashing on r.name.toLowerCase().
    const name = r && typeof r.name === 'string' ? r.name.trim() : '';
    if (!name) { skipped++; continue; }
    const row = { ...r, name };
    const existing = (row.barcode && byBarcode(row.barcode)) || state.drugs.find((d) => d.name.toLowerCase() === name.toLowerCase());
    if (existing) {
      const { qty, expiry, batch, ...rest } = row;
      Object.assign(existing, Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined && v !== '')));
      sanitizeDrug(existing);
      // The stock column is what's on the shelf now, not a delivery: importing the
      // same sheet twice leaves the stock as it is (it used to add it again).
      if (qty !== undefined) setStockTotal(existing, qty, { expiry, batch: batch || (expiry ? 'IMP' : undefined) });
      derive(existing); dataVersion++; updated++;
    } else {
      state.drugs.push(normalize({ id: 'd' + Date.now().toString(36) + added, minStock: 5, form: 'box', color: '#0f766e', ...row }));
      dataVersion++; added++;
    }
  }
  log('import', `${added} added, ${updated} updated${skipped ? `, ${skipped} skipped` : ''}`);
  emit('drugs', {});
  return { added, updated, skipped };
}

// ---------- settings, backup ----------
export function setSetting(k, v) { state.settings[k] = v; emit('settings', { [k]: v }); }
// A pharmacy made from the sign-in screen starts with nothing in it: no medicines,
// sales or customers. The shelves stay (empty); language and theme are kept.
export function startEmpty(shopName) {
  const s = state.settings;
  const settings = { lang: s.lang || 'en', theme: s.theme || 'auto', quality3d: s.quality3d, expiryDays: s.expiryDays || 60, migrations: s.migrations || [], demoVersion: DEMO_VERSION, shopName: shopName || '', staff: '' };
  Object.assign(state, clone(EMPTY), { drugs: [], sales: [], layout: clone(LAYOUT), settings });
  log('reset', 'new empty pharmacy');
  keepDamagedThenSave();
  emit('reset');
}
export function resetDemo() { const keep = { ...state.settings }; const staff = state.staff; const f = fresh(); Object.assign(state, f, { staff: staff || [] }); state.settings = { ...f.settings, ...keep, migrations: [] }; migrate(); keepDamagedThenSave(); emit('reset'); }
// PIN and recovery verifiers are secrets: a 4-6 digit PIN can be brute-forced
// offline from its hash. Files that leave the device never carry them.
const SECRET_STAFF = ['salt', 'pinHash', 'kdf', 'kdfIterations', 'pinLen'];
export function redactSnapshot(raw) {
  const snap = clone(raw || {});
  if (Array.isArray(snap.staff)) snap.staff = snap.staff.map((m) => { const c = { ...m }; SECRET_STAFF.forEach((k) => delete c[k]); return c; });
  if (snap.settings) delete snap.settings.recovery;
  return snap;
}
export function shareableSnapshot() { return redactSnapshot(snapshot()); }
export function exportJSON() { return JSON.stringify(shareableSnapshot(), null, 2); }
// A backup carries the keys snapshot() writes and nothing else. Checked before
// any of it touches the live state, so a crafted or corrupt file is refused and
// the current data stays exactly as it was.
const BACKUP_KEYS = new Set(['drugs', 'sales', 'settings', 'audit', 'customers', 'ledger', 'suppliers', 'orders', 'writeoffs', 'layout', 'parked', 'staff', 'closings', 'invoices']);
const BACKUP_LISTS = ['drugs', 'sales', 'audit', 'customers', 'ledger', 'suppliers', 'orders', 'writeoffs', 'parked', 'staff', 'closings', 'invoices'];
function checkBackup(data) {
  const bad = (why) => { throw new Error(`Invalid backup: ${why}`); };
  if (!data || typeof data !== 'object' || Array.isArray(data)) bad('not a backup object');
  const unknown = Object.keys(data).filter((k) => !BACKUP_KEYS.has(k));
  if (unknown.length) bad(`unexpected ${unknown.slice(0, 3).join(', ')}`);
  if (!Array.isArray(data.drugs)) bad('drugs must be a list');
  for (const k of BACKUP_LISTS) if (data[k] !== undefined && !Array.isArray(data[k])) bad(`${k} must be a list`);
  for (const d of data.drugs) {
    if (!d || typeof d !== 'object' || Array.isArray(d)) bad('each drug must be an object');
    if (d.batches === undefined) continue;
    if (!Array.isArray(d.batches)) bad('each drug needs a list of batches');
    for (const b of d.batches) {
      if (!b || typeof b !== 'object' || Array.isArray(b)) bad('each batch must be an object');
      if (typeof b.qty !== 'number' || !Number.isFinite(b.qty)) bad('each batch needs a numeric quantity');
    }
  }
  const s = data.settings;
  if (s !== undefined && (!s || typeof s !== 'object' || Array.isArray(s))) bad('settings must be an object');
  const l = data.layout;
  if (l !== undefined) {
    if (!l || typeof l !== 'object' || Array.isArray(l)) bad('layout must be an object');
    if (l.units !== undefined) {
      if (!Array.isArray(l.units)) bad('layout must have a list of units');
      for (const u of l.units) {
        if (!u || typeof u !== 'object' || Array.isArray(u)) bad('each layout unit must be an object');
        if (typeof u.id !== 'string' || !u.id) bad('each layout unit needs an id');
        for (const k of ['x', 'z', 'rot', 'width', 'levels', 'slots']) {
          if (u[k] !== undefined && (typeof u[k] !== 'number' || !Number.isFinite(u[k]))) bad(`layout unit ${u.id} has a bad ${k}`);
        }
      }
    }
  }
  return data;
}
export function restoreSnapshot(data) {
  checkBackup(data);
  const saved = clone(data);
  // Build and normalise a candidate first. Live state is replaced only after
  // every nested value has been accepted, so a file that passes the shape check
  // but still throws in normalize/sanitize cannot wipe the current data.
  const next = Object.assign(clone(state), clone(EMPTY), saved, { settings: { ...state.settings, ...(saved.settings || {}) } });
  next.drugs.forEach(normalize);
  if (!next.layout || !Array.isArray(next.layout.units)) next.layout = clone(LAYOUT);
  if (!next.suppliers.length) next.suppliers = sampleSuppliers();
  sanitizeLayout(next.layout); sanitizeSettings(next.settings);
  // Backup files carry no PINs (shareableSnapshot). Keep each person's current
  // PIN, so a restore can never switch staff logins off.
  for (const m of next.staff || []) {
    const cur = (state.staff || []).find((x) => x.id === m.id);
    if (!m.pinHash && cur?.pinHash) SECRET_STAFF.forEach((k) => { if (k in cur) m[k] = cur[k]; });
  }
  for (const cur of state.staff || []) if (cur.pinHash && !(next.staff || []).some((m) => m.id === cur.id)) next.staff.push(clone(cur));
  if (!saved.settings?.recovery && state.settings.recovery) next.settings.recovery = state.settings.recovery;
  Object.assign(state, next);
  keepDamagedThenSave();
  emit('reset');
}
export function importJSON(text) { restoreSnapshot(JSON.parse(text)); }

// ---------- derived helpers ----------
const today0 = () => new Date(new Date().toDateString());
export const isExpired = (b) => !!b.expiry && dayStart(b.expiry) < today0();
export const sellExpiryDays = (d) => { const b = d.batches.find((x) => x.qty > 0 && !isExpired(x)); return b && b.expiry ? Math.round((dayStart(b.expiry) - today0()) / 864e5) : Infinity; };
export const sellable = (d) => d.batches.reduce((s, b) => s + (b.qty > 0 && !isExpired(b) ? b.qty : 0), 0);
export const locLabel = (loc) => (loc ? `${loc.unit}-${loc.level + 1}-${loc.slot + 1}` : '—');

export function daysToExpiry(drug) {
  if (!drug.expiry) return Infinity;
  return Math.round((dayStart(drug.expiry) - new Date(new Date().toDateString())) / 864e5);
}

export function status(drug) {
  if (drug.qty <= 0) return 'out';
  const days = daysToExpiry(drug);
  if (days < 0) return 'expired';
  if (days <= (state.settings.expiryDays || 60)) return 'expiring';
  if (drug.qty <= drug.minStock) return 'low';
  return 'ok';
}

// Same active ingredient is not enough on its own: an infant syrup is not a
// substitute for an adult tablet. Children's products are only offered for
// children's products (and the reverse), stock that is only expired does not
// count, and the closest match (same kind of pack, same strength) comes first.
const PAEDIATRIC = /\b(infant|infants|baby|babies|child|children|kids?|paediatric|pediatric|junior)\b|اطفال|أطفال|رضع/i;
const LIQUID = new Set(['bottle', 'syrup', 'drops', 'spray']);
const strengthOf = (d) => { const m = /(\d+(?:\.\d+)?)\s*(mg|mcg|g|ml|iu|%)/i.exec(d.name || ''); return m ? m[1] + m[2].toLowerCase() : ''; };
export const isPaediatric = (d) => PAEDIATRIC.test(`${d.name || ''} ${d.nameAr || ''} ${d.category || ''}`);
export function alternatives(drug) {
  const kid = isPaediatric(drug), liquid = LIQUID.has(drug.form), strength = strengthOf(drug);
  return state.drugs
    .filter((x) => x.id !== drug.id && x.ingredientKey && x.ingredientKey === drug.ingredientKey && sellable(x) > 0 && isPaediatric(x) === kid
      && (x.form === 'spray') === (drug.form === 'spray'))
    .map((x) => ({ x, score: (LIQUID.has(x.form) === liquid ? 2 : 0) + (strength && strengthOf(x) === strength ? 1 : 0) }))
    .sort((a, b) => b.score - a.score)
    .map((o) => o.x);
}

export function interactionsFor(ids) {
  const keys = [...new Set(ids)].map((id) => getDrug(id)).filter(Boolean);
  // A drug "has" an ingredient if its ingredient key or its active-ingredient text
  // names it as a whole word, so "Omeprazole 20mg" or "Clopidogrel + Aspirin" match too.
  const has = (d, ing) => {
    if (d.ingredientKey === ing) return true;
    const text = `${d.ingredientKey || ''} ${d.generic || ''}`.toLowerCase().replace(/[-_]/g, ' ');
    return new RegExp(`(^|[^a-z])${ing.replace(/-/g, ' ')}([^a-z]|$)`).test(text);
  };
  const out = [];
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      const seenRule = new Set();
      for (const r of INTERACTIONS) {
        if ((has(keys[i], r.a) && has(keys[j], r.b)) || (has(keys[i], r.b) && has(keys[j], r.a))) {
          if (seenRule.has(r.en)) continue;
          seenRule.add(r.en);
          out.push({ ...r, drugs: [keys[i], keys[j]] });
        }
      }
    }
  }
  return out.sort((x, y) => (x.level === 'high' ? 0 : 1) - (y.level === 'high' ? 0 : 1));
}

export function slotOccupants(loc) {
  return state.drugs.filter((x) => x.loc && x.loc.unit === loc.unit && x.loc.level === loc.level && x.loc.slot === loc.slot);
}

export function salesBetween(from, to) {
  return state.sales.filter((s) => { const t = new Date(s.at); return t >= from && t < to; });
}

// Sales speed per drug over the last 14 days, plus when each was last sold.
export function velocity() {
  if (velCache) return velCache;
  const now = Date.now(), win = 14 * 864e5;
  const sold = {}, last = {};
  for (const s of state.sales) {
    const t = new Date(s.at).getTime();
    for (const i of s.items) {
      if (i.qty > 0 && (!last[i.id] || t > last[i.id])) last[i.id] = t;
      if (now - t <= win) sold[i.id] = (sold[i.id] || 0) + i.qty;
    }
  }
  const perDay = {}; for (const id in sold) perDay[id] = Math.max(0, sold[id]) / 14;
  velCache = { perDay, last };
  return velCache;
}
// Needs ordering: low or out, or what can still be sold (not expired) is at or
// under the minimum. (A drug whose stock had all expired showed as "expired",
// not "out", and was never suggested for reorder.)
export const needsReorder = (d) => ['low', 'out'].includes(status(d)) || sellable(d) <= (d.minStock || 0);
export const reorderQty = (d) => Math.max(forecast(d).suggest, (d.minStock || 0) * 2 - sellable(d), 1);

export function forecast(drug) {
  const v = velocity();
  const perDay = v.perDay[drug.id] || 0;
  // Expired units can't be sold, so they don't count as cover.
  const have = sellable(drug);
  const daysLeft = perDay > 0 ? have / perDay : Infinity;
  const lastSold = v.last[drug.id] ? Math.floor((Date.now() - v.last[drug.id]) / 864e5) : null;
  const suggest = Math.max(drug.minStock * 2, Math.ceil(perDay * 21)) - have; // three weeks of cover
  return { perDay, daysLeft, lastSold, suggest: Math.max(0, suggest) };
}

// ---------- quick-sale tiles ----------
// Pinned drugs first, then the best sellers of the last 30 days, up to n tiles.
export function quickTiles(n = 12) {
  const pins = (state.settings.quickPins || []).map(getDrug).filter((d) => d && d.price > 0);
  const from = new Date(); from.setDate(from.getDate() - 30);
  const sold = {};
  salesBetween(from, new Date(Date.now() + 864e5)).forEach((s) => s.type !== 'refund' && s.items.forEach((i) => { sold[i.id] = (sold[i.id] || 0) + i.qty; }));
  const have = new Set(pins.map((d) => d.id));
  const top = Object.entries(sold).sort((a, b) => b[1] - a[1]).map(([id]) => getDrug(id)).filter((d) => d && !have.has(d.id) && d.price > 0);
  return [...pins.map((d) => ({ d, pinned: true })), ...top.map((d) => ({ d, pinned: false }))].slice(0, n);
}
export function togglePin(id) {
  const pins = (state.settings.quickPins || []).filter((pid) => pid === id || getDrug(pid));
  const i = pins.indexOf(id);
  if (i >= 0) pins.splice(i, 1); else pins.unshift(id);
  setSetting('quickPins', pins.slice(0, 12));
  return i < 0;
}

// ---------- parked sales ----------
export function parkSale(cart, meta = {}) {
  if (!cart.length) return null;
  const p = { id: uid('k'), at: new Date().toISOString(), cart: clone(cart), ...meta };
  state.parked = [...(state.parked || []), p];
  emit('parked');
  return p;
}
export function takeParked(id) {
  const p = (state.parked || []).find((x) => x.id === id); if (!p) return null;
  state.parked = state.parked.filter((x) => x !== p);
  emit('parked');
  // Drugs deleted meanwhile are dropped.
  p.cart = p.cart.filter((c) => getDrug(c.id));
  return p;
}

// ---------- bulk prices ----------
// rows: [{id, cost, price}] — only changed values are written, all in one save.
export function setPrices(rows) {
  let n = 0;
  for (const r of rows) {
    const d = getDrug(r.id); if (!d) continue;
    const cost = Math.max(0, Number(r.cost) || 0), price = Math.max(0, Number(r.price) || 0);
    if (cost === d.cost && price === d.price) continue;
    // Same record as any other price change: the audit line and the drug's
    // own price history (the bulk screen used to skip the history).
    const before = { cost: d.cost, price: d.price };
    d.cost = cost; d.price = price; n++;
    notePrice(d, before);
  }
  if (n) emit('drugs', { prices: n });
  return n;
}

// ---------- staff logins ----------
export const staffList = () => (state.staff || []).filter((s) => !s.removed);
export function saveStaff(data) {
  state.staff ||= [];
  let m = data.id && state.staff.find((x) => x.id === data.id);
  if (m) { Object.assign(m, data); log('staff', `updated ${m.name} (${m.role})`); }
  else { m = { id: uid('u'), createdAt: new Date().toISOString(), ...data }; state.staff.push(m); log('staff', `added ${m.name} (${m.role})`); }
  emit('staff'); return m;
}
export function removeStaff(id) {
  const m = (state.staff || []).find((x) => x.id === id); if (!m) return;
  m.removed = true; m.pinHash = ''; log('staff', `removed ${m.name}`); emit('staff');
}
export function logEvent(action, detail) { log(action, detail); emit('audit'); }

// ---------- end of day: cash drawer ----------
// Cash that should be in the drawer from what happened between \`from\` and now.
export function cashSince(from) {
  let sales = 0, refunds = 0, payments = 0, card = 0;
  for (const s of state.sales) {
    if (new Date(s.at) < from || !mine(s)) continue;
    if (s.type === 'refund' && s.method === 'card') card -= -s.total - (s.creditReduced || 0);
    else if (s.type === 'refund') refunds += -s.total - (s.creditReduced || 0);
    else if (s.method === 'card') card += s.total - (s.credit || 0);   // paid by card: not in the drawer
    else sales += s.total - (s.credit || 0);
  }
  for (const l of state.ledger) {
    if (new Date(l.at) < from || !mine(l)) continue;
    if (l.type === 'payment') payments += -l.amount;
    else if (l.type === 'payout') refunds += l.amount; // store credit handed back in cash
  }
  return { sales, refunds, payments, card, net: sales - refunds + payments };
}
export const closings = () => (state.closings || []).filter(mine).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
export function closeDay(rec) {
  const c = { id: uid('z'), at: new Date().toISOString(), by: who(), till: tillId(), ...rec };
  state.closings = [...(state.closings || []), c];
  log('close-day', `float ${c.float} · expected ${c.expected} · counted ${c.counted} · ${c.diff >= 0 ? 'over' : 'short'} ${Math.abs(c.diff)}${c.note ? ' · ' + c.note : ''}`);
  emit('closings'); return c;
}

// ---------- allergies ----------
// A customer's allergy words are matched against each drug's ingredients, with
// common drug families expanded (an allergy to "penicillin" catches amoxicillin).
export const ALLERGY_GROUPS = {
  penicillin: ['penicillin', 'amoxicillin', 'ampicillin', 'cloxacillin', 'flucloxacillin', 'piperacillin', 'augmentin', 'amoxiclav', 'clavulanate'],
  cephalosporin: ['cefalexin', 'cephalexin', 'cefadroxil', 'cefuroxime', 'cefixime', 'cefotaxime', 'ceftriaxone', 'ceftazidime', 'cefepime', 'cefaclor', 'cefdinir', 'cefprozil', 'cefazolin'],
  sulfa: ['sulfamethoxazole', 'co-trimoxazole', 'cotrimoxazole', 'sulfadiazine', 'sulfasalazine'],
  nsaid: ['aspirin', 'ibuprofen', 'diclofenac', 'naproxen', 'mefenamic', 'meloxicam', 'piroxicam', 'ketoprofen', 'indomethacin', 'celecoxib', 'etoricoxib', 'ketorolac', 'nimesulide'],
  quinolone: ['ciprofloxacin', 'levofloxacin', 'moxifloxacin', 'ofloxacin', 'norfloxacin'],
  macrolide: ['azithromycin', 'clarithromycin', 'erythromycin'],
  tetracycline: ['doxycycline', 'tetracycline', 'minocycline'],
  codeine: ['codeine', 'tramadol', 'morphine', 'dihydrocodeine'],
};
const ALLERGY_ALIASES = { penicillins: 'penicillin', amoxil: 'penicillin', cephalosporins: 'cephalosporin', sulpha: 'sulfa', sulfonamide: 'sulfa', sulfonamides: 'sulfa', nsaids: 'nsaid', 'anti-inflammatory': 'nsaid', quinolones: 'quinolone', fluoroquinolone: 'quinolone', macrolides: 'macrolide', tetracyclines: 'tetracycline', opioid: 'codeine', opioids: 'codeine',
  'بنسلين': 'penicillin', 'البنسلين': 'penicillin', 'سلفا': 'sulfa', 'اسبرين': 'nsaid', 'أسبرين': 'nsaid', 'بروفين': 'nsaid' };
const normAr = (s) => String(s || '').toLowerCase()
  .replace(/[\u064b-\u065f\u0670]/g, '')
  .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
  .replace(/[-_]/g, ' ');
const drugText = (d) => normAr(`${d.ingredientKey || ''} ${d.generic || ''} ${d.name || ''} ${d.nameAr || ''}`);
const hasWord = (text, w) => new RegExp(`(^|[^\\p{L}])${normAr(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\p{L}]|$)`, 'u').test(text);
export function allergyWarnings(customer, ids) {
  // Matching is case-insensitive; messages show the allergy as it was typed
  // ("NSAIDs", not "nsaids").
  const typed = String(customer?.allergies || '').split(/[,،;\n]+/).map((w) => w.trim()).filter(Boolean);
  const words = typed.map((w) => normAr(w).trim());
  if (!words.length) return [];
  const out = [];
  for (const id of [...new Set(ids)]) {
    const d = getDrug(id); if (!d) continue;
    const text = drugText(d);
    let direct = null, crossHit = null;
    for (const [i, w] of words.entries()) {
      const bare = w.startsWith('ال') && w.length > 4 ? w.slice(2) : w;
      const key = ALLERGY_ALIASES[w] || ALLERGY_ALIASES[bare] || w;
      const group = ALLERGY_GROUPS[key];
      const hit = group ? group.find((g) => hasWord(text, g)) : (w.length >= 4 && hasWord(text, w) ? w : null);
      if (hit) { direct = { drug: d, allergy: typed[i], via: hit, level: 'high' }; break; }
      // Cross-reactions: some people allergic to penicillin react to cephalosporins,
      // and aspirin allergy often extends to other anti-inflammatories (NSAIDs).
      if (!crossHit) {
        const cross = { penicillin: 'cephalosporin', aspirin: 'nsaid' }[key];
        const via = cross && ALLERGY_GROUPS[cross].find((g) => hasWord(text, g));
        if (via) crossHit = { drug: d, allergy: typed[i], via, level: 'medium' };
      }
    }
    if (direct) out.push(direct);
    else if (crossHit) out.push(crossHit);
  }
  return out;
}

// Two different products in one sale with the same active ingredient (e.g. two paracetamols).
export function duplicateIngredients(ids) {
  const list = [...new Set(ids)].map(getDrug).filter((d) => d && (d.ingredientKey || d.generic) && !/vitamin|multivit|supplement/i.test(d.category || ''));
  const tokens = (d) => [d.ingredientKey, ...(d.generic || '').split(/\s*[+,/&]\s*/)].map((k) => normAr(k).trim()).filter((k) => k.length > 3);
  const out = [];
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j];
    const ta = drugText(a), tb = drugText(b);
    const shared = tokens(a).find((k) => k === normAr(b.ingredientKey).trim() || hasWord(tb, k))
      || tokens(b).find((k) => k === normAr(a.ingredientKey).trim() || hasWord(ta, k));
    if (shared) out.push({ drugs: [a, b], ingredient: shared });
  }
  return out;
}
