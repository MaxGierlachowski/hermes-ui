// Board and inbox without plugins (demo data, /demo?plugins=off): the home screen must look exactly as
// before the plugin host existed. With SHOTS_DIR set it writes desktop (1440×900) and phone (390×844)
// screenshots to $SHOTS_DIR/<project>/home-*.png; scripts compare them with the ones taken before the
// change (ADR 0015: "Board and Inbox stay unchanged when no plugin is enabled").
import { expect, test, type Page } from '@playwright/test'

const FIXED = new Date('2026-12-01T10:00:00+01:00')

async function shot(page: Page, project: string, name: string) {
  const dir = process.env.SHOTS_DIR
  if (!dir) return
  await page.mouse.move(0, 0)
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${dir}/${project}/home-${name}.png` })
}

async function open(page: Page, tab: 'board' | 'inbox', base = '') {
  await page.clock.setFixedTime(FIXED)
  await page.goto(`${base}/demo?tab=${tab}&plugins=off`)
  await expect(page.getByText('Landingpage-Build reparieren und deployen').filter({ visible: true }).first()).toBeVisible()
}

test('desktop: board and inbox without plugins', async ({ page }, info) => {
  await open(page, 'board')
  await expect(page.getByRole('tab', { name: 'Mails' })).toHaveCount(0)
  await shot(page, info.project.name, 'board-desktop')
  await open(page, 'inbox')
  await shot(page, info.project.name, 'inbox-desktop')
})

test('phone: board and inbox without plugins', async ({ browser }, info) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, locale: 'de-DE', timezoneId: 'Europe/Berlin' })
  const page = await ctx.newPage()
  await open(page, 'board', info.project.use.baseURL)
  await shot(page, info.project.name, 'board-phone')
  await open(page, 'inbox', info.project.use.baseURL)
  await shot(page, info.project.name, 'inbox-phone')
  await ctx.close()
})
