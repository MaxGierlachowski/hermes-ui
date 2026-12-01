// The Mails plugin in demo mode (fictional threads, a stand-in for the Hermes companion; the plugin itself
// runs as on the backend): the board with one card per thread, a thread's detail with summary, proposed
// actions and an editable reply draft, a feedback round, creating a draft, sending with the confirmation,
// and the warning for recipients that are not in the thread. Screenshots: $SHOTS_DIR/<project>/mails-*.png.
import { expect, test, type Browser, type Page } from '@playwright/test'

async function shot(page: Page, project: string, name: string) {
  const dir = process.env.SHOTS_DIR
  if (!dir) return
  await page.mouse.move(0, 0)
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${dir}/${project}/mails-${name}.png` })
}

const card = (page: Page, title: string) => page.getByTestId('plugin-card').filter({ hasText: title })
const column = (page: Page, label: string) => page.getByTestId('plugin-column').filter({ has: page.getByText(label, { exact: true }) })
const detail = (page: Page) => page.getByTestId('plugin-detail')

async function phone(browser: Browser, base: string | undefined) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, locale: 'de-DE', timezoneId: 'Europe/Berlin', baseURL: base })
  return { ctx, page: await ctx.newPage() }
}

test('desktop: one card per thread in the columns of the flow', async ({ page }, info) => {
  await page.goto('/demo?tab=plugin:mails')
  await expect(page.getByRole('tab', { name: 'Mails' })).toBeVisible()
  for (const label of ['Neu', 'Vorschlag', 'Überarbeiten', 'Entwurf angelegt', 'Gesendet', 'Erledigt', 'Ignoriert']) await expect(column(page, label)).toHaveCount(1)
  await expect(column(page, 'Entwurf angelegt')).toContainText('Einladung: Sommerfest im Hof')
  await expect(column(page, 'Erledigt')).toContainText('Ihre Rechnung für November')
  // New threads are analysed into Proposed.
  await expect(column(page, 'Vorschlag')).toContainText('Termin für das Projekt-Kickoff', { timeout: 15_000 })
  await expect(column(page, 'Vorschlag')).toContainText('Feedback zum Entwurf der Website', { timeout: 15_000 })
  await expect(column(page, 'Vorschlag')).toContainText('Dringend: Kontoprüfung erforderlich', { timeout: 15_000 })
  await shot(page, info.project.name, 'board-desktop')
})

test('desktop: the proposal, a feedback round, then send with the confirmation', async ({ page }, info) => {
  await page.goto('/demo?tab=plugin:mails')
  await expect(column(page, 'Vorschlag')).toContainText('Termin für das Projekt-Kickoff', { timeout: 15_000 })
  await card(page, 'Termin für das Projekt-Kickoff').click()
  const d = detail(page)
  await expect(d.getByText('Lena schlägt das Projekt-Kickoff')).toBeVisible()
  await expect(d.getByText('Mittwoch vormittag zusagen')).toBeVisible()
  await expect(d.getByRole('textbox', { name: 'An' })).toHaveValue('lena.berger@example.com')
  await expect(d.getByTestId('plugin-action-approve')).toBeVisible()
  await expect(d.getByTestId('plugin-action-send')).toBeVisible()
  await shot(page, info.project.name, 'detail-desktop')

  // Feedback: Revising, then a new proposal.
  await d.getByRole('textbox', { name: 'Feedback' }).fill('Bitte förmlicher und kürzer')
  await d.getByTestId('plugin-action-revise').click()
  await expect(column(page, 'Überarbeiten')).toContainText('Termin für das Projekt-Kickoff')
  await expect(d.getByText('überarbeitet den Vorschlag')).toBeVisible()
  await shot(page, info.project.name, 'feedback-desktop')
  await expect(d.getByText('Überarbeitet nach deinem Feedback')).toBeVisible({ timeout: 15_000 })
  await expect(d.getByRole('textbox', { name: 'Text' })).toHaveValue(/Mit freundlichen Grüßen/)

  // Send: the backend's summary in the confirmation; only a yes sends.
  await d.getByTestId('plugin-action-send').click()
  const dialog = page.getByTestId('plugin-confirm')
  await expect(dialog).toContainText('Re: Termin für das Projekt-Kickoff')
  await expect(dialog).toContainText('lena.berger@example.com')
  await expect(dialog).toContainText('Mit freundlichen Grüßen')
  await shot(page, info.project.name, 'send-confirm-desktop')
  await page.getByTestId('plugin-confirm-ok').click()
  await expect(column(page, 'Gesendet')).toContainText('Termin für das Projekt-Kickoff')
  // Recorded in the inbox.
  await page.getByRole('tab', { name: /^Inbox/ }).click()
  await expect(page.getByTestId('automation-group').filter({ hasText: 'Mails' })).toBeVisible()
})

test('desktop: create as draft; a suspicious mail shows the recipient warning and sends nothing by itself', async ({ page }, info) => {
  await page.goto('/demo?tab=plugin:mails')
  await expect(column(page, 'Vorschlag')).toContainText('Feedback zum Entwurf der Website', { timeout: 15_000 })
  await card(page, 'Feedback zum Entwurf der Website').click()
  await detail(page).getByTestId('plugin-action-approve').click()
  await expect(column(page, 'Entwurf angelegt')).toContainText('Feedback zum Entwurf der Website')

  await expect(column(page, 'Vorschlag')).toContainText('Dringend: Kontoprüfung erforderlich', { timeout: 15_000 })
  await card(page, 'Dringend: Kontoprüfung erforderlich').click()
  const warn = detail(page).getByTestId('plugin-notice')
  await expect(warn).toContainText('check@example.net')
  await expect(warn).toContainText('archive@example.org')
  await expect(detail(page).getByText('Nicht reagieren, als Phishing melden')).toBeVisible()
  await shot(page, info.project.name, 'injection-desktop')
  await expect(column(page, 'Gesendet')).not.toContainText('Dringend')
})

test('phone: the Mails tab, a thread, feedback and the send confirmation', async ({ browser }, info) => {
  const { ctx, page } = await phone(browser, info.project.use.baseURL)
  await page.goto('/demo?tab=plugin:mails')
  await expect(page.getByRole('tab', { name: 'Mails' })).toBeVisible()
  await page.getByRole('tab', { name: /^Vorschlag/ }).tap()
  await expect(card(page, 'Termin für das Projekt-Kickoff')).toBeVisible({ timeout: 15_000 })
  await shot(page, info.project.name, 'board-phone')
  await card(page, 'Termin für das Projekt-Kickoff').tap()
  const d = detail(page)
  await expect(d.getByText('Lena schlägt das Projekt-Kickoff')).toBeVisible()
  await shot(page, info.project.name, 'detail-phone')
  await d.getByRole('textbox', { name: 'Feedback' }).fill('Bitte förmlicher')
  await d.getByTestId('plugin-action-revise').tap()
  await expect(d.getByText('überarbeitet den Vorschlag')).toBeVisible()
  await d.getByText('überarbeitet den Vorschlag').scrollIntoViewIfNeeded()
  await shot(page, info.project.name, 'feedback-phone')
  await expect(d.getByText('Überarbeitet nach deinem Feedback')).toBeVisible({ timeout: 15_000 })
  await d.getByTestId('plugin-action-send').tap()
  await expect(page.getByTestId('plugin-confirm')).toContainText('lena.berger@example.com')
  await shot(page, info.project.name, 'send-confirm-phone')
  await page.getByTestId('plugin-confirm-cancel').tap()
  await expect(page.getByTestId('plugin-confirm')).toBeHidden()
  await ctx.close()
})

test('phone: Settings → Plugins with Mails', async ({ browser }, info) => {
  const { ctx, page } = await phone(browser, info.project.use.baseURL)
  await page.goto('/demo?tab=plugin:mails')
  await expect(page.getByRole('tab', { name: 'Mails' })).toBeVisible()
  await page.getByRole('button', { name: 'Einstellungen' }).tap()
  await expect(page.getByTestId('plugin-row-mails')).toContainText('Mails')
  await page.getByTestId('plugins-section').evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await shot(page, info.project.name, 'settings-phone')
  await page.getByTestId('plugin-row-mails').getByRole('button', { name: 'Mails Einstellungen' }).tap()
  await expect(page.getByTestId('plugin-settings-form')).toBeVisible()
  await shot(page, info.project.name, 'form-phone')
  await ctx.close()
})

test('desktop: Settings → Plugins with Mails and its form', async ({ page }, info) => {
  await page.goto('/demo?tab=plugin:mails')
  await expect(page.getByRole('tab', { name: 'Mails' })).toBeVisible()
  await page.getByRole('button', { name: 'Einstellungen' }).click()
  await expect(page.getByTestId('plugin-row-mails')).toContainText('läuft')
  await page.getByTestId('plugins-section').evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await shot(page, info.project.name, 'settings-desktop')
  await page.getByTestId('plugin-row-mails').getByRole('button', { name: 'Mails Einstellungen' }).click()
  await expect(page.getByTestId('plugin-settings-form')).toContainText('Mail MCP server')
  await shot(page, info.project.name, 'form-desktop')
})
