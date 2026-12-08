/// <reference types="node" />
// Bereiche, agents and labels (ADR 0024, 0025) end to end: the web export behind the real server, which talks to
// a gateway shaped after Hermes' contracts (server/test/helpers/fake-gateway.mjs: control socket, tickets per
// profile, projects.*, profiles.* with ui_meta, cron.manage, groups.*, session.create with cwd and project_id).
// Everything is set up in Settings and on the agents screen.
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
  expect(created.params.cwd).toBe(path.join(tmp, 'projects', 'allgemein', 'work'))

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

test('agents: a second one joins the Bereich, both on one board, filtered by agent, picked in New Chat', async ({ page }) => {
  await open(page)
  await settings(page, 'projects')
  await page.getByTestId('project-name').fill('Researcher')
  await expect(page.getByText('Will be created as researcher')).toBeVisible()
  await page.getByTestId('project-new-description').fill('Reads sources')
  await page.getByTestId('project-setup').click() // no guided setup this time
  await page.getByTestId('project-create').click()
  await expect(page.getByTestId('project-row-researcher')).toContainText('Reads sources')
  await expect(page.getByTestId('project-bereich-researcher')).toContainText('General')

  await page.getByTestId('tab-board').click()
  await expect(page.getByTestId('agent-filter-researcher')).toBeVisible()
  await expect(page.getByTestId('project-switcher')).toContainText('General')
  // The work label of the first test exists in the new agent too.
  await expect.poll(async () => (await gw.projectsOf('researcher')).map((p: { name: string }) => p.name)).toContain('Work')

  await page.getByRole('button', { name: 'New chat' }).click()
  await expect(page.getByTestId('agent-pick-default')).toHaveClass(/bg-primary\/10/) // the lead, preselected
  await page.getByTestId('agent-pick-researcher').click()
  await page.getByPlaceholder('What is it about?').fill('Find three sources')
  await page.keyboard.press('Enter')
  await expect(page.getByText(/Echo from researcher: Find three sources/)).toBeVisible()
  expect(gw.calls.filter((c) => c.method === 'session.create').at(-1)!.profile).toBe('researcher')

  await page.getByTestId('agent-filter-researcher').click()
  await expect(page.getByText('An older chat')).toHaveCount(0)
  await expect(page.getByText('Find three sources').first()).toBeVisible()
  await expect(page.getByTestId('card-agent').first()).toBeVisible()
  await page.getByTestId('label-filter-reset').click()
  await expect(page.getByText('An older chat').first()).toBeVisible()
})

test('agents screen: Bot Chat, a routine, a group chat with an @mention', async ({ page }) => {
  await open(page)
  await page.getByTestId('agents-open').click()
  await expect(page.getByTestId('agent-row-researcher')).toBeVisible()

  await page.getByTestId('agent-routines-researcher').click()
  await page.getByTestId('routine-name').fill('Morning')
  await page.getByTestId('routine-schedule').fill('0 8 * * *')
  await page.getByTestId('routine-prompt').fill('Collect the news')
  await page.getByTestId('routine-add').click()
  await expect(page.getByTestId('routines-researcher')).toContainText('Morning')
  expect(gw.calls.find((c) => c.method === 'cron.manage' && c.params.action === 'add')).toMatchObject({ profile: 'researcher', params: { deliver: 'bot-chat', schedule: '0 8 * * *' } })

  await page.getByTestId('group-name').fill('Team')
  await page.getByTestId('group-member-default').click()
  await page.getByTestId('group-member-researcher').click()
  await page.getByTestId('group-create').click()
  await expect(page.getByTestId('group-screen')).toBeVisible()
  await page.getByTestId('group-mention-researcher').click()
  await page.getByTestId('group-input').pressSequentially('what is new?')
  await page.getByTestId('group-send').click()
  await expect(page.getByText('researcher: @researcher what is new?')).toBeVisible()
  await page.screenshot({ path: path.join(tmp, '..', 'hermes-ui-group-chat.png') })
  await page.getByTestId('group-screen').getByTestId('settings-back').click()
  await expect(page.getByTestId('groups-list')).toContainText('Team')

  await page.getByTestId('agent-botchat-researcher').click()
  await expect(page.getByText('Bot Chat').first()).toBeVisible()
  expect(gw.calls.find((c) => c.method === 'session.create' && c.params.title === 'Bot Chat')!.profile).toBe('researcher')
})

test('Bereiche: created in Settings, an agent moved there, switched with ⌘K and back', async ({ page }) => {
  await open(page)
  await settings(page, 'bereiche')
  await page.getByTestId('bereich-new-name').fill('Work')
  await page.getByTestId('bereich-create').click()
  await expect(page.getByTestId('bereiche-list')).toContainText('Work')

  await page.getByTestId('settings-nav-projects').click()
  await page.getByTestId('project-edit-researcher').click()
  await page.getByTestId('project-editor-researcher').getByTestId('bereich-picker').getByText('Work').click()
  await page.getByTestId('project-save').click()
  await expect(page.getByTestId('project-bereich-researcher')).toContainText('Work')

  await page.getByTestId('tab-board').click()
  await expect(page.getByText('Find three sources')).toHaveCount(0)
  await expect(page.getByTestId('agent-filter-researcher')).toHaveCount(0)

  await page.keyboard.press('ControlOrMeta+k')
  await page.keyboard.type('Switch area')
  await page.getByText('Switch area: Work').click()
  await expect(page.getByText('Find three sources').first()).toBeVisible()
  await expect(page.getByText('An older chat')).toHaveCount(0)
  await expect(page.getByTestId('project-switcher')).toContainText('Work')

  await page.keyboard.press('ControlOrMeta+k')
  await page.keyboard.type('Switch area')
  await page.getByText('Switch area: General').click()
  await expect(page.getByText('An older chat').first()).toBeVisible()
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
