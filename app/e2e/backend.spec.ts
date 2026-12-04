/// <reference types="node" />
// The web app as the backend serves it (app/dist-web behind the real server, server/test/helpers): the
// coverage the old web UI's e2e suite had for the backend-served UI.
//   - standalone at /: token sign-in (device cookie), ?compose=, a #/ route from a notification,
//   - proxy mode below /hermes behind a stand-in for agentbox's Caddy (strips the prefix like handle_path,
//     sets the proxy's headers): board, deep links, nothing requested outside /hermes/, and the page
//     without the proxy's sign-in,
//   - PWA: manifest, service worker at {base}/sw.js, and an install of the old web UI (its sw.js at the
//     same path) taken over in place.
// Needs the backend's dependencies (npm ci at the repository root) and a web export (npm run web:export).
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

// The app package is CommonJS for Playwright's loader (no import.meta).
const DIST = path.resolve(__dirname, '..', 'dist-web')
// The backend's test helpers are ES modules: loaded at runtime, not through Playwright's transform.
type Helpers = typeof import('../../server/test/helpers/server.mjs')
const helpers = (): Promise<Helpers> => import(pathToFileURL(path.resolve(__dirname, '../../server/test/helpers/server.mjs')).href)
const startServer: Helpers['startServer'] = async (...a) => (await helpers()).startServer(...a)
const fakeHermesSchema: Helpers['fakeHermesSchema'] = async (...a) => (await helpers()).fakeHermesSchema(...a)
const TOKEN = 'e2e-board-token-0123456789abcdef'
const SECRET = 'e2e-proxy-secret-0123456789abcdef'
type Server = Awaited<ReturnType<typeof startServer>>

test.describe.configure({ mode: 'serial' })
// The worker is under test here (the other specs block it: it would hide requests from page.route).
test.use({ serviceWorkers: 'allow', locale: 'en-GB' })

async function sampleState(file: string) {
  const db = await fakeHermesSchema(file)
  const now = Date.now() / 1000
  const add = db.prepare('INSERT INTO sessions (id, source, title, started_at, ended_at, last_activity_at, message_count) VALUES (?, ?, ?, ?, ?, ?, ?)')
  const msg = db.prepare('INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)')
  const chats = [
    ['Release notes for 2.4', 'Draft the release notes for version 2.4.', 'Here is a draft grouped by area: Features, Fixes, Internal.'],
    ['Flaky checkout test', 'The checkout end-to-end test fails about once in ten runs.', 'The test waited a fixed 500 ms after the payment step; it now waits for the confirmation heading.'],
  ]
  chats.forEach(([title, q, a], i) => {
    const id = `2026120${i}_090000_chat${i}`
    const at = now - (i + 1) * 3600
    add.run(id, 'cli', title, at, null, at + 120, 2)
    msg.run(id, 'user', q, at)
    msg.run(id, 'assistant', a, at + 120)
  })
  db.close()
}

/** Stand-in for agentbox's Caddy: handle_path /hermes/* → backend, with (or without) the proxy's headers. */
function fakeCaddy(backendPort: number, authenticated: boolean): Promise<{ base: string; close(): void }> {
  return new Promise((resolve) => {
    const srv = http.createServer((req: http.IncomingMessage, res: http.ServerResponse) => {
      if (req.url === '/hermes') { res.writeHead(308, { Location: '/hermes/' }); return res.end() }
      if (!req.url?.startsWith('/hermes/')) { res.writeHead(404); return res.end('not found') }
      const headers: http.OutgoingHttpHeaders = { ...req.headers, 'x-forwarded-for': '203.0.113.7', 'x-agentbox-via': 'local' }
      delete headers['x-agentbox-user']
      delete headers['x-agentbox-proxy-secret']
      if (authenticated) Object.assign(headers, { 'x-agentbox-user': 'owner@example.com', 'x-agentbox-proxy-secret': SECRET })
      const up = http.request({ host: '127.0.0.1', port: backendPort, method: req.method, path: req.url.slice('/hermes'.length), headers }, (r: http.IncomingMessage) => {
        res.writeHead(r.statusCode || 502, r.headers)
        r.pipe(res)
      })
      req.pipe(up)
      up.on('error', () => { res.writeHead(502); res.end() })
    })
    srv.listen(0, '127.0.0.1', () => resolve({ base: `http://127.0.0.1:${(srv.address() as { port: number }).port}`, close: () => srv.close() }))
  })
}

