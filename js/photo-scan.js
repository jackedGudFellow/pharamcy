// Reads a photo (or video frames) of one shelf unit: where the shelf boards are,
// which drugs are on it (brand names read from the packs, barcodes when one is
// visible) and where each one sits. Everything runs on this device.
//
// The result is a proposal for a person to check: { levels, slots, color, name,
// items: [{ drugId | moh, name, level, slot, crop, hits }] }.
import { norm } from './i18n.js';

// ---------- picture helpers ----------
export async function canvasFromFile(file, maxW = 2000) {
  const bmp = await createImageBitmap(file);
  const c = scaled(bmp, bmp.width, bmp.height, maxW);
  bmp.close?.();
  return c;
}
export function scaled(src, w, h, maxW) {
  const k = Math.min(1, maxW / w);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return c;
}
function lumaOf(canvas, W) {
  const s = scaled(canvas, canvas.width, canvas.height, W);
  const { data, width, height } = s.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, s.width, s.height);
  const L = new Float32Array(width * height);
  for (let i = 0; i < L.length; i++) L[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  return { L, width, height, data, k: width / canvas.width };
}

// ---------- shelf boards ----------
// A shelf board is a long horizontal edge: many columns of one row change
// brightness sharply. Rows like that are grouped into boards; the gaps between
// boards are the levels. Returns bands in the picture's own pixels, top first,
// and the left/right extent of the unit.
export function findShelves(canvas) {
  const { L, width: w, height: h, data, k } = lumaOf(canvas, 480);
  const frac = new Float32Array(h);
  for (let y = 2; y < h - 2; y++) {
    let n = 0;
    for (let x = 0; x < w; x++) if (Math.abs(L[(y + 2) * w + x] - L[(y - 2) * w + x]) > 16) n++;
    frac[y] = n / w;
  }
  const sm = frac.map((_, y) => (frac[y - 1] || 0) * 0.25 + frac[y] * 0.5 + (frac[y + 1] || 0) * 0.25);
  // Rows where most of the width is an edge.
  const thr = Math.max(0.42, Math.min(0.7, quantile(sm, 0.9)));
  const rows = [];
  for (let y = 0; y < h; y++) if (sm[y] >= thr) rows.push(y);
  // Group close rows into boards.
  const gap = Math.max(4, Math.round(h / 22));
  const boards = [];
  for (const y of rows) {
    const b = boards.at(-1);
    if (b && y - b.y1 <= gap) b.y1 = y; else boards.push({ y0: y, y1: y });
  }
  // Levels are the spaces between boards tall enough to hold packs.
  const minBand = h / 14;
  let bands = [];
  for (let i = 0; i < boards.length - 1; i++) {
    const top = boards[i].y1, bottom = boards[i + 1].y0;
    if (bottom - top >= minBand) bands.push({ top, bottom });
  }
  // No boards found (a close-up, or glass shelves): one level per picture.
  if (!bands.length) bands = [{ top: 0, bottom: h }];
  // The unit's sides: where the boards' edges span.
  let left = w, right = 0;
  for (const b of boards) {
    const y = Math.round((b.y0 + b.y1) / 2);
    for (let x = 0; x < w; x++) if (Math.abs(L[Math.min(h - 3, y + 2) * w + x] - L[Math.max(2, y - 2) * w + x]) > 16) { left = Math.min(left, x); right = Math.max(right, x); }
  }
  if (right - left < w * 0.3) { left = 0; right = w - 1; }
  // Board colour: the median colour along the boards (used for the 3D shelf).
  const px = [];
  for (const b of boards) for (let y = b.y0; y <= b.y1; y++) for (let x = left; x <= right; x += 4) { const i = (y * w + x) * 4; px.push([data[i], data[i + 1], data[i + 2]]); }
  const color = px.length ? hex(median(px.map((p) => p[0])), median(px.map((p) => p[1])), median(px.map((p) => p[2]))) : null;
  const inv = 1 / k;
  return {
    bands: bands.map((b) => ({ top: Math.round(b.top * inv), bottom: Math.round(b.bottom * inv) })),
    left: Math.round(left * inv), right: Math.round(right * inv), color,
  };
}
const quantile = (arr, q) => { const s = [...arr].sort((a, b) => a - b); return s[Math.floor((s.length - 1) * q)] || 0; };
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1] || 0; };
const hex = (r, g, b) => '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');

