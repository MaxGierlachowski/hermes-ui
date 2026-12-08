/// <reference types="node" />
// Projects and labels (ADR 0024) end to end: the web export behind the real server, which talks to a gateway
// shaped after Hermes' contracts (server/test/helpers/fake-gateway.mjs: control socket, tickets per profile,
// projects.*, profiles.*, session.create with cwd and project_id). Everything is set up in Settings.
// Needs the backend's dependencies (npm ci at the repository root) and a web export (npm run web:export).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

const DIST = path.resolve(__dirname, '..', 'dist-web')
type Helpers = typeof import('../../server/test/helpers/server.mjs')
type Gateway = typeof import('../../server/test/helpers/fake-gateway.mjs')
const load = <T,>(file: string): Promise<T> => import(pathToFileURL(path.resolve(__dirname, file)).href)
const TOKEN = 'e2e-projects-token-0123456789abcdef'

test.describe.configure({ mode: 'serial' })
test.use({ locale: 'en-GB' })

let tmp: string
let srv: Awaited<ReturnType<Helpers['startServer']>>
let gw: Awaited<ReturnType<Gateway['fakeGateway']>>
test.beforeAll(async () => {
  test.skip(!fs.existsSync(path.join(DIST, 'index.html')), 'no web export (npm run web:export)')
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-ui-e2e-projects-'))
  const home = path.join(tmp, 'hermes')
  gw = await (await load<Gateway>('../../server/test/helpers/fake-gateway.mjs')).fakeGateway(home)
  const db = await gw.db('default')
  db.prepare("INSERT INTO sessions (id, source, title, started_at, last_activity_at, message_count, cwd) VALUES ('old-1', 'cli', 'An older chat', 1000, 2000, 1, '/somewhere')").run()
  db.prepare("INSERT INTO messages (session_id, role, content, timestamp) VALUES ('old-1', 'user', 'hello', 1000)").run()
  const { startServer } = await load<Helpers>('../../server/test/helpers/server.mjs')
  srv = await startServer({ HERMES_UI_DIR: DIST, HERMES_UI_LANG: 'en', HERMES_UI_AUTOMATIONS: 'off', HERMES_UI_TOKEN: TOKEN, HERMES_HOME: home, HERMES_UI_PROJECTS_DIR: path.join(tmp, 'projects') })
})
test.afterAll(async () => {
  if (process.env.SHOW_LOG) console.log(srv?.log())
  await srv?.stop(); await gw?.stop()
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
})

async function open(page: Page) {
  await page.goto(`${srv.base}/`)
  await page.getByPlaceholder(/HERMES_UI_TOKEN/).fill(TOKEN)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByText('An older chat').first()).toBeVisible()
}
const settings = async (page: Page, section: string) => {
  await page.getByTestId('header-settings').click()
  await page.getByTestId(`settings-nav-${section}`).click()
}

test('labels: created in Settings, picked in New Chat, shown on the card, filtered in the chip bar', async ({ page }) => {
  await open(page)
  // Only Default: no chip bar yet, and the brand reads as before.
  await expect(page.getByTestId('label-filter')).toHaveCount(0)
  await expect(page.getByTestId('project-switcher')).toContainText('Hermes UI')

  await settings(page, 'labels')
  await expect(page.getByTestId('label-row-default')).toContainText('Default')
  await page.getByTestId('label-new').getByTestId('label-name').fill('Work')
  await page.getByTestId('label-new').getByTestId('color-blue').click()
  await page.getByTestId('label-new').getByTestId('label-save').click()
  const work = (await gw.projectsOf('default'))[0]
  expect(work.name).toBe('Work')
  expect(work.color).toBe('#3b82f6')
  await expect(page.getByTestId(`label-row-${work.id}`)).toContainText('Work')

  await page.getByTestId('tab-board').click()
  await expect(page.getByTestId('label-filter')).toBeVisible()
  await expect(page.getByTestId('label-filter-default')).toContainText('1')

  await page.getByRole('button', { name: 'New chat' }).click()
  await page.getByTestId(`label-pick-${work.id}`).click()
  await page.getByPlaceholder('What is it about?').fill('Plan the launch')
  await page.keyboard.press('Enter')
  await expect(page.getByText(/Echo from default: Plan the launch/)).toBeVisible()
  const created = gw.calls.filter((c) => c.method === 'session.create').at(-1)!
  expect(created.params.project_id).toBe(work.id)
  expect(created.params.cwd).toBe(path.join(tmp, 'projects', 'default', 'work'))

  const card = page.getByTestId('card-label')
  await expect(card).toContainText('Work')
  await expect(page.getByTestId(`label-filter-${work.id}`)).toContainText('1')

  // OR filter: Work alone hides the older Default chat; the reset shows everything again.
  await page.getByTestId(`label-filter-${work.id}`).click()
  await expect(page.getByText('An older chat')).toHaveCount(0)
  await expect(page.getByText('Plan the launch').first()).toBeVisible()
  await page.getByTestId('label-filter-default').click()
  await expect(page.getByText('An older chat').first()).toBeVisible()
  await page.getByTestId('label-filter-reset').click()
  await expect(page.getByTestId('label-filter-reset')).toHaveCount(0)
  await page.screenshot({ path: path.join(tmp, '..', 'hermes-ui-labels-board.png') })
})

test('projects: create one with a description in Settings, switch to it, back with ⌘K', async ({ page }) => {
  await open(page)
  await settings(page, 'projects')
  await expect(page.getByTestId('project-row-default')).toContainText('Active')
  await page.getByTestId('project-name').fill('Client X')
  await expect(page.getByText('Will be created as client-x')).toBeVisible()
  await page.getByTestId('project-new-description').fill('Everything for client X')
  await page.getByTestId('project-setup').click() // no guided setup this time
  await page.getByTestId('project-create').click()
  await expect(page.getByTestId('project-row-client-x')).toContainText('Everything for client X')

  await page.getByTestId('project-switch-client-x').click()
  await expect(page.getByTestId('project-row-client-x')).toContainText('Active')
  await expect(page.getByTestId('project-switcher')).toContainText('client-x')
  await page.getByTestId('tab-board').click()
  await expect(page.getByText('An older chat')).toHaveCount(0)
  // The new project has only Default: no chip bar.
  await expect(page.getByTestId('label-filter')).toHaveCount(0)

  await page.getByRole('button', { name: 'New chat' }).click()
  await page.getByPlaceholder('What is it about?').fill('Hello client')
  await page.keyboard.press('Enter')
  await expect(page.getByText(/Echo from client-x: Hello client/)).toBeVisible()

  // ⌘K: "Switch project: Default".
  await page.keyboard.press('Escape')
  await page.keyboard.press('ControlOrMeta+k')
  await page.keyboard.type('Switch project')
  await page.getByText('Switch project: Default').click()
  await expect(page.getByText('An older chat').first()).toBeVisible()
  await expect(page.getByText('Hello client')).toHaveCount(0)
  await expect(page.getByTestId('project-switcher')).toContainText('Default')
})

test('labels: deleting one asks first, its chats count as Default afterwards', async ({ page }) => {
  await open(page)
  await settings(page, 'labels')
  const work = (await gw.projectsOf('default'))[0]
  page.once('dialog', (d) => { expect(d.message()).toContain('One chat has it'); d.accept() })
  await page.getByTestId(`label-delete-${work.id}`).click()
  await expect(page.getByTestId(`label-row-${work.id}`)).toHaveCount(0)
  await page.getByTestId('tab-board').click()
  await expect(page.getByTestId('card-label')).toHaveCount(0)
  await expect(page.getByTestId('label-filter')).toHaveCount(0)
})
