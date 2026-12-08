// The Chat tab (ADR 0022) against the demo backend (lib/demo.ts, the mock): every message its own session
// with a thread line under it, the thread in the pane on the right (a screen on the phone), and no chat
// crosses between the Chat tab and the board. With SHOTS_DIR set, the last tests screenshot the tab empty,
// with messages and with the thread open, next to the board, at 1024 / 1440 / 1920 px and on a phone
// (390×844), light and dark: $SHOTS_DIR/<project>-<scheme>-<size>-<view>.png (docs/images/chat-tab/).
import { expect, test, type Browser, type Page } from '@playwright/test'

const FIXED = new Date('2026-12-01T10:00:00+01:00')

async function open(page: Page, query = 'tab=chat') {
  await page.clock.setFixedTime(FIXED)
  await page.goto(`/demo?${query}`)
}
const shown = (page: Page, text: string) => page.getByText(text, { exact: true }).filter({ visible: true })

test('the Chat tab sits next to the board, shows the feed with thread lines and the profile', async ({ page }) => {
  await open(page, 'tab=board')
  await expect(page.getByTestId('tab-chat')).toBeVisible()
  const tabs = await page.getByRole('tab').allTextContents()
  expect(tabs.slice(0, 3).map((x) => x.replace(/\d+$/, ''))).toEqual(['Board', 'Chat', 'Inbox'])
  await page.keyboard.press('ControlOrMeta+j')
  await expect(page.getByTestId('quick-chat')).toBeVisible()
  await expect(page.getByTestId('quick-profile')).toHaveText('Default')
  const branch = page.getByTestId('quick-demo-q-branch')
  await expect(branch).toContainText('Wie benenne ich einen Git-Branch lokal und auf dem Remote um?')
  await expect(branch).toContainText('4 Antworten')
  await expect(page.getByTestId('quick-demo-q-regex')).toContainText('1 Antwort')
  await expect(page.getByTestId('quick-demo-q-summary')).toContainText('Hermes antwortet …')
  await expect(shown(page, 'Gestern')).toBeVisible()
  await expect(shown(page, 'Heute')).toBeVisible()
})

test('separate: Chat-tab chats are no board cards, board chats are not in the feed', async ({ page }) => {
  await open(page, 'tab=board')
  await expect(shown(page, 'Landingpage-Build reparieren und deployen').first()).toBeVisible()
  await expect(page.getByText('Git-Branch umbenennen')).toHaveCount(0)
  await expect(page.getByText('Uhrzeit in Tokio und Sydney')).toHaveCount(0)
  await page.getByTestId('tab-chat').click()
  await expect(page.getByTestId('quick-demo-q-tokio')).toBeVisible()
  await expect(page.getByTestId('quick-chat').getByText('Landingpage-Build reparieren und deployen')).toHaveCount(0)
})

test('a click opens the thread on the right: the message on top, the replies under it; it stays with the Chat tab', async ({ page }) => {
  await open(page)
  await page.getByTestId('quick-demo-q-branch').click()
  await expect(page.getByLabel('Breite ändern')).toBeVisible()
  await expect(shown(page, 'Thread')).toBeVisible()
  await expect(page.getByTestId('thread-replies').filter({ visible: true })).toHaveText(/4 Antworten/)
  const first = await shown(page, 'Wie benenne ich einen Git-Branch lokal und auf dem Remote um?').last().boundingBox()
  const line = await page.getByTestId('thread-replies').filter({ visible: true }).boundingBox()
  const reply = await shown(page, 'Ziehen offene Pull Requests mit um?').boundingBox()
  expect(first!.y).toBeLessThan(line!.y)
  expect(line!.y).toBeLessThan(reply!.y)
  // No board column for these chats.
  await expect(page.getByRole('button', { name: 'Spalte' })).toHaveCount(0)
  // The board does not show this thread; back in the Chat tab it is there again.
  await page.getByTestId('tab-board').click()
  await expect(page.getByLabel('Breite ändern')).toHaveCount(0)
  await page.getByTestId('tab-chat').click()
  await expect(page.getByLabel('Breite ändern')).toBeVisible()
  await page.getByRole('button', { name: 'Schließen' }).click()
  await expect(page.getByLabel('Breite ändern')).toHaveCount(0)
})

test('sending: a new message is its own chat, Hermes answers in its thread, the inbox jumps to the Chat tab', async ({ page }) => {
  await open(page)
  const box = page.getByPlaceholder('Nachricht an Hermes …')
  await box.fill('Wie viele Tage hat der Februar 2028?')
  await box.press('Enter')
  const row = page.getByTestId('quick-chat').locator('[data-testid^="quick-demo-q-"]').filter({ hasText: 'Wie viele Tage hat der Februar 2028?' })
  await expect(row).toBeVisible()
  await expect(row).toContainText('1 Antwort', { timeout: 15_000 })
  // Not a board card.
  await page.getByTestId('tab-board').click()
  await expect(shown(page, 'Landingpage-Build reparieren und deployen').first()).toBeVisible()
  await expect(page.getByText('Wie viele Tage hat der Februar 2028?').filter({ visible: true })).toHaveCount(0)
  // The finished reply is in the inbox; opening it goes to the thread in the Chat tab.
  await page.getByTestId('tab-inbox').click()
  const entry = page.getByText('Wie viele Tage hat der Februar 2028?').filter({ visible: true }).first()
  await expect(entry).toBeVisible()
  await entry.click()
  await expect(page.getByTestId('quick-chat')).toBeVisible()
  await expect(shown(page, 'Thread')).toBeVisible()
})

