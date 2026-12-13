// Procedural 3D drug packages: each drug gets a model built from its package
// type and colour, wrapped with a generated label. No hand modelling needed.
import * as THREE from '../vendor/three.module.js';

const texCache = new Map();
const S = 1.0; // world scale (metres, slightly enlarged for readability)

// Label textures are drawn now and a box photo may arrive later; whoever shows
// them (the 3D pharmacy) is told so it can draw a new frame.
let onTexture = null;
export const onTextureChange = (fn) => { onTexture = fn; };
let anisotropy = 4;
// One place for texture filtering: whoever changes quality tells this module,
// and every label texture already made is updated too (F-16).
export const textureAnisotropy = () => anisotropy;
export const setTextureAnisotropy = (n) => {
  const next = Math.max(1, Math.round(Number(n) || 1));
  if (next === anisotropy) return;
  anisotropy = next;
  for (const t of texCache.values()) t.anisotropy = anisotropy;
};

// 0 = low, 1 = normal, 2 = high. Only the box shape changes today: high gets a
// bevelled card, low and normal keep the plain six-sided box (the bevelled
// geometry costs ~50% more triangles, which is not worth it at normal's budget).
let detail = 1;
export const setPackageDetail = (level) => { detail = Math.max(0, Math.min(2, Math.round(level) || 0)); };


function shade(hex, amt) {
  const c = new THREE.Color(hex); const hsl = {}; c.getHSL(hsl);
  c.setHSL(hsl.h, hsl.s, Math.max(0, Math.min(1, hsl.l + amt)));
  return '#' + c.getHexString();
}

function fitText(ctx, text, maxW, size, weight = 700) {
  let s = size;
  do { ctx.font = `${weight} ${s}px "Segoe UI", "Noto Sans Arabic", Tahoma, sans-serif`; s -= 2; } while (ctx.measureText(text).width > maxW && s > 10);
}

// Front label: white card, colour band, brand name, ingredient, Rx badge.
// Drawn for a 512x320 card. Type sizes scale with the card so the same layout
// also reads on the narrow cylinder wrap.
function drawLabel(ctx, w, h, drug) {
  const col = drug.color || '#2563eb';
  const pad = w * 0.075;
  // Card with a soft top light and a faint inner edge, so the printed face
  // reads as a separate panel even before the bevel catches the light.
  const card = ctx.createLinearGradient(0, 0, 0, h);
  card.addColorStop(0, '#ffffff'); card.addColorStop(1, '#f4f5f8');
  ctx.fillStyle = card; ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(15,23,42,0.10)'; ctx.lineWidth = Math.max(1, h * 0.008);
  ctx.strokeRect(ctx.lineWidth / 2, ctx.lineWidth / 2, w - ctx.lineWidth, h - ctx.lineWidth);
  const g = ctx.createLinearGradient(0, 0, w, 0); g.addColorStop(0, col); g.addColorStop(1, shade(col, 0.12));
  ctx.fillStyle = g; ctx.fillRect(0, h * 0.68, w, h * 0.32);
  ctx.beginPath(); ctx.fillStyle = shade(col, 0.3); ctx.globalAlpha = 0.45;
  ctx.ellipse(w * 0.86, h * 0.68, w * 0.3, h * 0.11, 0, 0, Math.PI * 2); ctx.fill(); ctx.globalAlpha = 1;
  // A narrow highlight along the top edge of the card.
  const sheen = ctx.createLinearGradient(0, 0, 0, h * 0.34);
  sheen.addColorStop(0, 'rgba(255,255,255,0.9)'); sheen.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = sheen; ctx.fillRect(pad, h * 0.04, w - pad * 2, h * 0.3);

  const name = drug.name || 'New drug';
  const parts = name.split(/\s(?=\d)/);
  ctx.textBaseline = 'alphabetic'; ctx.fillStyle = '#0f172a';
  fitText(ctx, parts[0], w - pad * 2, h * 0.26, 700);
  ctx.fillText(parts[0], pad, h * 0.33);
  if (parts[1]) { ctx.fillStyle = col; fitText(ctx, parts[1], w * 0.48, h * 0.145, 700); ctx.fillText(parts[1], pad, h * 0.5); }
  ctx.fillStyle = '#5b6472'; fitText(ctx, drug.generic || '', w - pad * 2, h * 0.092, 500);
  ctx.fillText(drug.generic || '', pad, parts[1] ? h * 0.62 : h * 0.48);
  if (drug.nameAr) {
    ctx.fillStyle = '#ffffff'; ctx.direction = 'rtl'; fitText(ctx, drug.nameAr, w * 0.62, h * 0.125, 700);
    ctx.fillText(drug.nameAr, w - pad, h * 0.9); ctx.direction = 'ltr';
  }
  if (drug.rx) {
    const bw = h * 0.22, bh = h * 0.15, bx = w - pad - bw, by = h * 0.06;
    ctx.fillStyle = '#dc2626'; ctx.beginPath(); ctx.roundRect(bx, by, bw, bh, h * 0.03); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = `800 ${h * 0.105}px sans-serif`; ctx.textAlign = 'center';
    ctx.fillText('Rx', bx + bw / 2, by + bh * 0.72); ctx.textAlign = 'left';
  }
}