// ---------- names on packs ----------
// Words that appear on many packs and name no product.
const COMMON = new Set(('tablet tablets tab tabs capsule capsules caps syrup cream drops drop injection film coated oral solution suspension ' +
  'vitamin vitamins extra plus forte kids junior adult adults children child baby infant spray gel ointment eye ear nasal ' +
  'pharma pharmaceutical pharmaceuticals company made iraq sdi box pack strips strip sugar free relief fast active advance ' +
  'rapid retard sustained release prolonged chewable effervescent sachets sachet powder lotion shampoo soap original new').split(' '));

function lev(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let best = i;
    for (let j = 1; j <= b.length; j++) { cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); best = Math.min(best, cur[j]); }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}
const clean = (s) => norm(String(s || '').replace(/[^\p{L}\p{N}]+/gu, ' ')).trim();
const firstKey = (name) => { const t = clean(name).split(' ').filter(Boolean); return t[0] && t[0].length >= 4 ? t[0] : t.slice(0, 2).join(' '); };

// An index of what can be recognised: your drugs first, then the Ministry list.
export function makeIndex(drugs, mohRows = []) {
  const own = new Map(), moh = new Map();
  const add = (m, k, v) => { const l = m.get(k) || m.set(k, []).get(k); if (!l.includes(v)) l.push(v); };
  for (const d of drugs) {
    const k = firstKey(d.name); if (k.length >= 4 && !COMMON.has(k)) add(own, k, d);
    // Any other distinctive word of your own product names counts too
    // ("Protect" in Aspirin Protect), so a Ministry product never wins over yours.
    for (const tok of clean(d.name).split(' ').slice(1)) if (tok.length >= 5 && !/\d/.test(tok) && !COMMON.has(tok)) add(own, tok, d);
  }
  // Makers' names are printed on packs too ("Aspen", "Pioneer") but name no
  // product: a Ministry product whose first word is a maker is found by its
  // second word instead.
  const makers = new Set();
  for (const r of mohRows) for (const tok of clean(r.company).split(' ')) if (tok.length >= 4) makers.add(tok);
  for (const r of mohRows) {
    const toks = clean(r.trade).split(' ').filter(Boolean);
    let k = toks[0] || '';
    if (makers.has(k)) k = toks[1] || '';
    if (k.length >= 4 && !/\d/.test(k) && !COMMON.has(k) && !makers.has(k) && !own.has(k)) add(moh, k, r);
  }
  return { own, moh, makers, ownKeys: [...own.keys()], mohKeys: [...moh.keys()] };
}
function lookup(index, word) {
  const r = lookup1(index, word);
  // A misread of one of your own names ("Aspin" for Aspirin) is yours, not a
  // Ministry product that happens to be spelt like the misread.
  if (r?.kind === 'moh') for (const k of index.ownKeys) if (k[0] === word[0] && lev(word, k, 2) <= 2) return { kind: 'own', list: index.own.get(k) };
  return r;
}
function lookup1(index, word) {
  if (index.own.has(word)) return { kind: 'own', list: index.own.get(word), exact: true };
  if (index.moh.has(word)) return { kind: 'moh', list: index.moh.get(word), exact: true };
  if (word.length < 5) return null;
  const max = word.length >= 8 ? 2 : 1;
  for (const [kind, keys, map] of [['own', index.ownKeys, index.own], ['moh', index.mohKeys, index.moh]]) {
    let best = null, bd = max + 1;
    for (const k of keys) { if (Math.abs(k.length - word.length) > max || k[0] !== word[0]) continue; const d = lev(word, k, max); if (d < bd) { bd = d; best = k; } }
    if (best) return { kind, list: map.get(best) };
  }
  return null;
}
// Among products sharing a brand word, the one whose other words or strength
// appear next to it on the pack.
function pick(list, near, nameOf) {
  if (list.length === 1) return list[0];
  let best = list[0], bs = -1;
  for (const x of list) {
    const toks = clean(nameOf(x)).split(' ').slice(1);
    let s = 0;
    for (const t of toks) if (t && near.has(t)) s += /\d/.test(t) ? 3 : 2;
    const num = (clean(nameOf(x)).match(/\d+(?:\.\d+)?/) || [])[0];
    if (num && near.has(num)) s += 2;
    if (s > bs) { bs = s; best = x; }
  }
  return best;
}

