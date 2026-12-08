// 3D view: quality presets, the render loop and texture filtering.
// Each test guards one behaviour: the antialias switch (F-08), a single
// requestAnimationFrame chain (F-12), one anisotropy value for all textures
// (F-16) and every preset drawing a real frame.
import { test, expect } from './fixtures.mjs';

test.beforeEach(async ({ page }, info) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.stack || e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  info.errors = errors;
});
test.afterEach(async ({}, info) => {
  expect(info.errors, 'console errors').toEqual([]);
});

async function openScene(page) {
  await page.goto('/');
  await expect(page.locator('#drugGrid .drug-card').first()).toBeVisible();
  await page.locator('#findBtn').click();
  await expect(page.locator('#fullSlot canvas')).toBeAttached({ timeout: 20_000 });
  await page.waitForFunction(() => window.pharmacyScene?.drugMeshes?.size > 0);
  await page.waitForTimeout(2500); // let the intro fly-through finish
  await page.evaluate(() => window.pharmacyScene.stop());
}

test('quality changes antialias by rebuilding the renderer (F-08)', async ({ page }) => {
  await openScene(page);
  const expected = await page.evaluate(() => window.pharmacyScene.drugMeshes.size);
  const r = await page.evaluate(async ({ expected }) => {
    const sc = window.pharmacyScene;
    const aa = () => sc.renderer.getContext().getContextAttributes().antialias;
    const step = async (q) => {
      const before = { canvas: sc.renderer.domElement, camera: sc.camera.position.toArray(), target: sc.controls.target.toArray() };
      sc.setQuality(q);
      await new Promise((res) => requestAnimationFrame(res));
      return {
        q, aa: aa(), quality: sc.quality, canvasChanged: sc.renderer.domElement !== before.canvas,
        cameraMoved: sc.camera.position.toArray().some((v, i) => Math.abs(v - before.camera[i]) > 1e-6),
        targetKept: sc.controls.target.toArray().every((v, i) => Math.abs(v - before.target[i]) < 1e-6),
        drugs: sc.drugMeshes.size, inDom: document.contains(sc.renderer.domElement),
      };
    };
    sc.setQuality('normal');
    const toLow = await step('low');
    const keepLow = await step('low'); // same preset must not swap the canvas again
    const toNormal = await step('normal');
    const toHigh = await step('high');
    return { toLow, keepLow, toNormal, toHigh, expected };
  }, { expected });
  expect(r.toLow.aa, 'low has no edge smoothing').toBe(false);
  expect(r.toLow.canvasChanged, 'renderer rebuilt for low').toBe(true);
  expect(r.toLow.cameraMoved, 'camera stayed put').toBe(false);
  expect(r.toLow.targetKept, 'orbit target stayed put').toBe(true);
  expect(r.toLow.drugs, 'scene kept its stock').toBe(r.expected);
  expect(r.toLow.inDom, 'new canvas is on screen').toBe(true);
  expect(r.keepLow.canvasChanged, 'same preset reused the renderer').toBe(false);
  expect(r.toNormal.aa, 'normal smooths edges').toBe(true);
  expect(r.toNormal.canvasChanged, 'renderer rebuilt for normal').toBe(true);
  expect(r.toHigh.aa, 'high smooths edges').toBe(true);
  expect(r.toHigh.canvasChanged, 'high and normal share the antialias flag').toBe(false);
});

