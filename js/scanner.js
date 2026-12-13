// Barcode input: USB/Bluetooth scanners (fast keyboard bursts) and the camera.
import { openModal, esc, hasModal } from './ui.js';
import { t } from './i18n.js';
import { state } from './store.js';

// Keyboard-mode scanners send the GS1 group separator as Ctrl+]. Browsers drop it,
// so we put the real GS character into the field. Returns true if handled.
const isGS = (e) => e.ctrlKey && (e.key === ']' || e.code === 'BracketRight');
export function keepGS(e, input) {
  if (!isGS(e)) return false;
  e.preventDefault();
  input.setRangeText('\x1D', input.selectionStart, input.selectionEnd, 'end');
  return true;
}

// A reader types a whole code quickly and ends with Enter. A person types one
// key at a time. Two signals are used: a fast burst (a wedge reader) or a long,
// very even burst (a slow Bluetooth reader). A gap alone is not enough, because
// a fast typist at 40 ms and a slow reader at 120 ms overlap in raw speed.
export const SCAN_DEFAULTS = { gap: 250, minLength: 6, enter: true, prefix: '', suffix: '' };
export function scanSettings() {
  const saved = state?.settings?.scanner || {};
  const num = (v, fallback) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : fallback);
  return {
    gap: Math.max(40, Math.min(800, num(saved.gap, SCAN_DEFAULTS.gap))),
    minLength: Math.max(1, Math.min(40, num(saved.minLength, SCAN_DEFAULTS.minLength))),
    enter: saved.enter !== false,
    prefix: String(saved.prefix || ''),
    suffix: String(saved.suffix || ''),
  };
}

// Applied to every scan path, including the search boxes that read scans
// themselves, so a configured prefix or suffix never reaches byBarcode.
export const cleanCode = (raw, cfg = scanSettings()) => {
  let code = String(raw ?? '').trim();
  if (cfg.prefix && code.startsWith(cfg.prefix)) code = code.slice(cfg.prefix.length);
  if (cfg.suffix && code.endsWith(cfg.suffix)) code = code.slice(0, -cfg.suffix.length);
  return code;
};

// fast: a wedge reader, all keys within a frame or two of each other.
// steady: a slow Bluetooth reader, a long code with almost no timing jitter.
// A 40 ms human burst is neither (fast needs a 30 ms average, steady needs a
// 10 character code and an even 70-220 ms rhythm).
export function readEvidence(n, gaps, cfg = scanSettings()) {
  if (n < cfg.minLength) return { ok: false, fast: false, steady: false };
  const count = gaps.length;
  const avg = count ? gaps.reduce((a, b) => a + b, 0) / count : 0;
  const max = count ? Math.max(...gaps) : 0;
  const min = count ? Math.min(...gaps) : 0;
  const fast = count === 0 || (avg <= 30 && max <= 60);
  const steady = count >= 3 && n >= Math.max(cfg.minLength, 10) && avg >= 70 && avg <= 220 && (max - min) <= 20;
  return { ok: fast || steady, fast, steady, avg, max, min };
}

