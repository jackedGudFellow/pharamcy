// Every test page runs without the pharmacy's real Supabase project (built into
// js/cloud-config.js): tests never touch the real database, and the till opens
// without the sign-in screen unless a test sets up its own stand-in project.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { test as base, expect } from '@playwright/test';

// The page under test, read once from disk. Serving it from here (instead of
// re-fetching the dev server for every navigation) keeps the 4-worker suite
// from racing the server's connection limit.
// Resolve from the test runner's working directory, not import.meta.url: two
// worktrees can hold byte-identical spec files, and Playwright's transform cache
// then reports the other worktree's URL. process.cwd() is always this one.
const ROOT = existsSync(join(process.cwd(), 'supabase', 'schema.sql')) ? process.cwd() : join(process.cwd(), '..');
const INDEX_HTML = readFileSync(join(ROOT, 'index.html'), 'utf8');
// A temp config can move the suite off busy port 4173; the page served to the
// tests must follow it, or the test-only unsafe-eval copy is not injected.
const APP_ORIGIN = process.env.APP_ORIGIN || 'http://127.0.0.1:4173';

export const test = base.extend({
  context: async ({ context }, use) => {
    await context.route('**/js/cloud-config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: "export const CLOUD = { url: '', key: '' };" }));
    await context.route('https://*.supabase.co/**', (r) => r.abort());
    // Several older specs drive the store from the test process with `eval`.
    // The app itself never uses eval, so the shipped policy stays strict; this
    // test-only copy of the page lets those specs keep working. A spec that
    // wants the real policy navigates to `/?strict=1`.
    // Match any loopback port. The suite normally uses 4173, but that port is
    // often held by another worker; the temporary config may serve on another
    // port. `?strict=1` still gets the shipped policy.
    await context.route((u) => /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(u.origin) && (u.pathname === '/' || u.pathname === '/index.html'), (route) => {
      let body = INDEX_HTML;
      if (!new URL(route.request().url()).searchParams.has('strict')) body = body.replace("script-src 'self'", "script-src 'self' 'unsafe-eval'");
      return route.fulfill({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body });
    });
    await use(context);
  },
});
export { expect };
