// Layout from a shelf video (7lmiq.md section 7, feature 3).
//
// A pharmacist picks a short clip of one shelf. Frames are sampled on this
// device, visible barcodes are read with the same BarcodeDetector/ZXing path as
// the camera scanner, and each recognised drug gets a suggested shelf, level
// and slot from where its code sits in the frame. Every suggestion is reviewed
// and corrected by a person before setLocation() writes anything. No frame
// leaves the device and no paid vision service is called.
import { state, byBarcode, getDrug, setLocation, setSetting, unitById, logEvent } from './store.js';
import { productCode, normCode } from './gs1.js';
import { t, drugName, unitName } from './i18n.js';
import { $, esc, toast, openModal, confirmBox } from './ui.js';
import { requirePharmacist } from './staff.js';
import { readCodesFromCanvas } from './scanner.js';

export const MAX_VIDEO_BYTES = 80 * 1024 * 1024;
export const MAX_VIDEO_SECONDS = 90;
export const SAMPLE_COUNT = 10;
const FRAME_WIDTH = 960;
const THUMB_WIDTH = 300;

// A plug-in point for a future on-device text/vision reader. Disabled by
// default: nothing here enables it, and no provider ships with the app. An
// integrator may register one and set settings.videoLayout.vision = true.
const vision = { name: 'none', analyze: null };
export function registerVisionProvider(name, analyze) {
  vision.name = String(name || 'none');
  vision.analyze = typeof analyze === 'function' ? analyze : null;
}
export const visionProvider = () => ({ name: vision.name, enabled: !!vision.analyze && state.settings?.videoLayout?.vision === true });

const fail = (code) => Object.assign(new Error(code), { code });
const clampInt = (n, lo, hi) => Math.max(lo, Math.min(hi, Math.trunc(Number(n) || 0)));

function messageFor(err) {
  const key = {
    tooBig: 'videoTooBig', tooLong: 'videoTooLong', unreadable: 'videoUnreadable', noUnit: 'videoNoUnit',
  }[err?.code];
  return t(key || 'videoReadingFailed');
}

// Top of the frame is the highest level on a shelf face. The horizontal centre
// of the code picks the slot, the vertical centre picks the level. This is a
// geometric guess, which is why the review screen exists.
export function locFromBox(box, frameW, frameH, unit) {
  const w = Math.max(1, Number(frameW) || 1), h = Math.max(1, Number(frameH) || 1);
  const cx = ((Number(box?.x) || 0) + (Number(box?.width) || 0) / 2) / w;
  const cy = ((Number(box?.y) || 0) + (Number(box?.height) || 0) / 2) / h;
  const slots = Math.max(1, Number(unit?.slots) || 1), levels = Math.max(1, Number(unit?.levels) || 1);
  return {
    unit: unit.id,
    level: clampInt(Math.floor((1 - cy) * levels), 0, levels - 1),
    slot: clampInt(Math.floor(cx * slots), 0, slots - 1),
  };
}

const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError', code: 'aborted' });
const isAbort = (err) => err?.name === 'AbortError' || err?.code === 'aborted';
function abortIf(signal) { if (signal?.aborted) throw abortError(); }

function releaseFrame(frame) {
  const canvas = frame?.canvas;
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}
function releaseFrames(frames) { for (const f of frames || []) releaseFrame(f); }

function waitFor(el, name, ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(abortError()); return; }
    let done = false;
    const cleanup = () => {
      clearTimeout(timer);
      el.removeEventListener(name, ok);
      el.removeEventListener('error', bad);
      signal?.removeEventListener('abort', onAbort);
    };
    const ok = () => { if (done) return; done = true; cleanup(); resolve(); };
    const bad = () => { if (done) return; done = true; cleanup(); reject(fail('unreadable')); };
    const onAbort = () => { if (done) return; done = true; cleanup(); reject(abortError()); };
    const timer = setTimeout(bad, ms);
    el.addEventListener(name, ok);
    el.addEventListener('error', bad);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function seekTo(video, time, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) { resolve(false); return; }
    let done = false;
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener('seeked', ok);
      signal?.removeEventListener('abort', onAbort);
    };
    const ok = () => { if (done) return; done = true; cleanup(); resolve(true); };
    const onAbort = () => { if (done) return; done = true; cleanup(); resolve(false); };
    const timer = setTimeout(() => { if (done) return; done = true; cleanup(); resolve(false); }, 2500);
    video.addEventListener('seeked', ok);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (Math.abs(video.currentTime - time) < 0.005 && video.readyState >= 2) { ok(); return; }
    try { video.currentTime = time; } catch (_) { ok(); }
  });
}

