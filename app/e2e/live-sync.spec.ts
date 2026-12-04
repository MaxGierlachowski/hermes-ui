// The board must never silently keep a stale state (shared/live-stream.ts, lib/store.ts): a stream that
// stays open but delivers nothing is replaced and the board refetched; a backend restart refetches exactly
// once (not once for the reconnect and again for the new boot id). And the "new version" hint of plain
// web. The backend is a stand-in (live-backend.mjs) that serves the web export and a small API from
// `server` on one origin: the app talks plain HTTP to it (a saved `http` target), its event stream stays
// open after hello without ever sending a ping, until the test ends it. With SHOTS_DIR set it
// writes $SHOTS_DIR/port19-<engine>-<desktop|phone>.png of the hint.
import { expect, test, type Page } from '@playwright/test'
import { startBackend } from './live-backend.mjs'

type Server = { bootId: string; build: string | null; heartbeatMs: number; title: string; streams: number; sessionLoads: number }
type Backend = Awaited<ReturnType<typeof startBackend>>

let backend: Backend | null = null
const openStreams = () => backend?.openStreams() ?? 0
const endStreams = () => backend?.endStreams()
test.afterEach(async () => {
  await backend?.close()
  backend = null
})

async function liveBoard(page: Page, patch: Partial<Server> = {}) {
  const server: Server = { bootId: 'boot-1', build: null, heartbeatMs: 15000, title: 'Release-Notizen schreiben', streams: 0, sessionLoads: 0, ...patch }
  backend = await startBackend(server, test.info().project.testDir)
  // The backend that serves this UI, reached over plain HTTP on the same origin.
  await page.addInitScript(() => {
    localStorage.setItem('hermes-ui.target', JSON.stringify({ kind: 'http', baseUrl: location.origin, token: 'test-token' }))
  })
  await page.goto(`${backend.origin}/`)
  await expect(page.getByText(server.title).first()).toBeVisible({ timeout: 20_000 })
  await expect.poll(openStreams).toBe(1)
  return server
}

test('a stream that stays open but delivers nothing is replaced and the board resyncs', async ({ page }) => {
  // heartbeat 1 s: the connection stays open after hello, but no ping ever follows.
  const server = await liveBoard(page, { heartbeatMs: 1000 })
  const streams = server.streams
  // The change happens while no stream delivers it (no `session` event is ever sent).
  server.title = 'Release-Notizen geschrieben'
  await expect.poll(() => server.streams, { timeout: 8000 }).toBeGreaterThan(streams)
  await expect(page.getByText('Release-Notizen geschrieben').first()).toBeVisible({ timeout: 5000 })
})

test('a backend restart resyncs once, not once for the reconnect and again for the new boot id', async ({ page }) => {
  const server = await liveBoard(page)
  const loads = server.sessionLoads
  server.title = 'Release-Notizen geschrieben'
  server.bootId = 'boot-2'
  endStreams() // the backend went away; the app reconnects after its backoff and gets the new boot id
  await expect(page.getByText('Release-Notizen geschrieben').first()).toBeVisible({ timeout: 8000 })
  await expect.poll(() => server.streams).toBe(2)
  await page.waitForTimeout(1500)
  expect(server.sessionLoads - loads).toBe(1)
})

for (const form of ['desktop', 'phone'] as const) {
  test(`${form}: a newer UI build served by the backend offers a reload, once per build`, async ({ browser }, info) => {
    const ctx = await browser.newContext(form === 'phone'
      ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, locale: 'de-DE', timezoneId: 'Europe/Berlin' }
      : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: 'de-DE', timezoneId: 'Europe/Berlin' })
    const page = await ctx.newPage()
    const server = await liveBoard(page, { build: 'a-newer-build' })
    const hint = page.getByTestId('new-version-hint').filter({ visible: true })
    await expect(hint).toBeVisible()
    await expect(hint).toContainText('Neue Version verfügbar')
    if (process.env.SHOTS_DIR) {
      if (form === 'desktop') await page.mouse.move(0, 0)
      await page.waitForTimeout(400)
      await page.screenshot({ path: `${process.env.SHOTS_DIR}/port19-${info.project.name}-${form}.png` })
    }
    // Later: gone, and the same build is not offered again after a reconnect.
    await page.getByTestId('new-version-later').filter({ visible: true }).click()
    await expect(hint).toHaveCount(0)
    const streams = server.streams
    endStreams()
    await expect.poll(() => server.streams, { timeout: 8000 }).toBeGreaterThan(streams)
    await page.waitForTimeout(500)
    await expect(hint).toHaveCount(0)
    await ctx.close()
  })
}

test('reloading for a new build keeps the text typed in a chat', async ({ page }) => {
  await liveBoard(page, { build: 'a-newer-build' })
  await page.getByText('Release-Notizen schreiben').first().click()
  const box = page.getByRole('textbox').filter({ visible: true }).last()
  await box.fill('Halb fertiger Gedanke')
  await page.evaluate(() => { (window as unknown as { beforeReload: boolean }).beforeReload = true })
  await page.getByTestId('new-version-reload').filter({ visible: true }).click()
  await page.waitForFunction(() => !(window as unknown as { beforeReload?: boolean }).beforeReload)
  await page.getByText('Release-Notizen schreiben').first().click()
  await expect(page.getByRole('textbox').filter({ visible: true }).last()).toHaveValue('Halb fertiger Gedanke')
  // Reloaded for that build: it is not offered again.
  await expect(page.getByTestId('new-version-hint')).toHaveCount(0)
})
