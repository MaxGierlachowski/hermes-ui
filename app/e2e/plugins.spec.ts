// The plugin host in the app (demo mode runs the bundled example plugin with the backend's plugin core):
// a plugin tab next to Board and Inbox, its board with moves (menu, drag), the detail view with every
// section, an external action that needs the confirmation, Settings → Plugins and the generated form.
// With SHOTS_DIR set it writes screenshots to $SHOTS_DIR/<project>/plugins-*.png (desktop 1440×900, phone 390×844).
import { expect, test, type Browser, type Page } from '@playwright/test'

async function shot(page: Page, project: string, name: string) {
  const dir = process.env.SHOTS_DIR
  if (!dir) return
  await page.mouse.move(0, 0)
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${dir}/${project}/plugins-${name}.png` })
}

const card = (page: Page, title: string) => page.getByTestId('plugin-card').filter({ hasText: title })
const column = (page: Page, label: string) => page.getByTestId('plugin-column').filter({ hasText: label })

async function phone(browser: Browser, base: string | undefined) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, locale: 'de-DE', timezoneId: 'Europe/Berlin', baseURL: base })
  return { ctx, page: await ctx.newPage() }
}

test('desktop: the plugin tab joins the header; ⌘6 opens it (⌘5 is Mails); the board shows its columns', async ({ page }, info) => {
  await page.goto('/demo?enable=example')
  await expect(page.getByRole('tab', { name: 'Example' })).toBeVisible()
  await page.keyboard.press('ControlOrMeta+6')
  await expect(column(page, 'Offen')).toBeVisible()
  await expect(column(page, 'In Arbeit')).toBeVisible()
  await expect(column(page, 'Fertig')).toBeVisible()
  await expect(card(page, 'Water the plants')).toBeVisible()
  await shot(page, info.project.name, 'example-board-desktop')
  await page.keyboard.press('ControlOrMeta+b')
  await expect(page.getByTestId('plugin-tab')).toBeHidden()
})

test('desktop: the detail view renders every section; a note is saved; unknown sections are a placeholder', async ({ page }, info) => {
  await page.goto('/demo?enable=example&tab=plugin:example')
  await card(page, 'Water the plants').click()
  const detail = page.getByTestId('plugin-detail')
  await expect(detail.getByText('Noch keine Notizen.')).toBeVisible()
  await expect(detail.getByText('Revision')).toBeVisible()
  await expect(detail.getByTestId('plugin-draft')).toBeVisible()
  await expect(detail.getByTestId('plugin-unknown-section')).toContainText('neuere Version der App')
  await detail.getByRole('textbox', { name: 'Notiz' }).fill('Gießkanne steht im Flur')
  await detail.getByTestId('plugin-action-note').click()
  await expect(detail.getByText('Gießkanne steht im Flur')).toBeVisible()
  await expect(card(page, 'Water the plants')).toContainText('rev 2')
  await shot(page, info.project.name, 'example-detail-desktop')
  await page.keyboard.press('Escape')
  await expect(detail).toBeHidden()
})

test('desktop: an external action shows the backend summary and runs only after the confirmation', async ({ page }, info) => {
  await page.goto('/demo?enable=example&tab=plugin:example&open=item-3')
  const detail = page.getByTestId('plugin-detail')
  await expect(detail.getByTestId('plugin-draft')).toBeVisible()
  await detail.getByRole('textbox', { name: 'Betreff' }).fill('Kurz notiert')
  // Cancel: nothing happens.
  await detail.getByTestId('plugin-action-publish').click()
  const dialog = page.getByTestId('plugin-confirm')
  await expect(dialog).toContainText('Publish "Kurz notiert" to team@example.com')
  await page.getByTestId('plugin-confirm-cancel').click()
  await expect(dialog).toBeHidden()
  await expect(card(page, 'Tidy the downloads folder')).not.toContainText('Veröffentlicht')
  // Confirm: it runs once.
  await detail.getByTestId('plugin-action-publish').click()
  await expect(dialog).toBeVisible()
  await shot(page, info.project.name, 'example-confirm-desktop')
  await page.getByTestId('plugin-confirm-ok').click()
  await expect(card(page, 'Tidy the downloads folder')).toContainText('Veröffentlicht')
  await expect(column(page, 'Fertig')).toContainText('Tidy the downloads folder')
  // The audit entry in the inbox.
  await page.getByRole('tab', { name: 'Inbox' }).click()
  await expect(page.getByTestId('automation-group').filter({ hasText: 'Example' })).toBeVisible()
})

test('desktop: move a card with the right-click menu and by dragging it', async ({ page }) => {
  await page.goto('/demo?enable=example&tab=plugin:example')
  await card(page, 'Water the plants').click({ button: 'right' })
  await page.getByText('Verschieben nach Fertig').click()
  await expect(column(page, 'Fertig')).toContainText('Water the plants')
  await card(page, 'Write the weekly note').dragTo(column(page, 'Offen'))
  await expect(column(page, 'Offen')).toContainText('Write the weekly note')
})

test('desktop: Settings → Plugins lists the plugin; the form keeps secrets write-only; switching off removes the tab', async ({ page }, info) => {
  await page.goto('/demo?enable=example')
  await expect(page.getByRole('tab', { name: 'Example' })).toBeVisible()
  await page.getByRole('button', { name: 'Einstellungen' }).click()
  await page.getByTestId('settings-nav-plugins').click()
  const row = page.getByTestId('plugin-row-example')
  await expect(row).toContainText('Example')
  await expect(row).toContainText('läuft')
  await shot(page, info.project.name, 'settings-desktop')
  await row.getByRole('button', { name: 'Example Einstellungen' }).click()
  await expect(page.getByTestId('plugin-settings-form')).toBeVisible()
  await expect(page.getByTestId('secret-state-token')).toHaveText('nicht gesetzt')
  await page.getByLabel('API token').fill('demo-secret-value')
  await page.getByLabel('Greeting').fill('Moin')
  await page.getByTestId('plugin-settings-save').click()
  await expect(page.getByTestId('secret-state-token')).toHaveText('gesetzt (wird nie angezeigt)')
  await expect(page.getByLabel('API token')).toHaveValue('')
  await shot(page, info.project.name, 'example-form-desktop')
  // Off: the tab goes away.
  await page.getByRole('switch', { name: 'ausschalten' }).click()
  await expect(page.getByRole('switch', { name: 'einschalten', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('settings-shell')).toBeHidden()
  await expect(page.getByRole('tab', { name: 'Board' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Example' })).toHaveCount(0)
})

test('phone: the plugin tab in the bottom bar, the board as a pager, the detail as a screen', async ({ browser }, info) => {
  const { ctx, page } = await phone(browser, info.project.use.baseURL)
  await page.goto('/demo?enable=example')
  await page.getByRole('tab', { name: 'Example' }).tap()
  await expect(page.getByRole('tab', { name: /^Offen/ })).toBeVisible()
  await expect(card(page, 'Water the plants').first()).toBeVisible()
  await shot(page, info.project.name, 'example-board-phone')
  await card(page, 'Water the plants').first().tap()
  const detail = page.getByTestId('plugin-detail')
  await expect(detail.getByTestId('plugin-draft')).toBeVisible()
  await shot(page, info.project.name, 'example-detail-phone')
  await detail.getByTestId('plugin-action-publish').tap()
  await expect(page.getByTestId('plugin-confirm')).toContainText('Publish "Water the plants"')
  await shot(page, info.project.name, 'example-confirm-phone')
  await page.getByTestId('plugin-confirm-ok').tap()
  await expect(page.getByTestId('plugin-confirm')).toBeHidden()
  await page.getByRole('button', { name: 'Zurück' }).tap()
  await expect(card(page, 'Water the plants').first()).toBeVisible()
  await ctx.close()
})

test('phone: Settings → Plugins', async ({ browser }, info) => {
  const { ctx, page } = await phone(browser, info.project.use.baseURL)
  await page.goto('/demo?enable=example')
  await expect(page.getByRole('tab', { name: 'Example' })).toBeVisible()
  await page.getByRole('button', { name: 'Einstellungen' }).tap()
  await page.getByTestId('settings-nav-plugins').tap()
  await expect(page.getByTestId('plugin-row-example')).toContainText('Example')
  await page.getByTestId('plugins-section').evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await shot(page, info.project.name, 'settings-phone')
  await ctx.close()
})
