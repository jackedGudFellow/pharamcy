// On-device invoice reading. The default provider is Tesseract.js, vendored in
// vendor/tesseract so no photo or text leaves the pharmacy. A paid vision
// provider can be registered later; it is not included and is off by default.
//
// Nothing here is loaded on the first screen: the caller imports this module
// only when someone opens an invoice, and the engine itself is a dynamic import.

const ROOT = new URL('../vendor/tesseract/', import.meta.url);
const CORE = {
  simd: new URL('tesseract-core-simd-lstm.wasm.js', ROOT).href,
  plain: new URL('tesseract-core-lstm.wasm.js', ROOT).href,
};
const WORKER = new URL('worker.min.js', ROOT).href;
const LANG = new URL('lang', ROOT).href;
const ENGINE = new URL('tesseract.esm.min.js', ROOT).href;

// WebAssembly SIMD probe: a tiny valid module that adds two v128 values. If the
// browser rejects it, the plain core is used. This avoids Tesseract's own SIMD
// detection, which also looks for a relaxed-SIMD build this app does not ship.
function hasSimd() {
  try {
    return WebAssembly.validate(new Uint8Array([
      0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0,
      10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11,
    ]));
  } catch (_) { return false; }
}

// The local provider is the only one wired in. A future paid provider is a
// function of the same shape, registered by an owner decision; no key, endpoint
// or network call exists in this build.
const providers = new Map();
export function registerVisionProvider(fn, name = 'vision') {
  if (typeof fn === 'function') providers.set(name, fn);
}
export function visionProviderEnabled() { return providers.has('vision'); }

function initialProgress() { return { status: 'starting', progress: 0, label: '' }; }

async function prepareImage(file) {
  const bitmap = await createImageBitmap(file);
  const max = 2400;
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: false });
  // A phone photo of paper: flatten colour and lift the contrast between ink
  // and paper before the engine sees it. Engines get worse, not better, on the
  // raw flash-lit photo.
  ctx.filter = 'grayscale(1) contrast(1.35) brightness(1.05)';
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  return canvas.toDataURL('image/jpeg', 0.92);
}

let progressSink = () => {};
let progressBase = 0, progressSpan = 1;
const workers = new Map();

function engineProgress(m) {
  if (!m) return;
  const status = m.status || 'working';
  const p = Number.isFinite(m.progress) ? m.progress : 0;
  progressSink({ status, progress: progressBase + p * progressSpan, label: status });
}

async function getWorker(lang) {
  if (workers.has(lang)) return workers.get(lang);
  const promise = (async () => {
    const mod = await import(ENGINE);
    const Tesseract = mod.default || mod;
    const worker = await Tesseract.createWorker(lang, (Tesseract.OEM && Tesseract.OEM.LSTM_ONLY) || 1, {
      workerPath: WORKER,
      corePath: hasSimd() ? CORE.simd : CORE.plain,
      langPath: LANG,
      workerBlobURL: true,
      // The language files are served from this app, already gzipped. Keeping
      // Tesseract's own IndexedDB cache off avoids a second copy of 4.6 MB.
      cacheMethod: 'none',
      gzip: true,
      logger: engineProgress,
      errorHandler: (e) => { progressSink({ status: 'error', progress: 0, label: String(e?.message || e) }); },
    });
    // A table is one block of text. PSM 6 keeps each line together better than
    // the fully automatic layout analysis, which split header words.
    try {
      await worker.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });
    } catch (e) {
      await worker.terminate().catch(() => {});
      throw e;
    }
    return worker;
  })().catch((e) => { workers.delete(lang); throw e; });
  workers.set(lang, promise);
  return promise;
}

export async function terminateOcr() {
  const all = [...workers.values()];
  workers.clear();
  await Promise.all(all.map(async (p) => {
    try { const w = await p; await w.terminate(); } catch (_) { /* already gone */ }
  }));
}

