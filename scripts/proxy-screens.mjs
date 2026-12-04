#!/usr/bin/env node
// Screenshots of the real backend + the web app (app/dist-web) in both auth modes, in Chromium and WebKit, desktop
// (1440×900) and phone (390×844):
//   - standalone (HERMES_UI_AUTH=token) at /, signed in with the board token,
//   - proxy mode below /hermes/ behind a stand-in for agentbox's Caddy (strips the prefix like
//     handle_path, sets X-Agentbox-User and the proxy secret), plus the 401 page without the headers.
// Sample data: a generic state.db (chats, cron runs) and inbox entries from POST /api/notify.
//
//   npm run build && node scripts/proxy-screens.mjs [out-dir]   (default docs/images/proxy-mode)
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { startServer, fakeHermesSchema } from '../server/test/helpers/server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Playwright comes with the app's dev dependencies (npm --prefix app ci).
const { chromium, webkit } = createRequire(path.join(root, 'app', 'package.json'))('@playwright/test');
const out = path.resolve(process.argv[2] || path.join(root, 'docs/images/proxy-mode'));
fs.mkdirSync(out, { recursive: true });
const WEB_DIST = path.join(root, 'app/dist-web');
if (!fs.existsSync(path.join(WEB_DIST, 'index.html'))) throw new Error('build the web app first (npm run build)');

const TOKEN = 'screens-board-token-0123456789';
const SECRET = 'screens-proxy-secret-0123456789abcdef';

async function sampleState(file) {
  const db = await fakeHermesSchema(file);
  const now = Date.now() / 1000;
  const add = db.prepare('INSERT INTO sessions (id, source, title, started_at, ended_at, last_activity_at, message_count) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const msg = db.prepare('INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)');
  const chats = [
    ['Release notes for 2.4', 'Draft the release notes for version 2.4 from the merged pull requests.', 'Here is a draft grouped by area: **Features**, **Fixes**, **Internal**. Two PRs had no description; I listed them under Internal.'],
    ['Flaky checkout test', 'The checkout end-to-end test fails about once in ten runs. Find out why.', 'The test waits for a fixed 500 ms after the payment step. On slow runners the redirect takes longer. I replaced the sleep with a wait for the confirmation heading.'],
    ['Weekly dependency updates', 'Update the dependencies of the web app and run the tests.', 'Updated 14 packages. All tests pass; one deprecation warning from the date library, details below.'],
    ['Database backup check', 'Check that last night\'s backup can be restored.', 'Restored into a scratch database: 1 204 tables, row counts match the source within the backup window.'],
    ['Plan the API pagination', 'Sketch how cursor pagination for the orders endpoint should work.', 'Keyset on (created_at, id), opaque cursor, limit 50 by default and 200 at most.'],
    ['Translate the onboarding emails', 'Translate the three onboarding emails into German.', 'Done. I kept the product names in English and used the informal "du".'],
  ];
  chats.forEach(([title, q, a], i) => {
    const id = `2026113${i}_09${String(i).padStart(2, '0')}00_chat${i}`;
    const at = now - (i + 1) * 3600;
    add.run(id, i % 2 ? 'cli' : 'telegram', title, at, null, at + 120, 2);
    msg.run(id, 'user', q, at);
    msg.run(id, 'assistant', a, at + 120);
  });
  for (let i = 0; i < 40; i++) {
    const at = now - i * 900;
    add.run(`cron_${i}`, 'cron', `Nightly report ${i}`, at, at + 30, at + 30, 2);
    msg.run(`cron_${i}`, 'user', 'scheduled task', at);
    msg.run(`cron_${i}`, 'assistant', 'nothing new', at + 30);
  }
  db.close();
}

// Stand-in for agentbox's Caddy: handle_path /hermes/* → backend, with the proxy's headers.
function fakeCaddy(backendPort, { authenticated }) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      if (req.url === '/hermes') { res.writeHead(308, { Location: '/hermes/' }); return res.end(); }
      if (!req.url.startsWith('/hermes/')) { res.writeHead(404); return res.end('not found'); }
      const headers = { ...req.headers, 'x-forwarded-for': '203.0.113.7', 'x-agentbox-via': 'local' };
      delete headers['x-agentbox-user'];
      delete headers['x-agentbox-proxy-secret'];
      if (authenticated) Object.assign(headers, { 'x-agentbox-user': 'owner@example.com', 'x-agentbox-proxy-secret': SECRET });
      const up = http.request({ host: '127.0.0.1', port: backendPort, method: req.method, path: req.url.slice('/hermes'.length), headers }, (r) => {
        res.writeHead(r.statusCode, r.headers);
        r.pipe(res);
      });
      req.pipe(up);
      up.on('error', () => { res.writeHead(502); res.end(); });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ port: srv.address().port, close: () => srv.close() }));
  });
}