function labelTexture(drug, kind = 'flat') {
  const key = `${drug.id}|${drug.name}|${drug.nameAr}|${drug.generic}|${drug.color}|${drug.rx}|${kind}|${drug.photo ? drug.photo.length + drug.photo.slice(-24) : ''}`;
  if (texCache.has(key)) return texCache.get(key);
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d');
  if (kind === 'wrap') {
    // Cylinder wrap: label drawn on the front half of the circumference.
    c.width = 1024; c.height = 256;
    ctx.fillStyle = shade(drug.color || '#2563eb', 0.38); ctx.fillRect(0, 0, 1024, 256);
    ctx.save(); ctx.translate(332, 0); drawLabel(ctx, 360, 256, drug); ctx.restore();
  } else {
    c.width = 512; c.height = 320; drawLabel(ctx, 512, 320, drug);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = anisotropy;
  texCache.set(key, tex);
  if (drug.photo) {
    // A real photo of the box replaces the generated label once it loads.
    const img = new Image();
    img.onload = () => {
      const [rx, rw] = kind === 'wrap' ? [332, 360] : [0, c.width];
      const rh = c.height, k = Math.max(rw / img.width, rh / img.height);
      const w = img.width * k, h = img.height * k;
      ctx.save(); ctx.beginPath(); ctx.rect(rx, 0, rw, rh); ctx.clip();
      ctx.drawImage(img, rx + (rw - w) / 2, (rh - h) / 2, w, h); ctx.restore();
      tex.needsUpdate = true;
      onTexture?.();
    };
    img.src = drug.photo;
  }
  return tex;
}

// Materials are shared: every pack with the same colour and finish (or the same
// label texture) uses one material object. Fewer materials = fewer GPU state
// changes, and it lets all copies of a drug be merged into one draw per material.
const matCache = new Map();
function mat(color, extra = {}) {
  const key = `${color}|${Object.keys(extra).filter((k) => k !== 'map').sort().map((k) => `${k}=${extra[k]}`).join(',')}|${extra.map ? extra.map.uuid : ''}`;
  let m = matCache.get(key);
  if (!m) { m = new THREE.MeshStandardMaterial({ color, roughness: 0.42, metalness: 0.02, ...extra }); m.userData.shared = true; matCache.set(key, m); }
  return m;
}
function ghostMat(color) {
  const key = `ghost|${color}`;
  let m = matCache.get(key);
  if (!m) { m = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.16, depthWrite: false }); m.userData.shared = true; matCache.set(key, m); }
  return m;
}

