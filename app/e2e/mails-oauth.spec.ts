// Mails with its own Gmail connection (ADR 0024, ADR 0025) in demo mode (a fake OAuth provider and a fake Gmail,
// nothing leaves the browser; ?oauth=none: not connected yet, ?oauth=reconnect: revoked): the settings without a
// connector choice (provider Google, its fields, no MCP fields), the connection block (not connected, connect,
// connected as …, disconnect, reconnect), the consent question naming the capabilities, and the paste fallback.
// With SHOTS_DIR set it writes $SHOTS_DIR/<project>/<scheme>-<form>-oauth-*.png (desktop 1440×900, phone 390×844,
// light and dark).
import { expect, test, type Browser, type Page } from '@playwright/test'

const SCHEMES = ['light', 'dark'] as const
const FORMS = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
} as const

const settings = (oauth: 'none' | 'reconnect' | '' = 'none') => `/demo?settings=plugins/mails${oauth ? `&oauth=${oauth}` : ''}`
const status = (page: Page) => page.getByTestId('plugin-oauth-status')

test('desktop: not connected → connect → connected as …; disconnect asks first', async ({ page }) => {
  await page.goto(settings())
  const block = page.getByTestId('plugin-oauth')
  await expect(block).toContainText('Verbindung')
  await expect(block).toContainText('Zugriff: gmail.modify')
  await expect(status(page)).toHaveText('Nicht verbunden')
  await page.getByTestId('plugin-oauth-connect').click()
  await expect(page.getByTestId('plugin-oauth-pending')).toContainText('Im Browser bei Google anmelden')
  await expect(page.getByTestId('plugin-oauth-pending')).toContainText('http://127.0.0.1:8787/api/plugins/mails/oauth/callback')
  await expect(status(page)).toHaveText('Verbunden als me@example.com', { timeout: 10_000 })
  await expect(page.getByTestId('plugin-oauth-pending')).toBeHidden()
  await page.getByTestId('plugin-oauth-disconnect').click()
  const dialog = page.getByTestId('plugin-confirm')
  await expect(dialog).toContainText('Von Google trennen?')
  await page.getByTestId('plugin-confirm-ok').click()
  await expect(status(page)).toHaveText('Nicht verbunden')
})

test('desktop: no connector choice; the provider is Google with its fields, nothing about MCP or a companion', async ({ page }) => {
  await page.goto(settings())
  const form = page.getByTestId('plugin-settings-form')
  await expect(form).toContainText('Mail provider')
  await expect(form.getByText('Google (Gmail API)')).toBeVisible()
  await expect(form.getByRole('textbox', { name: 'Google OAuth client ID' })).toHaveValue('1234567890-demo.apps.googleusercontent.com')
  await expect(form.getByTestId('secret-state-googleClientSecret')).toContainText('gesetzt')
  await expect(form.getByText('Hermes (MCP server)')).toHaveCount(0)
  await expect(form.getByRole('textbox', { name: 'Mail MCP server' })).toHaveCount(0)
  await expect(form).not.toContainText('MCP')
  await expect(page.getByTestId('plugin-oauth')).toBeVisible()
  await expect(page.getByTestId('plugin-capabilities')).not.toContainText('hermes.rpc')
  await expect(page.getByTestId('plugin-capabilities')).not.toContainText('Braucht in Hermes')
})

test('desktop: a revoked grant shows "connect again"; the plugin waits in setup', async ({ page }) => {
  await page.goto(settings('reconnect'))
  await expect(status(page)).toHaveText('Zugriff abgelaufen oder widerrufen: neu verbinden')
  await expect(page.getByTestId('plugin-oauth-connect')).toContainText('Neu verbinden')
  await expect(page.getByTestId('plugin-state-message')).toContainText('Google', { timeout: 10_000 })
  await page.getByTestId('plugin-oauth-connect').click()
  await expect(status(page)).toHaveText('Verbunden als me@example.com', { timeout: 10_000 })
})

test('desktop: the paste fallback refuses an address without state', async ({ page }) => {
  await page.goto(settings())
  await page.getByTestId('plugin-oauth-connect').click()
  await page.getByTestId('plugin-oauth-paste').fill('http://127.0.0.1:8787/api/plugins/mails/oauth/callback?code=abc')
  await page.getByTestId('plugin-oauth-complete').click()
  await expect(page.getByText('the address has no state')).toBeVisible()
})

