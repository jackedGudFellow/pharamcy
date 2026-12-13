// App shell: navigation, sales screen, virtual pharmacy, scan-the-pharmacy mode.
import { state, subscribe, getDrug, byBarcode, checkout, stockShortages, status, alternatives, interactionsFor, locLabel, unitById, slotOccupants, setLocation, updateDrug, setSetting, exportJSON, importJSON, redactSnapshot, resetDemo, salesBetween, daysToExpiry, expiredBatches, isDemoData, startEmpty } from './store.js';
import { t, money, drugName, searchDrugs, unitName, isAr } from './i18n.js';
import { $, $$, esc, toast, openModal, closeTopModal, hasModal, canFocusBehind, confirmBox, transition, download, beep, linkLabels } from './ui.js';
import { load3D } from './lazy3d.js';
import { tab, takeOverTab, dayStart, localDay, damagedData, damagedText, acceptDamaged, savedOk, retrySave } from './store.js';
import { folderSupported, folderStatus, chooseFolder, saveToFolder, noteOffsite, lastOffsite } from './backup.js';
import { openSyncSetup } from './sync-ui.js';
import { openDrugForm, openDrugDetail, openQuickAdd, statusPill } from './dialogs.js';
import { listenForScanner, openCameraScanner, keepGS, scanSettings, cleanCode, readEvidence } from './scanner.js';
import { parseGS1 } from './gs1.js';
import { renderInventory, renderDashboard, filterChips, matchesFilter, todayStats, setInvFilter } from './views.js';
import { importSheetFile, downloadTemplate } from './importer.js';
import { THEMES, themeOf, shelfColor } from './themes.js';
import { sellable, sellExpiryDays, getCustomer, balanceOf, getSale } from './store.js';
import { renderCustomers, pickCustomer } from './customers.js';
import { renderOrders } from './orders.js';
import { openReturn, openReturnById } from './returns.js';
import { openLabels } from './labels.js';
import { receiptHTML as buildReceipt, saleIdFromScan, readLogo } from './receipt.js';
import { listBackups, backupNow, restoreBackup, getBackup, dailyBackup } from './backup.js';
import { bindLayoutEditor, startWalk, stop as stopLayout } from './layout-editor.js';
import { startStaff, onUserChange, renderUserChip, signOut, requirePharmacist, openStaffManager, loginsOn, isCashier } from './staff.js';
import { allergyWarnings, duplicateIngredients, currentUser } from './store.js';
import { openCashCount } from './cash.js';
import { startSync, syncConfig, linkedShop, connect, unlinkLocal } from './sync.js';
import { accountsOn, myMember, onAccountChange } from './cloud.js';
import { showTrialEnded } from './account-ui.js';
import { checkLicence, applyLicence, licenceBar, licenceBarClass } from './licence.js';
import { bindSyncChip, syncSection, bindSyncSection } from './sync-ui.js';
import { renderQuickTiles, bindQuickTiles, renderParkedBar, askParkLabel, openPricing, openAlternatives } from './quick.js';
import { parkSale, takeParked } from './store.js';
import { renderShelves, renderShelfNav, bindShelfNav, toggleShelfTree, stepShelf, showShelf, showSlot } from './shelves.js';
import { initShelfFlyout } from './shelf-flyout.js';
import { openVideoLayout } from './layout-video.js';
// Loaded on first use: it pulls in the text reader.
const openPhotoBuild = (o) => import('./photo-build.js').then((m) => m.openPhotoBuild(o));
import { renderInvoices, syncInvoiceAccess, canUseInvoices } from './invoice.js';

const ui = { view: 'sales', cart: [], tab: 'available', filter: 'all', q: '', sel: 0, phSel: 0, heat: false, history: [], customerId: null, payLater: false };

// Sensitive actions a cashier may not perform. Say so instead of opening a form
// whose change the shared pharmacy will refuse (7lmiq.md F-02).
const cashierBlocked = (key = 'pharmacistOnly') => {
  if (!isCashier()) return false;
  toast(t(key), 'warn', 5000);
  return true;
};

const latinDigits = (v) => String(v ?? '').replace(/[٠-٩]/g, (c) => '٠١٢٣٤٥٦٧٨٩'.indexOf(c)).replace(/[۰-۹]/g, (c) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(c));
// "3*", "3x" or "3×" before a barcode or name adds that many.
function parseQty(v) {
  const s = latinDigits(v);
  const m = s.match(/^\s*(\d{1,3})\s*[*x×Xх]\s*(.*)$/);
  return m && Number(m[1]) > 0 ? { n: Math.min(Number(m[1]), 999), q: m[2].trim() } : { n: 1, q: s.trim() };
}
const scan = { active: false, loc: null, count: false, autoNext: true, counts: {}, log: [] };
let scene;

// ---------- boot ----------
function applySettings() {
  document.documentElement.lang = state.settings.lang || 'en';
  document.documentElement.dir = isAr() ? 'rtl' : 'ltr';
  const th = themeOf(state.settings.theme);
  document.documentElement.dataset.theme = th.id;
  document.documentElement.classList.toggle('cashier', !!state.settings.cashier);
  document.documentElement.classList.toggle('hide-till-fin', !!state.settings.hideTillFin);
  document.querySelector('meta[name="theme-color"]').content = th.bar;
  scene?.setTheme(th.dark, th.scene, th.id);
  // Small copy read by the script at the top of index.html on the next load.
  try { localStorage.setItem('pharmacy3d.look', JSON.stringify({ theme: state.settings.theme || 'auto', resolved: th.id, lang: state.settings.lang || 'en' })); } catch (_) { /* */ }
}

function translateStatic() {
  $$('[data-t]').forEach((el) => { el.textContent = t(el.dataset.t); });
  $('#posSearch').placeholder = t('searchPlaceholder');
  $('#phSearch').placeholder = t('findPlaceholder');
  $('#discount').placeholder = t('discountPh');
  $('#discount').setAttribute('aria-label', t('discountLabel'));
  $('#themeBtn').title = t('settings');
  $('#helpBtn').title = t('shortcuts');
  $('#posCamera').title = t('camera');
  $('#phClose').title = `${t('close')} (Esc)`;
  $('.nav')?.setAttribute('aria-label', t('navMain'));
  $('#custSearch')?.setAttribute('aria-label', t('chooseCustomer'));
  $('#invSearch')?.setAttribute('aria-label', t('searchPlaceholder'));
  const nc = $('#netChip span'); if (nc && !syncConfig()) nc.textContent = navigator.onLine ? t('savedLocal') : t('offline');
  $('#viewTitle').textContent = t(ui.phOpen ? 'navPharmacy' : { sales: 'navSales', customers: 'navCustomers', orders: 'navOrders', invoices: 'navInvoices', inventory: 'navInventory', shelves: 'navShelves', dashboard: 'navDashboard' }[ui.view]);
  $('#walkHelp').textContent = t(matchMedia('(pointer: coarse)').matches ? 'walkHintTouch' : 'walkHint');
  // Header eyebrow: today's date and a greeting, e.g. "Tuesday 24 November · Good afternoon".
  const now = new Date(), h = now.getHours();
  const who = (currentUser()?.name || state.settings.staff || '').split(' ')[0];
  $('#todayLine').textContent = `${now.toLocaleDateString(isAr() ? 'ar-IQ' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long' })} · ${t(h < 12 ? 'goodMorning' : h < 18 ? 'goodAfternoon' : 'goodEvening')}${who ? (isAr() ? ' يا ' : ', ') + who : ''}`;
  syncA11y();
  renderTrialBar();
}