// Words (with boxes in picture pixels) → recognised products with positions.
export function matchWords(words, index) {
  const ws = words.map((w) => ({ ...w, t: clean(w.text) })).filter((w) => w.t);
  const hits = [];
  for (const w of ws) {
    for (const tok of w.t.split(' ')) {
      if (tok.length < 4 || /^\d/.test(tok) || COMMON.has(tok) || w.conf < 12) continue;
      // A maker's name on the pack ("Aspen") is not a product name.
      if (index.makers?.has(tok) && !index.own.has(tok)) continue;
      const found = lookup(index, tok); if (!found) continue;
      // The Ministry list has thousands of names, so a doubtful read there is
      // more likely a coincidence than a find; your own drugs are few.
      if (found.kind === 'moh' ? w.conf < 55 : w.conf < (found.exact ? 12 : 20)) continue;
      // Neighbouring words on the same pack: to the right / just below.
      const near = new Set();
      for (const o of ws) if (o !== w && Math.abs(o.y - w.y) < w.h * 3 && o.x > w.x - w.h && o.x < w.x + w.w + w.h * 6) o.t.split(' ').forEach((x) => near.add(x.replace(/(mg|ml|mcg|g)$/, '')));
      const x = pick(found.list, near, (v) => (found.kind === 'own' ? v.name : `${v.trade} ${v.generic}`));
      hits.push({ kind: found.kind, item: x, word: w, conf: w.conf });
      break;
    }
  }
  return hits;
}