// Catches scanner bursts wherever focus happens to be. Search boxes and the
// scan-pharmacy input are marked data-scan-field: they handle Enter themselves
// so a quantity prefix or a GS1 pack is not read twice. Password fields and
// fields inside a modal are never touched: a password manager or a person
// typing into a dialog must keep their text.
export function listenForScanner(onCode) {
  let buf = '', last = 0, timer = 0, origin = null, gaps = []; // origin: { el, start }

  const reset = () => { clearTimeout(timer); timer = 0; buf = ''; last = 0; origin = null; gaps = []; };

  const strip = (o, code) => {
    if (!o || !o.el?.isConnected || typeof o.el.value !== 'string' || !code) return;
    const el = o.el;
    const from = Math.max(0, o.start - 1);
    let at = el.value.indexOf(code, from), visible = code;
    if (at < 0 && code.includes('\x1D')) {
      // The field never receives the GS character, only the visible digits.
      visible = code.replace(/\x1D/g, '');
      at = el.value.indexOf(visible, from);
    }
    if (at >= 0) el.value = el.value.slice(0, at) + el.value.slice(at + visible.length);
    else if (el.value.length > o.start) el.value = el.value.slice(0, o.start);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };

  const accept = (cfg, explicit) => {
    const e = readEvidence(buf.length, gaps, cfg);
    if (!e.ok) return null;
    // A long, very even slow code is a reader even without Enter: a 12+ digit
    // product code is what a Bluetooth reader sends. Shorter steady bursts
    // still need Enter (or the setting off), because a person can type 6-8
    // digits evenly and then pause.
    if (e.steady && !e.fast && !explicit && cfg.enter && buf.length < 12) return null;
    return e;
  };

  const finish = (e, cfg, explicit) => {
    const raw = buf, code = cleanCode(raw, cfg);
    const evidenceNow = accept(cfg, explicit);
    if (!evidenceNow) { reset(); return false; }
    const o = origin;
    reset();
    e.preventDefault();
    e.stopImmediatePropagation();
    if (o) strip(o, raw);
    onCode(code);
    return true;
  };

  window.addEventListener('keydown', (e) => {
    const cfg = scanSettings();
    const target = e.target;
    const tag = (target?.tagName || '').toLowerCase();
    const editable = tag === 'input' || tag === 'textarea' || !!target?.isContentEditable;
    if (target?.type === 'password') { reset(); return; }
    if (editable && target.dataset && 'scanField' in target.dataset) { reset(); return; }
    // A dialog owns its fields; the settings reader test has its own listener.
    if (hasModal()) { reset(); return; }
    if (e.repeat) { reset(); return; }

    // Use the event's own clock, not the moment this handler runs. When the
    // till is busy, a real reader's keys can wait in the queue and look slow
    // even though the hardware sent them a few milliseconds apart. The event
    // timestamp is when the key arrived, so a busy screen cannot split a scan.
    const stamp = Number(e.timeStamp);
    const now = Number.isFinite(stamp) && stamp > 0 ? stamp : performance.now();
    if (!buf || now - last > cfg.gap) {
      reset();
      if (editable) origin = { el: target, start: target.selectionStart ?? String(target.value ?? '').length };
    }

    if (isGS(e)) {
      buf += '\x1D'; last = now; e.preventDefault();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) { reset(); return; }

    const key = e.key || '';
    const terminator = key === 'Enter' || (cfg.suffix && cfg.suffix !== 'Enter' && key === cfg.suffix);
    // The first key starts the burst; later code keys carry the timing signal.
    // A terminator may arrive after a pause, so it is not part of that signal.
    if (buf && !terminator) gaps.push(now - last);
    last = now;

    if (terminator) {
      // The end character was typed into the field too, so strip() must see it.
      if (key !== 'Enter') buf += key;
      finish(e, cfg, true);
      return;
    }
    if (key.length === 1 && /[\x20-\x7e]/.test(key)) {
      buf += key;
      clearTimeout(timer);
      timer = setTimeout(() => {
        // A pause can end a fast reader without Enter. A steady slow reader
        // also ends on a pause only when Enter is not required in Settings.
        const accepted = accept(cfg, false);
        if (accepted) {
          const raw = buf, code = cleanCode(raw, cfg), o = origin;
          reset();
          if (o) strip(o, raw);
          onCode(code);
        } else reset();
      }, cfg.gap + 120);
      return;
    }
    if (key !== 'Shift') reset();
  });
}

let zxingLoading;
function loadZXing() {
  if (window.ZXing) return Promise.resolve(window.ZXing);
  zxingLoading ||= new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = 'vendor/zxing.min.js';
    s.onload = () => res(window.ZXing); s.onerror = (e) => { zxingLoading = null; s.remove(); rej(e); }; document.head.appendChild(s);
  });
  return zxingLoading;
}

// F-09: BarcodeDetector may exist and still not know a format (data_matrix on
// some Android builds). Ask it what it supports first, and if construction or
// the format list fails, use ZXing instead of showing a camera error.
const CAM_FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'qr_code', 'data_matrix'];
async function detectorFor() {
  if (!('BarcodeDetector' in window)) return null;
  let formats = CAM_FORMATS;
  try {
    if (typeof window.BarcodeDetector.getSupportedFormats === 'function') {
      const have = await window.BarcodeDetector.getSupportedFormats();
      if (Array.isArray(have) && have.length) formats = CAM_FORMATS.filter((f) => have.includes(f));
    }
  } catch (_) { /* older build without the static method: try the full list */ }
  if (!formats.length) return null;
  try { return new window.BarcodeDetector({ formats }); } catch (_) { return null; }
}

