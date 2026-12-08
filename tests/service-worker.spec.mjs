// F-13: the service worker caches what it can and always answers a fetch.
// The worker is loaded in a Node VM with stand-ins for `caches`, `fetch` and
// `self`, because Playwright blocks service workers in the app tests.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const SOURCE = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');

class FakeRequest {
  constructor(url, init = {}) { this.url = String(url); this.mode = init.mode || 'no-cors'; this.method = init.method || 'GET'; this.cache = init.cache; }
  clone() { return this; }
}

function loadWorker({ fail = [], cached = {}, net } = {}) {
  const handlers = {};
  const store = new Map(Object.entries(cached));
  const cache = {
    add: async (req) => {
      if (fail.some((f) => req.url.endsWith(f))) throw new Error('404 ' + req.url);
      store.set(req.url, new Response('cached ' + req.url));
    },
    put: async (req, res) => store.set(typeof req === 'string' ? req : req.url, res),
    match: async (req) => store.get(typeof req === 'string' ? req : req.url),
  };
  const context = {
    self: { addEventListener: (type, fn) => { handlers[type] = fn; }, skipWaiting: async () => {} },
    caches: {
      open: async () => cache,
      match: async (req) => store.get(typeof req === 'string' ? req : req.url),
      keys: async () => [],
      delete: async () => true,
    },
    fetch: net || (async () => { throw new Error('offline'); }),
    Request: FakeRequest,
    Response,
    URL,
    location: { origin: 'https://till.test' },
    // A never-firing timer keeps the 4 s weak-signal branch out of the race.
    setTimeout: () => 0,
    console,
  };
  runInNewContext(SOURCE, context);
  return { handlers, store, cache };
}

async function install(worker) {
  let done;
  worker.handlers.install({ waitUntil: (p) => { done = p; } });
  return done;
}

async function fetchEvent(worker, req) {
  let answer;
  worker.handlers.fetch({ request: req, respondWith: (p) => { answer = p; } });
  return answer;
}

test('install caches the files it can and survives a missing one', async () => {
  const w = loadWorker({ fail: ['scene3d.js'] });
  await expect(install(w)).resolves.toBeUndefined();
  expect(w.store.size).toBeGreaterThan(50);
  expect(w.store.has('./js/store.js')).toBe(true);
  expect(w.store.has('./js/scene3d.js')).toBe(false);                       // the one 404 did not abort the install
});

test('a navigation with no network and no cache still gets a response', async () => {
  const w = loadWorker();
  const res = await fetchEvent(w, new FakeRequest('https://till.test/index.html', { mode: 'navigate' }));
  expect(res).toBeInstanceOf(Response);
  expect(res.status).toBe(503);
  expect(await res.text()).toContain('not saved on the device');
});

test('a code file with no network and no cache answers 504, never undefined', async () => {
  const w = loadWorker();
  const res = await fetchEvent(w, new FakeRequest('https://till.test/js/store.js'));
  expect(res).toBeInstanceOf(Response);
  expect(res.status).toBe(504);
});

test('a cached navigation opens offline', async () => {
  const w = loadWorker({ cached: { './': new Response('saved page', { status: 200 }) } });
  const res = await fetchEvent(w, new FakeRequest('https://till.test/index.html', { mode: 'navigate' }));
  expect(res.status).toBe(200);
  expect(await res.text()).toBe('saved page');
});

test('a cached picture is served without the network', async () => {
  const w = loadWorker({ cached: { 'https://till.test/img/packs/q03.jpg': new Response('jpeg', { status: 200 }) } });
  const res = await fetchEvent(w, new FakeRequest('https://till.test/img/packs/q03.jpg'));
  expect(res.status).toBe(200);
  expect(await res.text()).toBe('jpeg');
});
