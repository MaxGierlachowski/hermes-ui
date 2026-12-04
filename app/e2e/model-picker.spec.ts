// The "new chat" model picker against the demo backend (lib/demo.ts answers GET /api/models with two
// providers, openai/gpt-5 rate-limited for an hour; ?models=off answers 503). A pick pins the model of that
// one chat: a draft card shows it; "Standard" sends none. Closing the dialog without sending resets the
// choice. With SHOTS_DIR set, the last test screenshots the open picker on the desktop (1440×900) and on a
// phone (390×844): $SHOTS_DIR/port20-<engine>-<desktop|phone>.png.
import { expect, test, type Browser, type Page } from '@playwright/test'

const FIXED = new Date('2026-12-01T10:00:00+01:00')
const shown = (page: Page, text: string) => page.getByText(text, { exact: true }).filter({ visible: true })
const picker = (page: Page) => page.getByRole('combobox', { name: 'Modell' })
const DEFAULT = 'Standard (claude-opus-5-5)'

async function openNewChat(page: Page, query = '') {
  await page.clock.setFixedTime(FIXED)
  await page.goto(`/demo?tab=board${query}`)
  await expect(shown(page, 'Landingpage-Build reparieren und deployen').first()).toBeVisible()
  await page.getByRole('button', { name: 'Neuer Chat' }).click()
  await expect(page.getByPlaceholder('Worum geht es?')).toBeVisible()
}

/** "Nur anlegen" on, the text in, sent: the draft lands in New Task. */
async function sendDraft(page: Page, text: string) {
  await page.getByRole('switch', { name: 'Nur anlegen (New Task, noch nicht starten)' }).click()
  const box = page.getByPlaceholder('Worum geht es?')
  await box.fill(text)
  await box.press('Enter')
  await expect(page.getByPlaceholder('Worum geht es?')).toHaveCount(0)
}

test('a picked model pins the new chat: the draft card shows it', async ({ page }) => {
  await openNewChat(page)
  await expect(picker(page)).toHaveText(DEFAULT)
  await picker(page).click()
  // Standard, three Anthropic and two OpenRouter models (with their provider headings).
  await expect(page.getByRole('menuitem')).toHaveCount(6)
  await expect(shown(page, 'Anthropic')).toBeVisible()
  await expect(shown(page, 'OpenRouter')).toBeVisible()
  await page.getByRole('menuitem', { name: 'claude-sonnet-5-5' }).click()
  await expect(picker(page)).toHaveText('claude-sonnet-5-5')
  await sendDraft(page, 'Bitte mit Sonnet')
  const model = page.getByTestId('draft-model')
  await expect(model).toHaveText('claude-sonnet-5-5')
  await expect(model).toBeVisible()
})

test('the default leaves the model out', async ({ page }) => {
  await openNewChat(page)
  await expect(picker(page)).toBeVisible()
  await sendDraft(page, 'Wie immer')
  await expect(shown(page, 'Wie immer').first()).toBeVisible()
  await expect(page.getByTestId('draft-model')).toHaveCount(0)
})

test('no picker when the backend cannot list models', async ({ page }) => {
  await openNewChat(page, '&models=off')
  await expect(page.getByRole('switch', { name: 'Nur anlegen (New Task, noch nicht starten)' })).toBeVisible()
  await expect(picker(page)).toHaveCount(0)
})

test('a rate-limited model is marked with its time and cannot be picked', async ({ page }) => {
  await openNewChat(page)
  await picker(page).click()
  const limited = page.getByRole('menuitem', { name: /openai\/gpt-5/ })
  await expect(limited).toContainText(/limitiert bis \d\d:\d\d/)
  await expect(limited).toHaveAttribute('aria-disabled', 'true')
  await limited.click({ force: true })
  await expect(picker(page)).toHaveText(DEFAULT)
})

test('closing the dialog without sending resets the model choice', async ({ page }) => {
  await openNewChat(page)
  await picker(page).click()
  await page.getByRole('menuitem', { name: 'claude-haiku-5-5' }).click()
  await expect(picker(page)).toHaveText('claude-haiku-5-5')
  await page.keyboard.press('Escape')
  await expect(page.getByPlaceholder('Worum geht es?')).toHaveCount(0)
  await page.getByRole('button', { name: 'Neuer Chat' }).click()
  await expect(picker(page)).toHaveText(DEFAULT)
})

async function phone(browser: Browser, baseURL: string | undefined) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'de-DE', timezoneId: 'Europe/Berlin', baseURL })
  return { ctx, page: await ctx.newPage() }
}

test('phone: full width, the list in a sheet; back resets the choice', async ({ browser }, info) => {
  const { ctx, page } = await phone(browser, info.project.use.baseURL)
  await openNewChat(page)
  await expect(page).toHaveURL(/\/new$/)
  const box = await picker(page).boundingBox()
  expect(box!.width).toBeGreaterThan(390 - 2 * 16 - 2)
  await picker(page).click()
  await expect(shown(page, 'Modell wählen')).toBeVisible()
  const limited = page.getByRole('menuitem', { name: /openai\/gpt-5/ })
  await expect(limited).toContainText(/limitiert bis \d\d:\d\d/)
  await expect(limited).toHaveAttribute('aria-disabled', 'true')
  await page.getByRole('menuitem', { name: 'google/gemini-2.5-pro' }).click()
  await expect(shown(page, 'Modell wählen')).toHaveCount(0)
  await expect(picker(page)).toHaveText('google/gemini-2.5-pro')
  await page.getByRole('button', { name: 'Schließen' }).click()
  await page.getByRole('button', { name: 'Neuer Chat' }).click()
  await expect(picker(page)).toHaveText(DEFAULT)
  await ctx.close()
})

// ---------- screenshots (SHOTS_DIR) ----------
test('screenshots of the open picker', async ({ browser, page }, info) => {
  test.skip(!process.env.SHOTS_DIR, 'set SHOTS_DIR to write screenshots')
  const dir = process.env.SHOTS_DIR
  await openNewChat(page)
  await picker(page).click()
  await expect(page.getByRole('menuitem', { name: 'claude-sonnet-5-5' })).toBeVisible()
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${dir}/port20-${info.project.name}-desktop.png` })
  const { ctx, page: p } = await phone(browser, info.project.use.baseURL)
  await openNewChat(p)
  await picker(p).click()
  await expect(shown(p, 'Modell wählen')).toBeVisible()
  await p.waitForTimeout(400)
  await p.screenshot({ path: `${dir}/port20-${info.project.name}-phone.png` })
  await ctx.close()
})
