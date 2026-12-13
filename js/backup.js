// Backups.
// 1. Daily snapshots kept in IndexedDB (last 14), separate from the main save.
//    These live on this computer, so they don't survive a broken disk or a
//    cleared browser.
// 2. A daily copy written to a folder the pharmacy picks (a USB drive or a
//    cloud-synced folder): the copy that lives somewhere else. Chrome and Edge only.
// 3. A record of the last time a copy left this computer (folder or download),
//    used to remind the pharmacy when there is none.
import { snapshot, shareableSnapshot, restoreSnapshot, localDay } from './store.js';

const DB = 'pharmacy3d-backups', STORE = 'snaps', META = 'meta', KEEP = 14, FOLDER_KEEP = 30;

// One shared connection. It closes itself if a newer version of the app needs
// to upgrade the database, so an old open tab never blocks the upgrade.
let conn = null;
function open() {
  return (conn ||= new Promise((res, rej) => {
    const r = indexedDB.open(DB, 2);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'day' });
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
    };
    r.onsuccess = () => { const db = r.result; db.onversionchange = () => { db.close(); conn = null; }; res(db); };
    r.onerror = () => { conn = null; rej(r.error); };
    r.onblocked = () => { conn = null; rej(new Error('Backup database is busy in another tab')); };
  }));
}
// Runs fn in a transaction and resolves with the request's result once it is
// committed. (A request that finds nothing has result undefined; returning the
// request itself in that case made "no backup for today yet" look like "done",
// so automatic daily backups were never taken.)
const tx = async (mode, fn, store = STORE) => {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const out = fn(t.objectStore(store));
    t.oncomplete = () => res(out instanceof IDBRequest ? out.result : out);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error || new Error('Transaction aborted'));
  });
};
const getMeta = (k) => tx('readonly', (s) => s.get(k), META).catch(() => undefined);
const setMeta = (k, v) => tx('readwrite', (s) => s.put(v, k), META);
const today = () => localDay(); // the pharmacy's own date (not UTC)

export async function listBackups() {
  try {
    const all = await tx('readonly', (s) => s.getAll());
    return (all || []).map((b) => ({ day: b.day, at: b.at, size: b.size, drugs: b.data.drugs.length, sales: b.data.sales.length })).sort((a, b) => b.at.localeCompare(a.at));
  } catch (_) { return []; }
}

export async function backupNow() {
  const data = JSON.parse(JSON.stringify(snapshot()));
  const day = today();
  const size = JSON.stringify(data).length;
  await tx('readwrite', (s) => s.put({ day, at: new Date().toISOString(), size, data }));
  const keys = (await tx('readonly', (s) => s.getAllKeys())) || [];
  const old = keys.sort().slice(0, Math.max(0, keys.length - KEEP));
  if (old.length) await tx('readwrite', (s) => old.forEach((k) => s.delete(k)));
  return day;
}

export async function getBackup(day) { const b = await tx('readonly', (s) => s.get(day)); return b?.data; }
export async function restoreBackup(day) { const data = await getBackup(day); restoreSnapshot(data); }

// Once per day, the first time the app opens.
export async function dailyBackup() {
  try {
    const existing = await tx('readonly', (s) => s.get(today()));
    if (!existing) await backupNow();
    if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  } catch (_) { /* IndexedDB unavailable */ }
}

// ---------- copies kept somewhere else ----------
export const folderSupported = () => typeof window.showDirectoryPicker === 'function';

// Call when a backup file was downloaded (Export .json).
export const noteOffsite = (how) => setMeta('offsite', { at: new Date().toISOString(), how }).catch(() => {});
export const lastOffsite = () => getMeta('offsite');

// { name, permission: 'granted' | 'prompt' | 'denied', last } or null when no folder was chosen.
export async function folderStatus() {
  if (!folderSupported()) return null;
  const h = await getMeta('folder'); if (!h) return null;
  let permission = 'prompt';
  try { permission = await h.queryPermission({ mode: 'readwrite' }); } catch (_) { /* */ }
  return { name: h.name, permission, last: await getMeta('folderLast') };
}

// Asks for a folder (must run from a click), remembers it and saves a copy there.
export async function chooseFolder() {
  const h = await window.showDirectoryPicker({ id: 'pharmacy3d-backups', mode: 'readwrite', startIn: 'documents' });
  await setMeta('folder', h);
  return saveToFolder({ interactive: true, force: true });
}

// Writes today's copy into the chosen folder. Without a click (interactive:false)
// it only runs if the browser still remembers the permission.
// Returns 'saved' | 'done-today' | 'needs-permission' | 'no-folder'.
export async function saveToFolder({ interactive = false, force = false } = {}) {
  if (!folderSupported()) return 'no-folder';
  const h = await getMeta('folder'); if (!h) return 'no-folder';
  const last = await getMeta('folderLast');
  if (!force && last?.day === today()) return 'done-today';
  let perm = await h.queryPermission({ mode: 'readwrite' });
  if (perm !== 'granted' && interactive) perm = await h.requestPermission({ mode: 'readwrite' });
  if (perm !== 'granted') return 'needs-permission';
  const name = `pharmacy-backup-${today()}.json`;
  const file = await h.getFileHandle(name, { create: true });
  const w = await file.createWritable();
  await w.write(new Blob([JSON.stringify(shareableSnapshot())], { type: 'application/json' }));
  await w.close();
  const at = new Date().toISOString();
  await setMeta('folderLast', { day: today(), at, name });
  await noteOffsite('folder');
  // Keep the newest 30 daily files in the folder.
  try {
    const ours = [];
    for await (const [n, e] of h.entries()) if (e.kind === 'file' && /^pharmacy-backup-\d{4}-\d{2}-\d{2}\.json$/.test(n)) ours.push(n);
    ours.sort();
    for (const n of ours.slice(0, Math.max(0, ours.length - FOLDER_KEEP))) await h.removeEntry(n);
  } catch (_) { /* pruning is best effort */ }
  return 'saved';
}