const notify = (base, headers, body) => fetch(`${base}/api/notify`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
const NOTES = [
  { title: 'Backup finished', group: 'Backups', text: 'Nightly backup: **ok** (4.2 GB, 6 min).' },
  { title: 'Deploy failed', group: 'Deploys', level: 'error', text: 'Staging deploy stopped at the migration step. See the log.' },
];

const env = { HERMES_UI_DIR: WEB_DIST, HERMES_UI_LANG: 'en', HERMES_UI_AUTOMATIONS: 'off' };
const plain = await startServer({ ...env, HERMES_UI_TOKEN: TOKEN }, { stateDb: sampleState });
const proxy = await startServer({ ...env, HERMES_UI_AUTH: 'proxy', HERMES_UI_PROXY_SECRET: SECRET, HERMES_UI_BASE_PATH: '/hermes', HERMES_UI_PAIRING_URL: '/devices/?pair=1', HERMES_UI_NOTIFY_TOKEN: 'screens-notify-token-0123456789' }, { stateDb: sampleState });
for (const n of NOTES) {
  await notify(plain.base, { Authorization: `Bearer ${TOKEN}` }, n);
  // Proxy mode: a script on the box, loopback + notify token.
  await notify(proxy.base, { Authorization: 'Bearer screens-notify-token-0123456789' }, n);
}
const caddy = await fakeCaddy(proxy.port, { authenticated: true });
const caddyNoAuth = await fakeCaddy(proxy.port, { authenticated: false });

const VIEWPORTS = { desktop: { viewport: { width: 1440, height: 900 } }, phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 } };
const shots = [];
try {
  for (const [engineName, engine] of Object.entries({ chromium, webkit })) {
    const browser = await engine.launch();
    try {
      for (const [vpName, vp] of Object.entries(VIEWPORTS)) {
        const shoot = async (page, name) => {
          const file = path.join(out, `${name}-${vpName}-${engineName}.png`);
          await page.waitForTimeout(600);
          await page.screenshot({ path: file });
          shots.push(path.relative(root, file));
        };
        // Standalone: token sign-in on /, then the board.
        {
          const ctx = await browser.newContext({ ...vp, locale: 'en-GB', colorScheme: 'light', serviceWorkers: 'block' });
          const page = await ctx.newPage();
          await page.goto(`${plain.base}/`);
          await page.getByPlaceholder(/HERMES_UI_TOKEN/).fill(TOKEN);
          await page.keyboard.press('Enter');
          await page.getByText('Release notes for 2.4').first().waitFor();
          await shoot(page, 'standalone-board');
          await ctx.close();
        }
        // Proxy mode below /hermes/: board, a chat, the inbox, the remote dialog.
        {
          const ctx = await browser.newContext({ ...vp, locale: 'en-GB', colorScheme: 'light', serviceWorkers: 'block' });
          const page = await ctx.newPage();
          const outside = [];
          page.on('request', (r) => { const u = new URL(r.url()); if (u.port === String(caddy.port) && !u.pathname.startsWith('/hermes/')) outside.push(u.pathname); });
          await page.goto(`http://127.0.0.1:${caddy.port}/hermes/`);
          await page.getByText('Release notes for 2.4').first().waitFor();
          await shoot(page, 'proxy-board');
          await page.getByText('Flaky checkout test').first().click();
          await page.getByText(/replaced the sleep/).first().waitFor();
          await shoot(page, 'proxy-chat');
          await page.goto(`http://127.0.0.1:${caddy.port}/hermes/#/inbox`);
          await page.getByText('Deploy failed').first().waitFor({ timeout: 10000 }).catch(() => {});
          await shoot(page, 'proxy-inbox');
          if (outside.length) throw new Error(`requests outside /hermes/: ${outside.join(', ')}`);
          await ctx.close();
        }
        // Proxy mode without the proxy's sign-in: the "sign in at the proxy" page.
        {
          const ctx = await browser.newContext({ ...vp, locale: 'en-GB', colorScheme: 'light', serviceWorkers: 'block' });
          const page = await ctx.newPage();
          await page.goto(`http://127.0.0.1:${caddyNoAuth.port}/hermes/`);
          await page.getByTestId('sign-in-proxy').waitFor();
          await shoot(page, 'proxy-signed-out');
          await ctx.close();
        }
      }
    } finally { await browser.close(); }
  }
} finally {
  caddy.close(); caddyNoAuth.close();
  await plain.stop(); await proxy.stop();
}
console.log(shots.join('\n'));