const env = { HERMES_UI_DIR: DIST, HERMES_UI_LANG: 'en', HERMES_UI_AUTOMATIONS: 'off' }
let plain: Server, proxy: Server, caddy: Awaited<ReturnType<typeof fakeCaddy>>, caddyNoAuth: Awaited<ReturnType<typeof fakeCaddy>>
test.beforeAll(async () => {
  test.skip(!fs.existsSync(path.join(DIST, 'index.html')), 'no web export (npm run web:export)')
  plain = await startServer({ ...env, HERMES_UI_TOKEN: TOKEN }, { stateDb: sampleState })
  proxy = await startServer({ ...env, HERMES_UI_AUTH: 'proxy', HERMES_UI_PROXY_SECRET: SECRET, HERMES_UI_BASE_PATH: '/hermes', HERMES_UI_PAIRING_URL: '/devices/?pair=1' }, { stateDb: sampleState })
  caddy = await fakeCaddy(proxy.port, true)
  caddyNoAuth = await fakeCaddy(proxy.port, false)
})
test.afterAll(async () => {
  caddy?.close(); caddyNoAuth?.close()
  await plain?.stop(); await proxy?.stop()
})

const signIn = async (page: Page) => {
  await page.getByPlaceholder(/HERMES_UI_TOKEN/).fill(TOKEN)
  await page.getByRole('button', { name: 'Sign in' }).click()
}

test('standalone: token sign-in, the device cookie keeps it, ?compose= prefills a new chat', async ({ page }) => {
  await page.goto(`${plain.base}/?compose=Summarise%20the%20release`)
  await expect(page.getByTestId('sign-in-token')).toBeVisible()
  await page.getByPlaceholder(/HERMES_UI_TOKEN/).fill('wrong-token')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByText('Wrong token')).toBeVisible()
  await signIn(page)
  await expect(page.getByText('Release notes for 2.4').first()).toBeVisible()
  // The composer of the new chat holds the text; nothing was sent.
  await expect(page.getByText('Summarise the release')).toBeVisible()
  expect(new URL(page.url()).search).toBe('')
  await page.reload()
  await expect(page.getByText('Release notes for 2.4').first()).toBeVisible()
  await expect(page.getByTestId('sign-in-token')).toHaveCount(0)
})

test('standalone: a notification route (#/board/<id>, #/inbox) opens it, cold and while open', async ({ page }) => {
  await page.goto(`${plain.base}/`)
  await signIn(page)
  await expect(page.getByText('Release notes for 2.4').first()).toBeVisible()
  // Cold start (a click on a push notification opens {scope}#/board/<id>): the chat, without the hash.
  await page.goto('about:blank')
  await page.goto(`${plain.base}/#/board/20261201_090000_chat1`)
  await expect(page.getByText(/fails about once in ten runs/).filter({ visible: true }).first()).toBeVisible()
  await expect.poll(() => new URL(page.url()).hash).toBe('')
  // While open (the worker posts the route, or the hash changes): the inbox.
  await page.evaluate(() => { location.hash = '#/inbox' })
  await expect(page.getByTestId('inbox')).toBeVisible()
  await expect.poll(() => new URL(page.url()).hash).toBe('')
})

