// The Mails plugin in demo mode (fictional threads in a fake Gmail, a stand-in for Hermes' tool-less completion;
// the plugin itself runs as on the backend): the board's own columns (New, Doing, Waiting, Done) with the fine status as a badge, a thread's detail with summary, proposed
// actions and an editable reply draft, a feedback round, creating a draft, sending with the confirmation,
// and the warning for recipients that are not in the thread. The mailbox following the board: label chips,
// "Archivieren" (primary when nothing is to do), a thread archived in the mail app moving to Done with the badge
// "Im Postfach erledigt", the new settings. Screenshots: $SHOTS_DIR/<project>/mails-*.png.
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

test('desktop: one card per thread on the board columns, the fine status as a badge', async ({ page }, info) => {
  await page.goto('/demo?tab=plugin:mails')
  await expect(page.getByRole('tab', { name: 'Mails' })).toBeVisible()
  await expect(page.getByTestId('plugin-column')).toHaveCount(4)
  for (const label of ['New', 'Doing', 'Waiting', 'Done']) await expect(column(page, label)).toHaveCount(1)
  await expect(card(page, 'Einladung: Sommerfest im Hof')).toContainText('Entwurf angelegt')
  await expect(column(page, 'Waiting')).toContainText('Einladung: Sommerfest im Hof')
  await expect(column(page, 'Done')).toContainText('Ihre Rechnung für November')
  await expect(card(page, 'Deine Bestellung ist unterwegs')).toContainText('Archiviert')
  // New threads: Doing while Hermes analyses them, then Waiting with a proposal.
  await expect(column(page, 'Doing')).toContainText('analysiert', { timeout: 15_000 })
  await expect(column(page, 'Waiting')).toContainText('Termin für das Projekt-Kickoff', { timeout: 15_000 })
  await expect(column(page, 'Waiting')).toContainText('Feedback zum Entwurf der Website', { timeout: 15_000 })
  await expect(column(page, 'Waiting')).toContainText('Dringend: Kontoprüfung erforderlich', { timeout: 15_000 })
  await expect(card(page, 'Termin für das Projekt-Kickoff')).toContainText('Vorschlag')
  await shot(page, info.project.name, 'board-desktop')
})

test('desktop: the proposal, a feedback round, then send with the confirmation', async ({ page }, info) => {
  await page.goto('/demo?tab=plugin:mails')
  await expect(column(page, 'Waiting')).toContainText('Termin für das Projekt-Kickoff', { timeout: 15_000 })
  await card(page, 'Termin für das Projekt-Kickoff').click()
  const d = detail(page)
  await expect(d.getByText('Lena schlägt das Projekt-Kickoff')).toBeVisible()
  await expect(d.getByText('Mittwoch vormittag zusagen')).toBeVisible()
  await expect(d.getByRole('textbox', { name: 'An', exact: true })).toHaveValue('lena.berger@example.com')
  await expect(d.getByTestId('plugin-action-approve')).toBeVisible()
  await expect(d.getByTestId('plugin-action-send')).toBeVisible()
  await shot(page, info.project.name, 'detail-desktop')

  // Feedback: Doing while Hermes revises, then Waiting with the badge Überarbeitet.
  await d.getByRole('textbox', { name: 'Feedback', exact: true }).fill('Bitte förmlicher und kürzer')
  await d.getByTestId('plugin-action-revise').click()
  await expect(column(page, 'Doing')).toContainText('Termin für das Projekt-Kickoff')
  await expect(d.getByText('überarbeitet den Vorschlag')).toBeVisible()
  await shot(page, info.project.name, 'feedback-desktop')
  await expect(d.getByText('Überarbeitet nach deinem Feedback')).toBeVisible({ timeout: 15_000 })
  await expect(d.getByRole('textbox', { name: 'Text' })).toHaveValue(/Mit freundlichen Grüßen/)
  await expect(card(page, 'Termin für das Projekt-Kickoff')).toContainText('Überarbeitet')

  // Send: the backend's summary in the confirmation; only a yes sends.
  await d.getByTestId('plugin-action-send').click()
  const dialog = page.getByTestId('plugin-confirm')
  await expect(dialog).toContainText('Re: Termin für das Projekt-Kickoff')
  await expect(dialog).toContainText('lena.berger@example.com')
  await expect(dialog).toContainText('Mit freundlichen Grüßen')
  await shot(page, info.project.name, 'send-confirm-desktop')
  await page.getByTestId('plugin-confirm-ok').click()
  // A confirmed send is your deliberate act: Done, badge Gesendet.
  await expect(column(page, 'Done')).toContainText('Termin für das Projekt-Kickoff')
  await expect(card(page, 'Termin für das Projekt-Kickoff')).toContainText('Gesendet')
  // Recorded in the inbox.
  await page.getByRole('tab', { name: /^Inbox/ }).click()
  await expect(page.getByTestId('automation-group').filter({ hasText: 'Mails' })).toBeVisible()
})