// WebM files recorded in a browser often have no duration in the header until
// the browser seeks past the end. Try the header, the seekable range, then the
// usual large-seek workaround. A 0 result makes the sampler use short steps.
async function videoDuration(video, signal) {
  abortIf(signal);
  if (Number.isFinite(video.duration) && video.duration > 0) return video.duration;
  try {
    if (video.seekable?.length) {
      const end = video.seekable.end(0);
      if (Number.isFinite(end) && end > 0) return end;
    }
  } catch (_) { /* no range yet */ }
  try {
    video.currentTime = 1e7;
    await waitFor(video, 'seeked', 1500, signal).catch((err) => { if (isAbort(err)) throw err; });
  } catch (err) { if (isAbort(err)) throw err; }
  abortIf(signal);
  if (Number.isFinite(video.duration) && video.duration > 0) return video.duration;
  try {
    if (video.seekable?.length) {
      const end = video.seekable.end(0);
      if (Number.isFinite(end) && end > 0) return end;
    }
  } catch (_) { /* ignore */ }
  return 0;
}

// Samples SAMPLE_COUNT frames across the clip. Returns small thumbnails for the
// review plus the full-size canvases used for reading. Everything stays in
// memory: shelf images can show prices and shop layout, so they are not saved.
// An AbortSignal stops the seek loop, and a failed or aborted read releases the
// full canvases it had already made.
export async function extractFrames(file, { signal } = {}) {
  abortIf(signal);
  if (!file) throw fail('unreadable');
  if (Number(file.size) > MAX_VIDEO_BYTES) throw fail('tooBig');
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.setAttribute('playsinline', '');
  video.src = url;
  let frames = [];
  let complete = false;
  try {
    await waitFor(video, 'loadedmetadata', 12000, signal);
    if (!video.videoWidth || !video.videoHeight) await waitFor(video, 'loadeddata', 6000, signal).catch((err) => { if (isAbort(err)) throw err; });
    if (!video.videoWidth || !video.videoHeight) throw fail('unreadable');
    // iOS will not draw a frame from a never-played video. A muted play/pause
    // unlocks the decoder; seeking below picks the actual frames.
    try { await video.play(); video.pause(); } catch (_) { /* desktop, or the clip is short */ }
    const duration = await videoDuration(video, signal);
    if (duration > MAX_VIDEO_SECONDS) throw fail('tooLong');
    const times = [];
    for (let i = 0; i < SAMPLE_COUNT; i++) {
      const t0 = duration > 0
        ? (duration * (i + 0.5)) / SAMPLE_COUNT
        : i * 0.2;
      times.push(Math.max(0, Math.min(t0, duration > 0 ? duration - 0.04 : t0)));
    }
    for (let i = 0; i < times.length; i++) {
      abortIf(signal);
      const seeked = await seekTo(video, times[i], signal);
      abortIf(signal);
      if (!seeked && !frames.length && i === 0) throw fail('unreadable');
      const scale = Math.min(1, FRAME_WIDTH / video.videoWidth);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
      const thumbScale = Math.min(1, THUMB_WIDTH / canvas.width);
      const thumb = document.createElement('canvas');
      thumb.width = Math.max(1, Math.round(canvas.width * thumbScale));
      thumb.height = Math.max(1, Math.round(canvas.height * thumbScale));
      thumb.getContext('2d').drawImage(canvas, 0, 0, thumb.width, thumb.height);
      frames.push({ index: i, time: times[i], canvas, thumb: thumb.toDataURL('image/jpeg', 0.62) });
    }
    complete = true;
    return frames;
  } finally {
    if (!complete) releaseFrames(frames);
    URL.revokeObjectURL(url);
    video.removeAttribute('src');
    try { video.load(); } catch (_) { /* ignore */ }
  }
}

