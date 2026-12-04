import { defineConfig, devices } from '@playwright/test'

// UI tests of the app's web build (`npm run web:export` first), in the engines behind its targets:
// WebKit (desktop app on macOS, Safari, iOS) and Chromium (Chrome, Android, the desktop app on Windows).
// APP_UI_PORT: another port when 4180 is taken (e.g. a second checkout serving its own build).
const PORT = Number(process.env.APP_UI_PORT) || 4180
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  reporter: [['list']],
  // The service worker would answer requests that page.route() then never sees: blocked except where
  // it is under test (backend.spec.ts).
  use: { baseURL: `http://127.0.0.1:${PORT}`, locale: 'de-DE', timezoneId: 'Europe/Berlin', serviceWorkers: 'block' },
  webServer: { command: `node e2e/serve.mjs ${PORT}`, url: `http://127.0.0.1:${PORT}`, reuseExistingServer: !process.env.CI },
  projects: [
    { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 } },
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 } },
  ],
})
