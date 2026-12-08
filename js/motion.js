/* Motion layer on GSAP + Flip + Lenis.
   - count-up numbers, staggered entrances, FLIP reflow of the drug grid and cart,
   - magnetic card tilt, ripples, scoped smooth scrolling on the long views.
   It only decorates existing DOM and never touches app state. */
(() => {
  const g = window.gsap, F = window.Flip;
  if (!g) return;                       // vendor file missing: the app still works, just without motion
  if (F) g.registerPlugin(F);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const coarse = matchMedia('(pointer: coarse)').matches;
  g.defaults({ ease: 'power3.out' });
  g.ticker.lagSmoothing(0);

  /* ---------- ambient background ---------- */
  const au = document.createElement('div');
  au.className = 'aurora'; au.setAttribute('aria-hidden', 'true');
  au.innerHTML = '<i></i><i></i><i></i>';
  document.body.prepend(au);

  const onScroll = () => document.body.classList.toggle('scrolled', (document.querySelector('.view.active')?.scrollTop || 0) > 8 || scrollY > 8);
  document.addEventListener('scroll', onScroll, { passive: true, capture: true });

  /* ---------- count-up ---------- */
  const NUM = /-?\d[\d,.]*/;
  const SEL = '.kpi .v, .cust-total b, .big-num';   // cart totals already animate in app.js
  const parse = (s) => { const m = s.match(NUM); if (!m) return null; const n = parseFloat(m[0].replace(/,/g, '')); return Number.isFinite(n) ? { raw: m[0], n, i: m.index } : null; };
  const fmt = (n, raw) => {
    const dec = (raw.split('.')[1] || '').length, [a, b] = Math.abs(n).toFixed(dec).split('.');
    return (n < 0 ? '-' : '') + (raw.includes(',') ? a.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : a) + (b ? '.' + b : '');
  };
  function countUp(el) {
    const text = el.textContent, node = el.firstChild;
    if (el._last === text) return;
    if (!node || node.nodeType !== 3 || el.childNodes.length !== 1) { el._last = text; return; }
    const to = parse(text); el._last = text;
    if (!to) return;
    const pre = text.slice(0, to.i), post = text.slice(to.i + to.raw.length), o = { v: el._cur ?? 0 };
    el._tw?.kill();
    el._final = text;                    // the real value; the screen shows in-between numbers while the tween runs
    el.classList.add('num');
    el._tw = g.to(o, {
      v: to.n, duration: Math.min(1.3, .55 + Math.abs(to.n - o.v) ** .2 * .08), ease: 'power3.out',
      onUpdate() { el._cur = o.v; el._last = node.nodeValue = pre + fmt(o.v, to.raw) + post; },
      onComplete() { el._cur = to.n; el._last = node.nodeValue = text; },
    });
  }

  /* ---------- staggered entrance of freshly rendered groups ---------- */
  const GROUPS = '.kpis, .dash-grid, .orders-grid, .quick-tiles, .attention, .cust-list';
  const visible = (el) => el.getClientRects().length > 0;
  function enter(root) {
    root.querySelectorAll?.(GROUPS).forEach((grp) => {
      if (!visible(grp) || grp._n === grp.children.length) return;
      grp._n = grp.children.length;
      const kids = [...grp.children].slice(0, 24);
      if (reduce || !kids.length) return;
      g.from(kids, { opacity: 0, y: 22, scale: .97, duration: .8, stagger: { each: .05, from: 'start' }, clearProps: 'opacity,transform', overwrite: 'auto' });
    });
  }

  /* ---------- FLIP: cart rows glide to their new place when the cart re-renders ----------
     Only the cart: the drug grid has 200+ cards and re-renders on every search
     keystroke, which made the till freeze. */
  const LISTS = ['#cartList'];
  const states = new Map();
  // Lists being animated right now. Flip moves nodes in the DOM while it runs;
  // those moves must not count as "the list changed" or it animates forever.
  const flipping = new Set();
  const settle = (sel) => { snap(sel); mo.takeRecords(); flipping.delete(sel); };
  // Only the newest glide may end the guard: starting a glide cuts the previous
  // one short, and its 'interrupted' callback must not clear the new one's guard.
  const latest = new Map();
  const flipItems = (el) => [...el.children].filter((c) => c.dataset.id).slice(0, 60);
  function snap(sel) {
    const el = document.querySelector(sel);
    if (!el || !F || !visible(el)) { states.delete(sel); return; }
    const items = flipItems(el);
    items.forEach((c) => { c.dataset.flipId = c.dataset.id; });
    states.set(sel, items.length ? F.getState(items) : null);
  }
  function flip(sel) {
    const el = document.querySelector(sel);
    if (!el || !F || !visible(el)) { states.delete(sel); return; }
    const items = flipItems(el);
    items.forEach((c) => { c.dataset.flipId = c.dataset.id; });
    const prev = states.get(sel);
    if (reduce || !items.length) { snap(sel); return; }
    flipping.add(sel);
    const token = {}; latest.set(sel, token);
    const done = () => { if (latest.get(sel) === token) settle(sel); };
    if (prev) {
      F.from(prev, {
        targets: items, duration: .35, ease: 'power3.inOut', stagger: .01, absolute: false, overwrite: 'auto',
        onEnter: (els) => g.fromTo(els, { opacity: 0, y: 10 }, { opacity: 1, y: 0, duration: .3, ease: 'power2.out', stagger: .02, clearProps: 'opacity,transform' }),
        onComplete: done,
        onInterrupt: done,
      });
    } else {
      g.from(items.slice(0, 24), { opacity: 0, y: 12, duration: .35, stagger: .02, clearProps: 'opacity,transform', onComplete: done, onInterrupt: done });
    }
  }

  /* ---------- observe renders ---------- */
  const queued = { roots: new Set(), lists: new Set() };
  let raf = 0;
  function flush() {
    raf = 0;
    queued.roots.forEach((r) => { r.querySelectorAll?.(SEL).forEach(countUp); if (r.matches?.(SEL)) countUp(r); });
    queued.roots.forEach(enter);
    queued.lists.forEach(flip);
    queued.roots.clear(); queued.lists.clear();
    mo.takeRecords();                    // drop mutations caused by our own work so we can never feed back into ourselves
  }
  const mo = new MutationObserver((muts) => {
    for (const m of muts) {
      const n = m.target.nodeType === 1 ? m.target : m.target.parentElement;
      if (!n || n.closest('.aurora, #sceneHost, #toasts')) continue;
      // Style changes (tilt, glide) are not content changes: skip them.
      if (m.type === 'attributes') continue;
      queued.roots.add(n.closest('.view, .card, .kpis') || n);
      LISTS.forEach((s) => { if (!flipping.has(s) && (n.matches(s) || n.closest(s))) queued.lists.add(s); });
    }
    // run in a microtask so the new DOM is measured before the browser paints it
    if (!raf) raf = queueMicrotask(flush) || 1;
  });
  mo.observe(document.body, { childList: true, subtree: true, characterData: true });

  // replay the entrance when a view is shown again
  const vo = new MutationObserver((muts) => muts.forEach((m) => {
    const v = m.target;
    if (v.classList.contains('active')) { v.querySelectorAll(GROUPS).forEach((grp) => { grp._n = -1; }); requestAnimationFrame(() => { v.querySelectorAll(SEL).forEach((e) => {
      // A count-up cut short (the view was left mid-tween) leaves an in-between
      // number on screen. Put the real value back before replaying, or the replay
      // would count up to that wrong number and stop there.
      if (e._tw) { e._tw.kill(); e._tw = null; if (e._final && e.textContent === e._last && e.firstChild?.nodeType === 3) e.firstChild.nodeValue = e._final; }
      e._cur = 0; e._last = null; countUp(e);
    }); enter(v); LISTS.forEach(flip); }); }
  }));
  document.querySelectorAll('.view').forEach((v) => vo.observe(v, { attributes: true, attributeFilter: ['class'] }));

  const boot = () => { document.querySelectorAll(SEL).forEach(countUp); enter(document); LISTS.forEach(flip); };
  addEventListener('load', boot);

  /* ---------- magnetic tilt + spotlight ---------- */
  if (!coarse) {
    // At most once per frame, and only on small elements: setting the spotlight
    // position on a big .card (the stock panel holds every drug card) restyled
    // the whole panel on every mouse move.
    let pending = null, ticking = false;
    const apply = () => {
      ticking = false;
      const e = pending; if (!e) return;
      const el = e.target.closest?.('.kpi, .drug-card'); if (!el) return;
      const r = el.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
      el.style.setProperty('--mx', x + 'px'); el.style.setProperty('--my', y + 'px');
      if (el.classList.contains('drug-card') && !reduce)
        g.to(el, { rotationX: (y / r.height - .5) * -6, rotationY: (x / r.width - .5) * 8, scale: 1.02, transformPerspective: 700, duration: .4, overwrite: 'auto' });
    };
    document.addEventListener('pointermove', (e) => { pending = e; if (!ticking) { ticking = true; requestAnimationFrame(apply); } }, { passive: true });
    document.addEventListener('pointerout', (e) => {
      const el = e.target.closest?.('.drug-card');
      if (el && !el.contains(e.relatedTarget)) g.to(el, { rotationX: 0, rotationY: 0, scale: 1, duration: .6, ease: 'elastic.out(1,.6)', clearProps: 'transform', overwrite: 'auto' });
    });
  }

  /* ---------- ripple ---------- */
  document.addEventListener('pointerdown', (e) => {
    if (reduce) return;
    const b = e.target.closest?.('.btn, .chip-btn, .tab, .icon-btn'); if (!b) return;
    const r = b.getBoundingClientRect(), d = Math.max(r.width, r.height) * 2, s = document.createElement('span');
    s.className = 'ripple'; s.style.cssText = `width:${d}px;height:${d}px;left:${e.clientX - r.left - d / 2}px;top:${e.clientY - r.top - d / 2}px`;
    b.appendChild(s); setTimeout(() => s.remove(), 700);
  }, { passive: true });

  /* ---------- Lenis: smooth wheel scrolling on the long, plain-scroll views only ----------
     Sales (cart + grid are their own scrollers), the 3D overlay and dialogs stay native so the till is never laggy. */
  const L = window.Lenis;
  if (L && !reduce && !coarse) {
    const inst = ['view-dashboard', 'view-orders', 'view-inventory'].map((id) => document.getElementById(id)).filter(Boolean).map((el) => {
      const scroller = el.id === 'view-inventory' ? el.querySelector('.table-card') || el : el;
      return new L({ wrapper: scroller, content: scroller, eventsTarget: scroller, lerp: .09, wheelMultiplier: .95, smoothWheel: true, allowNestedScroll: true, autoRaf: false });
    });
    g.ticker.add((t) => inst.forEach((l) => l.raf(t * 1000)));
    addEventListener('resize', () => inst.forEach((l) => l.resize()));
  }
})();