// Runs the barcode reader over every frame. `decode` is injectable so a future
// provider can be tested without a browser; the shipped path is the scanner.
export async function analyzeClip(file, { unitId, onProgress, signal, decode = readCodesFromCanvas } = {}) {
  const unit = unitById(unitId);
  if (!unit) throw fail('noUnit');
  abortIf(signal);
  const frames = await extractFrames(file, { signal });
  const hits = new Map();
  const unknown = new Map();
  let reads = 0;

  try {
    for (let i = 0; i < frames.length; i++) {
      abortIf(signal);
      onProgress?.(i + 1, frames.length);
      let found = [];
      try { found = await decode(frames[i].canvas) || []; } catch (err) { if (isAbort(err)) throw err; found = []; }
      abortIf(signal);
      // A registered vision provider is only asked for frames the barcode reader
      // missed, and only when an integrator explicitly enabled it.
      if (!found.length && vision.analyze && state.settings?.videoLayout?.vision === true) {
        try {
          found = await vision.analyze(frames[i].canvas, { frameIndex: i }) || [];
        } catch (err) { if (isAbort(err)) throw err; found = []; }
      }
      abortIf(signal);
      const fw = frames[i].canvas.width, fh = frames[i].canvas.height;
      for (const item of found) {
        const raw = String(item?.raw ?? '').trim();
        if (!raw) continue;
        reads++;
        const drug = byBarcode(raw);
        if (!drug) {
          const key = normCode(productCode(raw));
          const rec = unknown.get(key) || { code: raw, key, frames: [] };
          if (!rec.frames.includes(i)) rec.frames.push(i);
          unknown.set(key, rec);
          continue;
        }
        const box = item.box || null;
        const cx = box ? (box.x + box.width / 2) / fw : 0.5;
        const cy = box ? (box.y + box.height / 2) / fh : 0.5;
        const central = 1 - (Math.abs(cx - 0.5) + Math.abs(cy - 0.5));
        const area = box ? (box.width * box.height) / (fw * fh) : 0;
        const score = central + Math.min(1, area) * 0.15;
        const prev = hits.get(drug.id);
        if (!prev || score > prev.score) {
          hits.set(drug.id, {
            drugId: drug.id, code: raw, frame: i, box, frameW: fw, frameH: fh,
            loc: locFromBox(box || { x: fw / 2, y: fh / 2, width: 0, height: 0 }, fw, fh, unit), score,
          });
        }
      }
      releaseFrame(frames[i]);
    }

    const list = [...hits.values()]
      .sort((a, b) => b.loc.level - a.loc.level || a.loc.slot - b.loc.slot)
      .map((h, i) => ({ ...h, n: i + 1 }));
    return {
      unitId: unit.id,
      frames: frames.map((f) => ({ index: f.index, time: f.time, thumb: f.thumb })),
      hits: list.map(({ drugId, code, frame, box, frameW, frameH, loc, n }) => ({ drugId, code, frame, box, frameW, frameH, loc, n })),
      unknown: [...unknown.values()].sort((a, b) => a.code.localeCompare(b.code)),
      reads,
      provider: visionProvider(),
    };
  } finally {
    releaseFrames(frames);
  }
}

const sameLoc = (a, b) => (!a && !b) || (!!a && !!b && a.unit === b.unit && a.level === b.level && a.slot === b.slot);

// Writes the reviewed places through setLocation, which keeps the 3D view, the
// shelf page and find-on-shelf in step. Saves the previous places first so the
// change can be undone after a reload.
export function commitPlacements(placements) {
  const clean = [];
  const seen = new Set();
  for (const p of placements || []) {
    const d = getDrug(p?.drugId);
    const u = unitById(p?.loc?.unit);
    if (!d || !u || seen.has(d.id)) continue;
    const loc = {
      unit: u.id,
      level: clampInt(p.loc.level, 0, Math.max(0, u.levels - 1)),
      slot: clampInt(p.loc.slot, 0, Math.max(0, u.slots - 1)),
    };
    if (sameLoc(d.loc, loc)) continue;
    seen.add(d.id);
    clean.push({
      drugId: d.id, loc, applied: loc,
      previous: d.loc ? { unit: d.loc.unit, level: d.loc.level, slot: d.loc.slot } : null,
    });
  }
  if (!clean.length) return { count: 0 };
  const at = new Date().toISOString();
  for (const p of clean) setLocation(p.drugId, p.loc);
  const old = state.settings.videoLayout || {};
  setSetting('videoLayout', {
    ...old,
    at,
    unitId: clean[0].loc.unit,
    count: clean.length,
    previous: clean.map((p) => ({ drugId: p.drugId, loc: p.previous, applied: p.applied })),
    undoneAt: null,
  });
  logEvent('layout', `video: ${clean.length} place${clean.length === 1 ? '' : 's'} confirmed`);
  return { count: clean.length };
}