export const PACKAGE_SIZE = {
  box: [0.17, 0.105, 0.06], blister: [0.15, 0.095, 0.03], bottle: [0.09, 0.17, 0.09], tube: [0.06, 0.19, 0.06],
  inhaler: [0.06, 0.13, 0.05], spray: [0.05, 0.15, 0.05], pen: [0.03, 0.19, 0.03],
};

// A box with rounded front edges: the label is the front and back cap, the
// sides and the bevel take the pack colour. Groups are [caps, sides], so the
// same [label, side] material pair works with the merge code.
function bevelledBox(w, h, d, radius, bevel) {
  const rr = Math.min(radius, w / 2, h / 2);
  const x = -w / 2, y = -h / 2;
  const s = new THREE.Shape();
  s.moveTo(x + rr, y);
  s.lineTo(x + w - rr, y); s.quadraticCurveTo(x + w, y, x + w, y + rr);
  s.lineTo(x + w, y + h - rr); s.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  s.lineTo(x + rr, y + h); s.quadraticCurveTo(x, y + h, x, y + h - rr);
  s.lineTo(x, y + rr); s.quadraticCurveTo(x, y, x + rr, y);
  const g = new THREE.ExtrudeGeometry(s, {
    depth: Math.max(0.002, d - bevel * 2), bevelEnabled: true,
    bevelThickness: bevel, bevelSize: bevel, bevelSegments: 1, curveSegments: 2, steps: 1,
  });
  g.computeBoundingBox();
  const bb = g.boundingBox;
  g.translate(0, 0, -(bb.min.z + bb.max.z) / 2);
  // Extrude UVs are world units; normalise them so the label fills the cap.
  const pos = g.attributes.position, uv = g.attributes.uv;
  for (let i = 0; i < pos.count; i++) uv.setXY(i, (pos.getX(i) + w / 2) / w, (pos.getY(i) + h / 2) / h);
  return g;
}

