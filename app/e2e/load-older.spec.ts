// A long thread is loaded in pages (lib/thread-window.ts, store.loadOlderMessages, ThreadList.web.tsx):
// it opens with the latest window at the newest message and loads nothing older by itself; scrolling to
// the top prepends the next older page without moving what the user looks at; a search hit older than
// the latest window is loaded with ?around=<id>, scrolled into view and marked. Against the demo backend
// (/demo?long=200: ids 1..200, 60 per page), on the desktop (1440×900) and a phone (390×844).
// With SHOTS_DIR set, the last test screenshots the thread at the newest message and after loading an
// older page: $SHOTS_DIR/port30-<engine>-<desktop|phone>[-older].png.
import { expect, test, type Browser, type Page, type TestInfo } from '@playwright/test'

const THREAD = '/demo?long=200&thread=demo-long'
// The thread's scroller (the Chat tab's feed is one too): the one holding the newest message.
const SCROLLER = '.hk-thread:has([data-row="m200"]), .hk-thread:has([data-row="m20199"])'
const row = (page: Page, id: number) => page.locator(`[data-row="m${id}"]`)

type Probe = { requests: string[]; hold: Promise<unknown> | null }
const requests = (page: Page) => page.evaluate(() => ((globalThis as { __hkDemo?: Probe }).__hkDemo?.requests ?? []).slice())
const olderRequests = async (page: Page) => (await requests(page)).filter((r) => r.startsWith('GET /api/sessions/demo-long/messages')).length
const hold = (page: Page) => page.evaluate(() => {
  const g = globalThis as { __hkDemo?: Probe; __hkRelease?: () => void }
  g.__hkDemo!.hold = new Promise<void>((r) => { g.__hkRelease = r })
})
const release = (page: Page) => page.evaluate(() => {
  const g = globalThis as { __hkDemo?: Probe; __hkRelease?: () => void }
  g.__hkDemo!.hold = null
  g.__hkRelease?.()
})
// column-reverse: scrollTop is 0 at the newest message and negative above it.
const gapToBottom = (page: Page) => page.locator(SCROLLER).evaluate((el) => Math.abs(el.scrollTop))
const toTop = (page: Page) => page.locator(SCROLLER).evaluate((el) => { el.scrollTop = -(el.scrollHeight - el.clientHeight) })
const offsetInView = (page: Page, id: number) => page.evaluate(([sel, id]) => {
  const top = document.querySelector(sel)!.getBoundingClientRect().top
  return document.querySelector(`[data-row="m${id}"]`)!.getBoundingClientRect().top - top
}, [SCROLLER, id] as const)

async function phone(browser: Browser, info: TestInfo) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, locale: 'de-DE', timezoneId: 'Europe/Berlin', baseURL: info.project.use.baseURL })
  return { page: await ctx.newPage(), close: () => ctx.close() }
}

async function opensAtNewest(page: Page) {
  await page.goto(THREAD)
  await expect(row(page, 200)).toBeInViewport()
  await page.waitForTimeout(1000)
  expect(await olderRequests(page)).toBe(0)
  expect(await gapToBottom(page)).toBeLessThanOrEqual(2)
  await expect(row(page, 200)).toBeInViewport()
  await expect(row(page, 141)).toBeAttached()
  await expect(row(page, 140)).not.toBeAttached()
  await expect(page.getByTestId('load-older')).toBeAttached()
}

async function anchoredPrepend(page: Page) {
  await page.goto(THREAD)
  await expect(row(page, 200)).toBeInViewport()
  await expect.poll(() => gapToBottom(page)).toBeLessThanOrEqual(2) // settled at the newest message
  await expect(page.getByTestId('load-older')).toBeAttached()
  await hold(page)
  await toTop(page)
  await expect.poll(() => olderRequests(page)).toBe(1)
  expect((await requests(page)).at(-1)).toBe('GET /api/sessions/demo-long/messages?before=141')
  const before = await offsetInView(page, 141)
  await release(page)
  await expect(row(page, 81)).toBeAttached()
  // The page landed above: message 141 stays where it was in the viewport.
  await expect.poll(async () => Math.abs((await offsetInView(page, 141)) - before)).toBeLessThanOrEqual(2)
  await expect(row(page, 141)).toBeInViewport()
  // Further back until the beginning; then nothing is fetched any more.
  for (const oldest of [21, 1]) {
    await toTop(page)
    await expect(row(page, oldest)).toBeAttached()
  }
  await expect(page.getByTestId('load-older')).toHaveCount(0)
  const n = await olderRequests(page)
  expect(n).toBe(3)
  await toTop(page)
  await page.waitForTimeout(300)
  expect(await olderRequests(page)).toBe(n)
}

