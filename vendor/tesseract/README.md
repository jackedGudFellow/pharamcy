# Vendored invoice reader

Tesseract.js 7.0.0, tesseract.js-core 6.1.2 and the English/Arabic `4.0.0_best_int`
language data. Copied from the npm packages, not fetched at runtime.

- `LICENSE-tesseract.js.md` is the Tesseract.js licence (Apache 2.0).
- `LICENSE-tesseract.js-core.txt` is the core licence (Apache 2.0).
- The language data packages are MIT; see their upstream `naptha/tessdata` repository.

Total 18,440,518 bytes. The app loads this folder only when an invoice is
opened; it is not part of the first screen or the service worker install list.
