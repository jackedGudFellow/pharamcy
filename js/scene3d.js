// The virtual pharmacy: room, shelves, fridge, counter and every drug placed
// in its slot. Supports search fly-to, slot highlighting, walking paths,
// a sales heatmap and a slot-picking mode used by "Scan pharmacy".
import * as THREE from '../vendor/three.module.js';
import { OrbitControls } from '../vendor/OrbitControls.js';
import { makeDrugMesh, packageWidth, invalidateTextures, PACKAGE_SIZE, onTextureChange, setTextureAnisotropy, setPackageDetail, textureAnisotropy } from './packages3d.js';
import { shelfColor } from './themes.js';

const HEIGHT = { shelf: 2.1, gondola: 1.45, fridge: 2.0, cabinet: 2.55 };
const DEPTH = { shelf: 0.45, gondola: 0.5, fridge: 0.7, cabinet: 0.42 };
// Cabinets (like a real pharmacy wall unit): closed doors at the bottom, shelves above.
const BASE = { cabinet: 0.68 };
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const keyOf = (l) => `${l.unit}-${l.level}-${l.slot}`;
const FOCUS_ANIM_MS = 6000; // how long the found-drug highlight pulses before holding still

function canvasTex(w, h, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = textureAnisotropy(); return t;
}

// Greyscale noise for roughness: breaks up the flat plastic/laminate look
// without a photo texture. Not colour data, so it must stay linear.
function noiseTex(size = 128, contrast = 0.5) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const ctx = c.getContext('2d'); const img = ctx.createImageData(size, size);
  let seed = 1337; // fixed, so every run and every screenshot sees the same look
  for (let i = 0; i < img.data.length; i += 4) {
    seed = (seed * 16807) % 2147483647;
    const v = 128 + ((seed / 2147483647) - 0.5) * 255 * contrast;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = textureAnisotropy();
  return t;
}

// ---------- 3D quality ----------
// Low: no shadows, no edge smoothing, 1 pixel per screen pixel (till PCs
// without a graphics card). Normal: shadows, smoothing, up to 1.5x pixels.
// High: soft shadows, smoothing, up to 2x pixels and the extra display details.
// Edge smoothing cannot be changed on a live renderer, so the renderer is
// rebuilt when a preset changes it (F-08). 'auto' picks from the graphics
// hardware and steps down by itself if the view runs slowly.
export const QUALITY = {
  low: { antialias: false, maxDpr: 1, shadows: false, shadowSize: 512, soft: false, aniso: 1, detail: 0 },
  normal: { antialias: true, maxDpr: 1.5, shadows: true, shadowSize: 1024, soft: false, aniso: 4, detail: 1 },
  high: { antialias: true, maxDpr: 2, shadows: true, shadowSize: 2048, soft: true, aniso: 4, detail: 2 },
};
const LOWER = { high: 'normal', normal: 'low' };
export function detectQuality() {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) return 'low';
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER)).toLowerCase();
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    if (/swiftshader|llvmpipe|softpipe|software|basic render/.test(name)) return 'low';   // no graphics card in use
    if (/nvidia|geforce|quadro|rtx|radeon rx|radeon pro|apple m\d|apple gpu/.test(name)) return 'high';
    return 'normal';                                                                    // integrated graphics, phones, tablets
  } catch (_) { return 'normal'; }
}

// Bakes meshes (with their transforms, relative to the first common parent) into
// one geometry with one draw group per material. All copies of a drug then draw
// in ~3 calls instead of 3-17 calls per copy.
const _nm = new THREE.Matrix3(), _v = new THREE.Vector3();
function mergeMeshes(roots, opts = {}) {
  const items = [];
  for (const r of roots) { if (!r.parent) r.updateMatrixWorld(true); r.traverse((o) => { if (o.isMesh) items.push(o); }); }
  if (!items.length) return null;
  const rel = opts.relativeTo; // optional parent whose space the result lives in
  const inv = rel ? new THREE.Matrix4().copy(rel.matrixWorld).invert() : null;
  let count = 0; for (const o of items) count += o.geometry.attributes.position.count;
  const pos = new Float32Array(count * 3), nor = new Float32Array(count * 3), uv = new Float32Array(count * 2);
  const buckets = new Map(); // material -> vertex indices
  const m4 = new THREE.Matrix4();
  let off = 0;
  for (const o of items) {
    const g = o.geometry, P = g.attributes.position, N = g.attributes.normal, U = g.attributes.uv;
    m4.copy(o.matrixWorld); if (inv) m4.premultiply(inv);
    _nm.getNormalMatrix(m4);
    for (let i = 0; i < P.count; i++) {
      const j = off + i;
      _v.fromBufferAttribute(P, i).applyMatrix4(m4); pos[j * 3] = _v.x; pos[j * 3 + 1] = _v.y; pos[j * 3 + 2] = _v.z;
      if (N) { _v.fromBufferAttribute(N, i).applyMatrix3(_nm).normalize(); nor[j * 3] = _v.x; nor[j * 3 + 1] = _v.y; nor[j * 3 + 2] = _v.z; }
      if (U) { uv[j * 2] = U.getX(i); uv[j * 2 + 1] = U.getY(i); }
    }
    const idx = g.index ? g.index.array : null, total = idx ? idx.length : P.count;
    const mats = [].concat(o.material);
    const groups = Array.isArray(o.material) && g.groups.length ? g.groups : [{ start: 0, count: total, materialIndex: 0 }];
    for (const gr of groups) {
      const mat = mats[gr.materialIndex]; if (!mat) continue;
      let list = buckets.get(mat); if (!list) buckets.set(mat, (list = []));
      const end = Math.min(total, gr.start + gr.count);
      for (let k = gr.start; k < end; k++) list.push((idx ? idx[k] : k) + off);
    }
    off += P.count;
  }
  const geo = new THREE.BufferGeometry(), materials = [];
  let n = 0; for (const list of buckets.values()) n += list.length;
  const index = count > 65535 ? new Uint32Array(n) : new Uint16Array(n);
  let at = 0;
  for (const [mat, list] of buckets) { geo.addGroup(at, list.length, materials.length); materials.push(mat); index.set(list, at); at += list.length; }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  geo.computeBoundingSphere(); geo.computeBoundingBox();
  if (opts.disposeSources) for (const o of items) o.geometry.dispose();
  return new THREE.Mesh(geo, materials.length === 1 ? materials[0] : materials);
}

// Frees an object's GPU resources; shared pack materials/textures are kept.
function disposeObject(root) {
  root.traverse((o) => {
    if (!o.isMesh && !o.isLineSegments) return;
    o.geometry?.dispose();
    for (const m of [].concat(o.material)) if (m && !m.userData?.shared) { m.map?.dispose?.(); m.dispose(); }
  });
}

export class PharmacyScene {
  constructor(container, layout, cb = {}, opts = {}) {
    this.el = container; this.layout = layout; this.cb = cb;
    this.unitGroups = new Map(); this.slotBoxes = new Map(); this.drugMeshes = new Map();
    this.bouncing = []; this.tween = null; this.running = false; this.scanMode = false;
    this.lang = 'en'; this.dark = false;
    // Frames are only drawn when something changed (dirty) or is moving.
    this.dirty = true; this.shadowsDirty = true; this.frameTimes = []; this.lastFrame = 0; this.lastDowngrade = 0;
    this.qualitySetting = opts.quality || 'auto';
    this.quality = this.qualitySetting === 'auto' ? detectQuality() : this.qualitySetting;
    if (!QUALITY[this.quality]) this.quality = 'normal';
    this.detailLevel = -1; this.raf = 0; this.noise = null;

    const r = this.renderer = this.newRenderer(QUALITY[this.quality].antialias);
    this.aa = !!QUALITY[this.quality].antialias;
    container.appendChild(r.domElement);
    onTextureChange(() => { this.dirty = true; });

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(48, 1, 0.05, 120);
    this.home = { pos: new THREE.Vector3(0, 8.8, 12.5), target: new THREE.Vector3(0, 0.6, -1.2) };
    this.camera.position.set(0, 22, 26);
    this.controls = new OrbitControls(this.camera, r.domElement);
    Object.assign(this.controls, { enableDamping: true, dampingFactor: 0.08, maxPolarAngle: Math.PI / 2.08, minDistance: 0.6, maxDistance: 30 });
    this.controls.target.copy(this.home.target);
    this.controls.addEventListener('change', () => { this.dirty = true; });

    this.buildLights(); this.applyQuality(this.quality, true);
    this.buildRoom(); this.buildRoomDetail(); this.buildUnits(); this.buildMarker();
    this.drugsGroup = new THREE.Group(); this.scene.add(this.drugsGroup);
    this.pathGroup = new THREE.Group(); this.scene.add(this.pathGroup);
    this.heatGroup = new THREE.Group(); this.heatGroup.visible = false; this.scene.add(this.heatGroup);
    this.setTheme(false, '#d6ebe4');

    this.raycaster = new THREE.Raycaster(); this.pointer = new THREE.Vector2();
    this.bindPointer();
    this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(container);
    this.resize();
    this.clock = new THREE.Clock();
    this.loop = this.loop.bind(this);
    this.introDone = false;
  }

  // ---------- quality ----------
  newRenderer(antialias) {
    const r = new THREE.WebGLRenderer({ antialias: !!antialias, powerPreference: 'high-performance' });
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 1.05;
    r.shadowMap.autoUpdate = false; // shadows only change when the shelves do
    return r;
  }

