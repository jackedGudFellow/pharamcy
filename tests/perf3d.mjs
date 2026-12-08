// Frame-time measurement for the 3D pharmacy.
//
// Drives the real app in headless Chromium, forces one quality preset at a
// time, and renders a fixed 10 s camera orbit in every frame while recording
// frame gaps, per-frame render cost (render + a 1 px read-back that waits for
// the GPU), draw calls and triangles. Also saves one overview and one close-up
// screenshot per preset. The same script runs against main and against the
// branch under test.
//
//   node perf3d.mjs --url http://127.0.0.1:4173 --label main --out <dir>
//
// Options: --seconds 10, --dpr 1, --presets low,normal,high
import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const url = arg('url', 'http://127.0.0.1:4173');
const label = arg('label', 'run');
const outDir = arg('out', '.');
const seconds = Number(arg('seconds', '10'));
const warmup = Number(arg('warmup', '1.5'));
const dpr = Number(arg('dpr', '1'));
const presets = arg('presets', 'low,normal,high').split(',');

await mkdir(outDir, { recursive: true });

const browser = await chromium.launch({
  headless: true,
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'],
});
const context = await browser.newContext({
  viewport: { width: 1366, height: 800 },
  deviceScaleFactor: dpr,
  serviceWorkers: 'block',
});
await context.route('**/js/cloud-config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: "export const CLOUD = { url: '', key: '' };" }));
const page = await context.newPage();
const consoleErrors = [];
page.on('pageerror', (e) => consoleErrors.push(String(e.message || e)));
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });

await page.goto(url, { waitUntil: 'load' });
await page.locator('#drugGrid .drug-card').first().waitFor({ timeout: 30_000 });
await page.locator('#findBtn').click();
await page.locator('#fullSlot canvas').waitFor({ timeout: 30_000 });
await page.waitForFunction(() => window.pharmacyScene && window.pharmacyScene.drugMeshes?.size > 0, null, { timeout: 30_000 });
await page.waitForTimeout(3200); // let the intro fly-to finish

const gpu = await page.evaluate(() => {
  const sc = window.pharmacyScene;
  const gl = sc.renderer.getContext();
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  return {
    renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
    webgl2: !!sc.renderer.capabilities.isWebGL2,
    maxAnisotropy: sc.renderer.capabilities.getMaxAnisotropy(),
    devicePixelRatio: window.devicePixelRatio,
    size: [sc.renderer.domElement.width, sc.renderer.domElement.height],
  };
});

const results = {};
for (const preset of presets) {
  const r = await page.evaluate(async ({ preset, seconds, warmup }) => {
    const sc = window.pharmacyScene;
    sc.stop();
    sc.setQuality(preset);
    await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    const gl = sc.renderer.getContext();
    const px = new Uint8Array(4);
    // Warm-up: shader compiles and the first-use GPU allocations happen on the
    // first draws after a preset rebuild. Force them before timing, then let the
    // collector settle, otherwise one 1-2 s stall lands inside the sample.
    sc.camera.position.set(0, 8.8, 12.5); sc.camera.lookAt(0, 0.6, -1.2);
    for (let i = 0; i < 40; i++) { sc.renderer.render(sc.scene, sc.camera); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); }
    await new Promise((res) => setTimeout(res, 300));
    const gaps = [];
    const stamps = [];
    const costs = [];
    const calls = [];
    const tris = [];
    const start = performance.now();
    let last = start;
    const data = await new Promise((done) => {
      function frame(now) {
        const t = (now - start) / 1000;
        const a = t * 0.6;
        sc.camera.position.set(Math.sin(a) * 7.5, 3.3 + Math.sin(t * 0.8) * 0.5, Math.cos(a) * 7.5);
        sc.camera.lookAt(0, 1.1, -2);
        const r0 = performance.now();
        sc.renderer.render(sc.scene, sc.camera);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); // wait for the GPU
        const r1 = performance.now();
        costs.push(r1 - r0);
        gaps.push(now - last); stamps.push(now - start);
        last = now;
        calls.push(sc.renderer.info.render.calls);
        tris.push(sc.renderer.info.render.triangles);
        if (t < seconds) requestAnimationFrame(frame); else done({ preset, gaps, stamps, costs, calls, tris });
      }
      requestAnimationFrame(frame);
    });
    // Two stills per preset: the home view and a close-up of cabinets A/B/C.
    const shot = (pos, target) => {
      sc.camera.position.copy(pos);
      sc.controls.target.copy(target);
      sc.camera.lookAt(target);
      sc.renderer.shadowMap.needsUpdate = true;
      sc.renderer.render(sc.scene, sc.camera);
      return sc.renderer.domElement.toDataURL('image/png');
    };
    const home = shot(sc.home.pos.clone(), sc.home.target.clone());
    const closePos = sc.home.pos.clone().set(0, 1.75, -3.35);
    const closeTarget = sc.home.target.clone().set(0, 1.25, -5.9);
    const close = shot(closePos, closeTarget);
    return {
      ...data, home, close,
      aa: sc.renderer.getContext().getContextAttributes().antialias,
      pixelRatio: sc.renderer.getPixelRatio(),
      detail: sc.detailLevel,
      canvas: [sc.renderer.domElement.width, sc.renderer.domElement.height],
    };
  }, { preset, seconds, warmup });

  const kept = r.gaps.map((_, i) => i).filter((i) => r.stamps[i] > warmup * 1000);
  const pick = (a) => kept.map((i) => a[i]);
  const gaps = pick(r.gaps).sort((a, b) => a - b);
  const costs = pick(r.costs).sort((a, b) => a - b);
  const mean = (a) => a.reduce((s, x) => s + x, 0) / Math.max(1, a.length);
  const pct = (a, p) => a[Math.min(a.length - 1, Math.floor(a.length * p))] || 0;
  const summary = {
    preset,
    frames: gaps.length,
    fps: +(1000 / mean(gaps)).toFixed(1),
    avgFrameMs: +mean(gaps).toFixed(2),
    p99FrameMs: +pct(gaps, 0.99).toFixed(2),
    low1Fps: +(1000 / pct(gaps, 0.99)).toFixed(1),
    avgRenderMs: +mean(costs).toFixed(2),
    minRenderMs: +costs[0].toFixed(2),
    p95RenderMs: +pct(costs, 0.95).toFixed(2),
    calls: Math.round(mean(pick(r.calls))),
    triangles: Math.round(mean(pick(r.tris))),
    warmup,
    framesDrawn: r.gaps.length,
    aa: r.aa,
    pixelRatio: r.pixelRatio,
    detail: r.detail,
    canvas: r.canvas,
  };
  results[preset] = summary;
  await writeFile(join(outDir, `${label}-${preset}-overview.png`), Buffer.from(r.home.split(',')[1], 'base64'));
  await writeFile(join(outDir, `${label}-${preset}-closeup.png`), Buffer.from(r.close.split(',')[1], 'base64'));
  console.log(JSON.stringify(summary));
}

const report = { label, url, gpu, dpr, seconds, consoleErrors: [...new Set(consoleErrors)], results };
await writeFile(join(outDir, `${label}-perf.json`), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ gpu }, null, 2));
await browser.close();