test('"Als Karte aufs Board" turns a thread into a board card: it leaves the feed, the thread stays open', async ({ page }) => {
  await open(page)
  await page.getByTestId('quick-demo-q-branch').click()
  await page.getByRole('button', { name: 'Als Karte aufs Board' }).click()
  await expect(page.getByTestId('quick-chat').filter({ visible: true })).toHaveCount(0)
  await expect(page.getByLabel('Breite ändern')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Spalte' })).toBeVisible()
  await expect(shown(page, 'Git-Branch umbenennen').first()).toBeVisible()
  await page.getByTestId('tab-chat').click()
  await expect(page.getByTestId('quick-demo-q-branch')).toHaveCount(0)
})

test('empty: a short hint what the tab is for', async ({ page }) => {
  await open(page, 'tab=chat&quick=0')
  await expect(page.getByTestId('quick-empty')).toBeVisible()
  await expect(page.getByPlaceholder('Nachricht an Hermes …')).toBeVisible()
})

test('phone: the tab in the bottom bar, the thread as a full screen', async ({ browser }, info) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'de-DE', timezoneId: 'Europe/Berlin', baseURL: info.project.use.baseURL })
  const page = await ctx.newPage()
  await open(page)
  await expect(page.getByTestId('quick-demo-q-tokio')).toBeVisible()
  await page.getByTestId('quick-demo-q-tokio').click()
  await expect(page).toHaveURL(/\/thread\/demo-q-tokio$/)
  await expect(shown(page, 'Thread')).toBeVisible()
  await expect(shown(page, 'Und in Sydney?')).toBeVisible()
  await page.getByLabel('Zurück').click()
  await expect(page.getByTestId('quick-demo-q-tokio')).toBeVisible()
  await ctx.close()
})

// ---------- screenshots (SHOTS_DIR) ----------
const SCHEMES = ['light', 'dark'] as const
const SIZES = {
  '1024': { viewport: { width: 1024, height: 768 } },
  '1440': { viewport: { width: 1440, height: 900 } },
  '1920': { viewport: { width: 1920, height: 1080 } },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
} as const

async function context(browser: Browser, baseURL: string | undefined, scheme: (typeof SCHEMES)[number], size: keyof typeof SIZES) {
  const ctx = await browser.newContext({ deviceScaleFactor: 1, ...SIZES[size], colorScheme: scheme, baseURL, locale: 'de-DE', timezoneId: 'Europe/Berlin', reducedMotion: 'reduce' })
  return { ctx, page: await ctx.newPage() }
}

for (const scheme of SCHEMES) {
  for (const size of Object.keys(SIZES) as (keyof typeof SIZES)[]) {
    test(`screenshots (SHOTS_DIR): ${scheme} ${size}`, async ({ browser }, info) => {
      test.skip(!process.env.SHOTS_DIR, 'only with SHOTS_DIR')
      test.setTimeout(90_000)
      const { ctx, page } = await context(browser, info.project.use.baseURL, scheme, size)
      const shot = async (view: string) => {
        if (size !== 'phone') await page.mouse.move(0, 0)
        await page.waitForTimeout(500)
        await page.screenshot({ path: `${process.env.SHOTS_DIR}/${info.project.name}-${scheme}-${size}-${view}.png` })
      }
      await open(page, 'tab=board')
      await expect(shown(page, 'Landingpage-Build reparieren und deployen').first()).toBeVisible()
      await shot('board')
      await open(page, 'tab=chat&quick=0')
      await expect(page.getByTestId('quick-empty')).toBeVisible()
      await shot('chat-empty')
      await open(page)
      await expect(page.getByTestId('quick-demo-q-branch')).toBeVisible()
      await shot('chat')
      await page.getByTestId('quick-demo-q-branch').click()
      await expect(shown(page, 'Ziehen offene Pull Requests mit um?')).toBeVisible()
      await shot('chat-thread')
      await ctx.close()
    })
  }
}

test('a post by Hermes shows its headline, the badge, Hermes as author and the repeats (the first run plus two)', async ({ page }) => {
  await open(page)
  const post = page.getByTestId('quick-demo-q-sentry')
  await expect(post).toContainText('Login stürzt auf iOS 18 ab seit 2.4.1')
  await expect(post).toContainText('kritisch')
  await expect(post).toContainText('Hermes')
  await expect(post).toContainText('Weitere 2×, zuletzt 10 min: 12 weitere Nutzer, jetzt auch iPadOS')
})