  // F-08: a WebGL context's antialias flag is fixed at creation, so a preset
  // that changes it gets a new renderer, canvas and controls. Camera, theme and
  // scene stay where they are.
  recreateRenderer() {
    const old = this.renderer;
    const target = this.controls?.target.clone(), enabled = this.controls?.enabled;
    this.controls?.dispose();
    const r = this.renderer = this.newRenderer(QUALITY[this.quality].antialias);
    // Keep the canvas where the old one was, so overlays keep their order.
    if (old.domElement.parentNode) old.domElement.parentNode.replaceChild(r.domElement, old.domElement);
    else this.el.appendChild(r.domElement);
    old.dispose(); old.forceContextLoss?.();
    this.controls = new OrbitControls(this.camera, r.domElement);
    Object.assign(this.controls, { enableDamping: true, dampingFactor: 0.08, maxPolarAngle: Math.PI / 2.08, minDistance: 0.6, maxDistance: 30 });
    if (target) this.controls.target.copy(target);
    if (enabled === false) this.controls.enabled = false;
    this.controls.update();
    this.controls.addEventListener('change', () => { this.dirty = true; });
    this.bindPointer();
    this.shadowsDirty = true; this.dirty = true;
  }

  // Pixel density, shadows, texture filtering and the amount of display detail
  // change together; edge smoothing swaps the renderer (see recreateRenderer).
  applyQuality(q, initial = false) {
    const Q = QUALITY[q] || QUALITY.normal; this.quality = q;
    if (!initial && Q.antialias !== this.aa) { this.aa = !!Q.antialias; this.recreateRenderer(); }
    const r = this.renderer;
    r.setPixelRatio(Math.min(devicePixelRatio, Q.maxDpr));
    const shadowModeChanged = r.shadowMap.enabled !== Q.shadows || (Q.shadows && (r.shadowMap.type === THREE.PCFSoftShadowMap) !== Q.soft);
    r.shadowMap.enabled = Q.shadows;
    r.shadowMap.type = Q.soft ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    this.sun.castShadow = Q.shadows;
    if (this.sun.shadow.mapSize.x !== Q.shadowSize) { this.sun.shadow.mapSize.set(Q.shadowSize, Q.shadowSize); this.sun.shadow.map?.dispose(); this.sun.shadow.map = null; }
    // One anisotropy value for every texture in the scene (F-16).
    const aniso = Math.min(Q.aniso, r.capabilities.getMaxAnisotropy());
    setTextureAnisotropy(aniso);
    this.scene.traverse((o) => {
      for (const m of [].concat(o.material || [])) {
        for (const key of ['map', 'roughnessMap', 'metalnessMap', 'normalMap', 'emissiveMap']) if (m[key]) m[key].anisotropy = aniso;
      }
    });
    // Detail meshes are rebuilt only when the preset changes their level.
    const level = Q.detail ?? 1;
    if (level !== this.detailLevel) {
      this.detailLevel = level;
      setPackageDetail(level);
      if (!initial) { this.rebuildUnits(); this.buildRoomDetail(); }
    }
    // The front fill is detail, not base lighting: low keeps exactly the light
    // count it had before this feature, normal/high get the extra bounce.
    if (this.front) this.front.visible = level >= 1;
    // Materials compile differently with or without shadows.
    if (!initial && shadowModeChanged) this.scene.traverse((o) => { if (o.material) [].concat(o.material).forEach((m) => { m.needsUpdate = true; }); });
    this.shadowsDirty = true; this.dirty = true;
    if (!initial) this.resize();
  }
  setQuality(setting) {
    this.qualitySetting = setting || 'auto';
    this.applyQuality(this.qualitySetting === 'auto' ? detectQuality() : this.qualitySetting);
  }
  // Called after each drawn frame: on 'auto', step down a level if frames keep
  // taking longer than ~45 ms (under ~22 fps) while something is moving.
  trackFrame(now) {
    const gap = now - this.lastFrame; this.lastFrame = now;
    if (this.qualitySetting !== 'auto' || gap > 250) return; // only consecutive frames
    const ft = this.frameTimes; ft.push(gap); if (ft.length > 45) ft.shift();
    if (ft.length < 45 || now - this.lastDowngrade < 4000 || !LOWER[this.quality]) return;
    const avg = ft.reduce((a, b) => a + b, 0) / ft.length;
    if (avg > 45) { this.lastDowngrade = now; this.frameTimes = []; this.applyQuality(LOWER[this.quality]); this.cb.onQuality?.(this.quality); }
  }

  // ---------- construction ----------
  buildLights() {
    this.hemi = new THREE.HemisphereLight('#f8fbff', '#b4bdc9', 1.25); this.scene.add(this.hemi);
    const sun = this.sun = new THREE.DirectionalLight('#fff5e9', 2.0);
    sun.position.set(6, 14, 9); sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    Object.assign(sun.shadow.camera, { left: -11, right: 11, top: 9, bottom: -9, near: 1, far: 40 });
    sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.02;
    this.scene.add(sun);
    const fill = new THREE.DirectionalLight('#dcebff', 0.55); fill.position.set(-8, 6, -4); this.scene.add(fill);
    // A low front fill keeps the shelf faces from going black when the camera
    // looks straight at them. applyQuality shows it for detail >= 1 only, so the
    // low preset pays for no extra light.
    const front = this.front = new THREE.DirectionalLight('#eef6ff', 0.28);
    front.position.set(2, 5, 9); front.visible = false; this.scene.add(front);
  }

