// One layout for every tab (components/ui/page.tsx, docs/design.md "Layout"): each tab lays itself out for
// the width it has, not the window's: compact < 720, medium 720–1199, wide ≥ 1200. The chat pane next to a
// tab takes some of it. With SHOTS_DIR set, the last tests screenshot every tab (Board, Inbox, Skills & MCPs,
// the Mails plugin) at 1024, 1440 and 1920 px, 1440 with the chat pane open and on a phone (390×844), light
// and dark: $SHOTS_DIR/<project>-<scheme>-<size>-<tab>.png (docs/images/layout/).
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test'

const FIXED = new Date('2026-12-01T10:00:00+01:00')

/** The page size of the tab that is shown. */
const expectSize = (page: Page, size: 'compact' | 'medium' | 'wide') => expect(page.locator('[data-hk-page]').filter({ visible: true })).toHaveAttribute('data-hk-page', size)
/** The box of the shown element (waits until it is). */
const rect = async (l: Locator) => {
  const shown = l.filter({ visible: true }).first()
  let r: Awaited<ReturnType<Locator['boundingBox']>> = null
  await expect.poll(async () => (r = await shown.boundingBox())).not.toBeNull()
  return r!
}
const box = (page: Page, testID: string) => rect(page.getByTestId(testID))

async function open(page: Page, tab: string, thread = false) {
  await page.clock.setFixedTime(FIXED)
  await page.goto(`/demo?tab=${tab}${thread ? '&thread=demo-site' : ''}`)
  if (thread) await expect(page.getByLabel('Breite ändern')).toBeVisible()
}

test('1920: the inbox fills the tab like the others, "Needs you" and the history side by side', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  await open(page, 'inbox')
  await expect(page.getByTestId('inbox')).toHaveAttribute('data-hk-inbox', 'panes')
  await expectSize(page, 'wide')
  expect((await box(page, 'inbox')).width).toBe(1920)
  const needs = await box(page, 'inbox-open')
  const history = await rect(page.getByText('Verlauf', { exact: true }))
  expect(history.x).toBeGreaterThan(needs.x + needs.width)
  // Text lines keep a readable measure; the row itself spans the pane.
  const line = await rect(page.getByText('Performance 98, Barrierefreiheit 100.'))
  expect(line.width).toBeLessThanOrEqual(680)

  await open(page, 'library')
  await expectSize(page, 'wide')
  const cards = page.getByTestId('library-card').filter({ visible: true })
  await expect(cards.first()).toBeVisible()
  const ys = await cards.evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)))
  expect(ys.filter((y) => y === ys[0])).toHaveLength(4)
})

test('1440 with the chat pane: the tabs lay out for their own width (medium)', async ({ page }) => {
  await open(page, 'inbox', true)
  await expectSize(page, 'medium')
  await expect(page.getByTestId('inbox')).toHaveAttribute('data-hk-inbox', 'panes')

  await page.getByTestId('tab-library').click()
  const cards = page.getByTestId('library-card').filter({ visible: true })
  await expect(cards.first()).toBeVisible()
  await expectSize(page, 'medium')
  const ys = await cards.evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)))
  expect(ys.filter((y) => y === ys[0])).toHaveLength(2)

  // The board keeps its four columns side by side next to the chat.
  await page.getByTestId('tab-board').click()
  const done = await rect(page.getByText('Tägliche Zusammenfassung'))
  const split = await rect(page.getByLabel('Breite ändern'))
  expect(done.x + done.width).toBeLessThanOrEqual(split.x)
})

test('1024 with the chat pane: compact, one column; the board scrolls sideways instead of squeezing', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 })
  await open(page, 'inbox', true)
  await expectSize(page, 'compact')
  await expect(page.getByTestId('inbox')).toHaveAttribute('data-hk-inbox', 'column')
  // The header keeps "New chat" in the window (the search field gives way).
  const button = await rect(page.getByRole('button', { name: 'Neuer Chat' }))
  expect(button.x + button.width).toBeLessThanOrEqual(1024)

  await page.getByTestId('tab-board').click()
  const card = await rect(page.getByText('Idee: Onboarding-Mail testen'))
  expect(card.width).toBeGreaterThanOrEqual(120)
  const split = await rect(page.getByLabel('Breite ändern'))
  const done = await rect(page.getByText('Tägliche Zusammenfassung'))
  expect(done.x).toBeGreaterThan(split.x - 60)
})

test('phone: compact, the inbox in one column as before', async ({ browser }, info) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'de-DE', timezoneId: 'Europe/Berlin', baseURL: info.project.use.baseURL })
  const page = await ctx.newPage()
  await open(page, 'inbox')
  await expect(page.getByTestId('inbox')).toHaveAttribute('data-hk-inbox', 'column')
  await expectSize(page, 'compact')
  await ctx.close()
})

// ---------- screenshots (SHOTS_DIR) ----------
const SCHEMES = ['light', 'dark'] as const
const SIZES = {
  '1024': { viewport: { width: 1024, height: 768 }, thread: false },
  '1440': { viewport: { width: 1440, height: 900 }, thread: false },
  '1920': { viewport: { width: 1920, height: 1080 }, thread: false },
  '1440-chat': { viewport: { width: 1440, height: 900 }, thread: true },
  phone: { viewport: { width: 390, height: 844 }, thread: false, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
} as const
const TABS = {
  board: (page: Page) => expect(page.getByText('Landingpage-Build reparieren und deployen').filter({ visible: true }).first()).toBeVisible(),
  inbox: (page: Page) => expect(page.getByText('Braucht dich').filter({ visible: true })).toBeVisible(),
  library: (page: Page) => expect(page.getByTestId('library-card').filter({ hasText: 'brainstorming' }).filter({ visible: true })).toBeVisible(),
  'plugin:mails': (page: Page) => expect(page.getByTestId('plugin-card').filter({ visible: true }).first()).toBeVisible(),
} as const

async function context(browser: Browser, baseURL: string | undefined, scheme: (typeof SCHEMES)[number], size: keyof typeof SIZES) {
  const { thread: _, ...opts } = SIZES[size]
  const ctx = await browser.newContext({ deviceScaleFactor: 1, ...opts, colorScheme: scheme, baseURL, locale: 'de-DE', timezoneId: 'Europe/Berlin', reducedMotion: 'reduce' })
  return { ctx, page: await ctx.newPage() }
}

for (const scheme of SCHEMES) {
  for (const size of Object.keys(SIZES) as (keyof typeof SIZES)[]) {
    test(`screenshots (SHOTS_DIR): ${scheme} ${size}`, async ({ browser }, info) => {
      test.skip(!process.env.SHOTS_DIR, 'only with SHOTS_DIR')
      test.setTimeout(90_000)
      const { ctx, page } = await context(browser, info.project.use.baseURL, scheme, size)
      for (const [tab, ready] of Object.entries(TABS)) {
        await open(page, tab, SIZES[size].thread)
        await ready(page)
        if (size !== 'phone') await page.mouse.move(0, 0)
        await page.waitForTimeout(500)
        await page.screenshot({ path: `${process.env.SHOTS_DIR}/${info.project.name}-${scheme}-${size}-${tab.replace('plugin:', '')}.png` })
      }
      await ctx.close()
    })
  }
}