export function makeDrugMesh(drug, opts = {}) {
  const g = new THREE.Group();
  const col = drug.color || '#2563eb';
  const form = drug.form || 'box';
  const ghost = !!opts.ghost;
  const m = (c, x) => (ghost ? ghostMat(c) : mat(c, x));

  if (form === 'box' || form === 'blister') {
    const [w, h, d] = PACKAGE_SIZE[form];
    const side = m(shade(col, 0.28)), top = m('#f4f4f6');
    const front = ghost ? m(col) : mat('#ffffff', { map: labelTexture(drug), roughness: 0.3 });
    let mesh;
    if (detail >= 2 && !ghost) {
      // High: a real bevel on the front edges catches the light.
      mesh = new THREE.Mesh(bevelledBox(w, h, d, Math.min(w, h) * 0.045, Math.min(d * 0.16, w * 0.02, h * 0.02)), [front, side]);
    } else {
      mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), [side, side, top, top, front, side]);
    }
    mesh.position.y = h / 2; g.add(mesh);
    if (form === 'blister' && !ghost) {
      // A blister strip leaning on the front of the box.
      const foil = mat('#cfd4dc', { metalness: 0.8, roughness: 0.3 });
      const strip = new THREE.Mesh(new THREE.BoxGeometry(w * 0.8, h * 0.62, 0.004), foil);
      strip.position.set(0, h * 0.36, d / 2 + 0.02); strip.rotation.x = -0.12; g.add(strip);
      const bump = new THREE.SphereGeometry(0.009, 10, 8, 0, Math.PI * 2, 0, Math.PI / 2);
      const bm = mat('#ffffff', { transparent: true, opacity: 0.8, roughness: 0.1 });
      for (let i = 0; i < 5; i++) for (let j = 0; j < 2; j++) {
        const b = new THREE.Mesh(bump, bm); b.rotation.x = Math.PI / 2;
        b.position.set(-w * 0.3 + i * w * 0.15, h * 0.22 + j * h * 0.26, 0.004); strip.add(b);
      }
    }
  } else if (form === 'bottle') {
    const pts = [[0, 0], [0.042, 0], [0.045, 0.01], [0.045, 0.115], [0.03, 0.14], [0.02, 0.15], [0, 0.15]].map((p) => new THREE.Vector2(p[0], p[1]));
    const body = new THREE.Mesh(new THREE.LatheGeometry(pts, 32), m(shade(col, -0.05), { roughness: 0.25 }));
    g.add(body);
    if (!ghost) {
      const lbl = new THREE.Mesh(new THREE.CylinderGeometry(0.0458, 0.0458, 0.085, 32, 1, true), mat('#fff', { map: labelTexture(drug, 'wrap') }));
      lbl.position.y = 0.065; lbl.rotation.y = Math.PI; g.add(lbl);
    }
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.03, 24), m('#f8fafc'));
    cap.position.y = 0.162; g.add(cap);
  } else if (form === 'tube') {
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 0.15, 28, 1, ghost), ghost ? m(col) : mat('#fff', { map: labelTexture(drug, 'wrap') }));
    body.position.y = 0.035 + 0.075; body.rotation.y = Math.PI; g.add(body);
    const crimp = new THREE.Mesh(new THREE.BoxGeometry(0.062, 0.016, 0.008), m(shade(col, 0.1)));
    crimp.position.y = 0.035 + 0.15 + 0.008; g.add(crimp);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.022, 0.035, 20), m(col));
    cap.position.y = 0.0175; g.add(cap);
  } else if (form === 'spray') {
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.09, 24), ghost ? m(col) : mat('#fff', { map: labelTexture(drug, 'wrap') }));
    body.position.y = 0.045; body.rotation.y = Math.PI; g.add(body);
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.022, 0.015, 20), m('#e5e7eb')); collar.position.y = 0.098; g.add(collar);
    const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.012, 0.05, 16), m('#f8fafc')); nozzle.position.y = 0.13; g.add(nozzle);
  } else if (form === 'inhaler') {
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.1, 0.038), m(col, { roughness: 0.35 }));
    body.position.y = 0.05; g.add(body);
    const can = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.05, 20), m('#d1d5db', { metalness: 0.7, roughness: 0.3 }));
    can.position.y = 0.12; g.add(can);
    const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.044, 0.026, 0.04), m(shade(col, -0.15)));
    mouth.position.set(0, 0.016, 0.034); g.add(mouth);
    if (!ghost) {
      const lbl = new THREE.Mesh(new THREE.PlaneGeometry(0.046, 0.06), mat('#fff', { map: labelTexture(drug) }));
      lbl.position.set(0, 0.06, 0.0195); g.add(lbl);
    }
  } else { // pen / vial
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.15, 20), m('#f1f5f9'));
    body.position.y = 0.075; g.add(body);
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.0145, 0.0145, 0.06, 20), m(col));
    band.position.y = 0.12; g.add(band);
    const win = new THREE.Mesh(new THREE.CylinderGeometry(0.0146, 0.0146, 0.03, 20), m('#bae6fd', { transparent: true, opacity: 0.7 }));
    win.position.y = 0.05; g.add(win);
    const dial = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.02, 16), m(shade(col, -0.2)));
    dial.position.y = 0.16; g.add(dial);
  }

  // Packs don't cast shadows (the shelves do): one shadow per pack doubled the
  // number of draws and the shadow map had to be redrawn whenever stock changed.
  g.traverse((o) => { if (o.isMesh) { o.castShadow = !ghost && !!opts.castShadow; o.receiveShadow = !ghost; o.userData.drugId = drug.id; } });
  g.userData.drugId = drug.id;
  g.userData.form = form;
  g.scale.setScalar(S * (opts.scale || 1));
  return g;
}

export function packageWidth(form) { return (PACKAGE_SIZE[form] || PACKAGE_SIZE.box)[0] * S; }

