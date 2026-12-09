// The ⓘ next to the settings gear: Claude usage of every Paseo and Hermes account (demo data).
import { expect, test } from '@playwright/test'

test('desktop: the ⓘ shows session and weekly usage of every account, Esc closes', async ({ page }) => {
  await page.goto('/demo')
  await page.getByTestId('header-usage').click()
  const dialog = page.getByTestId('usage-dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByTestId('usage-paseo:bot-01')).toContainText('64 %')
  await expect(dialog.getByTestId('usage-paseo:bot-02')).toContainText('100 %')
  await expect(dialog.getByTestId('usage-hermes:default:c1')).toContainText('47 %')
  await page.getByTestId('usage-refresh').click()
  await expect(dialog.getByTestId('usage-paseo:bot-01')).toBeVisible()
  if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/usage-dialog.png` })
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
})

test('phone: the ⓘ sits in the header next to the gear', async ({ browser, baseURL }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, baseURL })
  const page = await ctx.newPage()
  await page.goto('/demo')
  await page.getByTestId('header-usage').click()
  await expect(page.getByTestId('usage-dialog')).toBeVisible()
  await ctx.close()
})