  buildRoom() {
    const { width: W, depth: D } = this.layout.room;
    const floorTex = canvasTex(512, 512, (c, w, h) => {
      const tile = w / 2;
      c.fillStyle = '#cfd5de'; c.fillRect(0, 0, w, h); // grout
      for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) {
        const x = i * tile + 4, y = j * tile + 4, s = tile - 8;
        c.fillStyle = (i + j) % 2 ? '#f0f2f6' : '#e9ecf1'; c.fillRect(x, y, s, s);
        const g = c.createLinearGradient(x, y, x, y + s * 0.22);
        g.addColorStop(0, 'rgba(255,255,255,0.5)'); g.addColorStop(1, 'rgba(255,255,255,0)');
        c.fillStyle = g; c.fillRect(x, y, s, s * 0.22);
        c.fillStyle = 'rgba(15,23,42,0.045)'; c.fillRect(x, y + s - 2, s, 2);
      }
    });
    floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping; floorTex.repeat.set(W / 2, D / 2);
    this.floorMat = new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.46, metalness: 0.02 });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(W, D), this.floorMat);
    floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; this.scene.add(floor);

    this.wallMat = new THREE.MeshStandardMaterial({ color: '#f7f8fa', roughness: 0.9 });
    const wall = (w, h, x, z, ry) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.15), this.wallMat); m.position.set(x, h / 2, z); m.rotation.y = ry; m.receiveShadow = true; this.scene.add(m); return m; };
    wall(W, 3.2, 0, -D / 2, 0);
    wall(D, 3.2, -W / 2, 0, Math.PI / 2);
    wall(D, 3.2, W / 2, 0, Math.PI / 2);
    // Low front walls framing the entrance.
    wall(W / 2 - 1.4, 0.55, -(W / 4 + 0.7), D / 2, 0);
    wall(W / 2 - 1.4, 0.55, W / 4 + 0.7, D / 2, 0);
    // Skirting accent strip.
    const skirt = new THREE.Mesh(new THREE.BoxGeometry(W, 0.12, 0.02), new THREE.MeshStandardMaterial({ color: '#10b981', roughness: 0.5 }));
    skirt.position.set(0, 0.06, -D / 2 + 0.085); this.scene.add(skirt);

    // Green pharmacy cross above the back shelves.
    const crossMat = new THREE.MeshStandardMaterial({ color: '#22c55e', emissive: '#16a34a', emissiveIntensity: 1.4 });
    const cross = new THREE.Group();
    cross.add(new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.26, 0.06), crossMat));
    cross.add(new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.8, 0.06), crossMat));
    cross.position.set(-6.8, 2.65, -D / 2 + 0.1); this.scene.add(cross); this.cross = cross;

    // Entrance mat.
    const mat = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 1.1), new THREE.MeshStandardMaterial({ color: '#334155', roughness: 1 }));
    mat.rotation.x = -Math.PI / 2; mat.position.set(0, 0.005, D / 2 - 0.7); mat.receiveShadow = true; this.scene.add(mat);

    // Counter with register and scanner.
    const c = this.layout.counter;
    const counter = new THREE.Group(); counter.position.set(c.x, 0, c.z);
    const body = new THREE.Mesh(new THREE.BoxGeometry(c.width, 1.0, c.depth), new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.55 }));
    body.position.y = 0.5; body.castShadow = body.receiveShadow = true; counter.add(body);
    const top = new THREE.Mesh(new THREE.BoxGeometry(c.width + 0.1, 0.05, c.depth + 0.12), new THREE.MeshStandardMaterial({ color: '#0f766e', roughness: 0.24, metalness: 0.08 }));
    top.position.y = 1.02; top.castShadow = true; counter.add(top);
    const front = new THREE.Mesh(new THREE.BoxGeometry(c.width - 0.4, 0.5, 0.01), new THREE.MeshStandardMaterial({ color: '#10b981', emissive: '#059669', emissiveIntensity: 0.25 }));
    front.position.set(0, 0.55, c.depth / 2 + 0.006); counter.add(front);
    // Recessed dark kick at the floor line. Basic material: no light reaches
    // this low, and a lit black would read as a hole.
    const kick = new THREE.Mesh(new THREE.BoxGeometry(c.width - 0.3, 0.11, 0.03), new THREE.MeshBasicMaterial({ color: '#3a4453' }));
    kick.position.set(0, 0.055, c.depth / 2 + 0.015); counter.add(kick);
    const bezel = new THREE.Mesh(new THREE.BoxGeometry(0.47, 0.33, 0.02), new THREE.MeshStandardMaterial({ color: '#0b1220', roughness: 0.45 }));
    bezel.position.set(1.4, 1.27, -0.125); bezel.rotation.x = -0.15; counter.add(bezel);
    const screen = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.28, 0.03), new THREE.MeshStandardMaterial({ color: '#111827', emissive: '#38bdf8', emissiveIntensity: 0.35, roughness: 0.25 }));
    screen.position.set(1.4, 1.27, -0.1); screen.rotation.x = -0.15; counter.add(screen);
    const stand = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.06, 0.2, 12), new THREE.MeshStandardMaterial({ color: '#374151' }));
    stand.position.set(1.4, 1.12, -0.12); counter.add(stand);
    const scanner = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.16, 0.06), new THREE.MeshStandardMaterial({ color: '#1f2937' }));
    scanner.position.set(0.9, 1.13, 0.05); scanner.rotation.x = 0.4; counter.add(scanner);
    this.scanLight = new THREE.Mesh(new THREE.PlaneGeometry(0.05, 0.01), new THREE.MeshBasicMaterial({ color: '#ef4444' }));
    this.scanLight.position.set(0.9, 1.06, 0.09); this.scanLight.rotation.x = -1.2; counter.add(this.scanLight);
    this.scene.add(counter);
    this.counterGroup = counter;
  }

  // Extra display detail for normal and high quality. It lives in its own
  // group so a preset change can rebuild it without touching the shelves.
  buildRoomDetail() {
    if (this.roomDetail) { this.scene.remove(this.roomDetail); disposeObject(this.roomDetail); this.roomDetail = null; }
    const level = this.detailLevel;
    this.floorMat.roughnessMap = level >= 1 ? this.floorNoise() : null;
    this.floorMat.needsUpdate = true;
    if (level < 1) { this.dirty = true; return; }
    const g = this.roomDetail = new THREE.Group(); this.scene.add(g);

    // Soft contact shadow under every unit and the counter: grounds the boxes
    // on the floor without a second shadow map. Each plane sits at a slightly
    // different height so neighbouring soft blobs cannot z-fight where they overlap.
    const shadowTex = canvasTex(128, 128, (c, w, h) => {
      const rg = c.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
      rg.addColorStop(0, 'rgba(255,255,255,0.9)'); rg.addColorStop(0.6, 'rgba(255,255,255,0.42)'); rg.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = rg; c.fillRect(0, 0, w, h);
    });
    const shadowMat = new THREE.MeshBasicMaterial({ map: shadowTex, color: '#0b1220', transparent: true, opacity: 0.36, depthWrite: false });
    let shadowIndex = 0;
    const addShadow = (x, z, w, d, rot = 0) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), shadowMat);
      m.rotation.x = -Math.PI / 2; m.rotation.z = rot;
      m.position.set(x, 0.004 + shadowIndex++ * 0.0006, z); g.add(m);
    };
    for (const u of this.layout.units) addShadow(u.x, u.z, u.width + 1.0, (DEPTH[u.type] || 0.45) + 1.3, u.rot || 0);
    addShadow(this.layout.counter.x, this.layout.counter.z, this.layout.counter.width + 1.2, this.layout.counter.depth + 1.4);

    // No extra lights: the warmth comes from the sun/fill tint and materials.
    // Two point lights were tried for high and cost ~4 ms per frame on this GPU
    // (and produced specular speckle on the floor), so high keeps geometry only.
    this.dirty = true;
  }

  floorNoise() {
    if (!this.noise) {
      this.noise = noiseTex(64, 0.32);
      this.noise.repeat.set(this.layout.room.width / 2, this.layout.room.depth / 2);
    }
    // The texture outlives preset switches, and low detaches it from the floor
    // material, so the scene traverse in applyQuality never reaches it while it
    // is detached. Re-apply the current preset's filtering each time it is used
    // (F-16), including a re-upload when the value changed.
    const aniso = textureAnisotropy();
    if (this.noise.anisotropy !== aniso) {
      this.noise.anisotropy = aniso;
      this.noise.needsUpdate = true;
    }
    return this.noise;
  }

  unitDims(u) {
    const H = HEIGHT[u.type] || 2.1, Dp = DEPTH[u.type] || 0.45, base = BASE[u.type] || 0;
    const levelH = (H - base - 0.25) / u.levels;
    const slotW = (u.width - 0.12) / u.slots;
    return { H, Dp, levelH, slotW, base };
  }

  // Local (unit-space) position of a slot's floor point.
  slotLocal(u, level, slot) {
    const { levelH, slotW, base } = this.unitDims(u);
    return new THREE.Vector3(-u.width / 2 + 0.06 + slotW * (slot + 0.5), base + 0.12 + level * levelH + 0.02, 0.0);
  }

  slotWorld(loc) {
    const g = this.unitGroups.get(loc.unit); const u = this.unit(loc.unit);
    if (!g || !u) return null;
    g.updateMatrixWorld();
    return this.slotLocal(u, loc.level, loc.slot).applyMatrix4(g.matrixWorld);
  }

  unit(id) { return this.layout.units.find((u) => u.id === id); }
  unitNormal(u) { return new THREE.Vector3(Math.sin(u.rot), 0, Math.cos(u.rot)); }

  buildUnits() {
    const slotGeo = new THREE.BoxGeometry(1, 1, 1);
    const fine = this.detailLevel >= 1, rich = this.detailLevel >= 2;
    this.trimMat ||= new THREE.MeshStandardMaterial({ color: '#c8ced7', metalness: 0.55, roughness: 0.3 });
    this.ledMat ||= new THREE.MeshStandardMaterial({ color: '#fff8e8', emissive: '#ffe9c2', emissiveIntensity: 1.1, roughness: 0.6 });
    this.trimMat.userData.shared = true; this.ledMat.userData.shared = true;
    this.slotMat?.dispose();
    this.slotMat = new THREE.MeshBasicMaterial({ color: '#22c55e', transparent: true, opacity: 0.0, depthWrite: false });
    for (const u of this.layout.units) {
      const g = new THREE.Group(); g.position.set(u.x, 0, u.z); g.rotation.y = u.rot; g.userData.unit = u.id;
      const { H, Dp, levelH, slotW, base } = this.unitDims(u);
      const isFridge = u.type === 'fridge', isCab = u.type === 'cabinet';
      const frameMat = new THREE.MeshStandardMaterial({ color: isFridge ? '#f1f5f9' : '#ffffff', roughness: fine ? 0.42 : 0.5 });
      const backMat = new THREE.MeshStandardMaterial({ color: isFridge ? '#e2e8f0' : '#f3f4f6', roughness: 0.8 });
      // Fixed parts are collected and merged at the end (one draw per material).
      const parts = [];
      const add = (geo, m, x, y, z) => { const mesh = new THREE.Mesh(geo, m); mesh.position.set(x, y, z); mesh.castShadow = mesh.receiveShadow = true; parts.push(mesh); return mesh; };
      add(new THREE.BoxGeometry(u.width, H, 0.04), backMat, 0, H / 2, -Dp / 2 + 0.02);
      add(new THREE.BoxGeometry(0.05, H, Dp), frameMat, -u.width / 2 + 0.025, H / 2, 0);
      add(new THREE.BoxGeometry(0.05, H, Dp), frameMat, u.width / 2 - 0.025, H / 2, 0);
      add(new THREE.BoxGeometry(u.width, 0.05, Dp), frameMat, 0, H - 0.025, 0);
      if (isCab) {
        // Blue lower doors with white knobs, like the photo.
        const doorMat = new THREE.MeshStandardMaterial({ color: this.col(u), roughness: fine ? 0.38 : 0.45 });
        const knobMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.3 });
        const dw = (u.width - 0.1) / 2;
        for (const sx of [-1, 1]) {
          add(new THREE.BoxGeometry(dw - 0.012, base - 0.1, 0.03), doorMat, sx * (dw / 2 + 0.003), 0.08 + (base - 0.1) / 2, Dp / 2 - 0.01);
          const k = add(new THREE.SphereGeometry(0.022, 14, 10), knobMat, sx * 0.07, base - 0.17, Dp / 2 + 0.015); k.castShadow = false;
        }
        add(new THREE.BoxGeometry(u.width, 0.08, Dp), frameMat, 0, 0.04, 0);
        add(new THREE.BoxGeometry(u.width - 0.1, 0.04, Dp - 0.02), frameMat, 0, base, 0);
        // Thin blue strips down both back edges, as in the photo.
        const stripMat = new THREE.MeshStandardMaterial({ color: this.col(u), roughness: 0.6 });
        for (const sx of [-1, 1]) add(new THREE.BoxGeometry(0.07, H - base - 0.1, 0.01), stripMat, sx * (u.width / 2 - 0.085), base + (H - base) / 2, -Dp / 2 + 0.045);
      } else {
        add(new THREE.BoxGeometry(u.width, 0.1, Dp), new THREE.MeshStandardMaterial({ color: this.col(u), roughness: 0.5 }), 0, 0.05, 0);
      }
      const glassMat = new THREE.MeshPhysicalMaterial({ color: '#e0f2fe', transparent: true, opacity: 0.35, roughness: 0.05, depthWrite: false });
      const boardMat = new THREE.MeshStandardMaterial({ color: isFridge ? '#cbd5e1' : '#fafafa', roughness: fine ? 0.38 : 0.35, transparent: isFridge, opacity: isFridge ? 0.85 : 1 });
      const edgeMat = new THREE.MeshStandardMaterial({ color: this.col(u), roughness: 0.38 });
      for (let l = 0; l < u.levels; l++) {
        const y = base + 0.12 + l * levelH;
        const glass = isCab && l >= u.levels - (u.glass || 0);
        if (l > 0) {
          add(new THREE.BoxGeometry(u.width - 0.1, glass ? 0.012 : 0.025, Dp - 0.04), glass ? glassMat : boardMat, 0, y, 0).castShadow = !glass;
          // Aluminium lip on the shelf front edge (normal and high).
          if (fine && !glass) add(new THREE.BoxGeometry(u.width - 0.08, 0.028, 0.016), this.trimMat, 0, y, (Dp - 0.04) / 2 + 0.008);
          // Warm LED line under the board (high only).
          if (rich && !glass) { const led = add(new THREE.BoxGeometry(u.width - 0.24, 0.006, 0.006), this.ledMat, 0, y - 0.026, (Dp - 0.04) / 2 - 0.03); led.castShadow = false; }
        }
        if (!isCab) add(new THREE.BoxGeometry(u.width - 0.1, 0.035, 0.012), edgeMat, 0, y - 0.005, Dp / 2 - 0.01); // price rail
        for (let s = 0; s < u.slots; s++) {
          const p = this.slotLocal(u, l, s);
          const box = new THREE.Mesh(slotGeo, this.slotMat.clone());
          box.scale.set(slotW - 0.03, levelH - 0.06, Dp - 0.06);
          box.position.set(p.x, p.y + (levelH - 0.06) / 2, 0);
          box.userData.loc = { unit: u.id, level: l, slot: s };
          box.visible = false;
          g.add(box); this.slotBoxes.set(keyOf(box.userData.loc), box);
        }
      }
      if (isFridge) {
        const glass = new THREE.Mesh(new THREE.BoxGeometry(u.width - 0.08, H - 0.2, 0.02), new THREE.MeshPhysicalMaterial({ color: '#e0f2fe', transparent: true, opacity: 0.18, roughness: 0.05, metalness: 0, depthWrite: false }));
        glass.position.set(0, H / 2, Dp / 2 + 0.01); g.add(glass); g.userData.glass = glass;
        const handle = add(new THREE.BoxGeometry(0.03, 0.6, 0.04), new THREE.MeshStandardMaterial({ color: '#94a3b8', metalness: 0.6, roughness: 0.28 }), u.width / 2 - 0.12, H / 2, Dp / 2 + 0.04);
        handle.castShadow = false;
        const glow = new THREE.PointLight('#bae6fd', 1.2, 2.2); glow.position.set(0, H - 0.2, 0.1); g.add(glow);
        add(new THREE.BoxGeometry(u.width, 0.15, Dp), new THREE.MeshStandardMaterial({ color: '#334155' }), 0, H + 0.075, 0);
      }
      // Header sign.
      const sign = new THREE.Mesh(new THREE.PlaneGeometry(Math.min(u.width, 3.2), 0.34), new THREE.MeshBasicMaterial({ transparent: true }));
      sign.position.set(0, H + (isFridge ? 0.34 : 0.24), Dp / 2 - 0.05); g.add(sign); g.userData.sign = sign;
      for (const cast of [true, false]) {
        const merged = mergeMeshes(parts.filter((p) => p.castShadow === cast), { disposeSources: true });
        if (merged) { merged.castShadow = cast; merged.receiveShadow = true; g.add(merged); }
      }
      this.scene.add(g); this.unitGroups.set(u.id, g);
    }
    this.updateSigns();
    this.shadowsDirty = true; this.dirty = true;
  }

  updateSigns() {
    for (const u of this.layout.units) {
      const sign = this.unitGroups.get(u.id).userData.sign;
      const label = this.lang === 'ar' ? u.nameAr : u.name;
      const tex = canvasTex(1024, 110, (c, w, h) => {
        c.fillStyle = this.col(u); c.beginPath(); c.roundRect(4, 4, w - 8, h - 8, 26); c.fill();
        c.fillStyle = 'rgba(255,255,255,0.95)'; c.beginPath(); c.roundRect(16, 16, 78, h - 32, 18); c.fill();
        c.fillStyle = this.col(u); c.font = '800 60px "Segoe UI", sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(u.id, 55, h / 2 + 3);
        c.fillStyle = '#fff'; c.textAlign = 'left'; let s = 52;
        do { c.font = `700 ${s}px "Segoe UI", "Noto Sans Arabic", Tahoma, sans-serif`; s -= 2; } while (c.measureText(label).width > w - 150 && s > 20);
        c.fillText(label, 120, h / 2 + 3);
      });
      sign.material.map?.dispose(); sign.material.map = tex; sign.material.needsUpdate = true;
    }
    this.dirty = true;
  }

  buildMarker() {
    const m = this.marker = new THREE.Group(); m.visible = false;
    this.markerBox = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: '#22d3ee', transparent: true, opacity: 0.25, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.markerEdges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), new THREE.LineBasicMaterial({ color: '#22d3ee' }));
    m.add(this.markerBox, this.markerEdges);
    const cone = this.beacon = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.22, 20), new THREE.MeshStandardMaterial({ color: '#06b6d4', emissive: '#06b6d4', emissiveIntensity: 0.8 }));
    cone.rotation.x = Math.PI; this.scene.add(cone); cone.visible = false;
    this.markerLight = new THREE.PointLight('#67e8f9', 0, 1.6); m.add(this.markerLight);
    this.scene.add(m);
  }

  // Rebuild all shelves after the layout changes (drugs are placed again).
  rebuildUnits(layout) {
    if (layout) this.layout = layout;
    for (const g of this.unitGroups.values()) { this.scene.remove(g); disposeObject(g); }
    this.unitGroups.clear(); this.slotBoxes.clear(); this.drugMeshes.clear();
    this.buildUnits();
    if (this.drugs) this.setDrugs(this.drugs);
    if (this.scanMode) this.setScanMode(true);
    if (this.editSel && !this.unitGroups.has(this.editSel)) this.selectUnit(null); else if (this.editSel) this.selectUnit(this.editSel);
  }

  // Camera that faces a group of units head-on (the cabinets by default), framed to fit.
  frontView(ids, opts = {}) {
    let units = this.layout.units.filter((u) => (ids ? ids.includes(u.id) : u.type === 'cabinet'));
    if (!units.length) return { pos: this.home.pos.clone(), target: this.home.target.clone() };
    const fov0 = opts.fov || this.camera.fov, aspect = opts.aspect || this.camera.aspect;
    const n = this.unitNormal(units[0]);
    const tan = new THREE.Vector3(-n.z, 0, n.x);
    const c = new THREE.Vector3();
    units.forEach((u) => c.add(new THREE.Vector3(u.x, 0, u.z))); c.divideScalar(units.length);
    let span = 0;
    units.forEach((u) => { span = Math.max(span, Math.abs(new THREE.Vector3(u.x, 0, u.z).sub(c).dot(tan)) + u.width / 2); });
    const H = Math.max(...units.map((u) => this.unitDims(u).H));
    // The header sign stands above the cabinet (H + ~0.45), and the search/tool buttons float over the
    // top of the view, so frame the sign too and leave a little extra room above it.
    const top = H + 0.5;
    const half = Math.max(top * 0.6, (span * 1.08) / Math.max(aspect, 0.42)); // half-height the view must show
    let dist = half / Math.tan(THREE.MathUtils.degToRad(fov0) / 2);
    // Stop in front of any other shelf standing between the camera and these units,
    // and widen the view instead so they still fit.
    const ids0 = new Set(units.map((u) => u.id));
    let clear = Infinity;
    for (const o of this.layout.units) {
      if (ids0.has(o.id)) continue;
      const v = new THREE.Vector3(o.x, 0, o.z).sub(c);
      const along = v.dot(n), across = Math.abs(v.dot(tan));
      if (along > 0.3 && across < span + o.width / 2) clear = Math.min(clear, along - this.unitDims(o).Dp / 2 - 0.35);
    }
    let fov = fov0;
    if (dist > clear && clear > 1) { dist = clear; fov = Math.min(aspect < 1 ? 100 : 80, THREE.MathUtils.radToDeg(2 * Math.atan(half / dist))); }
    const ty = top * 0.5 + half * 0.06;
    const target = c.clone().setY(ty);
    return { pos: target.clone().add(n.clone().multiplyScalar(dist)).setY(ty + H * 0.05), target, fov };
  }

  // Small still picture of a view (for the shelf thumbnail in the side menu).
  snapshot(view, w = 400, h = 260) {
    const r = this.renderer, cam = this.camera;
    const size = r.getSize(new THREE.Vector2());
    const saved = { pos: cam.position.clone(), q: cam.quaternion.clone(), aspect: cam.aspect, fov: cam.fov, view: cam.view && { ...cam.view } };
    const hidden = [this.marker, this.beacon, this.pathGroup, this.heatGroup, this.selBox].filter(Boolean).map((o) => [o, o.visible]);
    hidden.forEach(([o]) => (o.visible = false));
    r.setSize(w, h, false);
    if (this.shadowsDirty) { r.shadowMap.needsUpdate = true; this.shadowsDirty = false; }
    const v = view || this.frontView(null, { fov: 40, aspect: w / h });
    cam.clearViewOffset(); cam.aspect = w / h; cam.fov = v.fov || 40; cam.updateProjectionMatrix();
    cam.position.copy(v.pos); cam.lookAt(v.target);
    r.render(this.scene, cam);
    const url = r.domElement.toDataURL('image/jpeg', 0.85);
    hidden.forEach(([o, vis]) => (o.visible = vis));
    cam.position.copy(saved.pos); cam.quaternion.copy(saved.q); cam.fov = saved.fov;
    r.setSize(size.x, size.y, false); this.resize();
    if (!this.running) cam.updateProjectionMatrix();
    this.dirty = true;
    return url;
  }

  // ---------- layout editing ----------
  setEditMode(on) {
    this.editMode = on; this.dirty = true;
    if (!on) this.selectUnit(null);
    this.clearFocus();
  }
  selectUnit(id) {
    this.editSel = id; this.dirty = true;
    if (this.selBox) { this.scene.remove(this.selBox); this.selBox.geometry.dispose(); this.selBox.material?.dispose(); this.selBox = null; }
    const g = id && this.unitGroups.get(id);
    if (g) { this.selBox = new THREE.BoxHelper(g, 0x06b6d4); this.selBox.material.depthTest = false; this.selBox.renderOrder = 10; this.scene.add(this.selBox); }
  }
  unitAt(e) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects([...this.unitGroups.values()], true);
    for (const h of hits) { let o = h.object; while (o && !o.userData.unit) o = o.parent; if (o) return o.userData.unit; }
    return null;
  }
  floorPoint(e) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const p = new THREE.Vector3();
    return this.raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), p) ? p : null;
  }

  // ---------- walk-through ----------
  // Walks the camera at eye height from the entrance to the drug, then looks at it.
  // opts.onProgress({ step, steps, left }) runs as the walk advances (left is
  // metres still to walk); opts.onArrive() once facing the shelf. Returns the
  // route: total metres and the turn-by-turn steps (see routeSteps).
  walkTo(loc, opts = {}) {
    if (this.free) this.stopFreeWalk();
    const sw = this.slotWorld(loc);
    if (!sw) return { total: 0, steps: [] };
    const pts = this.pathPoints(loc).map((p) => p.clone().setY(1.55));
    const target = sw.clone().add(new THREE.Vector3(0, 0.12, 0));
    this.clearFocus(); this.focusSlot(loc, { fly: false, path: true });
    const legs = [];
    for (let i = 0; i < pts.length - 1; i++) legs.push({ a: pts[i], b: pts[i + 1], len: pts[i].distanceTo(pts[i + 1]) });
    const total = legs.reduce((x, l) => x + l.len, 0);
    const steps = this.routeSteps(pts, target);
    this.walk = { legs, i: 0, s: 0, target, look: (pts[1] || target).clone(), speed: 2.6, total, steps, loc, opts };
    this.tween = null; this.controls.enabled = false;
    this.camera.position.copy(pts[0]);
    this.camera.lookAt(this.walk.look);
    opts.onProgress?.({ step: 0, steps, left: total });
    this.dirty = true;
    return { total, steps };
  }
  get guiding() { return !!this.walk; }
  // Jump to the end of the walk: standing in front of the shelf, facing the slot.
  skipWalk() {
    const w = this.walk; if (!w) return;
    const last = w.legs.at(-1);
    if (last) this.camera.position.copy(last.b);
    w.i = w.legs.length; w.turn = 1;
    w.look.copy(w.target); this.camera.lookAt(w.target);
    this.finishWalk();
  }
  finishWalk() {
    const w = this.walk; if (!w) return;
    this.controls.target.copy(w.target); this.walk = null; this.controls.enabled = true; this.dirty = true;
    w.opts.onProgress?.({ step: w.steps.length - 1, steps: w.steps, left: 0 });
    w.opts.onArrive?.();
  }
  stopWalk() { if (this.walk) { this.walk = null; this.controls.enabled = true; this.dirty = true; } }
  walkTick(dt) {
    const w = this.walk; if (!w) return;
    const leg = w.legs[w.i];
    if (!leg) { // final turn towards the shelf
      w.turn = Math.min(1, (w.turn || 0) + dt * 1.2);
      w.look.lerp(w.target, ease(w.turn) * 0.2 + 0.05);
      this.camera.lookAt(w.look);
      if (w.turn >= 1) this.finishWalk();
      return;
    }
    w.s += dt * w.speed;
    const k = Math.min(1, w.s / Math.max(leg.len, 0.01));
    this.camera.position.lerpVectors(leg.a, leg.b, k);
    const next = w.legs[w.i + 1] ? w.legs[w.i + 1].b : w.target;
    const aim = k > 0.75 ? leg.b.clone().lerp(next, (k - 0.75) * 4) : leg.b;
    w.look.lerp(aim, 0.08); this.camera.lookAt(w.look);
    if (w.opts.onProgress) {
      const done = w.legs.slice(0, w.i).reduce((x, l) => x + l.len, 0) + leg.len * k;
      const step = w.steps.findLastIndex((st) => st.leg <= w.i) ;
      w.opts.onProgress({ step: Math.max(0, step), steps: w.steps, left: Math.max(0, w.total - done) });
    }
    if (k >= 1) { w.i++; w.s = 0; }
  }

  // Turn-by-turn directions for a route: one step per leg, saying which way to
  // turn at its start, and at the end which side the shelf is on.
  // { leg, turn: 'start'|'left'|'right'|'straight', metres } … { leg, turn: 'arrive', side: 'left'|'right'|'ahead' }
  routeSteps(pts, target) {
    const dir = (a, b) => { const d = new THREE.Vector2(b.x - a.x, b.z - a.z); return d.lengthSq() ? d.normalize() : d; };
    const side = (d1, d2) => {
      const cross = d1.x * d2.y - d1.y * d2.x, dot = d1.dot(d2);
      if (dot > 0.94) return 'straight';
      return cross > 0 ? 'right' : 'left';   // facing −z, +x is on the right
    };
    const steps = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const metres = pts[i].distanceTo(pts[i + 1]);
      if (metres < 0.05) continue;
      const turn = i === 0 ? 'start' : side(dir(pts[i - 1], pts[i]), dir(pts[i], pts[i + 1]));
      // Two legs in the same direction read as one.
      const prev = steps.at(-1);
      if (prev && turn === 'straight') { prev.metres += metres; continue; }
      steps.push({ leg: i, turn, metres });
    }
    const n = pts.length, last = n > 1 ? dir(pts[n - 2], pts[n - 1]) : new THREE.Vector2(0, -1);
    const toShelf = dir(pts[n - 1], target);
    const s2 = side(last, toShelf);
    steps.push({ leg: n - 1, turn: 'arrive', side: s2 === 'straight' ? 'ahead' : s2 });
    return steps;
  }

  // ---------- free walk (first person) ----------
  // Enter at the door at eye height and move with WASD / arrows or the on-screen
  // joystick; drag to look around. Shelves, the counter and walls block movement.
  startFreeWalk(nearUnit) {
    if (this.free) this.stopFreeWalk();
    this.stopWalk(); this.tween = null; this.clearFocus();
    const E = this.layout.entrance;
    this.free = { yaw: 0, pitch: -0.08, keys: new Set(), joy: { x: 0, y: 0 }, bob: 0, near: undefined };
    this.camera.position.set(E.x, 1.6, Math.min(E.z - 1.0, this.layout.room.depth / 2 - 0.5));
    // Optionally start standing in front of a shelf, facing it.
    const u = nearUnit && this.unit(nearUnit);
    if (u) {
      const n = this.unitNormal(u);
      for (const dist of [1.3, 1.7, 1.0, 2.2]) {
        const x = u.x + n.x * dist, z = u.z + n.z * dist;
        if (!this.blocked(x, z)) { this.camera.position.set(x, 1.6, z); this.free.yaw = Math.atan2(n.x, n.z); this.free.pitch = -0.12; break; }
      }
    }
    this.controls.enabled = false;
    this.applyLook();
    const CODE_MAP = { KeyW: 'w', KeyA: 'a', KeyS: 's', KeyD: 'd', KeyQ: 'q', KeyE: 'e', ShiftLeft: 'shift', ShiftRight: 'shift', ArrowUp: 'arrowup', ArrowDown: 'arrowdown', ArrowLeft: 'arrowleft', ArrowRight: 'arrowright' };
    this.onKey = (e) => {
      if (!this.free || /input|textarea|select/i.test(e.target.tagName || '') || e.ctrlKey || e.metaKey || e.altKey) return;
      const k = CODE_MAP[e.code] || e.key.toLowerCase();
      if (!['w', 'a', 's', 'd', 'q', 'e', 'shift', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) return;
      e.preventDefault(); e.stopPropagation();
      if (e.type === 'keydown') this.free.keys.add(k); else this.free.keys.delete(k);
    };
    this.onBlur = () => this.free?.keys.clear();
    window.addEventListener('keydown', this.onKey, true); window.addEventListener('keyup', this.onKey, true); window.addEventListener('blur', this.onBlur);
  }
  stopFreeWalk() {
    if (!this.free) return;
    this.controls.target.copy(this.camera.position).add(this.lookDir().multiplyScalar(2.5));
    this.camera.position.y = 1.6;
    this.free = null; this.controls.enabled = true; this.lookDrag = null;
    window.removeEventListener('keydown', this.onKey, true); window.removeEventListener('keyup', this.onKey, true); window.removeEventListener('blur', this.onBlur);
  }
  get walking() { return !!this.free; }
  lookDir() {
    const { yaw, pitch } = this.free;
    return new THREE.Vector3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
  }
  applyLook() { this.camera.lookAt(this.camera.position.clone().add(this.lookDir())); }
  freeLook(dx, dy) {
    const f = this.free; if (!f) return;
    f.yaw += dx * 0.0042; f.pitch = Math.max(-1.1, Math.min(0.9, f.pitch - dy * 0.0042));
  }
  // Joystick input in -1..1 (x = strafe right, y = forward).
  setJoystick(x, y) { if (this.free) this.free.joy = { x, y }; }

  // True if a person (radius 0.28 m) can't stand at x, z.
  blocked(x, z) {
    const r = 0.28, { width: W, depth: D } = this.layout.room;
    if (Math.abs(x) > W / 2 - 0.3 || z < -D / 2 + 0.3 || z > D / 2 - 0.25) return true;
    const inRect = (cx, cz, rot, hw, hd) => {
      const dx = x - cx, dz = z - cz, c = Math.cos(rot), s = Math.sin(rot);
      return Math.abs(dx * c - dz * s) < hw && Math.abs(dx * s + dz * c) < hd;
    };
    const c = this.layout.counter;
    if (inRect(c.x, c.z, 0, c.width / 2 + r, c.depth / 2 + r)) return true;
    return this.layout.units.some((u) => inRect(u.x, u.z, u.rot || 0, u.width / 2 + r, DEPTH[u.type] / 2 + r));
  }

  freeTick(dt) {
    const f = this.free; if (!f) return;
    const k = f.keys, on = (...a) => (a.some((x) => k.has(x)) ? 1 : 0);
    let fwd = on('w', 'arrowup') - on('s', 'arrowdown') + f.joy.y;
    let side = on('d') - on('a') + f.joy.x;
    f.yaw += (on('arrowleft', 'q') - on('arrowright', 'e')) * dt * 1.9;
    const len = Math.hypot(fwd, side); if (len > 1) { fwd /= len; side /= len; }
    const speed = k.has('shift') ? 3.4 : 1.9, sn = Math.sin(f.yaw), cs = Math.cos(f.yaw);
    const dx = (-sn * fwd + cs * side) * speed * dt, dz = (-cs * fwd - sn * side) * speed * dt;
    const p = this.camera.position;
    if (dx && !this.blocked(p.x + dx, p.z)) p.x += dx;
    if (dz && !this.blocked(p.x, p.z + dz)) p.z += dz;
    const moving = Math.min(1, len);
    f.bob += dt * 9 * moving;
    p.y = 1.6 + Math.sin(f.bob) * 0.022 * moving;
    this.applyLook();
    // Tell the UI which shelf is right in front of us.
    let best = null, bestD = 2.6;
    for (const u of this.layout.units) {
      const n = this.unitNormal(u), fx = u.x + n.x * 0.6, fz = u.z + n.z * 0.6;
      const d = Math.hypot(p.x - fx, p.z - fz) - u.width / 2;
      const facing = (fx - p.x) * -sn + (fz - p.z) * -cs; // positive if ahead of us
      if (d < bestD && facing > -0.3) { bestD = d; best = u.id; }
    }
    if (best !== f.near) { f.near = best; this.cb.onNearUnit?.(best); }
  }

  // ---------- drugs on shelves ----------
  setDrugs(drugs) {
    this.drugs = drugs;
    this.drugMeshes.clear();
    const bySlot = new Map();
    for (const d of drugs) {
      if (!d.loc || !this.unit(d.loc.unit)) continue;
      const k = keyOf(d.loc); if (!bySlot.has(k)) bySlot.set(k, []); bySlot.get(k).push(d);
    }
    for (const [k, list] of bySlot) {
      const loc = list[0].loc; const u = this.unit(loc.unit); const g = this.unitGroups.get(u.id);
      if (loc.level >= u.levels || loc.slot >= u.slots) continue;
      const { slotW, levelH } = this.unitDims(u);
      const base = this.slotLocal(u, loc.level, loc.slot);
      const sub = (slotW - 0.04) / list.length;
      list.forEach((d, i) => {
        const cx = base.x - (slotW - 0.04) / 2 + sub * (i + 0.5);
        const lying = d.form === 'pen';
        const k = u.type === 'cabinet' ? 0.62 : 1; // real-size boxes in the wall cabinets
        const pw = (lying ? 0.19 : packageWidth(d.form)) * k + 0.012;
        const fit = Math.max(1, Math.floor(sub / pw));
        // Flat boxes stack up like real shelves; bottles and tubes stand in a row.
        const ph = (PACKAGE_SIZE[d.form] || PACKAGE_SIZE.box)[1] * k + 0.004;
        const stack = ['box', 'blister'].includes(d.form || 'box') ? Math.max(1, Math.min(3, Math.floor((levelH - 0.06) / ph))) : 1;
        const cols = lying ? 3 : Math.min(fit, 3);
        const n = d.qty > 0 ? Math.min(d.qty, cols * stack) : 1;
        const usedCols = Math.min(cols, n);
        const copies = [];
        for (let c = 0; c < n; c++) {
          const mesh = makeDrugMesh(d, { ghost: d.qty <= 0, scale: k });
          const col = c % usedCols, row = Math.floor(c / usedCols);
          if (lying) { mesh.rotation.z = Math.PI / 2; mesh.position.set(cx + 0.095 * k, base.y + 0.015 * k, -0.12 + c * 0.07); }
          else mesh.position.set(cx + (col - (usedCols - 1) / 2) * pw, base.y + row * ph, stack > 1 ? 0.03 : 0.04 - (c % 2) * 0.03);
          mesh.rotation.y += (Math.sin((d.id.charCodeAt(1) + c) * 12.9) * 0.05);
          copies.push(mesh); // positions are in unit space
        }
        // All copies of this drug become one mesh (one draw per material).
        const merged = mergeMeshes(copies, { disposeSources: true });
        if (!merged) return;
        merged.castShadow = false; merged.receiveShadow = d.qty > 0;
        Object.assign(merged.userData, { drugId: d.id, isDrug: true, baseY: 0, copies: n });
        g.add(merged);
        this.drugMeshes.set(d.id, [merged]);
      });
    }
    this.cleanupOld();
    if (this.heatGroup.visible) this.buildHeatmap(this.heatData);
    this.dirty = true;
  }

  cleanupOld() {
    // Remove meshes from previous builds that are no longer referenced.
    const live = new Set(); for (const arr of this.drugMeshes.values()) arr.forEach((m) => live.add(m));
    for (const g of this.unitGroups.values()) {
      for (const child of [...g.children]) if (child.userData.isDrug && !live.has(child)) { g.remove(child); disposeObject(child); }
    }
  }

  refreshDrug(drug) { if (drug) invalidateTextures(drug.id); }

  // ---------- focus / fly-to ----------
  flyTo(pos, target, dur = 1.3) {
    this.tween = { p0: this.camera.position.clone(), t0: this.controls.target.clone(), p1: pos, t1: target, start: performance.now(), dur: dur * 1000 };
    this.controls.enabled = false;
  }

  resetView() { this.flyTo(this.home.pos.clone(), this.home.target.clone(), 1.1); this.clearFocus(); }

  focusSlot(loc, { color = '#22d3ee', fly = true, path = true } = {}) {
    if (this.fovOverride) this.setFov(0);
    const u = this.unit(loc.unit); if (!u) return;
    const g = this.unitGroups.get(u.id);
    const { levelH, slotW, Dp } = this.unitDims(u);
    const p = this.slotWorld(loc); const n = this.unitNormal(u);
    const center = p.clone().add(new THREE.Vector3(0, (levelH - 0.06) / 2, 0));
    this.marker.position.copy(center); this.marker.rotation.y = u.rot;
    this.markerBox.scale.set(slotW - 0.02, levelH - 0.04, Dp - 0.02);
    this.markerEdges.scale.copy(this.markerBox.scale);
    this.markerBox.material.color.set(color); this.markerEdges.material.color.set(color);
    this.marker.visible = true; this.markerLight.intensity = 1.5; this.focusAt = performance.now(); this.dirty = true;
    this.beacon.visible = true; this.beacon.position.copy(p).setY(this.unitDims(u).H + 0.75); this.beacon.userData.baseY = this.beacon.position.y;
    this.beacon.material.color.set(color); this.beacon.material.emissive.set(color);
    if (fly) {
      const dist = (u.type === 'gondola' ? 2.1 : 2.4) * (this.el.clientWidth < 500 ? 1.25 : 1);
      const camPos = center.clone().add(n.clone().multiplyScalar(dist)).add(new THREE.Vector3(0, 0.55, 0));
      this.flyTo(camPos, center.clone(), 1.35);
    }
    if (path) this.showPath(loc); else this.clearPath();
    g.updateMatrixWorld();
  }

  focusDrug(drug) {
    if (!drug.loc) return false;
    this.focusSlot(drug.loc);
    const meshes = this.drugMeshes.get(drug.id) || [];
    const now = performance.now();
    meshes.forEach((m, i) => this.bouncing.push({ m, t0: now + 1100 + i * 90 }));
    return true;
  }

  clearFocus() { if (this.fovOverride) this.setFov(0); this.marker.visible = false; this.beacon.visible = false; this.clearPath(); this.focusAt = 0; this.dirty = true; }

  // Walking path from the entrance to the shelf, avoiding the counter and island.
  // Entrance → corridor → (around the counter end if behind it) → in front of the slot.
  pathPoints(loc) {
    const u = this.unit(loc.unit); const p = this.slotWorld(loc); const n = this.unitNormal(u);
    const front = p.clone().add(n.clone().multiplyScalar(0.85)); front.y = 0;
    const E = new THREE.Vector3(this.layout.entrance.x, 0, this.layout.entrance.z - 0.9);
    const pts = [E];
    const corridorZ = E.z - 0.6;
    if (front.z < this.layout.counter.z) {
      const gapX = this.layout.counter.x + this.layout.counter.width / 2 + 1.0;
      pts.push(new THREE.Vector3(E.x, 0, corridorZ), new THREE.Vector3(gapX, 0, corridorZ), new THREE.Vector3(gapX, 0, front.z), front);
    } else {
      pts.push(new THREE.Vector3(E.x, 0, corridorZ), new THREE.Vector3(front.x, 0, corridorZ), front);
    }
    if (this.routeClear(pts)) return pts;
    return this.gridRoute(E, front) || pts;
  }

  // True when nothing blocks walking along the polyline.
  routeClear(pts) {
    for (let i = 0; i < pts.length - 1; i++) if (!this.lineClear(pts[i], pts[i + 1])) return false;
    return true;
  }
  lineClear(a, b) {
    const n = Math.max(2, Math.ceil(a.distanceTo(b) / 0.12));
    for (let k = 0; k <= n; k++) if (this.blocked(a.x + (b.x - a.x) * k / n, a.z + (b.z - a.z) * k / n)) return false;
    return true;
  }
  // A* over a 25 cm floor grid around shelves, counter and walls (the layout can
  // be edited, so no fixed route is safe), then shortened to straight runs.
  gridRoute(from, to) {
    const C = 0.25, { width: W, depth: D } = this.layout.room;
    const nx = Math.ceil(W / C), nz = Math.ceil(D / C);
    const cx = (x) => Math.max(0, Math.min(nx - 1, Math.floor((x + W / 2) / C)));
    const cz = (z) => Math.max(0, Math.min(nz - 1, Math.floor((z + D / 2) / C)));
    const wx = (i) => -W / 2 + (i + 0.5) * C, wz = (j) => -D / 2 + (j + 0.5) * C;
    const free = new Uint8Array(nx * nz);
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) free[j * nx + i] = this.blocked(wx(i), wz(j)) ? 0 : 1;
    // Start and goal snap to the nearest open cell.
    const snap = (x, z) => {
      let best = -1, bd = Infinity;
      for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) if (free[j * nx + i]) { const d = (wx(i) - x) ** 2 + (wz(j) - z) ** 2; if (d < bd) { bd = d; best = j * nx + i; } }
      return best;
    };
    const s0 = free[cz(from.z) * nx + cx(from.x)] ? cz(from.z) * nx + cx(from.x) : snap(from.x, from.z);
    const g0 = free[cz(to.z) * nx + cx(to.x)] ? cz(to.z) * nx + cx(to.x) : snap(to.x, to.z);
    if (s0 < 0 || g0 < 0) return null;
    const gi = g0 % nx, gj = Math.floor(g0 / nx);
    const h = (c) => Math.hypot(c % nx - gi, Math.floor(c / nx) - gj);
    const g = new Float32Array(nx * nz).fill(Infinity), came = new Int32Array(nx * nz).fill(-1), closed = new Uint8Array(nx * nz);
    const open = [[h(s0), s0]]; g[s0] = 0;
    const N = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];
    while (open.length) {
      let bi = 0; for (let k = 1; k < open.length; k++) if (open[k][0] < open[bi][0]) bi = k;
      const [, c] = open[bi]; open[bi] = open[open.length - 1]; open.pop();
      if (closed[c]) continue; closed[c] = 1;
      if (c === g0) break;
      const ci = c % nx, cj = Math.floor(c / nx);
      for (const [di, dj, cost] of N) {
        const i = ci + di, j = cj + dj; if (i < 0 || j < 0 || i >= nx || j >= nz) continue;
        const k = j * nx + i; if (!free[k] || closed[k]) continue;
        if (di && dj && (!free[cj * nx + i] || !free[j * nx + ci])) continue;   // no corner cutting
        const ng = g[c] + cost; if (ng < g[k]) { g[k] = ng; came[k] = c; open.push([ng + h(k), k]); }
      }
    }
    if (!closed[g0]) return null;
    const cells = []; for (let c = g0; c !== -1; c = came[c]) cells.push(c); cells.reverse();
    const raw = [from.clone().setY(0), ...cells.slice(1, -1).map((c) => new THREE.Vector3(wx(c % nx), 0, wz(Math.floor(c / nx)))), to.clone().setY(0)];
    // String-pull: keep a point only when the straight line past it is blocked.
    const out = [raw[0]];
    let a = 0;
    while (a < raw.length - 1) {
      let b = raw.length - 1;
      while (b > a + 1 && !this.lineClear(raw[a], raw[b])) b--;
      out.push(raw[b]); a = b;
    }
    return out;
  }

  showPath(loc) {
    this.clearPath();
    const pts = this.pathPoints(loc);
    const tex = this.arrowTex || (this.arrowTex = canvasTex(128, 128, (c, w, h) => {
      c.clearRect(0, 0, w, h); c.fillStyle = 'rgba(6,182,212,0.95)';
      c.beginPath(); c.moveTo(w * 0.2, h * 0.15); c.lineTo(w * 0.75, h * 0.5); c.lineTo(w * 0.2, h * 0.85); c.lineTo(w * 0.38, h * 0.5); c.closePath(); c.fill();
    }));
    this.pathMats = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1]; const len = a.distanceTo(b); if (len < 0.05) continue;
      const t = tex.clone(); t.wrapS = THREE.RepeatWrapping; t.repeat.set(len / 0.45, 1); t.needsUpdate = true;
      const mat = new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false, opacity: 0 });
      const seg = new THREE.Mesh(new THREE.PlaneGeometry(len, 0.42), mat);
      seg.position.copy(a).lerp(b, 0.5).setY(0.012 + i * 0.001);
      seg.rotation.x = -Math.PI / 2; seg.rotation.z = Math.atan2(-(b.z - a.z), b.x - a.x);
      seg.userData.delay = i * 0.12;
      this.pathGroup.add(seg); this.pathMats.push(mat);
      const dot = new THREE.Mesh(new THREE.CircleGeometry(0.11, 20), new THREE.MeshBasicMaterial({ color: '#06b6d4', transparent: true, opacity: 0 }));
      dot.rotation.x = -Math.PI / 2; dot.position.copy(b).setY(0.014); dot.userData.delay = i * 0.12 + 0.1; this.pathGroup.add(dot); this.pathMats.push(dot.material);
    }
    this.pathStart = performance.now(); this.focusAt = performance.now(); this.dirty = true;
  }

  clearPath() {
    this.pathGroup.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); o.material.map?.dispose(); o.material.dispose(); } });
    this.pathGroup.clear(); this.pathMats = []; this.dirty = true;
  }

  // ---------- heatmap ----------
  buildHeatmap(perUnit) {
    this.heatData = perUnit;
    this.heatGroup.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });
    this.heatGroup.clear();
    const max = Math.max(1, ...Object.values(perUnit));
    const tex = this.heatTex || (this.heatTex = canvasTex(256, 256, (c, w, h) => {
      const g = c.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2); g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = g; c.fillRect(0, 0, w, h);
    }));
    for (const u of this.layout.units) {
      const v = (perUnit[u.id] || 0) / max;
      const color = new THREE.Color().setHSL(0.62 - v * 0.62, 0.9, 0.5);
      const m = new THREE.Mesh(new THREE.PlaneGeometry(u.width + 1, 2.4), new THREE.MeshBasicMaterial({ map: tex, color, transparent: true, opacity: 0.35 + v * 0.5, depthWrite: false }));
      const n = this.unitNormal(u);
      m.position.set(u.x + n.x * 1.1, 0.02, u.z + n.z * 1.1); m.rotation.x = -Math.PI / 2; m.rotation.z = u.rot;
      this.heatGroup.add(m);
    }
  }
  setHeatmap(on, perUnit) { if (on) this.buildHeatmap(perUnit); this.heatGroup.visible = on; this.dirty = true; }

  // ---------- scan (slot-pick) mode ----------
  setScanMode(on) {
    this.scanMode = on;
    for (const b of this.slotBoxes.values()) { b.visible = on; b.material.opacity = on ? 0.06 : 0; }
    this.dirty = true;
    if (!on) { this.selectedSlot = null; this.clearFocus(); }
  }

  selectSlot(loc) {
    this.selectedSlot = loc;
    this.focusSlot(loc, { color: '#22c55e', fly: true, path: false });
  }

  // ---------- interaction ----------
  bindPointer() {
    const c = this.renderer.domElement; let down = null;
    c.addEventListener('pointerdown', (e) => {
      down = { x: e.clientX, y: e.clientY };
      if (this.free) { this.lookDrag = { x: e.clientX, y: e.clientY }; c.setPointerCapture(e.pointerId); return; }
      if (this.tween) { this.tween = null; this.controls.enabled = true; }
      if (this.walk) this.stopWalk();
      if (this.editMode) {
        const id = this.unitAt(e);
        if (id) {
          this.selectUnit(id); this.cb.onUnitSelect?.(id);
          const g = this.unitGroups.get(id); const fp = this.floorPoint(e);
          if (fp) { this.drag = { id, g, off: g.position.clone().sub(fp) }; this.controls.enabled = false; c.setPointerCapture(e.pointerId); }
        }
      }
    });
    c.addEventListener('pointermove', (e) => {
      this.lastMove = e;
      if (this.free && this.lookDrag) {
        this.freeLook(e.clientX - this.lookDrag.x, e.clientY - this.lookDrag.y);
        this.lookDrag = { x: e.clientX, y: e.clientY };
        return;
      }
      if (this.drag) {
        const fp = this.floorPoint(e); if (!fp) return;
        const { width: W, depth: D } = this.layout.room;
        const x = Math.round((fp.x + this.drag.off.x) * 10) / 10, z = Math.round((fp.z + this.drag.off.z) * 10) / 10;
        this.drag.g.position.set(Math.max(-W / 2 + 0.3, Math.min(W / 2 - 0.3, x)), 0, Math.max(-D / 2 + 0.3, Math.min(D / 2 - 0.3, z)));
        this.selBox?.update(); this.shadowsDirty = true;
      }
    });
    c.addEventListener('pointerup', (e) => {
      this.lookDrag = null;
      if (this.drag) {
        const { id, g } = this.drag; this.drag = null; this.controls.enabled = true;
        const u = this.unit(id);
        if (u && (Math.abs(u.x - g.position.x) > 0.01 || Math.abs(u.z - g.position.z) > 0.01)) this.cb.onUnitMoved?.(id, g.position.x, g.position.z);
      }
    });
    const cancelDrag = () => {
      down = null;
      this.lookDrag = null;
      if (this.drag) { this.drag = null; this.controls.enabled = !this.free; }
    };
    c.addEventListener('pointercancel', cancelDrag);
    c.addEventListener('pointerleave', () => { this.lastMove = null; this.cb.onHover?.(null); });
    c.addEventListener('pointerup', (e) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
      if (this.editMode) return;
      const hit = this.pick(e);
      if (this.scanMode && hit?.loc) this.cb.onPickSlot?.(hit.loc);
      else if (hit?.drugId) this.cb.onPickDrug?.(hit.drugId);
    });
    c.addEventListener('wheel', () => { if (this.tween) { this.tween = null; this.controls.enabled = true; } }, { passive: true });
  }

  pick(e) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    if (this.scanMode) {
      const hits = this.raycaster.intersectObjects([...this.slotBoxes.values()], false);
      if (hits[0]) return { loc: hits[0].object.userData.loc };
      return null;
    }
    const targets = []; for (const arr of this.drugMeshes.values()) targets.push(...arr);
    const hits = this.raycaster.intersectObjects(targets, true);
    const h = hits.find((x) => x.object.userData.drugId);
    return h ? { drugId: h.object.userData.drugId } : null;
  }

  hoverTick() {
    const e = this.lastMove; if (!e || this.tween) return;
    this.lastMove = null;
    const hit = this.pick(e);
    if (this.hoverBox && (!hit || this.hoverBox.userData.loc !== hit.loc)) { this.hoverBox.material.opacity = 0.06; this.hoverBox = null; this.dirty = true; }
    if (this.scanMode && hit?.loc) { const b = this.slotBoxes.get(keyOf(hit.loc)); if (b !== this.hoverBox) this.dirty = true; b.material.opacity = 0.3; this.hoverBox = b; }
    this.renderer.domElement.style.cursor = hit ? 'pointer' : 'grab';
    this.cb.onHover?.(hit, e.clientX, e.clientY);
  }

  // ---------- misc ----------
  setLang(lang) { if (lang !== this.lang) { this.lang = lang; this.updateSigns(); } }

  col(u) { return shelfColor(u, this.themeId); }

  setTheme(dark, bg, themeId) {
    const changed = themeId && themeId !== this.themeId;
    this.themeId = themeId || this.themeId;
    if (changed && this.unitGroups.size) this.rebuildUnits();
    this.dark = dark;
    this.scene.background = new THREE.Color(bg || (dark ? '#0b1220' : '#dfe7ef'));
    this.scene.fog = new THREE.Fog(this.scene.background, 22, 48);
    this.floorMat.color.set(dark ? '#7b8494' : '#ffffff');
    this.wallMat.color.set(dark ? '#9aa3b2' : '#f7f8fa');
    this.hemi.intensity = dark ? 0.8 : 1.25; this.sun.intensity = dark ? 1.3 : 2.0;
    this.dirty = true;
  }

  pulseScanner() { this.scanFlash = performance.now(); }

  resize() {
    const w = this.el.clientWidth, h = this.el.clientHeight; if (!w || !h) return;
    this.renderer.setSize(w, h); this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    this.camera.fov = this.fovOverride || (w < 700 ? 62 : 48);
    const portrait = w / h < 0.9;
    this.home.pos.set(0, portrait ? 15 : 8.8, portrait ? 17 : 12.5);
    if (this.panel?.px && this.panel.side === 'bottom') this.camera.setViewOffset(w, h + this.panel.px, 0, this.panel.px, w, h);
    else if (this.panel?.px && w > 700) this.camera.setViewOffset(w + this.panel.px, h, this.panel.side === 'right' ? this.panel.px : 0, 0, w, h);
    else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  // Shifts the visual centre so a side panel doesn't cover the focused shelf.
  setFov(f) { this.fovOverride = f || 0; this.resize(); }

  setPanelOffset(px, side = 'right') { this.panel = { px, side }; this.resize(); }

  start() {
    if (this.running) return; this.running = true; this.dirty = true; this.resize();
    if (!this.introDone) { this.introDone = true; this.flyTo(this.home.pos.clone(), this.home.target.clone(), 2.0); }
    this.clock.getDelta(); this.raf = requestAnimationFrame(this.loop);
  }
  // F-12: stop also cancels the queued frame, so a quick stop/start cannot
  // leave two frame chains running (the scene would then draw twice a frame).
  stop() { this.running = false; if (this.raf) { cancelAnimationFrame(this.raf); this.raf = 0; } }

  // Draws a frame only when something changed or is moving: a still 3D view
  // costs (almost) nothing. Before, every frame was fully redrawn, shadows too.
  loop() {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.loop);
    const now = performance.now(); const t = now / 1000;
    let moving = false;
    if (this.tween) {
      moving = true;
      const k = Math.min(1, (now - this.tween.start) / this.tween.dur), e = ease(k);
      this.camera.position.lerpVectors(this.tween.p0, this.tween.p1, e);
      this.controls.target.lerpVectors(this.tween.t0, this.tween.t1, e);
      if (k >= 1) { this.tween = null; this.controls.enabled = true; }
    }
    if (!this.walk && !this.free && this.controls.update()) moving = true; // also true while damping settles
    // The found-drug highlight pulses for a few seconds, then holds still.
    const lively = this.focusAt && now - this.focusAt < FOCUS_ANIM_MS;
    if (this.focusAt && !lively) { this.focusAt = 0; this.settleFocus(); }
    if (lively) {
      moving = true;
      if (this.marker.visible) {
        const s = 0.5 + 0.5 * Math.sin(t * 4);
        this.markerBox.material.opacity = 0.12 + s * 0.22; this.markerLight.intensity = 0.8 + s * 1.2;
      }
      if (this.beacon.visible) { this.beacon.position.y = this.beacon.userData.baseY + Math.sin(t * 3) * 0.08; this.beacon.rotation.y = t * 2; }
      if (this.pathMats?.length) {
        const age = (now - this.pathStart) / 1000;
        for (const m of this.pathGroup.children) {
          m.material.opacity = Math.min(1, Math.max(0, (age - m.userData.delay) * 3)) * 0.9;
          if (m.material.map) m.material.map.offset.x = -t * 1.2;
        }
      }
    }
    if (this.bouncing.length) {
      moving = true;
      let keep = 0;
      for (const b of this.bouncing) {
        const k = (now - b.t0) / 700;
        if (k >= 1) { b.m.position.y = b.m.userData.baseY; continue; }
        if (k >= 0) b.m.position.y = b.m.userData.baseY + Math.sin(k * Math.PI) * 0.12 * (1 - k * 0.4);
        this.bouncing[keep++] = b;
      }
      this.bouncing.length = keep;
    }
    if (this.scanFlash) {
      moving = true;
      const k = (now - this.scanFlash) / 400;
      this.scanLight.material.color.set(k < 1 ? '#22c55e' : '#ef4444'); if (k >= 1) this.scanFlash = 0;
    }
    const dt = Math.min(0.05, this.clock.getDelta());
    if (this.walk || this.free) moving = true;
    this.walkTick(dt); this.freeTick(dt);
    if (this.drag) { moving = true; this.selBox?.update(); }
    if (!this.editMode && !this.drag) this.hoverTick();
    if (!moving && !this.dirty) return;
    this.dirty = false;
    if (this.shadowsDirty) { this.renderer.shadowMap.needsUpdate = true; this.shadowsDirty = false; }
    this.renderer.render(this.scene, this.camera);
    this.frames = (this.frames || 0) + 1;
    if (moving) this.trackFrame(now); else this.lastFrame = now;
  }

  // Steady look for the highlight once its animation is over.
  settleFocus() {
    if (this.marker.visible) { this.markerBox.material.opacity = 0.26; this.markerLight.intensity = 1.4; }
    if (this.beacon.visible) this.beacon.position.y = this.beacon.userData.baseY;
    for (const m of this.pathGroup.children) { m.material.opacity = 0.9; }
    this.dirty = true;
  }

  // Ask for a new frame (for callers that change the scene directly).
  invalidate() { this.dirty = true; }
}