// Puts back exactly the places that were on the shelves before the last video
// import. A drug moved by hand after that import stays where the pharmacist put
// it: its current place no longer equals the place the video wrote, so it is
// counted as skipped and reported. Returns both counts.
export function undoLastVideoLayout() {
  const rec = state.settings.videoLayout;
  if (!rec || !Array.isArray(rec.previous) || !rec.previous.length) return { restored: 0, skipped: 0 };
  let restored = 0, skipped = 0;
  for (const p of rec.previous) {
    const d = getDrug(p.drugId);
    if (!d) continue;
    if (!p.applied || !sameLoc(d.loc, p.applied)) { skipped++; continue; }
    if (p.loc) {
      const u = unitById(p.loc.unit);
      if (!u || p.loc.level < 0 || p.loc.level >= u.levels || p.loc.slot < 0 || p.loc.slot >= u.slots) { skipped++; continue; }
    }
    setLocation(d.id, p.loc ? { ...p.loc } : null);
    restored++;
  }
  setSetting('videoLayout', {
    ...rec, previous: null, undoneAt: new Date().toISOString(), skipped,
  });
  logEvent('layout', `video undo: ${restored} place${restored === 1 ? '' : 's'} restored, ${skipped} skipped`);
  return { restored, skipped };
}

// ---------- screen ----------
export async function openVideoLayout() {
  if (!(await requirePharmacist('reasonVideoLayout'))) return;

  let file = null;
  let analysis = null;
  let rows = [];
  let analysisController = null;
  const root = document.createElement('div');
  root.className = 'vl';
  const modal = openModal({
    title: t('videoTitle'), body: root, wide: true,
    onClose: () => { analysisController?.abort(); analysisController = null; },
  });

  const previousRecord = () => {
    const rec = state.settings.videoLayout;
    return rec && Array.isArray(rec.previous) && rec.previous.length ? rec : null;
  };

  const picker = () => {
    const rec = state.settings.videoLayout;
    const last = rec?.unitId && unitById(rec.unitId) ? rec.unitId : state.layout.units[0]?.id;
    const prev = previousRecord();
    root.innerHTML = `
      <p class="vl-note">${esc(t('videoIntro'))}</p>
      <div class="vl-pick">
        <div class="vl-field">
          <label for="vlFile">${esc(t('videoChoose'))}</label>
          <input id="vlFile" type="file" accept="video/*" capture="environment" />
          <small id="vlFileName">${esc(t('videoNoFile'))}</small>
        </div>
        <div class="vl-field">
          <label for="vlUnit">${esc(t('videoUnit'))}</label>
          <select id="vlUnit">${state.layout.units.map((u) => `<option value="${esc(u.id)}" ${u.id === last ? 'selected' : ''}>${esc(u.id)} · ${esc(unitName(u))}</option>`).join('')}</select>
        </div>
      </div>
      <div class="vl-status" id="vlStatus" role="status" aria-live="polite" hidden></div>
      <div class="vl-actions">
        ${prev ? `<button class="btn ghost" id="vlRestore">${esc(t('videoPrevious'))}</button>` : ''}
        <span class="spacer"></span>
        <button class="btn ghost" id="vlCancel">${esc(t('cancel'))}</button>
        <button class="btn primary" id="vlAnalyse">${esc(t('videoAnalyse'))}</button>
      </div>
      <p class="vl-fine">${esc(t('videoNoVision'))}</p>`;

    const fileEl = $('#vlFile', root), unitEl = $('#vlUnit', root);
    const status = $('#vlStatus', root), analyse = $('#vlAnalyse', root);
    fileEl.addEventListener('change', () => {
      file = fileEl.files?.[0] || null;
      $('#vlFileName', root).textContent = file ? `${file.name} · ${(file.size / 1048576).toFixed(1)} MB` : t('videoNoFile');
      status.hidden = true;
    });
    analyse.addEventListener('click', async () => {
      if (!file) { status.hidden = false; status.textContent = t('videoNoFile'); return; }
      analysisController?.abort();
      const controller = new AbortController();
      analysisController = controller;
      analyse.disabled = true;
      status.hidden = false;
      status.textContent = t('videoReading');
      try {
        analysis = await analyzeClip(file, {
          unitId: unitEl.value,
          signal: controller.signal,
          onProgress: (i, n) => {
            if (!root.isConnected || controller.signal.aborted) return;
            status.textContent = `${t('videoProgress')} ${i} / ${n}`;
          },
        });
      } catch (err) {
        if (isAbort(err) || controller.signal.aborted) {
          if (root.isConnected) { analyse.disabled = false; status.hidden = true; }
          return;
        }
        if (!root.isConnected) return;
        status.textContent = messageFor(err);
        analyse.disabled = false;
        return;
      } finally {
        if (analysisController === controller) analysisController = null;
      }
      if (!root.isConnected) return;
      rows = analysis.hits.map((h) => ({ ...h, loc: { ...h.loc } }));
      review();
    });
    $('#vlCancel', root).addEventListener('click', () => modal.close());
    $('#vlRestore', root)?.addEventListener('click', restore);
  };

  const rowHTML = (r) => {
    const d = getDrug(r.drugId);
    const u = unitById(r.loc.unit) || state.layout.units[0];
    const frame = analysis.frames[r.frame];
    if (!u || !d) return '';
    let box = '';
    if (r.box && r.frameW && r.frameH) {
      const pct = (v) => Math.max(0, Math.min(100, v));
      const left = pct((r.box.x / r.frameW) * 100), top = pct((r.box.y / r.frameH) * 100);
      const width = Math.max(2, pct((r.box.width / r.frameW) * 100)), height = Math.max(2, pct((r.box.height / r.frameH) * 100));
      box = `<span class="vl-box" style="left:${left}%;top:${top}%;width:${width}%;height:${height}%"><span class="vl-box-n">${r.n}</span></span>`;
    }
    return `<div class="vl-row" data-drug="${esc(d.id)}">
      <div class="vl-thumbwrap">
        ${frame ? `<img class="vl-thumb" src="${frame.thumb}" alt="${esc(t('videoFrame'))} ${r.frame + 1}, ${esc(t('videoBox'))} ${r.n}" />` : '<span class="vl-thumb"></span>'}
        ${box}
      </div>
      <div class="vl-drug">
        <div class="vl-title"><span class="vl-idx">${r.n}</span><b>${esc(drugName(d))}</b></div>
        <small>${esc(r.code)} · ${esc(t('videoFrame'))} ${r.frame + 1}</small>
      </div>
      <div class="vl-loc">
        <select data-loc="unit" aria-label="${esc(t('unit'))}">${state.layout.units.map((x) => `<option value="${esc(x.id)}" ${x.id === u.id ? 'selected' : ''}>${esc(x.id)}</option>`).join('')}</select>
        <select data-loc="level" aria-label="${esc(t('level'))}">${Array.from({ length: u.levels }, (_, i) => `<option value="${i}" ${i === r.loc.level ? 'selected' : ''}>${t('level')} ${i + 1}</option>`).join('')}</select>
        <select data-loc="slot" aria-label="${esc(t('slot'))}">${Array.from({ length: u.slots }, (_, i) => `<option value="${i}" ${i === r.loc.slot ? 'selected' : ''}>${t('slot')} ${i + 1}</option>`).join('')}</select>
      </div>
      <button class="btn sm ghost danger vl-drop" data-drop>${esc(t('videoDrop'))}</button>
    </div>`;
  };

  const review = () => {
    const prev = previousRecord();
    const unknown = analysis?.unknown || [];
    root.innerHTML = `
      <div class="vl-summary">
        <span><b>${rows.length}</b> ${esc(t(rows.length === 1 ? 'videoMatchOne' : 'videoMatchMany'))}</span>
        <span><b>${unknown.length}</b> ${esc(t('videoUnknowns'))}</span>
        <span><b>${analysis?.frames.length || 0}</b> ${esc(t('videoFramesRead'))}</span>
        <span class="grow"></span>
        ${prev ? `<button class="btn ghost sm" id="vlRestore">${esc(t('videoPrevious'))}</button>` : ''}
      </div>
      <p class="vl-note">${esc(t('videoHonest'))}</p>
      <div class="vl-list">${rows.length ? rows.map(rowHTML).join('') : `<div class="vl-empty">${esc(t('videoNoCodes'))}</div>`}</div>
      ${unknown.length ? `<div class="vl-unknown"><b>${esc(t('videoUnknown'))}</b><p>${esc(t('videoUnknownHint'))}</p><ul>${unknown.map((u) => `<li><code>${esc(u.code)}</code> <small>${esc(t('videoFrame'))} ${u.frames.map((i) => i + 1).join(', ')}</small></li>`).join('')}</ul></div>` : ''}
      <div class="vl-actions">
        <button class="btn ghost" id="vlBack">${esc(t('cancel'))}</button>
        <span class="spacer"></span>
        <button class="btn primary" id="vlApply" ${rows.length ? '' : 'disabled'}>${esc(t('videoApply'))} (${rows.length})</button>
      </div>
      <p class="vl-fine">${esc(t('videoManualNote'))}</p>`;

    root.onchange = (e) => {
      const rowEl = e.target.closest('.vl-row');
      if (!rowEl) return;
      const r = rows.find((x) => x.drugId === rowEl.dataset.drug);
      if (!r) return;
      const kind = e.target.dataset.loc;
      if (kind === 'unit') {
        const u = unitById(e.target.value);
        if (!u) return;
        r.loc = { unit: u.id, level: Math.min(r.loc.level, u.levels - 1), slot: Math.min(r.loc.slot, u.slots - 1) };
      } else if (kind === 'level') r.loc.level = clampInt(e.target.value, 0, (unitById(r.loc.unit)?.levels || 1) - 1);
      else if (kind === 'slot') r.loc.slot = clampInt(e.target.value, 0, (unitById(r.loc.unit)?.slots || 1) - 1);
      review();
    };
    root.onclick = (e) => {
      if (e.target.closest('[data-drop]')) {
        const rowEl = e.target.closest('.vl-row');
        rows = rows.filter((x) => x.drugId !== rowEl?.dataset.drug);
        review();
      } else if (e.target.closest('#vlApply')) apply();
      else if (e.target.closest('#vlBack')) modal.close();
      else if (e.target.closest('#vlRestore')) restore();
    };
  };

  const apply = async () => {
    if (!rows.length) return;
    const btn = $('#vlApply', root);
    if (btn) btn.disabled = true;
    if (!(await requirePharmacist('reasonVideoLayout'))) { if (btn) btn.disabled = false; return; }
    const result = commitPlacements(rows.map((r) => ({ drugId: r.drugId, loc: r.loc })));
    modal.close();
    if (!result.count) { toast(t('videoNothing'), 'warn'); return; }
    toast(`${t('videoApplied')} (${result.count})`, 'ok', 7000, () => {
      const undo = undoLastVideoLayout();
      if (undo.restored) toast(`${t('videoRestored')} (${undo.restored})`, 'info');
      if (undo.skipped) toast(`${t('videoSkipped')} (${undo.skipped})`, 'warn');
    });
  };

  const restore = async () => {
    if (!(await requirePharmacist('reasonVideoLayout'))) return;
    if (!(await confirmBox(t('videoRestoreConfirm'), t('videoRestore')))) return;
    const undo = undoLastVideoLayout();
    modal.close();
    if (undo.restored) {
      toast(`${t('videoRestored')} (${undo.restored})${undo.skipped ? `. ${t('videoSkipped')} (${undo.skipped})` : ''}`, undo.skipped ? 'warn' : 'ok');
    } else if (undo.skipped) {
      toast(`${t('videoSkipped')} (${undo.skipped})`, 'warn');
    } else {
      toast(t('videoNothing'), 'warn');
    }
  };

  picker();
}