test('stop cancels the queued frame, so a restart never runs two loops (F-12)', async ({ page }) => {
  await openScene(page);
  const r = await page.evaluate(() => {
    const sc = window.pharmacyScene;
    sc.stop();
    const realRaf = window.requestAnimationFrame, realCancel = window.cancelAnimationFrame;
    const pending = new Map(); let id = 1;
    window.requestAnimationFrame = (cb) => { const n = id++; pending.set(n, cb); return n; };
    window.cancelAnimationFrame = (n) => { pending.delete(n); };
    try {
      sc.start();
      const afterStart = pending.size;
      sc.stop();
      const afterStop = pending.size;
      sc.start();
      sc.start(); // a second start must not queue a second chain
      const afterRestart = pending.size;
      for (let i = 0; i < 3; i++) {
        const next = pending.entries().next();
        if (next.done) break;
        pending.delete(next.value[0]);
        next.value[1](performance.now());
      }
      const afterFrames = pending.size;
      sc.stop();
      return { afterStart, afterStop, afterRestart, afterFrames };
    } finally {
      window.requestAnimationFrame = realRaf; window.cancelAnimationFrame = realCancel;
    }
  });
  expect(r.afterStart, 'one frame queued on start').toBe(1);
  expect(r.afterStop, 'stop cancels the queued frame').toBe(0);
  expect(r.afterRestart, 'restart queues one chain').toBe(1);
  expect(r.afterFrames, 'each frame queues exactly one successor').toBe(1);
});

test('one anisotropy value drives every label and scene texture (F-16)', async ({ page }) => {
  await openScene(page);
  const r = await page.evaluate(() => {
    const sc = window.pharmacyScene;
    const max = sc.renderer.capabilities.getMaxAnisotropy();
    const sample = () => {
      for (const arr of sc.drugMeshes.values()) {
        for (const mesh of arr) {
          for (const m of [].concat(mesh.material || [])) if (m.map) return m.map.anisotropy;
        }
      }
      return -1;
    };
    // Every texture the preset traversal is responsible for, including the
    // floor's roughness map (attached only from normal up) and the contact
    // shadow / sign textures that live outside the drug meshes.
    const slots = ['map', 'roughnessMap', 'metalnessMap', 'normalMap', 'emissiveMap'];
    const sceneValues = () => {
      const vals = [];
      sc.scene.traverse((o) => {
        for (const m of [].concat(o.material || [])) {
          for (const key of slots) if (m[key]) vals.push(m[key].anisotropy);
        }
      });
      return vals;
    };
    const floorMap = () => (sc.floorMat.roughnessMap ? sc.floorMat.roughnessMap.anisotropy : null);
    const read = () => ({ label: sample(), floor: floorMap(), scene: sceneValues() });
    sc.setQuality('low');
    const low = read();
    sc.setQuality('normal'); // the bug path: low detaches the floor map first
    const normal = read();
    sc.setQuality('high');
    const high = read();
    return { low, normal, high, max };
  });
  expect(r.max).toBeGreaterThanOrEqual(4);
  expect(r.low.label, 'low uses one tap').toBe(1);
  expect(r.normal.label, 'normal filters at 4').toBe(4);
  expect(r.high.label, 'high filters at 4').toBe(4);
  expect(r.low.floor, 'low detaches the floor roughness map').toBe(null);
  expect(r.normal.floor, 'floor map picks up normal filtering after low').toBe(4);
  expect(r.high.floor, 'floor map keeps high filtering').toBe(4);
  expect(Math.min(...r.low.scene), 'low: every scene texture uses one tap').toBe(1);
  expect(Math.min(...r.normal.scene), 'normal: no scene texture is left at 1').toBeGreaterThanOrEqual(4);
  expect(Math.min(...r.high.scene), 'high: no scene texture is left at 1').toBeGreaterThanOrEqual(4);
});