// Hits + shelf bands → one entry per product with its level and slot.
export function placeHits(hits, shelf, { width }) {
  const { bands, left, right } = shelf;
  const span = Math.max(1, right - left);
  const levelOf = (y) => { const i = bands.findIndex((b) => y >= b.top - 8 && y <= b.bottom + 8); return i < 0 ? -1 : bands.length - 1 - i; };
  const placed = hits.map((h) => ({ ...h, cx: h.word.x + h.word.w / 2, cy: h.word.y + h.word.h / 2 })).map((h) => ({ ...h, level: h.lvl ?? levelOf(h.cy) })).filter((h) => h.level >= 0);
  // Slots: the most packs side by side on one level (clusters along x).
  // Slots: the usual distance between neighbouring packs on one level. A gap
  // of two slots (an empty one between) still leaves the median right.
  const steps = []; let most = 0;
  for (let l = 0; l < bands.length; l++) {
    const xs = placed.filter((h) => h.level === l).map((h) => h.cx).sort((a, b) => a - b);
    const centers = [];
    for (const x of xs) { if (!centers.length || x - centers.at(-1) > span / 16) centers.push(x); }
    most = Math.max(most, centers.length);
    for (let i = 1; i < centers.length; i++) steps.push(centers[i] - centers[i - 1]);
  }
  // Names sit at the same place on every pack, so with the right number of
  // slots their positions within a slot line up. Try 2..10 and keep the count
  // where they line up best (a small cost per extra slot avoids doubling).
  // One position per product and level: the left pack of the group (a
  // product seen several times, side by side or in several video frames,
  // would otherwise blur the pattern).
  const reps = [];
  const groups = new Map();
  for (const h of placed) { const k = (h.kind === 'own' ? h.item.id : h.item.trade) + '|' + h.level; (groups.get(k) || groups.set(k, []).get(k)).push(h.word.x); }
  const perLevel = new Map();
  for (const [k, xs] of groups) {
    const lvl = k.split('|').pop();
    xs.sort((a, b) => a - b);
    let g = [xs[0]];
    const flush = () => { reps.push(g[Math.floor((g.length - 1) * 0.25)]); perLevel.set(lvl, (perLevel.get(lvl) || 0) + 1); };
    for (let i = 1; i < xs.length; i++) { if (xs[i] - xs[i - 1] > span / 10) { flush(); g = []; } g.push(xs[i]); }
    flush();
  }
  most = Math.max(0, ...perLevel.values());
  let slots = 0;
  if (reps.length >= 3) {
    let best = -Infinity;
    for (let n = Math.max(2, most); n <= 10; n++) {
      let cx = 0, cy = 0;
      for (const x of reps) { const a = 2 * Math.PI * (((x - left) / span) * n % 1); cx += Math.cos(a); cy += Math.sin(a); }
      const score = Math.hypot(cx, cy) / reps.length - 0.012 * n;
      if (score > best) { best = score; slots = n; }
    }
  }
  slots = Math.max(2, Math.min(10, slots || most || Math.round(span / Math.max(1, (bands[0]?.bottom - bands[0]?.top) || span / 5))));
  const shift = 0;
  // One entry per product: the slot where it was seen most.
  const byKey = new Map();
  for (const h of placed) {
    const key = h.kind === 'own' ? 'd:' + h.item.id : 'm:' + h.item.code + h.item.trade;
    const slot = Math.max(0, Math.min(slots - 1, Math.floor(((h.word.x - left) / span) * slots - shift)));
    const e = byKey.get(key) || { kind: h.kind, item: h.item, at: new Map(), hits: 0, box: h.word };
    const k2 = `${h.level}:${slot}`;
    e.at.set(k2, (e.at.get(k2) || 0) + 1); e.hits++;
    byKey.set(key, e);
  }
  const items = [...byKey.values()].map((e) => {
    const [where] = [...e.at.entries()].sort((a, b) => b[1] - a[1]);
    const [level, slot] = where[0].split(':').map(Number);
    return { kind: e.kind, item: e.item, level, slot, hits: e.hits, box: e.box };
  });
  return { slots, items };
}

// A small picture of the pack around its name, for the 3D box and the drug card.
export function cropPack(canvas, box, band) {
  const bh = Math.max(20, band.bottom - band.top);
  const x0 = Math.max(0, box.x - bh * 0.12), x1 = Math.min(canvas.width, box.x + Math.max(box.w * 1.35, bh * 0.8));
  const y0 = Math.max(band.top, box.y - bh * 0.18), y1 = Math.min(band.bottom, y0 + (x1 - x0) * 0.72);
  if (x1 - x0 < 8 || y1 - y0 < 8) return null;
  const c = document.createElement('canvas');
  const k = Math.min(1, 160 / (x1 - x0));
  c.width = Math.round((x1 - x0) * k); c.height = Math.round((y1 - y0) * k);
  c.getContext('2d').drawImage(canvas, x0, y0, x1 - x0, y1 - y0, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.85);
}

