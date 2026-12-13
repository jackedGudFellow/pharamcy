// Small DOM helpers: escaping, toasts, modals, view transitions.
import { t } from './i18n.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// onClick makes the toast a button (e.g. "click to allow saving to the folder").
export function toast(msg, kind = 'info', ms = 2600, onClick) {
  const box = $('#toasts');
  const el = document.createElement(onClick ? 'button' : 'div');
  el.className = `toast toast-${kind}${onClick ? ' toast-action' : ''}`;
  el.innerHTML = `<span class="toast-dot"></span><span>${esc(msg)}</span>`;
  if (onClick) { el.type = 'button'; el.addEventListener('click', () => { el.classList.remove('show'); setTimeout(() => el.remove(), 350); onClick(); }); }
  box.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 350); }, ms);
}

let modalStack = [];
// A visible ".field > label" names its field for screen readers too. Dialogs
// redraw their contents, so this runs again on every change.
let fieldSeq = 0;
export function linkLabels(root) {
  for (const lab of root.querySelectorAll('.field > label:not([for])')) {
    if (lab.querySelector('input, select, textarea')) continue;
    const f = lab.parentElement.querySelector('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), select, textarea');
    if (!f || f.getAttribute('aria-label')) continue;
    if (!f.id) f.id = `fld-${++fieldSeq}`;
    lab.htmlFor = f.id;
  }
}
export function openModal({ title, body, footer = '', wide = false, onClose } = {}) {
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const titleId = `modal-title-${++fieldSeq}`;
  const wrap = document.createElement('div');
  wrap.className = 'modal-wrap';
  wrap.innerHTML = `
    <div class="modal ${wide ? 'modal-wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="${titleId}" tabindex="-1">
      <header class="modal-head"><h3 id="${titleId}">${esc(title)}</h3><button class="icon-btn" data-close aria-label="${esc(t('close'))}">✕</button></header>
      <div class="modal-body"></div>
      ${footer ? `<footer class="modal-foot">${footer}</footer>` : ''}
    </div>`;
  const bodyEl = $('.modal-body', wrap);
  const dialogEl = $('.modal', wrap);
  if (typeof body === 'string') bodyEl.innerHTML = body; else if (body) bodyEl.appendChild(body);
  document.body.appendChild(wrap);
  linkLabels(wrap);
  const obs = new MutationObserver(() => linkLabels(wrap));
  obs.observe(bodyEl, { childList: true, subtree: true });
  requestAnimationFrame(() => {
    wrap.classList.add('open');
    if (wrap.isConnected && !wrap.contains(document.activeElement)) dialogEl.focus({ preventScroll: true });
  });
  // Keep Tab navigation inside the topmost open dialog.
  const onKey = (e) => {
    if (e.key !== 'Tab' || modalStack[modalStack.length - 1] !== api) return;
    const focusables = $$('a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])', dialogEl)
      .filter((el) => el.offsetParent !== null);
    if (!focusables.length) { e.preventDefault(); dialogEl.focus(); return; }
    const first = focusables[0], last = focusables[focusables.length - 1];
    if (e.shiftKey && (document.activeElement === first || document.activeElement === dialogEl)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  document.addEventListener('keydown', onKey);
  // Once a dialog starts closing, clicks on it are swallowed while it fades out:
  // a double-click on "Return", "Receive delivery", "Save payment"… used to run
  // the action twice (two refunds, stock booked twice).
  const swallow = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
  let closing = false;
  const close = () => {
    if (!wrap.isConnected || closing) return;
    closing = true;
    obs.disconnect();
    document.removeEventListener('keydown', onKey);
    wrap.addEventListener('click', swallow, true);
    wrap.addEventListener('pointerdown', swallow, true);
    wrap.classList.remove('open');
    modalStack = modalStack.filter((m) => m !== api);
    onClose && onClose();
    if (opener && opener.isConnected && !hasModal()) opener.focus({ preventScroll: true });
    setTimeout(() => wrap.remove(), 250);
  };
  wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) close(); });
  $$('[data-close]', wrap).forEach((b) => b.addEventListener('click', close));
  const api = { el: wrap, body: bodyEl, close };
  modalStack.push(api);
  return api;
}

export function closeTopModal() { const m = modalStack[modalStack.length - 1]; if (m) { m.close(); return true; } return false; }
export const hasModal = () => modalStack.length > 0;
// The sign-in screen or the staff lock screen is up. Nothing behind it may take
// the focus: at start-up the till used to focus its search box while someone
// was already typing their e-mail, and the typing went behind the screen.
export const screenLocked = () => !!document.querySelector('#accountGate, #lockScreen, .lock-screen');
export const canFocusBehind = () => !hasModal() && !screenLocked();

export function confirmBox(message, okLabel = 'OK') {
  return new Promise((resolve) => {
    let answered = false;
    const m = openModal({
      title: message,
      body: '',
      footer: `<button class="btn ghost" data-close>${t('cancel')}</button><button class="btn primary" data-ok>${esc(okLabel)}</button>`,
      onClose: () => { if (!answered) resolve(false); },
    });
    $('[data-ok]', m.el).addEventListener('click', () => { answered = true; resolve(true); m.close(); });
    setTimeout(() => $('[data-ok]', m.el).focus(), 50);
  });
}

// Uses the View Transitions API where available for smooth screen changes.
export function transition(fn) {
  if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const vt = document.startViewTransition(fn);
    [vt.ready, vt.finished, vt.updateCallbackDone].forEach((pr) => pr?.catch(() => {}));
  }
  else fn();
}

// Counts a number up/down smoothly inside an element.
export function animateNumber(el, to, fmt = (n) => n) {
  const from = Number(el.dataset.value || 0);
  el.dataset.value = to;
  if (from === to) { el.textContent = fmt(to); return; }
  const start = performance.now(), dur = 450;
  const step = (now) => {
    const p = Math.min(1, (now - start) / dur), e = 1 - Math.pow(1 - p, 3);
    el.textContent = fmt(from + (to - from) * e);
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

export function download(name, text, type = 'application/json') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function beep(ok = true) {
  try {
    const ctx = beep.ctx || (beep.ctx = new (window.AudioContext || window.webkitAudioContext)());
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = ok ? 1320 : 260; o.type = 'square';
    g.gain.setValueAtTime(0.04, ctx.currentTime); g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.12);
    o.connect(g).connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.13);
  } catch (_) { /* audio unavailable */ }
}