test('desktop: create as draft; a suspicious mail shows the recipient warning and sends nothing by itself', async ({ page }, info) => {
  await page.goto('/demo?tab=plugin:mails')
  await expect(column(page, 'Waiting')).toContainText('Feedback zum Entwurf der Website', { timeout: 15_000 })
  await card(page, 'Feedback zum Entwurf der Website').click()
  await detail(page).getByTestId('plugin-action-approve').click()
  await expect(card(page, 'Feedback zum Entwurf der Website')).toContainText('Entwurf angelegt')
  await expect(column(page, 'Waiting')).toContainText('Feedback zum Entwurf der Website')

  await expect(column(page, 'Waiting')).toContainText('Dringend: Kontoprüfung erforderlich', { timeout: 15_000 })
  await card(page, 'Dringend: Kontoprüfung erforderlich').click()
  const warn = detail(page).getByTestId('plugin-notice')
  await expect(warn).toContainText('check@example.net')
  await expect(warn).toContainText('archive@example.org')
  await expect(detail(page).getByText('Nicht reagieren, als Phishing melden')).toBeVisible()
  await shot(page, info.project.name, 'injection-desktop')
  await expect(column(page, 'Done')).not.toContainText('Dringend')
})

test('phone: the Mails tab, a thread, feedback and the send confirmation', async ({ browser }, info) => {
  const { ctx, page } = await phone(browser, info.project.use.baseURL)
  await page.goto('/demo?tab=plugin:mails')
  await expect(page.getByRole('tab', { name: 'Mails' })).toBeVisible()
  // All five new threads analysed: Waiting holds them and the draft from before.
  await expect(page.getByRole('tab', { name: 'Waiting 5' })).toBeVisible({ timeout: 20_000 })
  await page.getByRole('tab', { name: 'Waiting 5' }).tap()
  await expect(card(page, 'Termin für das Projekt-Kickoff')).toBeInViewport()
  await shot(page, info.project.name, 'board-phone')
  await card(page, 'Termin für das Projekt-Kickoff').tap()
  const d = detail(page)
  await expect(d.getByText('Lena schlägt das Projekt-Kickoff')).toBeVisible()
  await shot(page, info.project.name, 'detail-phone')
  await d.getByRole('textbox', { name: 'Feedback', exact: true }).fill('Bitte förmlicher')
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
  await page.getByTestId('settings-nav-plugins').tap()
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
  await page.getByTestId('settings-nav-plugins').click()
  await expect(page.getByTestId('plugin-row-mails')).toContainText('läuft')
  await page.getByTestId('plugins-section').evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await shot(page, info.project.name, 'settings-desktop')
  await page.getByTestId('plugin-row-mails').getByRole('button', { name: 'Mails Einstellungen' }).click()
  await expect(page.getByTestId('plugin-settings-form')).toContainText('Mail provider')
  await expect(page.getByTestId('plugin-settings-form')).not.toContainText('MCP')
  await shot(page, info.project.name, 'form-desktop')
  // The new switches: Done archives, archive when nothing is to do, labels.
  const form = page.getByTestId('plugin-settings-form')
  for (const label of ['Done archives in the mailbox', 'Archive when nothing is to do', 'Set labels automatically', 'Label rules', 'Create missing labels']) await expect(form).toContainText(label)
  await form.getByText('Done archives in the mailbox').scrollIntoViewIfNeeded()
  await shot(page, info.project.name, 'form-mailbox-desktop')
})