test('desktop: switching Mails on asks for consent to the network hosts, the Google account and Hermes\' model', async ({ page }) => {
  await page.goto(settings(''))
  await expect(page.getByRole('switch', { name: 'ausschalten' })).toBeVisible()
  await page.getByTestId('plugin-settings-toggle').click()
  await expect(page.getByRole('switch', { name: 'einschalten' })).toBeVisible()
  await page.getByTestId('plugin-settings-toggle').click()
  const dialog = page.getByTestId('plugin-confirm')
  await expect(dialog).toContainText('Mails einschalten?')
  await expect(dialog).toContainText('über das Internet mit gmail.googleapis.com sprechen (nur https)')
  await expect(dialog).toContainText('über das Internet mit oauth2.googleapis.com sprechen (nur https)')
  await expect(dialog).toContainText('sich mit deinem Google-Konto verbinden (Zugriff: gmail.modify)')
  await expect(dialog).toContainText('Text von Hermes schreiben lassen (ohne Werkzeuge, mit Hermes’ Modell)')
  await expect(dialog).not.toContainText('Hermes-Plugin')
  await page.getByTestId('plugin-confirm-cancel').click()
  // The capability list on the page names them too.
  await expect(page.getByTestId('plugin-capabilities')).toContainText('net:gmail.googleapis.com')
})

async function context(browser: Browser, baseURL: string | undefined, scheme: (typeof SCHEMES)[number], form: keyof typeof FORMS) {
  const ctx = await browser.newContext({ ...FORMS[form], colorScheme: scheme, baseURL, locale: 'de-DE', timezoneId: 'Europe/Berlin', reducedMotion: 'reduce' })
  return { ctx, page: await ctx.newPage() }
}

for (const scheme of SCHEMES) {
  for (const form of Object.keys(FORMS) as (keyof typeof FORMS)[]) {
    test(`${scheme} ${form}: screenshots of the connection, the consent and the send confirmation`, async ({ browser }, info) => {
      test.skip(!process.env.SHOTS_DIR, 'only with SHOTS_DIR')
      test.setTimeout(120_000)
      const dir = `${process.env.SHOTS_DIR}/${info.project.name}`
      const { ctx, page } = await context(browser, info.project.use.baseURL, scheme, form)
      const tap = (l: ReturnType<Page['getByTestId']>) => (form === 'phone' ? l.tap() : l.click())
      const shot = async (name: string, focus?: ReturnType<Page['getByTestId']>) => {
        if (focus) await focus.evaluate((el) => el.scrollIntoView({ block: 'center' }))
        if (form === 'desktop') await page.mouse.move(0, 0)
        await page.waitForTimeout(400)
        await page.screenshot({ path: `${dir}/${scheme}-${form}-oauth-${name}.png` })
      }
      const block = page.getByTestId('plugin-oauth')

      await page.goto(settings())
      await expect(status(page)).toHaveText('Nicht verbunden')
      await shot('settings-top')
      // The form without a connector choice: provider Google and its fields.
      await shot('settings-form', page.getByTestId('plugin-settings-form').getByText('Mail provider'))
      await shot('not-connected', block)
      await tap(page.getByTestId('plugin-oauth-connect'))
      await expect(page.getByTestId('plugin-oauth-pending')).toBeVisible()
      await shot('pending', block)
      await expect(status(page)).toHaveText('Verbunden als me@example.com', { timeout: 10_000 })
      await shot('connected', block)

      await page.goto(settings('reconnect'))
      await expect(status(page)).toHaveText('Zugriff abgelaufen oder widerrufen: neu verbinden')
      await expect(page.getByTestId('plugin-state-message')).toBeVisible({ timeout: 10_000 })
      await shot('reconnect-top')
      await shot('reconnect', block)

      await page.goto(settings(''))
      await expect(status(page)).toHaveText('Verbunden als me@example.com')
      await expect(page.getByRole('switch', { name: 'ausschalten' })).toBeVisible()
      await tap(page.getByTestId('plugin-settings-toggle'))
      await expect(page.getByRole('switch', { name: 'einschalten' })).toBeVisible()
      await tap(page.getByTestId('plugin-settings-toggle'))
      await expect(page.getByTestId('plugin-confirm')).toContainText('gmail.googleapis.com')
      await shot('consent')
      await tap(page.getByTestId('plugin-confirm-cancel'))

      // The send confirmation of a card (the demo's thread board).
      await page.goto('/demo?tab=plugin:mails&open=kickoff')
      const d = page.getByTestId('plugin-detail')
      await expect(d.getByTestId('plugin-action-send')).toBeVisible({ timeout: 20_000 })
      await tap(d.getByTestId('plugin-action-send'))
      await expect(page.getByTestId('plugin-confirm')).toContainText('lena.berger@example.com')
      await shot('send-confirm')
      await ctx.close()
    })
  }
}