// Accessibility sync: runs on every (re)translation so labels follow the language.
function syncA11y() {
  // Icon-only buttons: expose the tooltip text as the accessible name.
  $$('button[title]').forEach((el) => {
    if (!el.textContent.trim() && (!el.getAttribute('aria-label') || el.dataset.a11yAuto === '1')) {
      el.setAttribute('aria-label', el.title);
      el.dataset.a11yAuto = '1';
    }
  });
  // Inputs that have no explicit <label> and only a placeholder use it as their accessible name.
  $$('input[placeholder]').forEach((el) => {
    const hasLabel = el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
    if (!hasLabel && (!el.getAttribute('aria-label') || el.dataset.a11yAuto === '1')) {
      el.setAttribute('aria-label', el.placeholder);
      el.dataset.a11yAuto = '1';
    }
  });
  // Tell assistive tech which screen is current.
  $$('.nav-btn[data-view]').forEach((b) => {
    if (b.classList.contains('active')) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
}

function init() {
  applySettings(); translateStatic();
  startStaff();
  onUserChange(() => {
    renderUserChip($('#userChip'));
    syncInvoiceAccess();
    syncRoleControls();
    if (ui.view === 'invoices' && !canUseInvoices()) go('sales');
    else renderAll();
  });
  renderUserChip($('#userChip'));
  syncInvoiceAccess();
  syncRoleControls();
  showCachedShelfMini();
  bindNav(); bindSales(); bindPharmacy(); bindGlobal(); bindOffsite(); bindTrial();
  restoreDraft();
  renderAll();
  if (!tab.owner) showTabNotice('other');
  else if (damagedData()) showDamaged();
  else setTimeout(() => { if (canFocusBehind()) $('#posSearch').focus(); }, 300);
  applyLicence(renderTrialBar);
  renderTrialBar();
}

// While the till still holds the demo catalogue, say so: demo sales and debts
// must not be mistaken for (or mixed into) a real shop's figures.
const DEMO_BAR_KEY = 'pharmacy3d.demoBarHidden';
function renderDemoBar() {
  const bar = $('#demoBar'); if (!bar) return;
  let hidden = false; try { hidden = localStorage.getItem(DEMO_BAR_KEY) === '1'; } catch (_) { /* */ }
  const show = isDemoData() && !accountsOn() && !hidden;
  if (bar.hidden === !show && bar.dataset.lang === state.settings.lang) return;
  bar.hidden = !show; bar.dataset.lang = state.settings.lang || 'en';
  if (!show) return;
  bar.innerHTML = `<span class="tb-ic">🧪</span><span class="tb-text"><b>${t('demoBarTitle')}</b><small>${t('demoBarText')}</small></span>
    <button class="btn primary" data-start-real>${t('startReal')}</button><button class="icon-btn" data-hide-demo aria-label="${t('close')}" title="${t('close')}">✕</button>`;
  $('[data-start-real]', bar).addEventListener('click', openStartReal);
  $('[data-hide-demo]', bar).addEventListener('click', () => { try { localStorage.setItem(DEMO_BAR_KEY, '1'); } catch (_) { /* */ } renderDemoBar(); });
}

// Replaces the demo with an empty shop: no medicines, sales, customers or debts.
// Shelves are kept so drugs can be placed straight away.
async function openStartReal() {
  if (blockedBySync() || !(await requirePharmacist('reasonReset'))) return;
  const m = openModal({
    title: t('startReal'),
    body: `<p>${t('startRealBody')}</p><div class="field"><label for="startRealName">${t('shopName')}</label><input id="startRealName" value="${esc(state.settings.shopName || '')}" autocomplete="organization" /></div>`,
    footer: `<button class="btn ghost" data-close>${t('cancel')}</button><button class="btn primary" data-ok>${t('startReal')}</button>`,
  });
  setTimeout(() => $('#startRealName', m.el)?.focus(), 50);
  $('[data-ok]', m.el).addEventListener('click', () => {
    startEmpty($('#startRealName', m.el).value.trim());
    m.close(); clearSale(); applySettings(); translateStatic(); go('inventory');
    toast(t('startRealDone'), 'ok', 6000);
  });
}

// Restoring a backup or resetting replaces local data. On a till linked to a
// shared pharmacy the next sync would then delete, on the server and for every
// till, every record the backup does not have (newer sales included).
function blockedBySync() {
  if (!linkedShop()) return false;
  openModal({ title: t('syncBlocksRestoreTitle'), body: `<p>${t('syncBlocksRestore')}</p>`, footer: `<button class="btn primary" data-close>${t('close')}</button>` });
  return true;
}

// Saved data exists but could not be read. Saving is off until the person
// chooses, so nothing they have is overwritten by the demo the app fell back to.
function showDamaged() {
  let decided = false;
  const m = openModal({
    title: t('damagedTitle'),
    body: `<p>${t('damagedBody')}</p><p class="note">${t('damagedHint')}</p>`,
    footer: `<button class="btn" data-dl>⬇ ${t('damagedDownload')}</button><span class="spacer"></span><button class="btn ghost" data-reload>${t('damagedReload')}</button><button class="btn danger" data-fresh>${t('damagedFresh')}</button>`,
    onClose: () => { if (!decided) setTimeout(showDamaged, 300); },
  });
  $('[data-dl]', m.el).addEventListener('click', () => download(`pharmacy-damaged-${localDay()}.json`, damagedText()));
  $('[data-reload]', m.el).addEventListener('click', () => { decided = true; location.reload(); });
  $('[data-fresh]', m.el).addEventListener('click', async () => {
    if (!(await confirmBox(t('damagedFreshConfirm'), t('damagedFresh')))) return;
    decided = true;
    try {
      await acceptDamaged();
      // A linked till must not compare the fresh start with what it last sent:
      // that would delete the pharmacy's records on the server for every till.
      if (linkedShop()) { if (syncConfig()) await connect('download'); else unlinkLocal(); }
      toast(t('saved'), 'ok');
    } catch (e) { toast(t('saveFailed'), 'error', 8000); decided = false; return; }
    m.close(); renderAll();
  });
}

// ---------- 3D pharmacy, loaded on first use ----------
let sceneLoading = null;
function ensureScene() {
  if (scene) return Promise.resolve(scene);
  return (sceneLoading ||= load3D().then(({ PharmacyScene }) => {
    scene = new PharmacyScene($('#sceneHost'), state.layout, {
      onPickDrug: (id) => openDetail(id),
      onPickSlot: (loc) => scanSelect(loc),
      onHover: showTooltip,
      onNearUnit: showNearUnit,
      onQuality: (q) => toast(`${t('quality3d')}: ${t('q_' + q)} — ${t('qualityLowered')}`, 'info', 4000),
    }, { quality: state.settings.quality3d || 'auto' });
    scene.setLang(state.settings.lang); applySettings();
    window.pharmacyScene = scene;
    scene.setDrugs(state.drugs);
    if (ui.heat) scene.setHeatmap(true, heatData());
    mountScene();
    if (!ui.phOpen) scheduleShelfMini();
    return scene;
  }).catch((err) => {
    console.error(err);
    sceneLoading = null;
    toast(t('noWebgl3d'), 'error', 5000);
    return null;
  }).finally(() => { $('#fullSlot').removeAttribute('data-loading'); }));
}
// Runs fn once the 3D pharmacy is loaded and its panel has finished opening.
function whenPharmacyReady(fn, opts) {
  const wasOpen = ui.phOpen, t0 = performance.now();
  return openPharmacy(opts).then((s) => {
    if (!s) return;
    const wait = (wasOpen ? 30 : 380) - (performance.now() - t0);
    setTimeout(fn, Math.max(30, wait));
  });
}

// ---------- navigation ----------
function go(view) {
  if (view === 'pharmacy') return openPharmacy();
  if (view === 'invoices' && !canUseInvoices()) { toast(t('invoiceCashier'), 'warn'); return; }
  if (ui.phOpen) closePharmacy();
  if (view === ui.view) return;
  // Slide forwards or backwards depending on where the screen sits in the menu.
  const order = $$('.nav-btn[data-view]').map((b) => b.dataset.view);
  document.documentElement.dataset.navDir = order.indexOf(view) < order.indexOf(ui.view) ? 'back' : 'fwd';
  transition(() => {
    ui.view = view;
    if (view !== 'sales') $('#payBar').hidden = true; else renderCart();
    $$('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
    $$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + view));
    translateStatic();
    renderView();
    mountScene();
  });
}

// The 3D pharmacy only shows while finding a drug or scanning shelves.
// Resolves with the scene once it is ready (null if 3D can't run here).
function openPharmacy({ focusSearch = false } = {}) {
  if (!ui.phOpen) {
    ui.phOpen = true;
    const ov = $('#view-pharmacy'); ov.classList.add('open'); ov.setAttribute('aria-hidden', 'false');
    translateStatic(); renderLegend(); mountScene();
  }
  if (focusSearch) setTimeout(() => $('#phSearch').focus(), 120);
  if (scene) return Promise.resolve(scene);
  const slot = $('#fullSlot'); slot.dataset.loading = t('loading3d');
  return ensureScene();
}

function closePharmacy() {
  if (!ui.phOpen) return;
  $('#view-pharmacy').classList.remove('clean');
  if (scan.active) stopScan();
  stopLayout(); stopFreeWalk(false);
  ui.phOpen = false;
  const ov = $('#view-pharmacy'); ov.classList.remove('open'); ov.setAttribute('aria-hidden', 'true');
  hideTooltip(); scene?.clearFocus(); translateStatic(); $('#walkBtn').hidden = true; scene?.stopWalk?.(); hideGuide();
  setTimeout(() => { if (!ui.phOpen) { mountScene(); refreshShelfMini(); } }, 400);
  if (ui.view === 'sales') setTimeout(() => { if (canFocusBehind()) $('#posSearch').focus(); }, 50);
}

function mountScene() {
  if (!scene) return;
  const host = $('#sceneHost');
  const target = ui.phOpen ? $('#fullSlot') : null;
  if (target) {
    // Catch up on changes made while the 3D view was closed.
    if (ui.scene3dStale === 'layout') scene.rebuildUnits(state.layout);
    else if (ui.scene3dStale) scene.setDrugs(state.drugs);
    if (ui.scene3dStale && ui.heat) scene.setHeatmap(true, heatData());
    ui.scene3dStale = null;
    if (host.parentElement !== target) target.appendChild(host); scene.start(); requestAnimationFrame(() => scene.resize());
  }
  else { document.body.appendChild(host); scene.stop(); hideTooltip(); }
}

function bindNav() {
  $$('.nav-btn').forEach((b) => b.addEventListener('click', () => {
    // Clicking Shelves while already there folds the shelf list in the menu.
    if (b.dataset.view === 'shelves') {
      if (ui.view === 'shelves' && !ui.phOpen) { toggleShelfTree(); renderShelfNav(true); return; }
      toggleShelfTree(true);
    }
    go(b.dataset.view);
  }));
  const shelvesActive = () => ui.view === 'shelves' && !ui.phOpen;
  bindShelfNav({
    isActive: shelvesActive,
    onNavigate: () => {
      if (ui.phOpen) closePharmacy();
      if (ui.view !== 'shelves') go('shelves'); else renderView();
    },
    onWalk: (unitId) => startFreeWalk(unitId),
  });
  document.addEventListener('shelf-change', () => renderView());
  const toShelvesPage = () => { if (ui.phOpen) closePharmacy(); if (ui.view !== 'shelves') go('shelves'); else renderView(); };
  initShelfFlyout({
    isOnShelves: shelvesActive,
    onPage: toShelvesPage,
    onPickSlot: (unit, level, drugId) => { showSlot(unit, level, drugId); toShelvesPage(); },
    onPick: (id) => { showShelf(id); toShelvesPage(); },
    onFront: () => openShelfView(),
    onWalk: () => startFreeWalk(null),
    onFind: () => openPharmacy({ focusSearch: true }),
  });
  $('#shelfMini').addEventListener('click', openShelfView);
  ['#findBtn', '#walkInBtn', '#scanPharmacyBtn', '#shelfMini', '#navShelvesBtn'].forEach((sel) => $(sel)?.addEventListener('pointerenter', prefetch3D, { once: true }));
  $('#findBtn').addEventListener('click', () => (ui.phOpen && !scan.active ? closePharmacy() : openPharmacy({ focusSearch: true })));
  $('#phClose').addEventListener('click', closePharmacy);
  $('#addDrugBtn').addEventListener('click', () => {
    if (cashierBlocked()) return;
    openDrugForm({ onSaved: (d) => { if (ui.phOpen && d.loc) scene?.focusDrug(d); } });
  });
  $('#scanPharmacyBtn').addEventListener('click', () => (scan.active ? stopScan() : startScan()));
  const toggleWalk = () => (scene?.walking ? stopFreeWalk() : startFreeWalk(null));
  $('#walkInBtn').addEventListener('click', toggleWalk);
  $('#phWalkBtn').addEventListener('click', toggleWalk);
  $('#walkExit').addEventListener('click', () => stopFreeWalk());
  // Tapping "In front of: shelf X" opens that shelf on the Shelves page.
  $('#walkNear').addEventListener('click', () => {
    const id = scene?.free?.near; if (!id) return;
    showShelf(id);
    if (ui.view === 'shelves') { closePharmacy(); renderView(); } else go('shelves');
  });
  bindJoystick();
  $('#alertsBtn').addEventListener('click', () => go('dashboard'));
  $('#langBtn').addEventListener('click', () => {
    setSetting('lang', isAr() ? 'en' : 'ar'); applySettings(); translateStatic(); scene?.setLang(state.settings.lang); renderAll();
  });
  $('#themeBtn').addEventListener('click', openSettings);
  $('#helpBtn').addEventListener('click', () => openModal({ title: t('shortcuts'), body: `<p style="line-height:2">${esc(t('shortcutsText'))}</p><p class="note">${esc(t('demoNote'))}</p>` }));
}

function renderView() {
  if (ui.view === 'sales') { renderCart(); renderStock(); renderQuickTiles($('#quickTiles')); renderParkedBar($('#parkedBar')); }
  if (ui.view === 'inventory') {
    const n = state.drugs.filter((d) => !(d.price > 0)).length; $('#pricesBadge').textContent = n || '';
    // "Reset demo" only makes sense while the catalogue is still the demo one.
    $('#resetBtn').hidden = !isDemoData() || accountsOn(); // with accounts it would upload demo data
    $('#startRealBtn').hidden = !isDemoData() || accountsOn();
  }
  renderDemoBar();
  if (ui.phOpen) { renderLegend(); if (scan.active) renderScanPanel(); }
  if (ui.view === 'inventory') renderInventory(detailActions());
  if (ui.view === 'customers') renderCustomers(detailActions());
  if (ui.view === 'orders') renderOrders();
  if (ui.view === 'invoices') renderInvoices();
  if (ui.view === 'shelves') renderShelves(shelfActions());
  renderShelfNav(ui.view === 'shelves' && !ui.phOpen);
  if (ui.view === 'dashboard') { renderDashboard(detailActions()); renderOffsite(); }
}

function renderAll() { renderView(); renderAlerts(); }

// Controls that only a pharmacist may use are not shown to a cashier. The
// server still refuses them if they are reached another way (7lmiq.md F-02).
function syncRoleControls() {
  const cashier = isCashier();
  // `hidden` alone loses to a class that sets `display`; set both.
  for (const sel of ['#addDrugBtn', '#pricesBtn', '#scanPharmacyBtn', '#editLayoutBtn']) { const b = $(sel); if (b) { b.hidden = cashier; b.style.display = cashier ? 'none' : ''; } }
  const imp = $('#importSheet')?.closest('label');
  if (imp) { imp.hidden = cashier; imp.style.display = cashier ? 'none' : ''; }
}

// The bell counts only what needs doing today: expired stock still on the shelves
// and drugs that have run out. Low stock and "expiring soon" stay on the Dashboard.
function renderAlerts() {
  const expired = new Set(expiredBatches().map((x) => x.d.id)).size;
  const out = state.drugs.filter((d) => status(d) === 'out').length;
  const n = expired + out;
  const b = $('#alertCount');
  if (b.textContent !== String(n)) { b.textContent = n; b.classList.add('bump'); setTimeout(() => b.classList.remove('bump'), 300); }
  b.style.display = n ? '' : 'none';
  b.classList.toggle('calm', !expired);
  const parts = [expired && `${expired} ${t('alertsExpired')}`, out && `${out} ${t('alertsOut')}`].filter(Boolean);
  const btn = $('#alertsBtn');
  btn.title = parts.join(' · ') || t('alertsNone');
  btn.setAttribute('aria-label', btn.title);
}

const detailActions = () => ({
  onAdd: (id) => { if (ui.view !== 'sales') go('sales'); addToCart(id); },
  onLocate: (id) => locate(id),
  onWalk: (id) => walkMeThere(id),
  onOpen: (id) => openDetail(id),
  onEdit: (id) => { if (!cashierBlocked()) openDrugForm({ drug: getDrug(id) }); },
  onReturn: (sale) => { if (!cashierBlocked('pharmacistOnlyReturn')) openReturn(sale); },
  onLabel: (id) => openLabels([id]),
  onFilter: (key) => {
    if (key === 'expired') { $('#expiredList')?.closest('.card')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
    setInvFilter(key); go('inventory');
  },
});

function openDetail(id) { const d = getDrug(id); if (d) openDrugDetail(d, detailActions()); }

// ---------- shelves page ----------
// Opens the 3D pharmacy (if needed) and runs fn once the scene is showing.
function inPharmacy(fn) {
  stopFreeWalk(false);
  whenPharmacyReady(fn);
}
const shelfActions = () => ({
  onOpen: (id) => openDetail(id),
  onAdd: (id) => { go('sales'); setTimeout(() => addToCart(id), 60); },
  onLocate: (id) => locate(id),
  onWalk: (id) => walkMeThere(id),
  onShowSlot: (loc) => inPharmacy(() => scene?.focusSlot(loc, { path: false })),
  onShowUnit: (id) => { const u = unitById(id); inPharmacy(() => scene?.focusSlot({ unit: id, level: Math.floor((u.levels - 1) / 2), slot: Math.floor(u.slots / 2) }, { path: false })); },
  onWalkTo: (loc) => inPharmacy(() => scene?.walkTo(loc)),
  onVideo: () => openVideoLayout(),
  onPhotoBuild: () => startPhotoBuild(),
});

// ---------- build from photos ----------
// After building, open the 3D pharmacy on the first new unit.
function startPhotoBuild() {
  openPhotoBuild({
    onBuilt: (ids) => {
      const u = ids[0] && unitById(ids[0]); if (!u) return;
      inPharmacy(() => scene?.focusSlot({ unit: u.id, level: Math.floor((u.levels - 1) / 2), slot: Math.floor(u.slots / 2) }, { path: true }));
    },
  });
}

// ---------- walk me there ----------
// Opens the 3D pharmacy at the front door and walks, at eye height, along the
// floor arrows to the drug's shelf, with turn-by-turn directions on screen.
const guide = { id: null };
function walkMeThere(id) {
  const d = getDrug(id); if (!d) return;
  if (!d.loc) { toast(`${drugName(d)}: ${t('location')} —`, 'warn'); if (!cashierBlocked()) openDrugForm({ drug: d }); return; }
  stopFreeWalk(false);
  $('#view-pharmacy').classList.remove('clean');
  whenPharmacyReady(() => {
    if (!scene) return;
    $('#walkBtn').hidden = true; hideTooltip();
    guide.id = d.id; ui.lastLocated = d.id;
    $('#view-pharmacy').classList.add('guiding');
    const u = unitById(d.loc.unit);
    const hud = $('#guideHud');
    hud.querySelector('[data-gh-name]').textContent = drugName(d);
    hud.querySelector('[data-gh-where]').textContent = `${unitName(u)} · ${t('level')} ${d.loc.level + 1} · ${t('slot')} ${d.loc.slot + 1}`;
    hud.classList.remove('arrived');
    hud.hidden = false;
    let lastStep = -1;
    const route = scene.walkTo(d.loc, {
      onProgress: ({ step, steps, left }) => {
        hud.querySelector('[data-gh-left]').textContent = left > 0.05 ? `${Math.ceil(left)} ${t('metres')}` : '';
        if (step !== lastStep) { lastStep = step; renderGuideSteps(steps, step, u, d); }
      },
      onArrive: () => {
        hud.classList.add('arrived');
        hud.querySelector('[data-gh-left]').textContent = '✓';
        renderGuideButtons(true, d);
        scene.focusDrug(d);
      },
    });
    renderGuideSteps(route.steps, 0, u, d);
    renderGuideButtons(false, d);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) scene.skipWalk();
  });
}
function stepText(st, u, d) {
  const m = `${Math.max(1, Math.round(st.metres || 0))} ${t('metres')}`;
  if (st.turn === 'start') return st.metres < 2 ? t('wkStart') : `${t('wkStart')} · ${m}`;
  if (st.turn === 'left') return `↰ ${t('wkLeft')} · ${m}`;
  if (st.turn === 'right') return `↱ ${t('wkRight')} · ${m}`;
  if (st.turn === 'straight') return `↑ ${t('wkStraight')} · ${m}`;
  const side = { left: t('wkOnLeft'), right: t('wkOnRight'), ahead: t('wkAhead') }[st.side];
  return `📍 ${side}: ${unitName(u)} · ${t('level')} ${d.loc.level + 1} · ${t('slot')} ${d.loc.slot + 1}`;
}
function renderGuideSteps(steps, current, u, d) {
  $('#guideHud [data-gh-steps]').innerHTML = steps.map((st, i) =>
    `<li class="${i < current ? 'done' : i === current ? 'now' : ''}" ${i === current ? 'aria-current="step"' : ''}>${esc(stepText(st, u, d))}</li>`).join('');
}
function renderGuideButtons(arrived, d) {
  $('#guideHud [data-gh-btns]').innerHTML = arrived
    ? `${d.qty > 0 ? `<button type="button" class="btn sm primary" data-gh="add">＋ ${t('addToSale')}</button>` : ''}<button type="button" class="btn sm" data-gh="again">↻ ${t('wkAgain')}</button><button type="button" class="btn sm ghost" data-gh="close">${t('close')}</button>`
    : `<button type="button" class="btn sm primary" data-gh="skip">⏭ ${t('wkSkip')}</button><button type="button" class="btn sm ghost" data-gh="stop">✕ ${t('wkStop')}</button>`;
}
function hideGuide() {
  guide.id = null;
  const hud = $('#guideHud'); if (hud) hud.hidden = true;
  $('#view-pharmacy').classList.remove('guiding');
}

// ---------- walk-in mode ----------
function startFreeWalk(nearUnit) {
  if (scan.active) stopScan();
  stopLayout();
  const begin = () => {
    $('#walkBtn').hidden = true; hideTooltip();
    scene.startFreeWalk(typeof nearUnit === 'string' ? nearUnit : null);
    $('#walkHud').hidden = false;
    $('#view-pharmacy').classList.add('walking');
    $('#walkInBtn').classList.add('on'); $('#phWalkBtn').classList.add('on');
    document.activeElement?.blur?.();
  };
  if (ui.phOpen && scene) begin(); else whenPharmacyReady(begin);
}

function stopFreeWalk(resetView = true) {
  if (!scene?.walking) return;
  scene.stopFreeWalk();
  $('#walkHud').hidden = true; $('#walkNear').hidden = true;
  $('#view-pharmacy').classList.remove('walking');
  $('#walkInBtn').classList.remove('on'); $('#phWalkBtn').classList.remove('on');
  if (resetView) scene.resetView();
}

function showNearUnit(id) {
  const el = $('#walkNear'); const u = id && unitById(id);
  if (!u) { el.hidden = true; return; }
  const n = state.drugs.filter((d) => d.loc?.unit === u.id).length;
  el.innerHTML = `<i style="background:${u.color}">${esc(u.id)}</i><span><small>${t('youAreAt')}</small><b>${esc(unitName(u))}</b></span><em>${n} ${t('lines')}</em>`;
  el.hidden = false;
}

// On-screen joystick for touch screens (also works with a mouse).
function bindJoystick() {
  const base = $('#walkJoy'), knob = base.querySelector('.walk-knob');
  let id = null;
  const move = (e) => {
    const r = base.getBoundingClientRect(), R = r.width / 2;
    let x = e.clientX - (r.left + R), y = e.clientY - (r.top + R);
    const d = Math.hypot(x, y); if (d > R) { x *= R / d; y *= R / d; }
    knob.style.transform = `translate(${x}px, ${y}px)`;
    scene?.setJoystick(x / R, -y / R);
  };
  const end = () => { id = null; knob.style.transform = ''; scene?.setJoystick(0, 0); };
  base.addEventListener('pointerdown', (e) => { id = e.pointerId; base.setPointerCapture(id); move(e); e.preventDefault(); });
  base.addEventListener('pointermove', (e) => { if (e.pointerId === id) move(e); });
  base.addEventListener('pointerup', end); base.addEventListener('pointercancel', end);
}

function locate(id) {
  const d = getDrug(id); if (!d) return;
  stopFreeWalk(false);
  if (!d.loc) { toast(`${drugName(d)}: ${t('location')} —`, 'warn'); if (!cashierBlocked()) openDrugForm({ drug: d }); return; }
  const u = unitById(d.loc.unit);
  $('#view-pharmacy').classList.remove('clean');
  whenPharmacyReady(() => {
    scene?.focusDrug(d);
    ui.lastLocated = d.id; $('#walkBtn').hidden = false;
    toast(`📍 ${drugName(d)} → ${unitName(u)} · ${t('level')} ${d.loc.level + 1} · ${t('slot')} ${d.loc.slot + 1}`, 'info', 3600);
  });
}

// ---------- shelf thumbnail in the side menu ----------
// The picture is kept from the last time the 3D pharmacy was loaded, so the
// till can start without loading 3D just to draw it.
const MINI = 'pharmacy3d.shelfMini';
let miniTimer;
function showCachedShelfMini() {
  let src = null; try { src = localStorage.getItem(MINI); } catch (_) { /* */ }
  if (src) { $('#shelfMiniImg').src = src; $('#shelfMini').classList.remove('loading'); return; }
  // New device: the picture is made the first time the 3D pharmacy is opened.
  // (Building 3D in the background just for this froze a slow till for ~1.5 s.)
}
function refreshShelfMini() {
  if (!scene || ui.phOpen) return;
  try {
    const src = scene.snapshot();
    $('#shelfMiniImg').src = src; $('#shelfMini').classList.remove('loading');
    try { localStorage.setItem(MINI, src); } catch (_) { /* storage full: keep the in-page copy */ }
  } catch (_) { /* WebGL unavailable */ }
}
function scheduleShelfMini() { clearTimeout(miniTimer); miniTimer = setTimeout(refreshShelfMini, 900); }
function openShelfView() {
  $('#view-pharmacy').classList.add('clean');
  openPharmacy().then((s) => setTimeout(() => {
    if (!s) return;
    s.clearFocus();
    const v = s.frontView();
    if (v.fov && v.fov > s.camera.fov + 0.5) s.setFov(v.fov);
    s.flyTo(v.pos, v.target, 1.2);
  }, 30));
}
// Start fetching the 3D code as soon as the pointer heads for a 3D button.
function prefetch3D() { if (!scene) load3D().catch(() => {}); }

// ---------- settings ----------
const fmtWhen = (iso) => new Date(iso).toLocaleString(isAr() ? 'ar-IQ' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// ---------- one till per browser ----------
// Shown in a tab that is not the till (opened second, or the till moved away).
function showTabNotice(kind) {
  let el = $('#tabNotice');
  if (!el) {
    el = document.createElement('div');
    el.id = 'tabNotice'; el.className = 'tab-notice';
    el.setAttribute('role', 'alertdialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-labelledby', 'tabNoticeTitle');
    document.body.appendChild(el);
  }
  const moved = kind === 'moved';
  el.innerHTML = `<div class="tab-notice-box">
      <div class="tn-ic" aria-hidden="true"><svg viewBox="0 0 24 24"><rect x="3" y="5" width="13" height="11" rx="2"/><path d="M8 19h11a2 2 0 0 0 2-2V9"/></svg></div>
      <h2 id="tabNoticeTitle">${t(moved ? 'tabMovedTitle' : 'tabOtherTitle')}</h2>
      <p>${t(moved ? 'tabMovedText' : 'tabOtherText')}</p>
      <button class="btn primary big" data-takeover>${t('useHere')}</button>
      <small data-tn-msg role="status"></small></div>`;
  el.hidden = false;
  closePharmacy(); hideTooltip(); scene?.stop?.();
  const btn = el.querySelector('[data-takeover]'), msg = el.querySelector('[data-tn-msg]');
  btn.addEventListener('click', async () => {
    btn.disabled = true; msg.textContent = t('movingTill');
    const ok = await takeOverTab();
    if (!ok) { btn.disabled = false; msg.textContent = t('closeOtherTab'); }
  });
  setTimeout(() => btn.focus(), 50);
}

// ---------- copies kept off this computer ----------
const offsiteOld = (o) => !o || Date.now() - new Date(o.at).getTime() > 7 * 864e5;
// On start: write today's copy to the backup folder if the browser still allows
// it; otherwise ask with one click. Remind (once a day) when no copy has left
// this computer for a week and sync isn't set up.
async function offsiteBackupOnStart() {
  try {
    const r = await saveToFolder();
    if (r === 'needs-permission') {
      toast(`📁 ${t('folderNeedsOk')}`, 'warn', 12000, async () => {
        try { if ((await saveToFolder({ interactive: true })) === 'saved') toast(`${t('folderSaved')} ${(await folderStatus())?.name || ''}`, 'ok'); } catch (_) { /* */ }
      });
      return;
    }
    if (syncConfig() || !offsiteOld(await lastOffsite())) return;
    const day = localDay();
    let shown = null; try { shown = localStorage.getItem('pharmacy3d.offsiteNudge'); } catch (_) { /* */ }
    if (shown === day) return;
    try { localStorage.setItem('pharmacy3d.offsiteNudge', day); } catch (_) { /* */ }
    toast(`⚠ ${t('offsiteTitle')}`, 'warn', 12000, () => go('dashboard'));
  } catch (err) { console.warn('off-site backup', err); }
}

// Dashboard banner while no copy of the data lives anywhere but this computer.
async function renderOffsite() {
  const box = $('#offsite'); if (!box) return;
  if (syncConfig()) { box.innerHTML = ''; return; }
  const [last, folder] = await Promise.all([lastOffsite(), folderSupported() ? folderStatus() : null]);
  const needsOk = folder && folder.permission !== 'granted';
  if (!offsiteOld(last) && !needsOk) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="offsite-card" role="status"><div class="oc-ic" aria-hidden="true">⚠</div>
    <div class="grow"><b>${t('offsiteTitle')}</b><p>${t('offsiteText')}</p><small>${t('offsiteLast')}: ${last ? esc(fmtWhen(last.at)) : t('never')}</small></div>
    <div class="oc-acts">${folderSupported() ? `<button class="btn primary" data-oc="folder">📁 ${needsOk ? t('folderNeedsOk') : folder ? t('saveToFolderNow') : t('chooseFolder')}</button>` : ''}
      <button class="btn" data-oc="download">⬇ ${t('downloadBackup')}</button><button class="btn ghost" data-oc="sync">🔄 ${t('setupSync')}</button></div></div>`;
}
function bindOffsite() {
  $('#offsite')?.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-oc]'); if (!b) return;
    try {
      if (b.dataset.oc === 'folder') {
        const has = await folderStatus();
        const r = has ? await saveToFolder({ interactive: true, force: true }) : await chooseFolder();
        if (r === 'saved') toast(`${t('folderSaved')} ${(await folderStatus())?.name || ''}`, 'ok');
      } else if (b.dataset.oc === 'download') {
        download(`pharmacy-backup-${localDay()}.json`, exportJSON()); await noteOffsite('download');
      } else openSyncSetup(() => renderOffsite());
    } catch (err) { if (err?.name !== 'AbortError') toast(String(err.message || err), 'error'); }
    renderOffsite();
  });
}

// ---------- seven-day trial countdown ----------
// The database is the guard; this is the visible clock and the export door.
function trialLeft() {
  const m = myMember();
  if (m?.trialStatus !== 'active' || !m.trialEndsAt) return null;
  const ms = Date.parse(m.trialEndsAt) - Date.now();
  return { m, days: Math.max(0, Math.ceil(ms / 864e5)), ended: m.trialExpired === true || ms <= 0 };
}
function renderTrialBar() {
  const bar = $('#trialBar'); if (!bar) return;
  const tr = trialLeft();
  if (!tr) {
    // No account trial: the countdown of a trial link, if this browser has one.
    const html = licenceBar();
    bar.hidden = !html; bar.innerHTML = html;
    if (html) bar.className = licenceBarClass();
    return;
  }
  const label = tr.ended ? t('trialEnded') : `${tr.days} ${t(tr.days === 1 ? 'trialDayLeft' : 'trialDaysLeft')}`;
  bar.className = `trial-bar${tr.ended ? ' ended' : tr.days <= 2 ? ' soon' : ''}`;
  bar.hidden = false;
  bar.innerHTML = `<span class="tb-ic" aria-hidden="true">${tr.ended ? '⏳' : '◷'}</span>
    <span class="tb-text"><b>${esc(tr.m.shopName || state.settings.shopName || '')}</b> · ${esc(label)}<small>${t('trialRemoveNote')}</small></span>
    <button class="btn sm" type="button" data-trial-export>⬇ ${t('trialExport')}</button>`;
  if (tr.ended) showTrialEnded();
}
function bindTrial() {
  renderTrialBar();
  onAccountChange(renderTrialBar);
  $('#trialBar')?.addEventListener('click', (e) => {
    if (!e.target.closest('[data-trial-export]')) return;
    download(`pharmacy-trial-${localDay()}.json`, exportJSON());
    toast(t('trialExported'), 'ok', 5000);
  });
  setInterval(renderTrialBar, 60_000);
}

// Settings test: the same timing rule as the reader, on one field, with a plain
// answer so a shop can tell a reader from fast typing.
function bindScanTest(root) {
  const input = root.querySelector('[data-scan-test]');
  const out = root.querySelector('[data-scan-test-out]');
  if (!input || !out) return;
  let buf = '', last = 0, timer = 0, gaps = [];
  const reset = () => { clearTimeout(timer); timer = 0; buf = ''; last = 0; gaps = []; };
  input.addEventListener('keydown', (e) => {
    const cfg = scanSettings();
    const now = performance.now();
    if (!buf || now - last > cfg.gap) { buf = ''; gaps = []; }
    else if (buf && e.key !== 'Enter') gaps.push(now - last);
    last = now;
    if (e.key === 'Enter') {
      // Same rule as the live listener, so the test reports what a real scan
      // would do instead of accepting human-speed typing.
      const ok = readEvidence(buf.length, gaps, cfg).ok;
      const code = buf; reset();
      out.dataset.ok = ok ? '1' : '0';
      out.textContent = ok ? `${t('scanTestOk')}: ${code}` : t('scanTestFail');
      input.value = '';
      e.preventDefault();
      return;
    }
    if (e.key.length === 1) {
      buf += e.key;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (buf.length && !readEvidence(buf.length, gaps, scanSettings()).ok) out.textContent = t('scanTestFail');
        reset();
      }, cfg.gap + 120);
    }
  });
}

function openSettings() {
  const sc = scanSettings();
  const cur = state.settings.theme === 'auto' ? 'auto' : themeOf(state.settings.theme).id;
  const light = themeOf('coral'), dark = themeOf('night');
  const AUTO = { id: 'auto', en: t('themeAuto'), ar: t('themeAuto'), dark: false, auto: true, sw: [light.sw[0], light.sw[1], dark.sw[0], dark.sw[1], light.sw[2]] };
  const themeName = (id) => (id === 'auto' ? t('themeAuto') : (isAr() ? themeOf(id).ar : themeOf(id).en));
  const tile = (th) => `<button class="theme-tile ${th.id === cur ? 'on' : ''}" data-theme-id="${th.id}" ${th.auto ? `title="${esc(t('themeAutoHint'))}"` : ''}>
      <div class="theme-mock ${th.auto ? 'auto' : ''}" style="background:${th.sw[3]}"><div class="s" style="background:${th.sw[0]}"></div>
        <div class="m"><b style="background:${th.dark ? '#172033' : '#fff'}"></b><i style="background:${th.dark ? '#172033' : '#fff'};border-inline-start:3px solid ${th.sw[1]}"></i><i style="background:${th.sw[2]}"></i></div></div>
      <div class="theme-name">${esc(themeName(th.id))}${th.id === cur ? ' ✓' : ''}</div>
      <div class="theme-dots">${th.sw.map((c) => `<span style="background:${c}"></span>`).join('')}</div></button>`;
  const cashier = isCashier();
  const body = `
    <div class="set-section"><h4>${t('themeLabel')}</h4><div class="theme-grid">${[AUTO, ...THEMES].map(tile).join('')}</div></div>
    <div class="set-section"><h4>${t('quality3d')}</h4><p class="note" style="margin:0 0 8px">${t('quality3dHint')}${scene ? ` ${t('qualityNow')}: <b>${t('q_' + scene.quality)}</b>.` : ''}</p>
      <div class="seg">${['auto', 'low', 'normal', 'high'].map((q) => `<button data-q3d="${q}" class="${(state.settings.quality3d || 'auto') === q ? 'on' : ''}">${t('q_' + q)}</button>`).join('')}</div></div>
    <div class="set-section"><h4>${t('language')}</h4><div class="seg"><button data-lang="en" class="${isAr() ? '' : 'on'}">English</button><button data-lang="ar" class="${isAr() ? 'on' : ''}">العربية</button></div></div>
    ${cashier ? '' : `<div class="set-section"><h4>${t('expiryWarn')}</h4><input type="number" min="7" max="365" step="1" data-expiry value="${state.settings.expiryDays || 60}" style="width:120px" /></div>
    <div class="set-section"><h4>${t('scannerSettings')}</h4>
      <div class="fields">
        <div class="field"><label>${t('scanGap')}</label><input type="number" min="40" max="800" step="10" data-scan-gap value="${sc.gap}" /></div>
        <div class="field"><label>${t('scanMinLength')}</label><input type="number" min="1" max="40" step="1" data-scan-min value="${sc.minLength}" /></div>
        <div class="field"><label>${t('scanPrefix')}</label><input data-scan-prefix value="${esc(sc.prefix)}" autocomplete="off" /></div>
        <div class="field"><label>${t('scanSuffix')}</label><input data-scan-suffix value="${esc(sc.suffix)}" placeholder="${t('scanSuffixHint')}" autocomplete="off" /></div>
      </div>
      <label class="toggle"><input type="checkbox" data-scan-on-enter ${sc.enter ? 'checked' : ''}/> ${t('scanEnter')}</label>
      <p class="note" style="margin:6px 0 8px">${t('scanGapHint')}</p>
      <div class="scan-test"><input data-scan-test autocomplete="off" placeholder="${t('scanTestHint')}" /><div class="note" data-scan-test-out>${t('scanTestWaiting')}</div></div>
    </div>
    ${accountsOn() ? '' : `<div class="set-section"><h4>${t('staffLogins')}</h4><p class="note" style="margin:0 0 8px">${loginsOn() ? t('staffHelpOn') : t('staffHelpOff')}</p><button class="btn" data-staff-mgr>👥 ${loginsOn() ? t('manageStaff') : t('turnOnLogins')}</button>
      ${loginsOn() ? '' : `<div style="margin-top:10px"><label class="note">${t('staff')}</label><br><input type="text" data-staff value="${esc(state.settings.staff || '')}" style="max-width:280px" /></div>`}</div>`}
    <div class="set-section"><h4>${t('receiptSettings')}</h4>
      <div class="fields">
        <div class="field"><label>${t('shopName')}</label><input data-shop="shopName" value="${esc(state.settings.shopName || '')}" placeholder="Al-Shifa Pharmacy" /></div>
        <div class="field"><label>${t('shopNameAr')}</label><input data-shop="shopNameAr" dir="rtl" value="${esc(state.settings.shopNameAr || '')}" placeholder="صيدلية الشفاء" /></div>
        <div class="field"><label>${t('shopAddress')}</label><input data-shop="shopAddress" value="${esc(state.settings.shopAddress || '')}" /></div>
        <div class="field"><label>${t('shopPhone')}</label><input data-shop="shopPhone" inputmode="tel" value="${esc(state.settings.shopPhone || '')}" /></div>
        <div class="field full"><label>${t('receiptNote')}</label><input data-shop="receiptNote" value="${esc(state.settings.receiptNote || '')}" placeholder="${t('receiptNotePh')}" /></div>
      </div>
      <div class="logo-row"><div class="logo-prev" data-logo-prev>${state.settings.shopLogo ? `<img src="${esc(state.settings.shopLogo)}" alt="">` : '🏥'}</div>
        <label class="btn sm">${t('chooseLogo')}<input type="file" accept="image/*" data-logo hidden /></label>
        <button class="btn sm ghost" data-logo-clear ${state.settings.shopLogo ? '' : 'hidden'}>${t('removeLogo')}</button>
        <label class="toggle"><input type="checkbox" data-receipt-both ${state.settings.receiptBoth !== false ? 'checked' : ''}/> ${t('receiptBoth')}</label>
        <button class="btn sm ghost" data-receipt-preview>${t('previewReceipt')}</button></div></div>
    <div class="set-section"><label class="toggle"><input type="checkbox" data-cashier ${state.settings.cashier ? 'checked' : ''}/> ${t('cashierMode')}</label>
      <label class="toggle"><input type="checkbox" data-hide-fin ${state.settings.hideTillFin ? 'checked' : ''}/> ${t('hideTillFin')}</label></div>`}
    ${syncSection()}
    ${cashier ? '' : `<div class="set-section"><h4>${t('backupFolder')}</h4><p class="note" style="margin:0 0 8px">${t('backupFolderHint')}</p><div data-folder class="folder-row"></div></div>
    <div class="set-section"><h4>${t('backups')}</h4><p class="note" style="margin:0 0 8px">${t('backupHint')}</p><div data-backups class="list" style="padding:0"></div>
      <div class="detail-actions"><button class="btn" data-backup-now>${t('backupNow')}</button><button class="btn ghost" data-backup-dl>${t('export')} (.json)</button></div></div>`}`;
  const m = openModal({ title: t('settings'), body, wide: true });
  m.body.addEventListener('click', (e) => {
    const tb = e.target.closest('[data-theme-id]');
    if (tb) {
      transition(() => { setSetting('theme', tb.dataset.themeId); applySettings(); });
      m.body.querySelectorAll('[data-theme-id]').forEach((x) => {
        const on = x === tb; x.classList.toggle('on', on);
        x.querySelector('.theme-name').textContent = themeName(x.dataset.themeId) + (on ? ' ✓' : '');
      });
      return;
    }
    const qb = e.target.closest('[data-q3d]');
    if (qb) {
      setSetting('quality3d', qb.dataset.q3d); scene?.setQuality(qb.dataset.q3d);
      m.body.querySelectorAll('[data-q3d]').forEach((x) => x.classList.toggle('on', x === qb));
      toast(`${t('quality3d')}: ${t('q_' + qb.dataset.q3d)}${scene && qb.dataset.q3d === 'auto' ? ` (${t('q_' + scene.quality)})` : ''}`, 'ok');
      return;
    }
    const lb = e.target.closest('[data-lang]');
    if (lb && lb.dataset.lang !== state.settings.lang) {
      setSetting('lang', lb.dataset.lang); applySettings(); translateStatic(); scene?.setLang(state.settings.lang); renderAll();
      m.close(); openSettings();
    }
  });
  bindSyncSection(m.body, () => { m.close(); openSettings(); });
  if (cashier) return;
  m.body.querySelectorAll('[data-shop]').forEach((inp) => inp.addEventListener('change', () => setSetting(inp.dataset.shop, inp.value.trim())));
  const saveScan = (patch) => setSetting('scanner', { ...scanSettings(), ...patch });
  const scanNumber = (sel, key, min, max) => {
    const el = m.body.querySelector(sel);
    el.addEventListener('change', () => {
      const v = Math.max(min, Math.min(max, Math.round(Number(el.value) || 0)));
      el.value = v; saveScan({ [key]: v });
    });
  };
  scanNumber('[data-scan-gap]', 'gap', 40, 800);
  scanNumber('[data-scan-min]', 'minLength', 1, 40);
  m.body.querySelector('[data-scan-prefix]').addEventListener('change', (e) => saveScan({ prefix: e.target.value.trim() }));
  m.body.querySelector('[data-scan-suffix]').addEventListener('change', (e) => saveScan({ suffix: e.target.value.trim() }));
  m.body.querySelector('[data-scan-on-enter]').addEventListener('change', (e) => saveScan({ enter: e.target.checked }));
  bindScanTest(m.body);
  m.body.querySelector('[data-receipt-both]').addEventListener('change', (e) => setSetting('receiptBoth', e.target.checked));
  m.body.querySelector('[data-logo]').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const url = await readLogo(f); setSetting('shopLogo', url);
      m.body.querySelector('[data-logo-prev]').innerHTML = `<img src="${esc(url)}" alt="">`; m.body.querySelector('[data-logo-clear]').hidden = false;
    } catch (_) { toast(t('logoFailed'), 'error'); }
  });
  m.body.querySelector('[data-logo-clear]').addEventListener('click', (e) => { setSetting('shopLogo', ''); m.body.querySelector('[data-logo-prev]').textContent = '🏥'; e.target.hidden = true; });
  m.body.querySelector('[data-receipt-preview]').addEventListener('click', () => {
    const last = [...state.sales].reverse().find((x) => x.type !== 'refund');
    if (!last) { toast(t('noSalesToday'), 'info'); return; }
    openModal({ title: t('previewReceipt'), body: receiptHTML(last), footer: `<button class="btn primary" data-close>${t('close')}</button>` });
  });
  m.body.querySelector('[data-staff]')?.addEventListener('change', (e) => setSetting('staff', e.target.value.trim()));
  m.body.querySelector('[data-staff-mgr]')?.addEventListener('click', () => { m.close(); openStaffManager(); });
  m.body.querySelector('[data-cashier]').addEventListener('change', (e) => { setSetting('cashier', e.target.checked); applySettings(); });
  m.body.querySelector('[data-hide-fin]').addEventListener('change', (e) => { setSetting('hideTillFin', e.target.checked); applySettings(); });
  // Backup folder (USB drive / cloud folder): where it is, when it was last written.
  const drawFolder = async () => {
    const box = m.body.querySelector('[data-folder]');
    if (!folderSupported()) { box.innerHTML = `<p class="note" style="margin:0">${t('folderUnsupported')}</p>`; return; }
    const f = await folderStatus();
    const when = f?.last ? fmtWhen(f.last.at) : t('never');
    box.innerHTML = f
      ? `<div class="list-row"><div class="grow"><b>📁 ${esc(f.name)}</b><br><small>${t('lastSaved')}: ${esc(when)}${f.permission !== 'granted' ? ` · ${t('folderNeedsOk')}` : ''}</small></div>
           <button class="btn sm" data-folder-save>${t('saveToFolderNow')}</button><button class="btn sm ghost" data-folder-pick>${t('changeFolder')}</button></div>`
      : `<div class="list-row"><div class="grow"><small>${t('folderNone')}</small></div><button class="btn sm primary" data-folder-pick>📁 ${t('chooseFolder')}</button></div>`;
  };
  drawFolder();
  m.body.addEventListener('click', async (e) => {
    const pick = e.target.closest('[data-folder-pick]'), save = e.target.closest('[data-folder-save]');
    if (!pick && !save) return;
    try {
      const r = pick ? await chooseFolder() : await saveToFolder({ interactive: true, force: true });
      if (r === 'saved') toast(`${t('folderSaved')} ${(await folderStatus())?.name || ''}`, 'ok');
    } catch (err) { if (err?.name !== 'AbortError') toast(String(err.message || err), 'error'); }
    drawFolder();
  });
  const drawBackups = async () => {
    const list = await listBackups();
    const locale = isAr() ? 'ar-IQ' : 'en-GB';
    m.body.querySelector('[data-backups]').innerHTML = list.map((b) => `<div class="list-row"><div class="grow"><b>${new Date(b.at).toLocaleString(locale, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</b><br><small>${b.drugs} ${t('lines')} · ${b.sales} ${t('salesCount').toLowerCase()} · ${Math.round(b.size / 1024)} KB</small></div><button class="btn sm ghost" data-dl-day="${b.day}">⬇</button><button class="btn sm" data-restore-day="${b.day}">${t('restoreThis')}</button></div>`).join('') || `<div class="empty-note">${t('noBackups')}</div>`;
  };
  drawBackups();
  m.body.addEventListener('click', async (e) => {
    if (e.target.closest('[data-backup-now]')) { await backupNow(); toast(t('backedUp'), 'ok'); drawBackups(); }
    if (e.target.closest('[data-backup-dl]')) { download(`pharmacy-backup-${localDay()}.json`, exportJSON()); noteOffsite('download'); drawFolder(); }
    const dl = e.target.closest('[data-dl-day]'); if (dl && !cashierBlocked()) { const data = await getBackup(dl.dataset.dlDay); if (data) download(`pharmacy-backup-${dl.dataset.dlDay}.json`, JSON.stringify(redactSnapshot(data), null, 2)); }
    const rs = e.target.closest('[data-restore-day]');
    if (rs && !blockedBySync() && await requirePharmacist('reasonRestore') && await confirmBox(t('confirmRestore'), t('restoreThis'))) { await restoreBackup(rs.dataset.restoreDay); clearSale(); applySettings(); translateStatic(); toast(t('restored'), 'ok'); }
  });
  m.body.querySelector('[data-expiry]').addEventListener('change', (e) => {
    const v = Math.max(7, Math.min(365, Math.round(Number(e.target.value) || 60)));
    e.target.value = v; setSetting('expiryDays', v); renderAll();
  });
}

// ---------- sales: search ----------
function resultRow(d, i, sel) {
  const s = status(d);
  return `<div class="result ${i === sel ? 'sel' : ''}" data-id="${d.id}">
    <span class="swatch" style="background:${d.color}"></span>
    <div class="r-main"><div class="r-name">${esc(drugName(d))} ${d.rx ? `<span class="pill rx">Rx</span>` : ''}</div>
      <div class="r-sub">${esc(d.generic || '')} · ${esc(locLabel(d.loc))} · ${d.qty} ${t('units')}</div></div>
    ${s !== 'ok' ? statusPill(d) : ''}
    <div class="r-price">${money(d.price)}<small class="fin till">${t('cost')} ${money(d.cost)}</small></div>
    <button class="icon-btn r-locate" data-locate-id="${d.id}" title="${t('findOnShelf')}"><svg viewBox="0 0 24 24"><path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/></svg></button>
  </div>`;
}

function renderResults(box, list, sel, q) {
  if (!q) { box.classList.remove('open'); return; }
  box.innerHTML = list.length ? list.map((d, i) => resultRow(d, i, sel)).join('')
    : `<div class="empty">${t('noResults')}${/^\d{6,}$/.test(q) ? ` · <a href="#" data-addcode="${esc(q)}">${t('addIt')}</a>` : ''}</div>`;
  box.classList.add('open');
}

function bindSearch(input, box, onPick, selKey, chip) {
  // This box reads a scan itself (quantity prefix, GS1 pack checks), so the
  // global reader listener leaves its keys alone.
  input.dataset.scanField = '';
  let list = [];
  const parse = () => (chip ? parseQty(input.value) : { n: 1, q: latinDigits(input.value).trim() });
  const update = () => {
    const { n, q } = parse();
    if (chip) { chip.hidden = n === 1 && !/^\s*1\s*[*x×]/.test(latinDigits(input.value)); chip.textContent = '×' + n; }
    list = searchDrugs(state.drugs, q); ui[selKey] = 0; renderResults(box, list, 0, q);
  };
  const done = () => { input.value = ''; list = []; ui[selKey] = 0; box.classList.remove('open'); if (chip) chip.hidden = true; };
  input.addEventListener('input', update);
  input.addEventListener('focus', () => { if (input.value.trim()) update(); });
  input.addEventListener('blur', () => setTimeout(() => box.classList.remove('open'), 150));
  input.addEventListener('keydown', (e) => {
    if (keepGS(e, input)) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); if (!list.length) return;
      ui[selKey] = (ui[selKey] + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
      renderResults(box, list, ui[selKey], parse().q);
      box.querySelector('.result.sel')?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const { n, q: raw } = parse(); if (!raw) return;
      // This box reads a scan itself, so the configured reader prefix or
      // suffix must be removed here too (the global listener skips the box).
      // Only use the stripped form when it really looks like the scan: a drug
      // name that happens to start with the prefix must still search by name.
      const cleaned = cleanCode(raw, scanSettings());
      const q = cleaned !== raw && (byBarcode(cleaned) || parseGS1(cleaned) || saleIdFromScan(cleaned) || /^\d{6,}$/.test(cleaned)) ? cleaned : raw;
      if (saleIdFromScan(q)) { done(); openReturnById(saleIdFromScan(q)); return; }
      const exact = byBarcode(q);
      if (exact) { done(); onPick(exact.id, n, q); return; }
      if (parseGS1(q)) { done(); unknownBarcode(q); return; }
      if (list[ui[selKey]]) { const id = list[ui[selKey]].id; done(); onPick(id, n); return; }
      if (/^\d{6,}$/.test(q)) { done(); unknownBarcode(q); }
    } else if (e.key === 'Escape') {
      if (input.value || box.classList.contains('open')) { e.stopPropagation(); done(); }
    }
  });
  box.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const add = e.target.closest('[data-addcode]');
    if (add) { done(); unknownBarcode(add.dataset.addcode); return; }
    const pin = e.target.closest('[data-locate-id]');
    if (pin) { done(); input.blur(); locate(pin.dataset.locateId); return; }
    const r = e.target.closest('.result'); if (r) { const { n } = parse(); done(); onPick(r.dataset.id, n); }
  });
}

// GS1 packs carry their own expiry and batch: refuse expired packs at the till
// and flag batches that were never received into stock.
function packOk(d, raw) {
  const p = parseGS1(raw); if (!d || !p) return true;
  if (p.expiry && dayStart(p.expiry) < new Date(new Date().toDateString())) {
    beep(false); toast(`${drugName(d)} · ${t('packExpired')} (${p.expiry})`, 'error', 6000); return false;
  }
  if (p.batch && d.batches?.length && !d.batches.some((b) => b.batch === p.batch)) toast(`${drugName(d)} · ${t('batchUnknown')}: ${p.batch}`, 'warn', 3500);
  return true;
}

function unknownBarcode(code) {
  const sid = saleIdFromScan(code);
  if (sid) {
    if (isCashier()) { beep(false); toast(t('pharmacistOnlyReturn'), 'warn', 5000); return; }
    openReturnById(sid);
    return;
  }
  if (isCashier()) { beep(false); toast(t('pharmacistOnly'), 'warn', 5000); return; }
  beep(false);
  openQuickAdd({
    code,
    onSaved: (d) => {
      // A priced drug goes into the cart only when the quick-add form also
      // received stock. A new drug with no received units has nothing to sell.
      if (ui.view === 'sales' && d.price > 0 && sellable(d) > 0) addToCart(d.id);
    },
  });
}

// ---------- sales: cart ----------
function addToCart(id, n = 1) {
  const d = getDrug(id); if (!d) return;
  if (!(d.price > 0)) {
    beep(false);
    toast(`${drugName(d)}: ${t('setPriceFirst')}`, 'warn', 3500);
    if (!cashierBlocked()) openDrugForm({ drug: d });
    return;
  }
  const avail = sellable(d);
  if (avail <= 0) {
    beep(false);
    openAlternatives(d, { onAdd: (x) => addToCart(x), onLocate: (x) => locate(x), onDetail: (x) => openDetail(x) });
    return;
  }
  const line = ui.cart.find((c) => c.id === id);
  const inCart = line ? line.qty : 0;
  if (inCart >= avail) { beep(false); toast(`${drugName(d)}: ${avail} ${t('units')} max`, 'warn'); return; }
  if (inCart + n > avail) { toast(`${drugName(d)}: ${avail} ${t('units')} max`, 'warn'); n = avail - inCart; }
  if (line) { line.qty += n; ui.cart.splice(ui.cart.indexOf(line), 1); ui.cart.unshift(line); } else ui.cart.unshift({ id, qty: n });
  ui.history.push({ id, n });
  const clash = interactionsFor(ui.cart.map((c) => c.id)).find((w) => w.drugs.some((x) => x.id === id));
  if (clash) {
    setTimeout(() => beep(false), 140);
    toast(`⚠ ${t('interaction')}: ${drugName(clash.drugs[0])} + ${drugName(clash.drugs[1])}`, clash.level === 'high' ? 'error' : 'warn', 5000);
  }
  beep(true); scene?.pulseScanner();
  renderCart(id);
  const card = $(`.drug-card[data-id="${id}"]`); if (card) { card.classList.remove('pulse'); void card.offsetWidth; card.classList.add('pulse'); }
  if (ui.view === 'sales' && canFocusBehind()) $('#posSearch').focus();
}

// ---------- parked sales ----------
async function parkCurrent() {
  if (!ui.cart.length) { toast(t('emptyCart'), 'info'); return; }
  const meta = await askParkLabel(); if (!meta) return;
  parkSale(ui.cart, { label: meta.label || undefined, customerId: ui.customerId || undefined, payLater: ui.payLater || undefined, discount: discountField() || undefined });
  clearSale();
  toast(t('parkedNow'), 'ok');
  renderCart(); renderParkedBar($('#parkedBar'));
  $('#posSearch').focus();
}

function resumeParked(id) {
  // Whatever is in the cart now gets parked in its place, so nothing is lost.
  const current = ui.cart.length ? { cart: ui.cart, customerId: ui.customerId, payLater: ui.payLater, discount: discountField() || 0 } : null;
  const origCount = ((state.parked || []).find((x) => x.id === id)?.cart || []).length;
  const p = takeParked(id); if (!p) return;
  if (current) parkSale(current.cart, { customerId: current.customerId || undefined, payLater: current.payLater || undefined, discount: current.discount || undefined });
  let trimmed = p.cart.length < origCount;
  ui.cart = p.cart.map((c) => {
    const dr = getDrug(c.id);
    if (!dr || !(dr.price > 0)) { trimmed = true; return null; }
    const q = Math.min(c.qty, sellable(dr));
    if (q < c.qty) trimmed = true;
    return q > 0 ? { ...c, qty: q } : null;
  }).filter(Boolean);
  if (trimmed) toast(t('someSoldOut'), 'warn');
  ui.history = []; ui.card = false;
  ui.customerId = p.customerId && getCustomer(p.customerId) ? p.customerId : null;
  ui.payLater = !!(ui.customerId && p.payLater);
  $('#discount').value = p.discount || 0; $('#paidInput').value = '';
  toast(t('resumed'), 'ok');
  renderCart(); renderParkedBar($('#parkedBar'));
}

// "Clear" sits next to "Undo last": a slip used to throw the whole sale away.
// It still clears at once (no extra question at a busy counter), and a tap on
// the message brings the sale back.
function clearWithUndo() {
  if (!ui.cart.length) return;
  const saved = { cart: ui.cart.map((c) => ({ ...c })), customerId: ui.customerId, payLater: ui.payLater, discount: $('#discount').value, history: [...ui.history] };
  clearSale(); renderCart();
  toast(`${t('saleCleared')} · ${t('tapToUndo')}`, 'info', 6000, () => {
    if (ui.cart.length) return;   // a new sale was started meanwhile: leave it
    ui.cart = saved.cart.filter((c) => getDrug(c.id)); ui.customerId = saved.customerId; ui.payLater = saved.payLater; ui.history = saved.history;
    $('#discount').value = saved.discount || 0;
    renderCart();
  });
}

// On a phone the total and Checkout sit far below the cart. A bar above the
// bottom menu keeps them in reach while there is something to sell.
function renderPayBar(total) {
  const bar = $('#payBar'); if (!bar) return;
  const n = ui.cart.reduce((x, c) => x + c.qty, 0);
  bar.hidden = !n || ui.view !== 'sales';
  if (bar.hidden) return;
  bar.querySelector('[data-pb-n]').textContent = `${n} ${t('units')}`;
  bar.querySelector('[data-pb-total]').textContent = money(total);
  bar.querySelector('[data-pb-pay]').textContent = t('checkout');
  if (!bar.dataset.bound) {
    bar.dataset.bound = '1';
    bar.querySelector('[data-pb-pay]').addEventListener('click', () => $('#checkoutBtn').click());
    bar.querySelector('[data-pb-cart]').addEventListener('click', () => $('.cart-foot')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  }
}

function undoLast() {
  const last = ui.history.pop(); if (!last) return;
  const line = ui.cart.find((c) => c.id === last.id); if (!line) return undoLast();
  const removed = Math.min(line.qty, last.n);
  line.qty -= removed; if (line.qty <= 0) ui.cart = ui.cart.filter((c) => c !== line);
  toast(`${t('undone')}: ${removed}× ${drugName(getDrug(last.id))}`, 'info');
  renderCart();
}

// ---------- unfinished sale ----------
// The cart is saved on every change, so a refresh, a crash or a power cut
// in the middle of a sale doesn't lose it.
const DRAFT = 'pharmacy3d.cart';
function saveDraft() {
  try {
    if (!ui.cart.length) { localStorage.removeItem(DRAFT); return; }
    localStorage.setItem(DRAFT, JSON.stringify({
      at: Date.now(), cart: ui.cart, history: ui.history, customerId: ui.customerId, payLater: ui.payLater,
      discount: discountField() || 0, paid: $('#paidInput').value,
    }));
  } catch (_) { /* storage unavailable */ }
}
function restoreDraft() {
  let d = null;
  try { d = JSON.parse(localStorage.getItem(DRAFT)); } catch (_) { return; }
  if (!d || !Array.isArray(d.cart)) return;
  ui.cart = d.cart
    .map((c) => { const dr = getDrug(c.id); return dr && dr.price > 0 ? { id: c.id, qty: Math.min(Number(c.qty) || 0, sellable(dr)) } : null; })
    .filter((c) => c && c.qty > 0);
  if (!ui.cart.length) { saveDraft(); return; }
  ui.history = (d.history || []).filter((h) => ui.cart.some((c) => c.id === h.id));
  ui.customerId = d.customerId && getCustomer(d.customerId) ? d.customerId : null;
  ui.payLater = !!(ui.customerId && d.payLater);
  $('#discount').value = d.discount || 0;
  $('#paidInput').value = d.paid || '';
  toast(t('cartRestored'), 'info', 4000);
}
function clearSale() {
  ui.cart = []; ui.history = []; ui.customerId = null; ui.payLater = false; ui.card = false; $('#discount').value = 0; $('#paidInput').value = '';
  saveDraft();
}

function renderCart(flashId) {
  const list = $('#cartList');
  $('#view-sales').classList.toggle('has-cart', ui.cart.length > 0);
  if (!ui.cart.length) {
    list.innerHTML = `<div class="cart-empty"><div><svg viewBox="0 0 24 24"><path d="M4 6v12M7 6v12M11 6v12M14 6v12M18 6v12M20 6v12"/></svg><div>${t('emptyCart')}</div></div></div>`;
  } else {
    list.innerHTML = ui.cart.map((c) => {
      const d = getDrug(c.id);
      const exp = sellExpiryDays(d);
      return `<div class="cart-item ${c.id === flashId ? 'flash' : ''}" data-id="${c.id}">
        <span class="bar" style="background:${d.color}"></span>
        <div><div class="ci-name">${esc(drugName(d))} ${d.rx ? '<span class="pill rx">Rx</span>' : ''} ${exp <= 60 ? `<span class="pill expiring">${exp} ${t('days')}</span>` : ''}</div>
          <div class="ci-meta">${money(d.price)} ${t('each')}<span class="fin till"> · ${t('cost')} ${money(d.cost)} · <b>+${money((d.price - d.cost) * c.qty)}</b></span></div>
          <div class="ci-meta">📍 ${esc(locLabel(d.loc))} · ${Math.max(0, sellable(d) - c.qty)} ${t('units')} ↓</div></div>
        <div class="ci-right"><div class="ci-total">${money(d.price * c.qty)}</div>
          <div class="stepper"><button data-dec>−</button><span>${c.qty}</span><button data-inc>+</button></div></div>
      </div>`;
    }).join('');
    if (flashId) setTimeout(() => $(`.cart-item[data-id="${flashId}"]`)?.classList.remove('flash'), 700);
  }
  // Warnings: interactions and prescriptions.
  const warns = interactionsFor(ui.cart.map((c) => c.id)).map((w) => `<div class="warn-box ${w.level}" role="alert"><span class="warn-ic">⚠</span><div><b>${w.level === 'high' ? t('doNotCombine') : t('interaction')}: ${esc(drugName(w.drugs[0]))} + ${esc(drugName(w.drugs[1]))}</b>${esc(isAr() ? w.ar : w.en)}<br><small>${t('checkPharmacist')}</small></div></div>`);
  const cust = ui.customerId && getCustomer(ui.customerId);
  const allergies = cust ? allergyWarnings(cust, ui.cart.map((c) => c.id)) : [];
  allergies.forEach((w) => warns.unshift(`<div class="warn-box ${w.level} allergy" role="alert"><span class="warn-ic">⚠</span><div><b>${t('allergyAlert')}: ${esc(drugName(w.drug))}</b>${esc(cust.name)} — ${t('allergicTo')} <strong>${esc(w.allergy)}</strong>${w.via && w.via.toLowerCase() !== w.allergy.toLowerCase() ? ` (${t('contains')} ${esc(w.via)})` : ''}.${w.level === 'medium' ? ' ' + t('crossReact') : ''}<br><small>${t('checkAllergy')}</small></div></div>`));
  duplicateIngredients(ui.cart.map((c) => c.id)).forEach((x) => warns.push(`<div class="warn-box medium"><span class="warn-ic">⚠</span><div><b>${t('sameMedicineTwice')}: ${esc(drugName(x.drugs[0]))} + ${esc(drugName(x.drugs[1]))}</b>${t('bothContain')} ${esc(x.ingredient)} — ${t('doseRisk')}</div></div>`));
  $('#cartWarnings').innerHTML = warns.join('');
  // Each warning shows its one-line title; the explanation opens on a tap. Full
  // boxes stacked up and pushed the cart lines out of sight on a laptop screen.
  $$('#cartWarnings .warn-box > div').forEach((div) => {
    const more = document.createElement('span'); more.className = 'warn-more';
    while (div.childNodes.length > 1) more.appendChild(div.childNodes[1]);
    div.appendChild(more);
    const box = div.parentElement; box.tabIndex = 0; box.setAttribute('aria-expanded', 'false');
    const toggle = () => box.setAttribute('aria-expanded', String(box.classList.toggle('open')));
    box.addEventListener('click', toggle);
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
  });
  // Mark the cart lines a warning is about, so the pharmacist sees which ones.
  const warned = new Set([
    ...interactionsFor(ui.cart.map((c) => c.id)).flatMap((w) => w.drugs.map((d) => d.id)),
    ...allergies.map((w) => w.drug.id),
    ...duplicateIngredients(ui.cart.map((c) => c.id)).flatMap((x) => x.drugs.map((d) => d.id)),
  ]);
  $$('#cartList .cart-item').forEach((el) => el.classList.toggle('warned', warned.has(el.dataset.id)));
  const sub = ui.cart.reduce((s, c) => s + getDrug(c.id).price * c.qty, 0);
  const cost = ui.cart.reduce((s, c) => s + getDrug(c.id).cost * c.qty, 0);
  if (Number($('#discount').value) < 0) $('#discount').value = 0; // no negative discounts
  const disc = discountNow(sub);
  // Money in the cart is shown straight away, never counted up: the cashier
  // must not read a figure that is still on its way to the real total.
  $('#tSub').textContent = money(sub); $('#tCost').textContent = money(cost);
  $('#tProfit').textContent = money(sub - cost - disc); $('#tTotal').textContent = money(sub - disc);
  renderPayBar(sub - disc);
  renderCustomerRow(sub - disc);
  const total = sub - disc;
  const cash = [total, ...[5000, 10000, 25000, 50000].filter((v) => v > total)].slice(0, 4);
  if (!ui.cart.length) ui.card = false;
  $('#quickCash').innerHTML = ui.cart.length ? (ui.card ? '' : cash.map((v, i) => `<button class="chip-btn" data-cash="${v}">${i === 0 ? t('exact') : money(v)}</button>`).join(''))
    + `<button class="chip-btn card-chip ${ui.card ? 'on' : ''}" data-card aria-pressed="${!!ui.card}">💳 ${t('payCard')}</button>` : '';
  $('#paidInput').disabled = !!ui.card;
  const paid = ui.card ? 0 : Math.max(0, Number($('#paidInput').value) || 0);
  $('#changeRow').hidden = !paid || !ui.cart.length || ui.payLater;
  if (paid) {
    const diff = paid - (sub - disc);
    $('#changeRow').classList.toggle('owed', diff < 0);
    $('#changeLabel').textContent = diff < 0 ? t('short') : t('change');
    $('#tChange').textContent = money(Math.abs(diff));
  }
  $('#checkoutBtn').disabled = !ui.cart.length;
  saveDraft();
}

function renderCustomerRow(total) {
  const c = ui.customerId && getCustomer(ui.customerId);
  if (!c) { ui.customerId = null; ui.payLater = false; }
  const bal = c ? balanceOf(c.id) : 0;
  const paid = ui.card ? 0 : Math.max(0, Number($('#paidInput').value) || 0);
  const credit = ui.payLater ? Math.max(0, total - paid) : 0;
  $('#custRow').innerHTML = c
    ? `<div class="cust-chip"><span class="avatar">${esc(c.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join(''))}</span><div class="grow"><b>${esc(c.name)}</b>${c.allergies ? `<span class="allergy-tag sm">⚠ ${esc(c.allergies)}</span>` : ''}<small>${bal > 0 ? `${t('balance')} ${money(bal)}` : bal < 0 ? `<span style="color:var(--ok)">${t('inCredit')} ${money(-bal)}</span>` : ('<bdi dir="ltr">' + esc(c.phone || '') + '</bdi>')}</small></div><button class="icon-btn" data-cust-clear title="${t('noCustomer')}">✕</button></div>
       <div class="seg"><button data-pay="now" class="${ui.payLater ? '' : 'on'}">${t('payCash')}</button><button data-pay="later" class="${ui.payLater ? 'on' : ''}">${t('payLater')}</button></div>${credit ? `<small class="rx-tag">${money(credit)} ${t('onAccount')}</small>` : ''}`
    : `<button class="link-btn" data-cust-pick>👤 ${t('chooseCustomer')}</button>`;
}

// Discount as entered, kept between 0 and the subtotal (a negative "discount"
// used to work as a hidden surcharge).
const cartSubtotal = () => ui.cart.reduce((s, c) => s + getDrug(c.id).price * c.qty, 0);
// The discount box takes an amount ("2000") or a share of the bill ("10%").
// Arabic digits and separators typed on an Arabic keyboard are accepted too.
// What the person typed in the discount box ("2000" or "10%"), kept as typed.
const discountField = () => { const v = $('#discount').value.trim(); return v && v !== '0' ? v : ''; };
function parseDiscount(text, sub) {
  const s = latinDigits(text).trim().replace(/[٫،,\s]/g, (c) => (c === '٫' ? '.' : '')).replace('٪', '%');
  const pct = /^(\d+(?:\.\d+)?)\s*%$/.exec(s);
  const raw = pct ? Math.round((sub * Math.min(100, Number(pct[1]))) / 100) : Math.round(Number(s) || 0);
  return { amount: Math.max(0, Math.min(raw, sub)), over: (pct ? Number(pct[1]) > 100 : raw > sub) && sub > 0, pct: pct ? Number(pct[1]) : null };
}
function discountNow(sub = cartSubtotal()) {
  const d = parseDiscount($('#discount').value, sub);
  const box = $('#discount');
  // Say so when the amount is more than the bill instead of silently capping it.
  box.classList.toggle('over', d.over);
  box.title = d.over ? t('discountOver') : d.pct !== null ? `${d.pct}% = ${money(d.amount)}` : '';
  return d.amount;
}
// Discounts above this share of the bill need a confirmation (and a pharmacist
// when staff logins are on), and every discount is written to the audit log.
const DISCOUNT_FREE_SHARE = 0.2;

// Only one checkout at a time: a double-click, or a click and then F9, used to
// record a second, empty sale after the first had already cleared the cart.
let checkingOut = false;
async function doCheckout() {
  if (checkingOut || !ui.cart.length || hasModal()) return;
  checkingOut = true; $('#checkoutBtn').disabled = true;
  try { await runCheckout(); } finally { checkingOut = false; $('#checkoutBtn').disabled = !ui.cart.length; }
}

async function runCheckout() {
  const shortageText = (list) => list.map((s) => `${s.name}: ${s.want} ${t('stockWant')}, ${s.have} ${t('stockHave')}`).join(' · ');
  // Stock can drop after the cart was filled (another till, a sync pull, an
  // expiry). Stop before payment is recorded, so the cashier fixes the quantity;
  // the store refuses the same case again as the last line of defence.
  const short = stockShortages(ui.cart);
  if (short.length) {
    beep(false);
    toast(`${t('stockTooLow')}: ${shortageText(short)}`, 'error', 7000);
    renderCart();
    return;
  }
  const sub = cartSubtotal(), discount = discountNow(sub), total = sub - discount;
  const paid = ui.card ? 0 : Math.max(0, Number($('#paidInput').value) || 0);
  // Paid less than the total: the rest must go on a customer's account, or the
  // sale would be recorded as fully paid and the drawer would come up short.
  if (paid > 0 && paid < total && !(ui.customerId && ui.payLater)) {
    beep(false);
    toast(`${t('stillOwedStop')} ${money(total - paid)} — ${t('stillOwedHow')}`, 'error', 7000);
    $('#paidInput').focus();
    return;
  }
  let discountBy;
  if (discount > 0 && discount > sub * DISCOUNT_FREE_SHARE) {
    const ok = await confirmBox(`${t('bigDiscountQ')} ${money(discount)} (${Math.round((discount / sub) * 100)}%)`, t('giveDiscount'));
    if (!ok) return;
    const ap = await requirePharmacist('reasonDiscount');
    if (!ap) return;
    discountBy = ap.name || state.settings.staff || undefined;
  }
  const high = interactionsFor(ui.cart.map((c) => c.id)).filter((w) => w.level === 'high');
  const cust = ui.customerId && getCustomer(ui.customerId);
  const allergic = cust ? allergyWarnings(cust, ui.cart.map((c) => c.id)).filter((w) => w.level === 'high') : [];
  let override;
  if (high.length || allergic.length) {
    const parts = [
      ...high.map((w) => `${t('doNotCombine')}: ${drugName(w.drugs[0])} + ${drugName(w.drugs[1])}`),
      ...allergic.map((w) => `${t('allergyAlert')}: ${drugName(w.drug)} (${w.allergy})`),
    ];
    const ok = await confirmBox(`⚠ ${parts.join(' · ')}. ${t('sellAnywayQ')}`, t('sellAnyway'));
    if (!ok) return;
    const approver = await requirePharmacist('reasonOverride');
    if (!approver) return;
    override = [...high.map((w) => `${w.drugs[0].name} + ${w.drugs[1].name}`), ...allergic.map((w) => `ALLERGY ${w.drug.name} (${w.allergy})`)].join('; ')
      + (approver.name ? ` — approved by ${approver.name}` : '');
  }
  let rx;
  if (ui.cart.some((c) => getDrug(c.id).rx)) { rx = await askRx(); if (!rx) return; }
  $$('.cart-item').forEach((el, i) => { el.style.animationDelay = i * 40 + 'ms'; el.classList.add('leaving'); });
  await new Promise((r) => setTimeout(r, 260 + ui.cart.length * 40));
  if (!ui.cart.length) { renderCart(); return; }
  const liveSub = cartSubtotal(), liveDisc = discountNow(liveSub), liveTotal = liveSub - liveDisc;
  const livePaid = ui.card ? 0 : Math.max(0, Number($('#paidInput').value) || 0);
  const credit = ui.customerId && ui.payLater ? Math.max(0, liveTotal - livePaid) : 0;
  let sale;
  try {
    sale = checkout(ui.cart, liveDisc, { rx, paid: livePaid || undefined, customerId: ui.customerId || undefined, credit, override, discountBy, method: ui.card ? 'card' : undefined });
  } catch (err) {
    if (err.code === 'INSUFFICIENT_STOCK') {
      beep(false);
      toast(`${t('stockTooLow')}: ${shortageText(err.shortages)}`, 'error', 7000);
      renderCart();
      return;
    }
    throw err;
  }
  clearSale();
  renderCart();
  if (await savedOk()) showReceipt(sale); else showUnsaved(sale);
}

// The sale is in memory but could not be written to this device. Say so plainly
// instead of showing a receipt for a sale that a reload would lose.
function showUnsaved(sale) {
  beep(false);
  const m = openModal({
    title: t('saleNotSavedTitle'),
    body: `<p>${t('saleNotSaved')}</p><p class="note">${money(sale.total)} · ${sale.items.map((i) => `${i.qty}× ${esc(i.name)}`).join(' · ')}</p>`,
    footer: `<button class="btn ghost" data-close>${t('close')}</button><span class="spacer"></span><button class="btn primary" data-retry>${t('trySaveAgain')}</button>`,
  });
  $('[data-retry]', m.el).addEventListener('click', async () => {
    if (await retrySave()) { m.close(); showReceipt(sale); } else toast(t('saveFailed'), 'error', 8000);
  });
}

// Records who prescribed the Rx drugs before the sale goes through.
function askRx() {
  return new Promise((resolve) => {
    const names = ui.cart.filter((c) => getDrug(c.id).rx).map((c) => `<span class="pill rx">${esc(drugName(getDrug(c.id)))}</span>`).join(' ');
    const last = ui.lastDoctor || '';
    const body = `<p style="margin-top:0">${t('rxIntro')} ${names}</p>
      <div class="fields">
        <div class="field full"><label>${t('doctor')} *</label><input name="doctor" value="${esc(last)}" list="doctorList" /><datalist id="doctorList">${[...new Set(state.sales.filter((s) => s.rx).map((s) => s.rx.doctor))].slice(-20).map((d) => `<option value="${esc(d)}">`).join('')}</datalist></div>
        <div class="field"><label>${t('patient')}</label><input name="patient" /></div>
        <div class="field"><label>${t('rxRef')}</label><input name="ref" /></div>
      </div>`;
    let done = false;
    const m = openModal({ title: t('rxTitle'), body, footer: `<button class="btn ghost" data-close>${t('cancel')}</button><button class="btn primary" data-ok>${t('rxSaveSell')}</button>`, onClose: () => { if (!done) resolve(null); } });
    const f = (n) => m.body.querySelector(`[name="${n}"]`);
    setTimeout(() => f('doctor').focus(), 60);
    const ok = () => {
      const doctor = f('doctor').value.trim(); if (!doctor) { f('doctor').focus(); return; }
      done = true; ui.lastDoctor = doctor;
      resolve({ doctor, patient: f('patient').value.trim() || undefined, ref: f('ref').value.trim() || undefined }); m.close();
    };
    $('[data-ok]', m.el).addEventListener('click', ok);
    m.body.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ok(); } });
  });
}

const receiptHTML = (sale) => buildReceipt(sale, state.settings.lang || 'en');

function showReceipt(sale) {
  const body = `<div class="success-tick"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></div>
    ${receiptHTML(sale)}
    <div class="kv fin till" style="grid-template-columns:1fr 1fr"><div><small>${t('cost')}</small><b>${money(sale.cost)}</b></div><div><small>${t('profit')}</small><b style="color:var(--ok)">${money(sale.profit)}</b></div></div>`;
  const ret = isCashier() ? '' : `<button class="btn ghost" data-ret>${t('returnItems')}</button>`;
  const m = openModal({ title: t('saleDone'), body, footer: `${ret}<span class="spacer"></span><button class="btn ghost" data-print>${t('print')}</button><button class="btn primary" data-close>${t('newSale')}</button>`, onClose: () => setTimeout(() => $('#posSearch').focus(), 50) });
  $('[data-print]', m.el).addEventListener('click', () => { $('#printArea').innerHTML = receiptHTML(sale); window.print(); });
  $('[data-ret]', m.el)?.addEventListener('click', () => {
    if (cashierBlocked('pharmacistOnlyReturn')) return;
    m.close(); openReturn(getSale(sale.id));
  });
  toast(`${t('saleDone')} · ${money(sale.total)}`, 'ok');
}

// ---------- sales: stock panel ----------
function drugCard(d, i) {
  const s = status(d);
  const margin = d.price ? Math.round(((d.price - d.cost) / d.price) * 100) : 0;
  return `<div class="drug-card ${s === 'out' ? 'is-out' : ''}" data-id="${d.id}" style="--c:${d.color};animation-delay:${Math.min(i, 20) * 18}ms">
    <div class="dc-top">${d.photo ? `<img class="dc-photo" src="${esc(d.photo)}" alt="" loading="lazy">` : ''}<div class="dc-name">${esc(drugName(d))}</div>${statusPill(d)}</div>
    <div class="dc-gen">${esc(d.generic || '')}${d.rx ? ' · Rx' : ''}${d.fridge ? ' · ❄' : ''}</div>
    <div class="dc-prices"><span class="p">${money(d.price)}</span><span class="c fin till">${t('cost')} ${money(d.cost)}</span><span class="m fin till">${margin}%</span></div>
    <div class="dc-foot"><span class="pill loc">${esc(locLabel(d.loc))}</span><span style="color:var(--muted);font-size:12px">${d.qty} ${t('units')}</span>
      <span class="acts">
        <button class="icon-btn" data-locate title="${t('locate')}" aria-label="${t('locate')}: ${esc(drugName(d))}"><svg viewBox="0 0 24 24"><path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/></svg></button>
        <button class="icon-btn add" data-add title="${t('addToSale')}" aria-label="${t('addToSale')}: ${esc(drugName(d))}"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button>
      </span></div>
  </div>`;
}

// Cards are kept between renders and rebuilt only when something they show
// changes, so filtering, searching or a sale doesn't re-create every card.
const cardCache = new Map(); // drug id -> { key, el }
const cardTpl = document.createElement('template');
const cardKey = (d) => [d.name, d.nameAr, d.generic, d.rx, d.fridge, d.color, d.price, d.cost, d.qty, status(d), locLabel(d.loc),
  d.photo ? d.photo.length + d.photo.slice(-16) : '', state.settings.lang].join('|');
function cardEl(d) {
  const key = cardKey(d), hit = cardCache.get(d.id);
  if (hit && hit.key === key) return hit.el;
  cardTpl.innerHTML = drugCard(d, 0);
  const el = cardTpl.content.firstElementChild;
  cardCache.set(d.id, { key, el });
  return el;
}
// Puts exactly `els` into parent, in order, touching only nodes that differ.
function syncChildren(parent, els) {
  const want = new Set(els);
  let cur = parent.firstChild;
  for (const el of els) {
    while (cur && !want.has(cur)) { const next = cur.nextSibling; cur.remove(); cur = next; }
    if (cur === el) { cur = cur.nextSibling; continue; }
    parent.insertBefore(el, cur);
  }
  while (cur) { const next = cur.nextSibling; cur.remove(); cur = next; }
}

function renderStock() {
  const today = todayStats(0);
  $('#soldCount').textContent = today.count;
  $$('#stockTabs .tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === ui.tab));
  const avail = ui.tab === 'available';
  $('#stockFilters').classList.toggle('hidden', !avail);
  $('#drugGrid').classList.toggle('hidden', !avail);
  $('#soldList').classList.toggle('hidden', avail);
  if (avail) {
    $('#stockFilters').innerHTML = filterChips(ui.filter);
    // While a name is typed in the sale search box, this list shows the same matches.
    const list = ui.q
      ? searchDrugs(state.drugs, ui.q, 999).filter((d) => matchesFilter(d, ui.filter))
      // In stock first, then priced before unpriced, then by name. (In Arabic the
      // 38 unpriced drugs, which have no Arabic name, used to fill the top.)
      : state.drugs.filter((d) => matchesFilter(d, ui.filter)).sort((a, b) => (b.qty > 0) - (a.qty > 0) || (b.price > 0) - (a.price > 0) || drugName(a).localeCompare(drugName(b)));
    const grid = $('#drugGrid');
    if (list.length) syncChildren(grid, list.map(cardEl));
    else grid.innerHTML = `<div class="empty-note">${t('noResults')}</div>`;
    // Forget cards of drugs that were deleted.
    if (cardCache.size > state.drugs.length) { const ids = new Set(state.drugs.map((d) => d.id)); for (const id of cardCache.keys()) if (!ids.has(id)) cardCache.delete(id); }
    // The tab count is always the number of cards shown below it.
    $('#availCount').textContent = list.length;
  } else $('#availCount').textContent = state.drugs.length;
  if (!avail) {
    const sales = [...today.sales].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    const locale = isAr() ? 'ar-IQ' : 'en-GB';
    $('#soldList').innerHTML = `<div class="sold-summary"><div><small>${t('revenue')}</small><b>${money(today.revenue)}</b></div><div class="fin till"><small>${t('cost')}</small><b>${money(today.cost)}</b></div><div class="fin till"><small>${t('profit')}</small><b style="color:var(--ok)">${money(today.profit)}</b></div></div>`
      + `<div class="find-sale"><input id="findSaleInput" placeholder="${t('findSale')}" /><button class="btn sm" id="findSaleBtn">${t('returnItems')}</button></div>`
      + (sales.map((s, i) => { const refund = s.type === 'refund'; const cust = s.customerId && getCustomer(s.customerId);
        return `<div class="sale-row ${refund ? 'is-refund' : ''}" style="animation-delay:${i * 30}ms"><div class="sr-top"><span class="pill loc">${new Date(s.at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}</span><span style="color:var(--muted);font-size:12px">#${esc(s.id)}</span>${refund ? `<span class="pill out">${t('refund')}</span>` : ''}${s.rx ? `<span class="rx-tag">Rx · ${esc(s.rx.doctor)}</span>` : ''}${cust ? `<span class="pill fridge">👤 ${esc(cust.name)}</span>` : ''}<b>${money(s.total)}</b></div>
        <div class="sr-items">${s.items.map((it) => `${Math.abs(it.qty)}× ${esc(drugName(getDrug(it.id) || it))}`).join(' · ')}${s.credit ? ` · <span class="rx-tag">${t('onAccount')} ${money(s.credit)}</span>` : ''}</div>
        <div class="sr-foot"><span class="sr-profit fin till" style="${refund ? 'color:var(--danger)' : ''}">${t('profit')} ${refund ? '' : '+'}${money(s.profit)}</span>${refund || isCashier() ? '' : `<button class="btn sm ghost" data-return-sale="${esc(s.id)}">↩ ${t('returnItems')}</button>`}</div></div>`; }).join('') || `<div class="empty-note">${t('noSalesToday')}</div>`);
  }
}

function bindSales() {
  bindSearch($('#posSearch'), $('#posResults'), (id, n, raw) => { if (!raw || packOk(getDrug(id), raw)) addToCart(id, n); }, 'sel', $('#qtyChip'));
  // The stock list follows what is typed (names only: scanned barcodes don't filter it).
  let qTimer;
  const syncGridQuery = () => {
    const { q } = parseQty($('#posSearch').value);
    const next = /^\d{6,}$/.test(q) || parseGS1(q) ? '' : q;
    if (next === ui.q) return;
    ui.q = next;
    if (ui.view === 'sales' && ui.tab === 'available') renderStock();
  };
  $('#posSearch').addEventListener('input', () => { clearTimeout(qTimer); qTimer = setTimeout(syncGridQuery, 160); });
  $('#posSearch').addEventListener('keyup', (e) => { if (e.key === 'Escape' || e.key === 'Enter') { clearTimeout(qTimer); syncGridQuery(); } });
  $('#posResults').addEventListener('mouseup', () => setTimeout(syncGridQuery, 0));
  $('#undoBtn').addEventListener('click', undoLast);
  bindQuickTiles($('#quickTiles'), { onAdd: (id) => addToCart(id), onPrices: () => openPricing({ onlyMissing: true }) });
  $('#parkBtn').addEventListener('click', parkCurrent);
  $('#parkedBar').addEventListener('click', (e) => { const b = e.target.closest('[data-resume]'); if (b) resumeParked(b.dataset.resume); });
  $('#paidInput').addEventListener('input', () => renderCart());
  $('#posCamera').addEventListener('click', () => openCameraScanner((code) => {
    const d = byBarcode(code); if (!d) return unknownBarcode(code);
    if (packOk(d, code)) addToCart(d.id);
  }));
  $('#cartList').addEventListener('click', (e) => {
    if (checkingOut) return;
    const row = e.target.closest('.cart-item'); if (!row) return;
    const line = ui.cart.find((c) => c.id === row.dataset.id); if (!line) return;
    if (e.target.closest('[data-inc]')) { const av = sellable(getDrug(line.id)); if (line.qty < av) { line.qty++; ui.history.push({ id: line.id, n: 1 }); } else toast(`${av} ${t('units')} max`, 'warn'); }
    else if (e.target.closest('[data-dec]')) { line.qty--; if (line.qty <= 0) ui.cart = ui.cart.filter((c) => c !== line); }
    else { openDetail(line.id); return; }
    renderCart();
  });
  // Clear starts a fresh sale: items, customer, pay-later, discount and paid.
  // (It used to keep the customer and discount, so the next shopper's sale could
  // go on the previous customer's account.)
  $('#clearCart').addEventListener('click', clearWithUndo);
  $('#discount').addEventListener('input', () => renderCart());
  $('#quickCash').addEventListener('click', (e) => {
    if (e.target.closest('[data-card]')) { ui.card = !ui.card; if (ui.card) { $('#paidInput').value = ''; ui.payLater = false; } renderCart(); return; }
    const b = e.target.closest('[data-cash]'); if (b) { $('#paidInput').value = b.dataset.cash; renderCart(); }
  });
  $('#custRow').addEventListener('click', (e) => {
    if (e.target.closest('[data-cust-pick]')) pickCustomer((id) => { ui.customerId = id; renderCart(); $('#posSearch').focus(); });
    else if (e.target.closest('[data-cust-clear]')) { ui.customerId = null; ui.payLater = false; renderCart(); }
    else { const p = e.target.closest('[data-pay]'); if (p) { ui.payLater = p.dataset.pay === 'later'; if (ui.payLater) ui.card = false; renderCart(); } }
  });
  $('#soldList').addEventListener('click', (e) => {
    const r = e.target.closest('[data-return-sale]'); if (r) { if (!cashierBlocked('pharmacistOnlyReturn')) openReturn(getSale(r.dataset.returnSale)); return; }
    if (e.target.closest('#findSaleBtn')) { const v = $('#findSaleInput').value; openReturnById(saleIdFromScan(v) || v); }
  });
  $('#soldList').addEventListener('keydown', (e) => { if (e.target.id === 'findSaleInput' && e.key === 'Enter') openReturnById(saleIdFromScan(e.target.value) || e.target.value); });
  $('#checkoutBtn').addEventListener('click', doCheckout);
  $('#stockTabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) { ui.tab = b.dataset.tab; renderStock(); } });
  $('#stockFilters').addEventListener('click', (e) => { const b = e.target.closest('[data-filter]'); if (b) { ui.filter = b.dataset.filter; renderStock(); } });
  $('#drugGrid').addEventListener('click', (e) => {
    const card = e.target.closest('.drug-card'); if (!card) return;
    const id = card.dataset.id;
    if (e.target.closest('[data-add]')) addToCart(id);
    else if (e.target.closest('[data-locate]')) locate(id);
    else openDetail(id);
  });
}

// ---------- virtual pharmacy ----------
function bindPharmacy() {
  bindSearch($('#phSearch'), $('#phResults'), (id) => {
    if (scan.active) { const d = getDrug(id); if (d) scanCode(d.barcode || '', d); return; }
    locate(id);
  }, 'phSel');
  $('#heatBtn').addEventListener('click', () => {
    ui.heat = !ui.heat; $('#heatBtn').classList.toggle('on', ui.heat);
    scene?.setHeatmap(ui.heat, heatData());
  });
  $('#resetViewBtn').addEventListener('click', () => scene?.resetView());
  $('#phLegend').addEventListener('click', (e) => {
    const b = e.target.closest('[data-unit]'); if (!b) return;
    const u = unitById(b.dataset.unit);
    scene?.focusSlot({ unit: u.id, level: Math.floor(u.levels / 2), slot: Math.floor(u.slots / 2) }, { color: shelfColor(u, state.settings.theme) });
  });
}

function heatData() {
  const from = new Date(); from.setDate(from.getDate() - 7);
  const per = {};
  salesBetween(from, new Date(Date.now() + 864e5)).forEach((s) => s.items.forEach((i) => {
    const d = getDrug(i.id); if (d?.loc) per[d.loc.unit] = (per[d.loc.unit] || 0) + i.qty;
  }));
  return per;
}

function renderLegend() {
  $('#phLegend').innerHTML = state.layout.units.map((u) => {
    const n = state.drugs.filter((d) => d.loc?.unit === u.id).length;
    return `<button class="legend-item" data-unit="${u.id}"><i style="background:${shelfColor(u, state.settings.theme)}">${u.id}</i>${esc(unitName(u))}<span>${n}</span></button>`;
  }).join('');
}

function showTooltip(hit, x, y) {
  const tip = $('#tooltip');
  if (!hit) return hideTooltip();
  if (hit.drugId) {
    const d = getDrug(hit.drugId); if (!d) return hideTooltip();
    tip.innerHTML = `<b>${esc(drugName(d))}</b>${esc(d.generic || '')}<div class="tt-row"><span class="pill loc">${esc(locLabel(d.loc))}</span>${statusPill(d)}</div><div class="tt-row"><b style="display:inline;font-size:13px">${money(d.price)}</b><span style="color:var(--muted)">${d.qty} ${t('units')}</span></div>`;
  } else if (hit.loc) {
    const occ = slotOccupants(hit.loc); const u = unitById(hit.loc.unit);
    tip.innerHTML = `<b>${esc(locLabel(hit.loc))} · ${esc(unitName(u))}</b>${occ.length ? occ.map((d) => esc(drugName(d))).join('<br>') : t('slotEmpty')}`;
  }
  const pad = 14;
  tip.style.left = Math.min(x + pad, innerWidth - 270) + 'px';
  tip.style.top = Math.min(y + pad, innerHeight - 120) + 'px';
  tip.classList.add('show');
}
function hideTooltip() { $('#tooltip').classList.remove('show'); }

// ---------- scan the pharmacy ----------
function firstEmptySlot() {
  for (const u of state.layout.units) for (let l = u.levels - 1; l >= 0; l--) for (let s = 0; s < u.slots; s++) {
    if (!slotOccupants({ unit: u.id, level: l, slot: s }).length) return { unit: u.id, level: l, slot: s };
  }
  return state.layout.units[0] ? { unit: state.layout.units[0].id, level: 0, slot: 0 } : null;
}

function startScan() {
  if (cashierBlocked()) return;
  stopLayout(); stopFreeWalk(false);
  scan.active = true; scan.counts = {}; scan.log = [];
  $('#scanPharmacyBtn').classList.add('on');
  whenPharmacyReady(() => {
    scene?.setScanMode(true);
    if (innerWidth <= 760) scene?.setPanelOffset(Math.round(innerHeight * 0.45), 'bottom');
    else scene?.setPanelOffset(380, isAr() ? 'left' : 'right');
    $('#scanPanel').classList.add('open');
    scanSelect(scan.loc || firstEmptySlot());
  });
}

function stopScan() {
  scan.active = false;
  $('#scanPharmacyBtn').classList.remove('on');
  $('#scanPanel').classList.remove('open');
  scene?.setScanMode(false);
  scene?.setPanelOffset(0);
}

function scanSelect(loc) {
  scan.loc = loc;
  scene?.selectSlot(loc);
  renderScanPanel();
  setTimeout(() => $('#scanInput')?.focus(), 50);
}

function nextSlot() {
  const u = scan.loc && unitById(scan.loc.unit);
  if (!u) return;
  let { level, slot } = scan.loc;
  slot++; if (slot >= u.slots) { slot = 0; level = level > 0 ? level - 1 : u.levels - 1; }
  scanSelect({ unit: u.id, level, slot });
}

function renderScanPanel() {
  const p = $('#scanPanel'); const loc = scan.loc; if (!loc) return;
  const u = unitById(loc.unit); if (!u) return;
  const occ = slotOccupants(loc);
  p.innerHTML = `
    <div class="sp-head"><span class="live"></span><h3>${t('scanTitle')}</h3><span class="spacer" style="flex:1"></span><button class="btn sm primary" id="scanFinish">${t('finish')}</button></div>
    <div class="sp-body">
      <div class="sp-step">${t('scanStep1')}</div>
      <div class="sp-selects">
        <div><label>${t('unit')}</label><select id="spUnit">${state.layout.units.map((x) => `<option value="${x.id}" ${x.id === loc.unit ? 'selected' : ''}>${x.id} · ${esc(unitName(x))}</option>`).join('')}</select></div>
        <div><label>${t('level')}</label><select id="spLevel">${Array.from({ length: u.levels }, (_, i) => `<option value="${i}" ${i === loc.level ? 'selected' : ''}>${i + 1}</option>`).join('')}</select></div>
        <div><label>${t('slot')}</label><select id="spSlot">${Array.from({ length: u.slots }, (_, i) => `<option value="${i}" ${i === loc.slot ? 'selected' : ''}>${i + 1}</option>`).join('')}</select></div>
      </div>
      <div class="slot-info"><div class="si-title"><span class="pill loc">${esc(locLabel(loc))}</span>${esc(unitName(u))}</div>
        ${occ.length ? `${t('inThisSlot')}: ${occ.map((d) => `<b>${esc(drugName(d))}</b> (${d.qty})`).join(', ')}` : `<span style="color:var(--muted)">${t('slotEmpty')}</span>`}</div>
      <div class="sp-step">${t('scanStep2')}</div>
      <div class="sp-scan"><input id="scanInput" type="text" inputmode="numeric" autocomplete="off" placeholder="${t('scanInput')}" />
        <button class="btn" id="scanCam" title="${t('camera')}"><svg viewBox="0 0 24 24"><path d="M3 8a2 2 0 0 1 2-2h2l2-2h6l2 2h2a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><circle cx="12" cy="13" r="3.5"/></svg></button></div>
      <label class="toggle"><input type="checkbox" id="spCount" ${scan.count ? 'checked' : ''}/> ${t('countStock')}</label>
      ${scan.count ? `<div class="note">${t('countStockHint')}</div>` : ''}
      <label class="toggle"><input type="checkbox" id="spAuto" ${scan.autoNext ? 'checked' : ''}/> ${t('autoNext')}</label>
      <div class="scan-log">${scan.log.slice(-30).reverse().map((l) => `<div class="log-item"><span class="dot" style="background:${l.color}"></span><div><b>${esc(l.name)}</b> ${esc(l.text)}</div><small>${esc(l.loc)}</small></div>`).join('')}</div>
    </div>`;
  linkLabels(p);
  $('#scanFinish').onclick = () => { stopScan(); toast(`${t('scanTitle')} ✓ · ${scan.log.length} ${t('scanned').toLowerCase()}`, 'ok'); };
  const sel = () => scanSelect({ unit: $('#spUnit').value, level: Math.min(Number($('#spLevel').value), unitById($('#spUnit').value).levels - 1), slot: Math.min(Number($('#spSlot').value), unitById($('#spUnit').value).slots - 1) });
  $('#spUnit').onchange = sel; $('#spLevel').onchange = sel; $('#spSlot').onchange = sel;
  $('#spCount').onchange = (e) => { scan.count = e.target.checked; renderScanPanel(); };
  $('#spAuto').onchange = (e) => { scan.autoNext = e.target.checked; };
  $('#scanInput').dataset.scanField = '';
  $('#scanInput').onkeydown = (e) => { if (keepGS(e, e.target)) return; if (e.key === 'Enter') { const v = cleanCode(e.target.value.trim(), scanSettings()); e.target.value = ''; if (v) scanCode(v); } };
  $('#scanCam').onclick = () => openCameraScanner((code) => scanCode(code), { continuous: true, title: t('scanTitle') });
}

function scanCode(code, known) {
  if (!scan.loc) { toast(t('pickSlot'), 'warn'); return; }
  const d = known || byBarcode(code);
  const loc = { ...scan.loc };
  if (!d) {
    beep(false);
    if (cashierBlocked()) return;
    // One step: the new drug is created with the chosen slot already attached.
    openQuickAdd({
      code, loc, fridge: loc.unit === 'F',
      onSaved: (nd) => {
        scan.log.push({ name: drugName(nd), text: `${t('placed')}`, loc: locLabel(nd.loc), color: nd.color });
        scene?.focusDrug(nd);
        if (scan.autoNext) nextSlot(); else renderScanPanel();
      },
    });
    return;
  }
  if (cashierBlocked()) return;
  beep(true); scene?.pulseScanner();
  const moved = !d.loc || d.loc.unit !== loc.unit || d.loc.level !== loc.level || d.loc.slot !== loc.slot;
  if (moved) setLocation(d.id, loc);
  if (scan.count) { scan.counts[d.id] = (scan.counts[d.id] || 0) + 1; updateDrug(d.id, { qty: scan.counts[d.id] }); }
  scan.log.push({ name: drugName(d), text: scan.count ? `× ${scan.counts[d.id]}` : moved ? t('placed') : '✓', loc: locLabel(loc), color: d.color });
  const meshes = scene?.drugMeshes.get(d.id) || [];
  meshes.forEach((m, i) => scene.bouncing.push({ m, t0: performance.now() + i * 80 }));
  if (moved && scan.autoNext && !scan.count) nextSlot(); else renderScanPanel();
}

// ---------- global ----------
function bindGlobal() {
  subscribe((type, payload) => {
    if (type === 'storageFull') { toast(t('storageFull'), 'error', 6000); return; }
    if (type === 'saveFailed') { toast(t('saveFailed'), 'error', 8000); return; }
    if (type === 'tabLost') { showTabNotice('moved'); return; }
    if (type === 'sync') { applySettings(); translateStatic(); renderUserChip($('#userChip')); }
    // 3D is only kept up to date while it is open. While closed, changes are
    // noted and applied when it next opens: rebuilding every pack after each
    // sale froze the till for ~0.3 s once 3D had been opened.
    const layoutChange = type === 'layout' || type === 'reset' || type === 'sync';
    if (layoutChange) { if (scene && ui.phOpen) scene.rebuildUnits(state.layout); else if (scene) ui.scene3dStale = 'layout'; renderLegend(); }
    if (['customers', 'orders'].includes(type)) { renderAll(); return; }
    if (['drugs', 'sale'].includes(type) && scene && !ui.phOpen) ui.scene3dStale ||= 'drugs';
    if (type === 'settings') { scheduleShelfMini(); if (ui.phOpen) renderLegend(); if (payload && 'quickPins' in payload && ui.view === 'sales') renderQuickTiles($('#quickTiles')); }
    if (type === 'parked' && ui.view === 'sales') renderParkedBar($('#parkedBar'));
    if (['drugs', 'sale', 'reset', 'layout', 'sync'].includes(type)) {
      if (type === 'sync') { renderParkedBar($('#parkedBar')); }
      if (payload?.updated) scene?.refreshDrug(getDrug(payload.updated));
      // rebuildUnits (above) already re-places the packs after a layout change.
      if (scene && ui.phOpen && !layoutChange) scene.setDrugs(state.drugs);
      ui.cart = ui.cart.filter((c) => getDrug(c.id));
      renderAll();
      if (ui.heat && scene && ui.phOpen) scene.setHeatmap(true, heatData());
      if (scene && ui.phOpen) scheduleShelfMini();
    }
  });
  listenForScanner((code) => {
    if (hasModal() || checkingOut || !tab.owner) return;
    if (scan.active) return scanCode(code);
    const d = byBarcode(code);
    if (!d) return unknownBarcode(code);
    // The reader follows the screen the person is working on: the 3D shop
    // locates the pack, stock opens its record, and the till sells it.
    if (ui.phOpen) return locate(d.id);
    if (ui.view === 'inventory') return openDetail(d.id);
    if (ui.view === 'shelves') return locate(d.id);
    if (ui.view !== 'sales') go('sales');
    if (packOk(d, code)) addToCart(d.id);
  });
  window.addEventListener('keydown', (e) => {
    if (!tab.owner) return; // read-only tab: the notice covers the page
    const typing = /input|textarea|select/i.test(e.target.tagName);
    if (e.key === 'Escape') { if (closeTopModal()) return; if (scene?.walking) return stopFreeWalk(); if (guide.id && !$('#guideHud').hidden) { scene?.stopWalk(); hideGuide(); return; } if (scan.active) return stopScan(); if (ui.phOpen) return closePharmacy(); hideTooltip(); }
    if (scene?.walking) return; // movement keys belong to the walk
    if (ui.view === 'shelves' && !ui.phOpen && !typing && !hasModal() && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault(); stepShelf((e.key === 'ArrowRight') !== isAr() ? 1 : -1, shelfActions()); return;
    }
    if (e.key === 'F9') { e.preventDefault(); if (ui.view === 'sales') doCheckout(); }
    if (e.key === 'F8') { e.preventDefault(); if (ui.view === 'sales' && !hasModal()) parkCurrent(); }
    if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'z' || e.code === 'KeyZ') && ui.view === 'sales' && !hasModal() && (!typing || !e.target.value)) { e.preventDefault(); undoLast(); }
    // Alt+1…7 follow the order of the side menu (Alt+5 used to open Dashboard, the 6th item).
    if (e.altKey && /^[1-7]$/.test(e.key)) { e.preventDefault(); const order = $$('.nav-btn[data-view]').map((b) => b.dataset.view); if (order[Number(e.key) - 1]) go(order[Number(e.key) - 1]); }
    if (e.key === 'F3') { e.preventDefault(); openPharmacy({ focusSearch: true }); }
    // Typing anywhere (or a USB scanner) goes straight into the screen's search box.
    if (!typing && canFocusBehind() && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1 && e.key !== '/' && e.key !== ' ') {
      const box = scan.active ? $('#scanInput') : ui.phOpen ? $('#phSearch') : ({ sales: $('#posSearch') })[ui.view];
      if (box) { box.focus(); return; }
    }
    if (e.key === '/' && !typing && canFocusBehind()) {
      e.preventDefault();
      (ui.phOpen ? $('#phSearch') : ({ sales: $('#posSearch'), inventory: $('#invSearch') })[ui.view])?.focus();
    }
  });
  $('#pricesBtn').addEventListener('click', () => openPricing());
  $('#labelsBtn').addEventListener('click', () => openLabels(state.drugs.filter((d) => ['low', 'out'].includes(status(d))).map((d) => d.id)));
  bindLayoutEditor({ scene: () => scene, isOpen: () => ui.phOpen, stopScan: () => scan.active && stopScan() });
  $('#walkBtn').addEventListener('click', () => { if (ui.lastLocated) walkMeThere(ui.lastLocated); });
  $('#photoBuildBtn').addEventListener('click', () => startPhotoBuild());
  $('#guideHud').addEventListener('click', (e) => {
    const b = e.target.closest('[data-gh]'); if (!b) return;
    const id = guide.id;
    if (b.dataset.gh === 'skip') scene?.skipWalk();
    else if (b.dataset.gh === 'stop') { scene?.stopWalk(); hideGuide(); scene?.clearFocus(); }
    else if (b.dataset.gh === 'again') walkMeThere(id);
    else if (b.dataset.gh === 'add') { hideGuide(); closePharmacy(); go('sales'); setTimeout(() => addToCart(id), 60); }
    else if (b.dataset.gh === 'close') hideGuide();
  });
  // Online / offline indicator. Data is always kept on this device.
  bindSyncChip($('#netChip'));
  if (tab.owner) {
    // An expired trial is refused by the database; do not hammer it with retries.
    if (syncConfig() && !trialLeft()?.ended) startSync();
    if (!damagedData()) dailyBackup().then(offsiteBackupOnStart);
  }
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
  $('#importSheet').addEventListener('change', (e) => {
    const f = e.target.files[0];
    if (f) {
      if (isCashier()) toast(t('pharmacistOnly'), 'warn', 5000);
      else importSheetFile(f);
    }
    e.target.value = '';
  });
  $('#templateBtn').addEventListener('click', downloadTemplate);
  $('#exportBtn').addEventListener('click', () => { if (cashierBlocked()) return; download(`pharmacy-${localDay()}.json`, exportJSON()); noteOffsite('download'); });
  $('#importFile').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    if (!(await requirePharmacist('reasonRestore'))) { e.target.value = ''; return; }
    if (blockedBySync()) { e.target.value = ''; return; }
    try { importJSON(await f.text()); toast(t('saved'), 'ok'); } catch (err) { toast(String(err.message || err), 'error'); }
    e.target.value = '';
  });
  $('#userChip').addEventListener('click', () => signOut());
  $('#cashBtn').addEventListener('click', openCashCount);
  $('#startRealBtn').addEventListener('click', openStartReal);
  $('#resetBtn').addEventListener('click', async () => { if (!blockedBySync() && await requirePharmacist('reasonReset') && await confirmBox(t('confirmReset'), t('resetDemo'))) { clearSale(); resetDemo(); applySettings(); translateStatic(); } });
  document.addEventListener('visibilitychange', () => { if (!scene) return; if (document.hidden) scene.stop(); else mountScene(); });
  // "Match this device" theme: follow the system switching between light and dark.
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
    if (state.settings.theme !== 'auto') return;
    applySettings(); renderAll(); scheduleShelfMini();
  });
}

// Trial and licence links (js/licence.js): decided before the till starts.
await checkLicence();
init();