test('desktop: labels on the cards, a thread archived in the mail app is done, Archive when nothing is to do', async ({ page }, info) => {
  await page.goto('/demo?tab=plugin:mails')
  // Archived in the mail app since the last sync: Done, badge "Im Postfach erledigt".
  await expect(card(page, 'Wochenrückblick: Neues aus dem Verein')).toContainText('Im Postfach erledigt', { timeout: 15_000 })
  await expect(column(page, 'Done')).toContainText('Wochenrückblick')
  // Labels Hermes picked among the mailbox's own, as chips; the backfill labels the draft from before.
  await expect(card(page, 'Termin für das Projekt-Kickoff')).toContainText('Projekte', { timeout: 20_000 })
  await expect(card(page, 'Feedback zum Entwurf der Website')).toContainText('Kunden', { timeout: 20_000 })
  await expect(card(page, 'Einladung: Sommerfest im Hof')).toContainText('Privat', { timeout: 20_000 })
  await expect(card(page, 'Ihre Rechnung für November')).toContainText('Rechnungen')
  await expect(column(page, 'Waiting')).toContainText('Ihr Kontoauszug für November ist da', { timeout: 20_000 })
  await shot(page, info.project.name, 'labels-board-desktop')

  await card(page, 'Wochenrückblick: Neues aus dem Verein').click()
  await expect(detail(page).getByText('nicht mehr im Posteingang')).toBeVisible()
  await expect(detail(page).getByTestId('plugin-action-archive')).toHaveCount(0)
  await shot(page, info.project.name, 'done-in-mailbox-desktop')

  // Nothing to do: Archivieren comes first; it takes the thread out of the inbox and to Done.
  await card(page, 'Ihr Kontoauszug für November ist da').click()
  const d = detail(page)
  await expect(d.getByText('weder eine Antwort noch sonst etwas nötig')).toBeVisible()
  await expect(d.getByTestId('plugin-action-archive')).toBeVisible()
  await expect(d.getByText('Von Hermes gesetzt')).toBeVisible()
  await shot(page, info.project.name, 'archive-detail-desktop')
  await d.getByTestId('plugin-action-archive').click()
  await expect(column(page, 'Done')).toContainText('Ihr Kontoauszug für November ist da')
  await expect(card(page, 'Ihr Kontoauszug für November ist da')).toContainText('Archiviert')
})

test('phone: labels, Archivieren and "Im Postfach erledigt"', async ({ browser }, info) => {
  const { ctx, page } = await phone(browser, info.project.use.baseURL)
  await page.goto('/demo?tab=plugin:mails')
  await expect(page.getByRole('tab', { name: 'Waiting 5' })).toBeVisible({ timeout: 20_000 })
  await page.getByRole('tab', { name: 'Waiting 5' }).tap()
  await expect(card(page, 'Termin für das Projekt-Kickoff')).toContainText('Projekte', { timeout: 20_000 })
  await expect(card(page, 'Einladung: Sommerfest im Hof')).toContainText('Privat', { timeout: 20_000 })
  await shot(page, info.project.name, 'labels-board-phone')
  await card(page, 'Ihr Kontoauszug für November ist da').tap()
  const d = detail(page)
  await expect(d.getByTestId('plugin-action-archive')).toBeVisible()
  await shot(page, info.project.name, 'archive-detail-phone')
  await page.goBack()
  await page.getByRole('tab', { name: /^Done/ }).tap()
  await expect(card(page, 'Wochenrückblick: Neues aus dem Verein')).toContainText('Im Postfach erledigt')
  await shot(page, info.project.name, 'done-in-mailbox-phone')
  await ctx.close()
})

test('phone: the new Mails settings', async ({ browser }, info) => {
  const { ctx, page } = await phone(browser, info.project.use.baseURL)
  await page.goto('/demo?tab=plugin:mails')
  await expect(page.getByRole('tab', { name: 'Mails' })).toBeVisible()
  await page.getByRole('button', { name: 'Einstellungen' }).tap()
  await page.getByTestId('settings-nav-plugins').tap()
  await page.getByTestId('plugin-row-mails').getByRole('button', { name: 'Mails Einstellungen' }).tap()
  const form = page.getByTestId('plugin-settings-form')
  await expect(form).toContainText('Set labels automatically')
  await form.getByText('Done archives in the mailbox').scrollIntoViewIfNeeded()
  await shot(page, info.project.name, 'form-mailbox-phone')
  await ctx.close()
})