test('desktop: a long thread opens at the newest message and loads nothing older by itself', async ({ page }) => {
  await opensAtNewest(page)
})

test('phone: a long thread opens at the newest message and loads nothing older by itself', async ({ browser }, info) => {
  const { page, close } = await phone(browser, info)
  await opensAtNewest(page)
  await close()
})

test('desktop: scrolling to the top prepends the older page and keeps the visible message where it was', async ({ page }) => {
  await anchoredPrepend(page)
})

test('phone: scrolling to the top prepends the older page and keeps the visible message where it was', async ({ browser }, info) => {
  const { page, close } = await phone(browser, info)
  await anchoredPrepend(page)
  await close()
})

test('desktop: a search hit older than the latest window opens the thread at that message, marked', async ({ page }) => {
  await page.goto('/demo?long=200')
  await page.getByText('Landingpage-Build reparieren und deployen').filter({ visible: true }).first().waitFor()
  await page.getByText('Suchen oder Befehl …').click()
  await page.getByPlaceholder('Chats, Inhalte oder Befehle suchen …').fill('Schritt 12:')
  await page.getByText(/Schritt 12: bitte/).filter({ visible: true }).first().click() // the hit's snippet in the palette
  await expect.poll(async () => (await requests(page)).filter((r) => r.includes('around='))).toEqual(['GET /api/sessions/demo-long?around=56'])
  await expect(row(page, 56)).toBeInViewport()
  await expect(page.getByTestId('thread-highlight')).toBeVisible()
  await expect(page.getByTestId('thread-highlight')).toContainText('Schritt 12:')
  await page.waitForTimeout(500)
  expect(await olderRequests(page)).toBe(0)
  await expect(row(page, 56)).toBeInViewport()
})

test('desktop: a long Chat-tab thread pages the same way; the replies line shows once its message is loaded', async ({ page }) => {
  await page.goto('/demo?long=200&tab=chat&thread=demo-q-long')
  await expect(row(page, 20199)).toBeInViewport()
  await page.waitForTimeout(500)
  expect((await requests(page)).filter((r) => r.startsWith('GET /api/sessions/demo-q-long/messages'))).toEqual([])
  await expect(row(page, 20000)).not.toBeAttached()
  await expect(page.getByTestId('thread-replies').filter({ visible: true })).toHaveCount(0)
  for (const oldest of [20080, 20020, 20000]) {
    await toTop(page)
    await expect(row(page, oldest)).toBeAttached()
  }
  await expect(page.getByTestId('thread-replies').filter({ visible: true })).toHaveText(/199 Antworten/)
  await expect(page.getByTestId('load-older')).toHaveCount(0)
})

test('screenshots: newest message and after loading older', async ({ browser, page }, info) => {
  const dir = process.env.SHOTS_DIR
  test.skip(!dir, 'SHOTS_DIR not set')
  const shoot = async (p: Page, size: 'desktop' | 'phone') => {
    await p.goto(THREAD)
    await expect(row(p, 200)).toBeInViewport()
    await expect.poll(() => gapToBottom(p)).toBeLessThanOrEqual(2)
    await p.waitForTimeout(400)
    await p.screenshot({ path: `${dir}/port30-${info.project.name}-${size}.png` })
    await toTop(p)
    await expect(row(p, 81)).toBeAttached()
    await p.waitForTimeout(400)
    await p.screenshot({ path: `${dir}/port30-${info.project.name}-${size}-older.png` })
  }
  await shoot(page, 'desktop')
  const ph = await phone(browser, info)
  await shoot(ph.page, 'phone')
  await ph.close()
})
