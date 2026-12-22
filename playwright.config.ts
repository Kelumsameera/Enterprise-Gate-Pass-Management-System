import { defineConfig, devices, type PlaywrightTestConfig } from '@playwright/test';

// Runs the production web build against a freshly rebuilt test database.
const ci = !!process.env.CI;
// Pictures for the documentation are taken only on request. The test processes inherit this.
if (process.argv.includes('pictures')) process.env.PICTURES = '1';
// Two runs can work side by side when each has its own ports, build folder and MongoDB server (TEST_MONGODB_URI).
const web = process.env.TEST_WEB_PORT ?? '3100', api = process.env.TEST_API_PORT ?? '4100', dist = process.env.TEST_DIST_DIR ?? '.next-e2e';
const PROXY_SECRET = 'browser-test-'.repeat(3);
const desktop = { viewport: { width: 1366, height: 820 } };
// The phone layout tests imitate their own phones and tablets: once in Chrome, as on Android, and once in WebKit, as on an iPhone.
const projects: PlaywrightTestConfig['projects'] = [
  { name: 'chrome', use: { ...desktop, channel: ci ? undefined : 'chrome' } },
  { name: 'firefox', use: { ...desktop, browserName: 'firefox' }, grepInvert: /phone layout:/ },
  { name: 'webkit', use: { ...desktop, browserName: 'webkit' } },
  { name: 'android-phone', use: { ...devices['Pixel 7'] }, grepInvert: /pages:|camera|phone layout:/ },
  { name: 'tablet', use: { ...devices['Galaxy Tab S9'] }, grepInvert: /pages:|camera|phone layout:/ },
];
if (!ci) projects.splice(1, 0, { name: 'edge', use: { ...desktop, channel: 'msedge' }, grepInvert: /phone layout:/ });

export default defineConfig({
  testDir: 'frontend/tests', testIgnore: process.env.PICTURES ? undefined : '**/pictures.spec.ts', workers: 1, timeout: 120_000, reporter: 'list', projects,
  use: { baseURL: `http://localhost:${web}`, screenshot: 'only-on-failure', timezoneId: 'America/New_York', actionTimeout: 15_000 },
  // Own ports and build folder, so a running development server is never disturbed.
  webServer: [
    { command: 'node frontend/tests/start-api.ts', url: `http://127.0.0.1:${api}/api/v1/health/ready`, reuseExistingServer: false, env: { PROXY_SECRET } },
    { command: `npx next build && npx next start -p ${web}`, cwd: 'frontend', url: `http://localhost:${web}/login`, reuseExistingServer: false, timeout: 180_000,
      env: { NEXT_DIST_DIR: dist, API_ORIGIN: `http://127.0.0.1:${api}`, PROXY_SECRET } },
  ],
});
