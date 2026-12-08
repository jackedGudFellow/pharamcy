// Smoke and speed checks for the till. Run from this folder: npm test
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.mjs/,
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  // CPU_SLOWDOWN simulates a slow till: run one browser at a time so the
  // simulated machines don't also fight each other for the real CPU.
  ...(Number(process.env.CPU_SLOWDOWN) > 1 ? { workers: 1, expect: { timeout: 15_000 } } : {}),
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    viewport: { width: 1366, height: 800 },   // a common till/laptop screen
    colorScheme: 'light',
    serviceWorkers: 'block', // so the test's stand-ins (fixtures.mjs) always answer, not a cached copy
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 800 } } }],
  webServer: { command: 'node serve.mjs', url: 'http://127.0.0.1:4173/index.html', reuseExistingServer: !process.env.CI },
});