// A sign above the shelves ("Chronic Care") names the unit.
export function signName(words, shelf) {
  const top = shelf.bands[0]?.top ?? 0;
  const hs = words.map((w) => w.h).sort((a, b) => a - b), mh = hs[hs.length >> 1] || 10;
  const big = words.filter((w) => w.y + w.h <= top + 4 && w.h > mh * 2.2 && w.conf > 50 && /\p{L}{3,}/u.test(w.text));
  big.sort((a, b) => a.x - b.x);
  return big.map((w) => w.text.replace(/[^\p{L}\p{N}&' -]/gu, '')).join(' ').trim().slice(0, 40);
}

// ---------- video ----------
// A clip filmed along one shelf, left to right: a few sharp frames spread over
// it. Each frame keeps its place in the sequence so positions can be joined.
export async function videoFrames(file, { count = 6, maxW = 1600, onProgress, signal } = {}) {
  const url = URL.createObjectURL(file);
  const v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url;
  const wait = (ev, ms = 10000) => new Promise((res, rej) => {
    const done = (fn, arg) => { clearTimeout(tm); v.removeEventListener(ev, onOk); v.removeEventListener('error', onErr); signal?.removeEventListener('abort', onAb); fn(arg); };
    const onOk = () => done(res);
    const onErr = () => done(rej, new Error('unreadable'));
    const onAb = () => done(rej, new DOMException('cancelled', 'AbortError'));
    const tm = setTimeout(() => done(rej, new Error('timeout')), ms);
    if (signal?.aborted) return onAb();
    v.addEventListener(ev, onOk, { once: true });
    v.addEventListener('error', onErr, { once: true });
    signal?.addEventListener('abort', onAb, { once: true });
  });
  try {
    if (v.readyState < 1) await wait('loadedmetadata');
    if (!(v.duration > 0) || !Number.isFinite(v.duration)) throw new Error('unreadable');
    const frames = [];
    for (let i = 0; i < count; i++) {
      if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');
      const target = Math.max(0, Math.min(Math.max(0, v.duration - 0.05), (v.duration * (i + 0.5)) / count));
      if (Math.abs(v.currentTime - target) >= 0.005 || v.readyState < 2) {
        const p = wait('seeked', 8000);
        v.currentTime = target;
        await p;
      }
      frames.push(scaled(v, v.videoWidth, v.videoHeight, maxW));
      onProgress?.((i + 1) / count);
    }
    return frames;
  } finally { URL.revokeObjectURL(url); v.removeAttribute('src'); v.load(); }
}

// Reads the words on each level separately, enlarged and in high-contrast
// grey: names on coloured packs are read far better that way.
export async function readWords(canvas, shelf, recognize, { onProgress } = {}) {
  const words = [];
  const strips = shelf.bands.length > 1
    ? [{ top: 0, bottom: shelf.bands[0].top + 4 }, ...shelf.bands]
    : [{ top: 0, bottom: canvas.height }];
  for (let i = 0; i < strips.length; i++) {
    const b = strips[i], pad = 12;
    const sy = Math.max(0, b.top - pad), sh = Math.min(canvas.height, b.bottom + pad) - sy;
    if (sh < 12) continue;
    // Packs on a level come out about 330 px tall for the reader.
    const scale = Math.max(1.5, Math.min(4, 330 / sh));
    const c = document.createElement('canvas');
    c.width = Math.round(canvas.width * scale); c.height = Math.round(sh * scale);
    const x = c.getContext('2d'); x.filter = 'grayscale(1) contrast(1.4)';
    x.drawImage(canvas, 0, sy, canvas.width, sh, 0, 0, c.width, c.height);
    const ws = await recognize(c, { psm: '11' });
    words.push(...ws.map((w) => ({ ...w, x: w.x / scale, y: sy + w.y / scale, w: w.w / scale, h: w.h / scale })));
    onProgress?.((i + 1) / strips.length);
  }
  // Strips overlap a little: a word read twice is kept once.
  const out = [];
  for (const w of words) if (!out.some((o) => o.text === w.text && Math.abs(o.x - w.x) < w.w / 2 && Math.abs(o.y - w.y) < w.h)) out.push(w);
  return out;
}