test('a scene that passes through low gets its floor map refiltered on the way back to normal (F-16)', async ({ page }) => {
  await openScene(page);
  const r = await page.evaluate(async () => {
    const { PharmacyScene } = await import('/js/scene3d.js');
    const main = window.pharmacyScene;
    // Build a second scene at normal so the floor roughness texture exists and
    // is cached, then take it down to low (the low traverse refilters the still
    // attached map to one tap and buildRoomDetail detaches it) and back up.
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:-3000px;top:0;width:400px;height:300px;overflow:hidden';
    document.body.appendChild(host);
    const s = new PharmacyScene(host, main.layout, {}, { quality: 'normal' });
    const normalNoise = s.noise ? s.noise.anisotropy : null;
    const normalAttached = s.floorMat.roughnessMap ? s.floorMat.roughnessMap.anisotropy : null;
    s.setQuality('low');
    const lowNoise = s.noise ? s.noise.anisotropy : null;
    const lowAttached = !!s.floorMat.roughnessMap;
    s.setQuality('normal');
    const backFloor = s.floorMat.roughnessMap ? s.floorMat.roughnessMap.anisotropy : null;
    const backNoise = s.noise ? s.noise.anisotropy : null;
    s.stop();
    s.renderer.dispose(); s.renderer.forceContextLoss?.();
    host.remove();
    return { normalNoise, normalAttached, lowNoise, lowAttached, backFloor, backNoise };
  });
  expect(r.normalNoise, 'normal initially filters the floor noise at 4').toBe(4);
  expect(r.normalAttached, 'normal attaches the roughness map').toBe(4);
  expect(r.lowNoise, 'low drops the cached noise to one tap while it is still attached').toBe(1);
  expect(r.lowAttached, 'low detaches the roughness map').toBe(false);
  expect(r.backFloor, 'returning to normal refilters the cached floor map').toBe(4);
  expect(r.backNoise, 'the cached texture itself is updated').toBe(4);
});

test('every preset draws a real frame and keeps its detail level', async ({ page }) => {
  await openScene(page);
  const results = await page.evaluate(async () => {
    const sc = window.pharmacyScene;
    const out = {};
    for (const q of ['low', 'normal', 'high']) {
      sc.setQuality(q);
      await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
      sc.renderer.render(sc.scene, sc.camera);
      const gl = sc.renderer.getContext();
      const px = new Uint8Array(4);
      gl.readPixels(Math.floor(gl.drawingBufferWidth / 2), Math.floor(gl.drawingBufferHeight / 2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      let bevels = 0, drugVerts = 0;
      for (const arr of sc.drugMeshes.values()) for (const m of arr) {
        if (m.geometry?.type === 'ExtrudeGeometry') bevels++;
        drugVerts += m.geometry?.attributes?.position?.count || 0;
      }
      out[q] = {
        calls: sc.renderer.info.render.calls, tris: sc.renderer.info.render.triangles,
        pixel: px.reduce((a, b) => a + b, 0), detail: sc.detailLevel, bevels, drugVerts,
        lights: (sc.roomDetail?.children || []).filter((c) => c.isLight).length,
        front: sc.front ? sc.front.visible : null,
        canvas: [sc.renderer.domElement.width, sc.renderer.domElement.height],
      };
    }
    return out;
  });
  for (const q of ['low', 'normal', 'high']) {
    expect(results[q].calls, `${q}: draw calls`).toBeGreaterThan(100);
    expect(results[q].tris, `${q}: triangles`).toBeGreaterThan(1000);
    expect(results[q].pixel, `${q}: canvas is not blank`).toBeGreaterThan(0);
    expect(results[q].canvas[0], `${q}: canvas has width`).toBeGreaterThan(0);
  }
  expect(results.low.detail).toBe(0);
  expect(results.normal.detail).toBe(1);
  expect(results.high.detail).toBe(2);
  expect(results.low.bevels, 'low keeps the cheap plain box').toBe(0);
  expect(results.normal.drugVerts, 'normal keeps the plain pack geometry').toBe(results.low.drugVerts);
  expect(results.high.drugVerts, 'high adds the bevel to every pack').toBeGreaterThan(results.normal.drugVerts * 1.4);
  expect(results.normal.lights, 'normal has no extra point lights').toBe(0);
  expect(results.high.lights, 'high gets its richness from geometry, not lights').toBe(0);
  expect(results.low.front, 'low keeps the base light count').toBe(false);
  expect(results.normal.front, 'normal gets the front fill').toBe(true);
  expect(results.high.front, 'high gets the front fill').toBe(true);
});