export function invalidateTextures(drugId) {
  const dead = new Set();
  for (const k of [...texCache.keys()]) if (k.startsWith(drugId + '|')) { const tx = texCache.get(k); dead.add(tx); tx.dispose(); texCache.delete(k); }
  // Label materials that used those textures go too.
  if (dead.size) for (const [k, m] of [...matCache]) if (m.map && dead.has(m.map)) { m.dispose(); matCache.delete(k); }
}

// Stand-alone rotating viewer used in the drug detail and add-drug dialogs.
export class DrugViewer {
  constructor(container) {
    this.el = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.shadowMap.enabled = true;
    container.appendChild(this.renderer.domElement);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(32, 1, 0.01, 10);
    this.camera.position.set(0.32, 0.22, 0.48);
    this.scene.add(new THREE.HemisphereLight('#ffffff', '#94a3b8', 1.6));
    const key = new THREE.DirectionalLight('#ffffff', 2.2); key.position.set(0.5, 1, 0.8); key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024); this.scene.add(key);
    const rim = new THREE.DirectionalLight('#c7d2fe', 1.0); rim.position.set(-0.8, 0.4, -0.6); this.scene.add(rim);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(0.3, 48), new THREE.ShadowMaterial({ opacity: 0.18 }));
    floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; this.scene.add(floor);
    this.floor = floor;
    this.pivot = new THREE.Group(); this.scene.add(this.pivot);
    this.dragging = false; this.rotY = 0.5; this.vel = 0.006;
    const c = this.renderer.domElement;
    let lastX = 0;
    c.addEventListener('pointerdown', (e) => { this.dragging = true; lastX = e.clientX; c.setPointerCapture(e.pointerId); });
    c.addEventListener('pointermove', (e) => { if (!this.dragging) return; const dx = e.clientX - lastX; lastX = e.clientX; this.rotY += dx * 0.01; this.vel = dx * 0.002; });
    const endDrag = () => { this.dragging = false; };
    c.addEventListener('pointerup', endDrag);
    c.addEventListener('pointercancel', endDrag);
    this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(container);
    this.resize();
    this.loop = this.loop.bind(this); this.raf = requestAnimationFrame(this.loop);
  }
  resize() {
    const w = this.el.clientWidth || 300, h = this.el.clientHeight || 220;
    this.renderer.setSize(w, h); this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }
  setDrug(drug) {
    // Free the previous pack's geometry (materials are shared, so they stay).
    for (const old of [...this.pivot.children]) { old.traverse((o) => o.geometry?.dispose()); this.pivot.remove(old); }
    const mesh = makeDrugMesh(drug, { castShadow: true }); // the single preview pack keeps its soft floor shadow
    if (drug.form === 'pen') { mesh.rotation.z = Math.PI / 2; mesh.position.set(0.09, 0.016, 0); }
    const box = new THREE.Box3().setFromObject(mesh); const size = box.getSize(new THREE.Vector3());
    if (drug.form !== 'pen') mesh.position.x = -(box.min.x + box.max.x) / 2;
    this.pivot.add(mesh);
    const ty = Math.max(size.y, 0.06) / 2;
    this.camera.lookAt(0, ty, 0);
    this.pop = 0;
  }
  loop() {
    this.raf = requestAnimationFrame(this.loop);
    if (!this.dragging) { this.vel += (0.006 - this.vel) * 0.03; this.rotY += this.vel; }
    this.pivot.rotation.y = this.rotY;
    if (this.pop < 1) { this.pop = Math.min(1, this.pop + 0.06); const s = 0.6 + 0.4 * (1 - Math.pow(1 - this.pop, 3)); this.pivot.scale.setScalar(s); }
    this.renderer.render(this.scene, this.camera);
  }
  dispose() {
    cancelAnimationFrame(this.raf); this.ro.disconnect();
    for (const old of [...this.pivot.children]) { old.traverse((o) => o.geometry?.dispose()); this.pivot.remove(old); }
    this.floor?.geometry?.dispose(); this.floor?.material?.dispose();
    this.renderer.dispose(); this.renderer.forceContextLoss?.(); this.renderer.domElement.remove();
  }
}