test('proxy mode below /hermes/: board, a chat, a deep link; nothing outside /hermes/', async ({ browser }) => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const ctx = await browser.newContext({ viewport, locale: 'en-GB', serviceWorkers: 'allow' })
    const page = await ctx.newPage()
    const outside: string[] = []
    page.on('request', (r) => { const u = new URL(r.url()); if (u.origin === caddy.base && !u.pathname.startsWith('/hermes/')) outside.push(u.pathname) })
    await page.goto(`${caddy.base}/hermes/`)
    await expect(page.getByText('Release notes for 2.4').first()).toBeVisible()
    await page.getByText('Flaky checkout test').first().click()
    await expect(page.getByText(/confirmation heading/).filter({ visible: true }).first()).toBeVisible()
    // A reload on whatever route the app is on, and a deep link to a chat.
    await page.reload()
    await expect(page.getByText('Flaky checkout test').first()).toBeVisible()
    await page.goto(`${caddy.base}/hermes/thread/20261200_090000_chat0`)
    await expect(page.getByText(/grouped by area/).filter({ visible: true }).first()).toBeVisible()
    expect(outside).toEqual([])
    await ctx.close()
  }
})

test('proxy mode without the proxy\'s sign-in: the "sign in at the proxy" page', async ({ page }) => {
  await page.goto(`${caddyNoAuth.base}/hermes/`)
  await expect(page.getByTestId('sign-in-proxy')).toBeVisible()
  await expect(page.getByTestId('sign-in-token')).toHaveCount(0)
})

test('PWA: manifest and service worker below the base path', async ({ page }) => {
  await page.goto(`${caddy.base}/hermes/`)
  await expect(page.getByText('Release notes for 2.4').first()).toBeVisible()
  const manifest = await page.evaluate(async () => {
    const href = document.querySelector('link[rel="manifest"]')!.getAttribute('href')!
    const url = new URL(href, document.baseURI)
    return { url: url.pathname, body: await (await fetch(url)).json() }
  })
  expect(manifest.url).toBe('/hermes/manifest.webmanifest')
  expect(manifest.body).toMatchObject({ start_url: './', scope: './', display: 'standalone', name: 'Hermes UI' })
  expect(manifest.body.icons.map((i: { sizes: string }) => i.sizes)).toEqual(expect.arrayContaining(['192x192', '512x512']))
  expect(await page.evaluate(() => document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href'))).toBe('apple-touch-icon.png')
  const reg = await page.evaluate(async () => {
    const r = await navigator.serviceWorker.ready
    return { scope: r.scope, script: r.active?.scriptURL }
  })
  expect(reg).toEqual({ scope: `${caddy.base}/hermes/`, script: `${caddy.base}/hermes/sw.js` })
})

test('PWA: an install of the old web UI (its sw.js at the same path) is taken over in place', async ({ page }) => {
  // A copy of the build whose sw.js is first the old web UI's worker (no fetch handler, its own cache).
  const ui = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-ui-e2e-ui-'))
  fs.cpSync(DIST, ui, { recursive: true })
  const swNew = fs.readFileSync(path.join(DIST, 'sw.js'), 'utf8')
  fs.writeFileSync(path.join(ui, 'sw.js'), `// old web UI worker\nself.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open('old-web-ui').then((c) => c.put('marker', new Response('old')))) })\nself.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))\nself.addEventListener('push', () => {})\n`)
  const srv = await startServer({ ...env, HERMES_UI_DIR: ui, HERMES_UI_TOKEN: TOKEN }, { stateDb: sampleState })
  try {
    await page.goto(`${srv.base}/`)
    await signIn(page)
    await expect(page.getByText('Release notes for 2.4').first()).toBeVisible()
    await expect.poll(() => page.evaluate(() => caches.keys())).toContain('old-web-ui')
    // The update: the new sw.js at the same path. The next visit finds it, it takes over and clears the old cache.
    fs.writeFileSync(path.join(ui, 'sw.js'), swNew)
    await page.reload()
    await page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration())?.update() })
    await expect.poll(() => page.evaluate(() => caches.keys()), { timeout: 15_000 }).not.toContain('old-web-ui')
    await expect.poll(() => page.evaluate(() => caches.keys())).toContain('hermes-ui-shell-v1')
    expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(1)
    // Still signed in, same app.
    await page.reload()
    await expect(page.getByText('Release notes for 2.4').first()).toBeVisible()
  } finally {
    await srv.stop()
    fs.rmSync(ui, { recursive: true, force: true })
  }
})