// Reads the codes in a still frame (a canvas from a video sample). Uses the
// same native reader as the camera, and ZXing on every frame too. The native
// detector may know the first format in a frame and not the second, or return
// one code where the frame holds two, so both readers run and their results are
// merged by raw value. A frame with no code returns an empty list; it never
// throws at the caller.
let canvasDetector;
let canvasReader;
function boxFromPoints(result) {
  const points = result?.getResultPoints?.() || [];
  const xs = [], ys = [];
  for (const p of points) {
    const x = p.getX?.() ?? p.x, y = p.getY?.() ?? p.y;
    if (Number.isFinite(x) && Number.isFinite(y)) { xs.push(x); ys.push(y); }
  }
  if (!xs.length) return null;
  return { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
}

async function nativeCodes(canvas) {
  if (canvasDetector === undefined) canvasDetector = await detectorFor();
  if (!canvasDetector) return [];
  try {
    const codes = await canvasDetector.detect(canvas);
    return (codes || []).map((c) => {
      const b = c.boundingBox;
      return { raw: String(c.rawValue ?? '').trim(), box: b ? { x: b.x, y: b.y, width: b.width, height: b.height } : null, engine: 'barcode-detector' };
    }).filter((c) => c.raw);
  } catch (_) { return []; }
}

async function zxingCode(canvas) {
  try {
    const ZX = await loadZXing();
    canvasReader ||= new ZX.BrowserMultiFormatReader();
    const img = new Image();
    img.src = canvas.toDataURL('image/png');
    if (img.decode) await img.decode();
    else await new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
    const result = await canvasReader.decodeFromImageElement(img);
    const raw = String(result?.getText?.() ?? '').trim();
    return raw ? [{ raw, box: boxFromPoints(result), engine: 'zxing' }] : [];
  } catch (_) { return []; }
}

export async function readCodesFromCanvas(canvas) {
  if (!canvas) return [];
  const [native, zxing] = await Promise.all([nativeCodes(canvas), zxingCode(canvas)]);
  const out = [];
  const seen = new Set();
  for (const c of [...native, ...zxing]) {
    if (seen.has(c.raw)) continue;
    seen.add(c.raw);
    out.push(c);
  }
  return out;
}

// Opens a camera dialog. In continuous mode it keeps scanning and reports each
// new code (ignoring repeats within 1.5s); otherwise it closes on first read.
export function openCameraScanner(onCode, { continuous = false, title } = {}) {
  const body = document.createElement('div');
  body.innerHTML = `<div class="cam-box"><video playsinline muted></video><div class="cam-frame"></div><div class="cam-line"></div></div><div class="cam-msg">${esc(t('pointCamera'))}</div>`;
  const video = body.querySelector('video'), msg = body.querySelector('.cam-msg');
  let stream, raf, reader, stopped = false, lastCode = '', lastAt = 0;

  const stop = () => {
    stopped = true; cancelAnimationFrame(raf);
    try { reader?.reset(); } catch (_) { /* ignore */ }
    stream?.getTracks().forEach((tr) => tr.stop());
  };
  const modal = openModal({ title: title || t('camera'), body, onClose: stop });

  const found = (code) => {
    const now = performance.now();
    if (code === lastCode && now - lastAt < 1500) return;
    lastCode = code; lastAt = now;
    if (navigator.vibrate) navigator.vibrate(40);
    msg.textContent = `${t('scanned')}: ${code}`;
    onCode(code);
    if (!continuous) modal.close();
  };

  (async () => {
    try {
      const det = await detectorFor();
      if (stopped) return;
      if (det) {
        body.dataset.camEngine = 'barcode-detector';
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (stopped) return stop();
        video.srcObject = stream; await video.play();
        const tick = async () => {
          if (stopped) return;
          try { const codes = await det.detect(video); if (codes[0]) found(codes[0].rawValue); } catch (_) { /* frame not ready */ }
          raf = requestAnimationFrame(tick);
        };
        tick();
      } else {
        body.dataset.camEngine = 'zxing';
        const ZX = await loadZXing();
        if (stopped) return;
        reader = new ZX.BrowserMultiFormatReader();
        await reader.decodeFromVideoDevice(null, video, (res) => { if (res && !stopped) found(res.getText()); });
        if (stopped) stop();
      }
    } catch (err) {
      msg.textContent = t('cameraError');
      body.querySelector('.cam-line')?.remove();
    }
  })();
  return modal;
}
