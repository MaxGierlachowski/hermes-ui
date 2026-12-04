// Usage-limit indicator (/demo?limits=1): chats blocked by a limit stay in Doing with one general
// indicator, "Limit erreicht" (warning, "frei ab HH:MM" when the reset is known), whether a Paseo agent or
// Hermes itself is blocked; a chat whose account is free again shows "resuming" (info). No target account
// is ever named. On the board card, above the composer and in the chat header. With SHOTS_DIR set it also writes
// $SHOTS_DIR/<project>/limit-<scheme>-<form>-<screen>.png (light and dark, desktop 1440×900, phone 390×844).
import { expect, test, type Browser, type Page } from '@playwright/test'

const FIXED = new Date('2026-12-01T10:00:00+01:00')
const SCHEMES = ['light', 'dark'] as const
const FORMS = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
} as const
const PASEO = 'Billing-Modul refaktorieren'
const HERMES = 'Offene Pull Requests zusammenfassen'
const RESUME = 'API-Tests auf den neuen Client umstellen'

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
      // Phone: one column at a time; the blocked chats are in Doing.
      if (form === 'phone') await page.getByRole('tab', { name: /Doing/ }).or(page.getByText(/^Doing$/)).first().click()
      await expect(page.getByText(PASEO).filter({ visible: true }).first()).toBeVisible()
      // Board: the general indicator with the time it is free, and the one being continued; never a target.
      const limited = page.getByTestId('limit-badge-limited').filter({ visible: true })
      await expect(limited).toHaveCount(2)
      await expect(limited.first()).toContainText(/Limit erreicht · frei ab \d{2}:\d{2}/)
      await expect(visible(page, 'limit-badge-resuming')).toContainText('Limit vorbei · geht weiter')
      await expect(page.getByText(/wechselt zu|übernimmt/)).toHaveCount(0)
      await shot('board')

      for (const [title, id, state, text] of [
        [PASEO, 'demo-limit-paseo', 'limited', /Limit erreicht · frei ab \d{2}:\d{2} \(in 2 h 10 min\)/],
        [HERMES, 'demo-limit-hermes', 'limited', /Hermes ist mit den Modell-Zugängen/],
        [RESUME, 'demo-limit-resume', 'resuming', /Limit vorbei, die Arbeit geht weiter/],
      ] as const) {
        // Desktop: open the chat from its card; phone: straight to the chat screen (a fresh load each).
        if (form === 'phone') await page.goto(`/demo?plugins=off&limits=1&thread=${id}`)
        else await page.getByText(title).filter({ visible: true }).first().click()
        await expect(visible(page, `limit-banner-${state}`)).toContainText(text)
        await expect(visible(page, `limit-header-${state}`)).toBeVisible()
        await shot(`chat-${id.replace('demo-limit-', '')}`)
        if (form === 'desktop') await page.keyboard.press('Escape')
      }
      expect(errors).toEqual([])
      await ctx.close()
    })
  }
}