async function recognizeWith(worker, dataUrl, psm, base, span) {
  progressBase = base;
  progressSpan = span;
  await worker.setParameters({ tessedit_pageseg_mode: psm, preserve_interword_spaces: '1' });
  return worker.recognize(dataUrl, {}, { text: true, tsv: true });
}

async function localProvider(file, { onProgress, signal, lang, psm = '6' } = {}) {
  progressSink = (p) => onProgress?.(p);
  const dataUrl = await prepareImage(file);
  if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');
  // An explicit language is a single pass (used by the measurement tests and
  // by anyone who knows the invoice language). The app's default is two passes:
  // the English model reads Latin rows and sale prices correctly, the combined
  // model reads Arabic names. The merge keeps the better value from each.
  if (lang) {
    progressBase = 0; progressSpan = 1;
    const worker = await getWorker(lang);
    if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');
    const result = await recognizeWith(worker, dataUrl, psm, 0, 1);
    return resultShape(result, lang);
  }
  // Tesseract treats the first language as the main one. Arabic first reads
  // the Arabic header (supplier) that 'eng+ara' turned into Latin noise, and
  // changes nothing on an English invoice (measured, tests/invoice-ocr).
  progressBase = 0; progressSpan = 0.35;
  const eng = await getWorker('eng');
  if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');
  const latin = await recognizeWith(eng, dataUrl, psm, 0, 0.35);
  if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');
  const both = await getWorker('ara+eng');
  if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');
  const arabic = await recognizeWith(both, dataUrl, psm, 0.35, 0.35);
  const base = resultShape(latin, 'eng');
  const out = { ...base, lang: 'ara+eng', alt: resultShape(arabic, 'ara+eng') };
  // An Arabic invoice gets a third pass with the Arabic model alone. It loses
  // numbers but reads the drug names the mixed models garble; only its names
  // are used (mergeInvoices). English invoices skip it.
  if (arabicLetters(out.alt.text) >= 20) {
    if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');
    const ara = await getWorker('ara');
    if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');
    out.names = resultShape(await recognizeWith(ara, dataUrl, psm, 0.7, 0.3), 'ara');
  }
  return out;
}

const arabicLetters = (s) => (String(s || '').match(/[\u0621-\u064a]/g) || []).length;
function resultShape(result, lang) {
  return {
    provider: 'local',
    text: result.data?.text || '',
    tsv: result.data?.tsv || '',
    confidence: Number(result.data?.confidence) || 0,
    lang,
  };
}

// One photo -> { provider, text, tsv, confidence }. Aborting stops between
// stages; the engine itself is terminated by the caller when the review closes.
export async function recognizeInvoice(file, opts = {}) {
  const provider = opts.provider || 'local';
  if (provider === 'local') return localProvider(file, opts);
  const fn = providers.get(provider);
  if (!fn) throw new Error(`unknown invoice reader: ${provider}`);
  return fn(file, opts);
}

export const ocrAssetBytes = 18440518;

// Any picture (shelf photos, video frames): words with their boxes, read on this
// device. psm 11 finds scattered text such as brand names on packs.
export async function recognizeCanvas(canvas, { lang = 'eng', psm = '11', onProgress } = {}) {
  progressSink = (p) => onProgress?.(p);
  progressBase = 0; progressSpan = 1;
  const worker = await getWorker(lang);
  const result = await recognizeWith(worker, canvas.toDataURL('image/png'), psm, 0, 1);
  const words = [];
  for (const line of String(result.data?.tsv || '').split('\n')) {
    const c = line.split('\t');
    if (c.length < 12 || c[0] !== '5') continue;
    const text = c[11].trim(), conf = Number(c[10]);
    if (!text || !(conf >= 0)) continue;
    words.push({ text, conf, x: +c[6], y: +c[7], w: +c[8], h: +c[9], line: `${c[2]}.${c[3]}.${c[4]}` });
  }
  return words;
}
