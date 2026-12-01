// Usage-limit indicator (/demo?limits=1): two chats whose agent hit a limit stay in Doing, one switching
// account (info), one waiting for the next reset (warning, with the time). On the board card, above the
// composer and in the chat header. With SHOTS_DIR set it also writes
// $SHOTS_DIR/<project>/limit-<scheme>-<form>-<screen>.png (light and dark, desktop 1440×900, phone 390×844).
import { expect, test, type Browser, type Page } from '@playwright/test'

const FIXED = new Date('2026-12-01T10:00:00+01:00')
const SCHEMES = ['light', 'dark'] as const
const FORMS = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
} as const
const SWITCH = 'API-Tests auf den neuen Client umstellen'
const WAIT = 'Billing-Modul refaktorieren'

async function context(browser: Browser, baseURL: string | undefined, scheme: (typeof SCHEMES)[number], form: keyof typeof FORMS) {
  const ctx = await browser.newContext({ ...FORMS[form], colorScheme: scheme, baseURL, locale: 'de-DE', timezoneId: 'Europe/Berlin', reducedMotion: 'reduce' })
  const page = await ctx.newPage()
  await page.clock.setFixedTime(FIXED)
  return { ctx, page }
}
const visible = (page: Page, id: string) => page.getByTestId(id).filter({ visible: true }).first()

for (const scheme of SCHEMES) {
  for (const form of Object.keys(FORMS) as (keyof typeof FORMS)[]) {
    test(`${scheme} ${form}: limit indicator on card, banner and header`, async ({ browser }, info) => {
      const { ctx, page } = await context(browser, info.project.use.baseURL, scheme, form)
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      const shot = async (name: string) => {
        if (!process.env.SHOTS_DIR) return
        if (form === 'desktop') await page.mouse.move(0, 0)
        await page.waitForTimeout(400)
        await page.screenshot({ path: `${process.env.SHOTS_DIR}/${info.project.name}/limit-${scheme}-${form}-${name}.png` })
      }
      await page.goto('/demo?tab=board&plugins=off&limits=1')
      await expect(page.getByText(SWITCH).filter({ visible: true }).first()).toBeVisible()
      // Board: both variants, the switching one names the target, the waiting one the time.
      await expect(visible(page, 'limit-badge-switching')).toContainText('wechselt zu Bot-02')
      await expect(visible(page, 'limit-badge-waiting')).toContainText(/Alle im Limit · \d{2}:\d{2} \(in 2 h 10 min\)/)
      await shot('board')

      for (const [title, id, state] of [[WAIT, 'demo-limit-wait', 'waiting'], [SWITCH, 'demo-limit-switch', 'switching']] as const) {
        // Desktop: open the chat from its card; phone: straight to the chat screen (a fresh load each).
        if (form === 'phone') await page.goto(`/demo?plugins=off&limits=1&thread=${id}`)
        else await page.getByText(title).filter({ visible: true }).first().click()
        await expect(visible(page, `limit-banner-${state}`)).toBeVisible()
        await expect(visible(page, `limit-header-${state}`)).toBeVisible()
        if (state === 'waiting') await expect(visible(page, 'limit-banner-waiting')).toContainText('übernimmt um')
        else await expect(visible(page, 'limit-banner-switching')).toContainText('wechselt zu Bot-02')
        await shot(`chat-${state}`)
        if (form === 'desktop') await page.keyboard.press('Escape')
      }
      expect(errors).toEqual([])
      await ctx.close()
    })
  }
}
