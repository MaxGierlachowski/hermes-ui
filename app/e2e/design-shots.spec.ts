// Board and the Skills & MCPs tab side by side in every look the app has: desktop (1440×900) and phone
// (390×844), light and dark (demo data, no plugins). Only with SHOTS_DIR set: it writes
// $SHOTS_DIR/<project>/<scheme>-<form>-<screen>.png, for before/after comparisons of design changes
// (docs/design.md, "Checking a design change").
import { expect, test, type Browser, type Page } from '@playwright/test'

const FIXED = new Date('2026-12-01T10:00:00+01:00')
const SCHEMES = ['light', 'dark'] as const
const FORMS = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
} as const

const card = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).and(page.getByTestId('library-card'))

async function context(browser: Browser, baseURL: string | undefined, scheme: (typeof SCHEMES)[number], form: keyof typeof FORMS) {
  const ctx = await browser.newContext({ ...FORMS[form], colorScheme: scheme, baseURL, locale: 'de-DE', timezoneId: 'Europe/Berlin', reducedMotion: 'reduce' })
  const page = await ctx.newPage()
  await page.clock.setFixedTime(FIXED)
  return { ctx, page }
}

for (const scheme of SCHEMES) {
  for (const form of Object.keys(FORMS) as (keyof typeof FORMS)[]) {
    test(`${scheme} ${form}: board and library`, async ({ browser }, info) => {
      test.skip(!process.env.SHOTS_DIR, 'only with SHOTS_DIR')
      const dir = `${process.env.SHOTS_DIR}/${info.project.name}`
      const { ctx, page } = await context(browser, info.project.use.baseURL, scheme, form)
      const tap = (l: ReturnType<Page['getByTestId']>) => (form === 'phone' ? l.tap() : l.click())
      const shot = async (name: string) => {
        if (form === 'desktop') await page.mouse.move(0, 0)
        await page.waitForTimeout(400)
        await page.screenshot({ path: `${dir}/${scheme}-${form}-${name}.png` })
      }

      await page.goto('/demo?tab=board&plugins=off')
      await expect(page.getByText('Landingpage-Build reparieren und deployen').filter({ visible: true }).first()).toBeVisible()
      await shot('board')

      await page.goto('/demo?tab=library&plugins=off')
      await expect(card(page, 'brainstorming')).toBeVisible()
      await shot('library')
      await tap(card(page, 'brainstorming'))
      await expect(page.getByTestId('library-detail').getByTestId('skill-preview')).toBeVisible()
      await shot('library-detail')
      if (form === 'desktop') {
        await page.getByTestId('library-detail').getByTestId('drift-sync').click()
        await expect(page.getByTestId('sync-dialog').getByTestId('diff').first()).toBeVisible()
        await shot('library-sync')
        await page.keyboard.press('Escape')
      }
      await tap(page.getByTestId('panel-close'))
      await tap(page.getByTestId('segment-mcps'))
      await expect(card(page, 'github')).toBeVisible()
      await shot('library-mcps')
      await tap(card(page, 'github'))
      await tap(page.getByTestId('library-detail').getByTestId('test-mcp'))
      await expect(page.getByTestId('library-detail').getByTestId('test-result')).toBeVisible()
      await shot('library-mcp-detail')
      await ctx.close()
    })
  }
}
