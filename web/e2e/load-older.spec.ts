// The thread opens with the latest window only, at the newest message, and scrolling to the top fetches
// and prepends an older page without moving what the user looks at — see web/src/lib/store.ts
// loadOlderMessages() and web/src/components/thread/ThreadView.tsx LoadOlder. A search hit older than the
// latest window is loaded with ?around=<id> and lands on the message.
import { expect, test, type Page } from '@playwright/test'
import { mockApi } from './mock'
import { NOW, SESSIONS } from './fixtures'

// Long enough that one window is several screens tall, as in the real chats this is for.
const filler = ' Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.'
const OLDER = Array.from({ length: 30 }, (_, i) => ({
  id: i + 1, role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', text: `Ältere Nachricht Nr. ${i + 1}.${i === 3 ? ' Das astro-Paket fehlt.' : ''}${filler}`, ts: NOW - 7200 + i * 10, attachments: [],
}))
const LATEST = Array.from({ length: 20 }, (_, i) => ({
  id: i + 31, role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', text: i === 19 ? 'Letzte Antwort' : `Jüngere Nachricht Nr. ${i + 31}.${filler}`, ts: NOW - 600 + i * 20, attachments: [],
}))

const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })

/** Thread requests: the latest window (hasMore), ?around=<id> from just before that id, older pages held until `release`. */
async function longThread(page: Page) {
  const seen = { older: 0, around: [] as number[] }
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  // A running clock: use-stick-to-bottom's opening scroll is driven by it.
  await mockApi(page, { freezeClock: false })
  await page.route((url) => /\/api\/sessions\/[^/]+\/messages$/.test(url.pathname), async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    seen.older++
    expect(Number(new URL(route.request().url()).searchParams.get('before'))).toBe(31) // the oldest id loaded
    await gate
    return route.fulfill(json({ messages: OLDER, hasMore: false }))
  })
  await page.route((url) => /\/api\/sessions\/[^/]+$/.test(url.pathname), (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const url = new URL(route.request().url())
    const id = decodeURIComponent(url.pathname.split('/').pop()!)
    const session = SESSIONS.find((s) => s.id === id) || SESSIONS[0]
    const around = url.searchParams.get('around')
    if (around) {
      seen.around.push(Number(around))
      return route.fulfill(json({ session, messages: [...OLDER, ...LATEST].filter((m) => m.id >= Number(around) - 3), hasMore: true }))
    }
    return route.fulfill(json({ session, messages: LATEST, hasMore: true }))
  })
  return { seen, release }
}

// use-stick-to-bottom's scroll element (ChatContainerContent's scrollClassName).
const SCROLLER = '[role="log"] .overscroll-contain'
const gapToBottom = (page: Page) => page.locator(SCROLLER).first().evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)
const toTop = (page: Page) => page.locator(SCROLLER).first().evaluate((el) => { el.scrollTop = 0 })
const offsetInView = (page: Page, id: number) => page.evaluate(([sel, id]) => {
  const top = document.querySelector(sel)!.getBoundingClientRect().top
  return document.getElementById(`msg-${id}`)!.getBoundingClientRect().top - top
}, [SCROLLER, id] as const)

test('a long thread opens at the newest message and loads nothing older by itself', async ({ page }) => {
  const { seen } = await longThread(page)
  await page.goto('/#/board/s-approval')
  await expect(page.getByText('Letzte Antwort')).toBeInViewport()
  await page.waitForTimeout(1000)
  expect(seen.older).toBe(0)
  expect(await gapToBottom(page)).toBeLessThanOrEqual(2)
  await expect(page.getByText('Letzte Antwort')).toBeInViewport()
  await expect(page.locator('#msg-1')).not.toBeAttached()
})

test('scrolling to the top prepends the older page and keeps the visible message where it was', async ({ page }) => {
  const { seen, release } = await longThread(page)
  await page.goto('/#/board/s-approval')
  await expect.poll(() => gapToBottom(page)).toBeLessThanOrEqual(2) // the opening scroll has settled
  await toTop(page)
  await expect.poll(() => seen.older).toBe(1)
  const before = await offsetInView(page, 31)
  release()
  await expect(page.locator('#msg-1')).toBeAttached()
  // The page landed above: message 31 stays at the same place in the viewport.
  await expect.poll(() => offsetInView(page, 31)).toBeGreaterThan(before - 2)
  expect(Math.abs((await offsetInView(page, 31)) - before)).toBeLessThanOrEqual(2)
  await expect(page.locator('#msg-31')).toBeInViewport()
  // hasMore was false: reaching the (new) top again fetches nothing.
  await toTop(page)
  await page.waitForTimeout(300)
  expect(seen.older).toBe(1)
})

test('a search hit older than the latest window opens the thread at that message', async ({ page }) => {
  const { seen } = await longThread(page)
  await page.goto('/#/board')
  await page.getByText('Landingpage-Build reparieren und deployen').first().waitFor()
  await page.getByRole('button', { name: 'Suchen' }).click()
  await page.getByPlaceholder(/suchen/).fill('astro')
  await page.getByText(/Paket fehlt/).first().click()
  await expect.poll(() => seen.around).toEqual([4])
  const hit = page.locator('#msg-4')
  await expect(hit).toBeInViewport()
  await expect(hit).toHaveClass(/ring-amber/)
  await page.waitForTimeout(500)
  expect(seen.older).toBe(0)
})
