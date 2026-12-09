// Demo mode: the whole app without a backend. A stand-in for the iroh connection answers the same
// API paths and sends the same live events as hermes-ui, from made-up sample data (English or German,
// like the app). Sending a message plays a streamed reply. Nothing leaves the device.
//
// It exists so that anyone, app reviewers included, can try the app without running a backend.
import { File } from 'expo-file-system'
import type { InboxItem, ModelOptions, OpenItem, PaseoAgent, PaseoChip, PaseoItem, PendingPrompt, QuickChat, Session, ThreadMessage } from '@shared/types'
import { threadSummary } from '@shared/quick-chat'
import { DEFAULT_LABEL, GENERAL_BEREICH, isLabelColor, type GroupEvent, type GroupRoom, type Label, type ProjectProfile, type Routine } from '@shared/labels'
import type { Backend } from './connection'
import { lang } from './i18n'
import { DEMO_IMAGE_URI } from './demo-image'
import { DEMO_FILES_SESSION, demoFileBytes, demoFileMessages, demoFileText, demoFileUrl } from './demo-files'
import { DemoLibrary } from './demo-library'
import { createDemoPlugins, type DemoPlugins } from './demo-plugins'
import { pageOf } from './thread-window'

const L = (en: string, de: string) => (lang === 'de' ? de : en)
const now = () => Math.floor(Date.now() / 1000)
// Served by download() below into the media cache, like a real backend image.
const DEMO_IMAGE = '/api/media/demo/build-error.jpg'

// ---------- sample data (built once per demo start, relative to "now") ----------
type Data = {
  sessions: Map<string, Session>
  messages: Map<string, ThreadMessage[]>
  open: OpenItem[]
  items: InboxItem[]
  agents: PaseoAgent[]
  timelines: Map<string, PaseoItem[]>
}

function build(): Data {
  const T = now()
  const chip = (id: string, title: string, state: PaseoChip['state']): PaseoChip => ({
    id, title, state, status: state, rel: 'created', account: null, kind: 'claude', archived: false, pendingCount: 0,
    createdAt: new Date((T - 1500) * 1000).toISOString(), updatedAt: new Date((T - 120) * 1000).toISOString(),
  })
  const approval: PendingPrompt = {
    promptId: 'demo-approval', kind: 'approval', generation: 1, command: 'rm -rf dist && npm run build',
    description: L('Delete the build folder and build again', 'Build-Ordner löschen und neu bauen'), question: null,
    choices: ['once', 'session', 'always', 'deny'], multiSelect: false, edit: null, timeoutS: null, at: (T - 40) * 1000,
  }
  const clarify: PendingPrompt = {
    promptId: 'demo-clarify', kind: 'clarify', generation: 1, command: null, description: null,
    question: L('Should I rebase the release branch before merging?', 'Soll ich den Release-Branch vor dem Merge noch rebasen?'),
    choices: [L('Yes, rebase (recommended)', 'Ja, rebasen (empfohlen)'), L('No, merge directly', 'Nein, direkt mergen'), L('Run the tests first', 'Erst die Tests laufen lassen')],
    multiSelect: false, edit: null, timeoutS: null, at: (T - 90) * 1000,
  }
  const s = (id: string, p: Partial<Session>): Session => ({
    id, title: '', source: 'kanban', system: false, column: 'waiting', autoColumn: 'waiting', override: false, running: false,
    activity: '', initialPrompt: '', createdAt: T - 3600, updatedAt: T - 300, messageCount: 4, test: false, pending: [], paseo: [], paseoNote: '', ...p,
  })
  const sessions = [
    s('demo-site', {
      title: L('Fix the landing page build and deploy it', 'Landingpage-Build reparieren und deployen'), pending: [approval], updatedAt: T - 40, messageCount: 9,
      initialPrompt: L('The landing page build fails, please fix it', 'Der Build der Landingpage schlägt fehl, bitte reparieren'),
      paseo: [chip('demo-agent-fix', 'Fix Astro build', 'running'), chip('demo-agent-lh', 'Lighthouse check', 'finished')],
    }),
    s('demo-release', { title: L('Prepare release 1.4', 'Release 1.4 vorbereiten'), pending: [clarify], source: 'slack', updatedAt: T - 90 }),
    s('demo-research', { title: L('Compare three vector databases', 'Drei Vektordatenbanken vergleichen'), column: 'doing', autoColumn: 'doing', running: true, activity: L('Reading 12 pages …', 'Liest 12 Seiten …'), source: 'desktop', updatedAt: T - 20 }),
    s('demo-logs', { title: L('Check the staging deploy logs', 'Logs vom Staging-Deploy prüfen'), column: 'doing', autoColumn: 'doing', running: true, activity: 'grep -r "ERROR" logs/', source: 'cli', updatedAt: T - 60, paseo: [chip('demo-agent-smoke', 'Staging smoke test', 'running')] }),
    s('demo-weekly', { title: L('Summarise the week for the team', 'Wochenbericht für das Team zusammenfassen'), activity: L('💬 Done: the summary is in the thread', '💬 Fertig: Bericht steht im Thread'), updatedAt: T - 1800 }),
    s('demo-idea', { title: L('Idea: test the onboarding email', 'Idee: Onboarding-Mail testen'), column: 'new', autoColumn: 'new', draft: true, messageCount: 0, updatedAt: T - 7200 }),
    s('demo-invoices', { title: L('Export last month’s invoices', 'Rechnungen vom letzten Monat exportieren'), column: 'done', autoColumn: 'done', override: true, updatedAt: T - 86400, messageCount: 12 }),
    s('demo-daily', { title: L('Daily summary', 'Tägliche Zusammenfassung'), column: 'done', autoColumn: 'done', source: 'cron', updatedAt: T - 40000, messageCount: 3 }),
    s(DEMO_FILES_SESSION, { title: L('Q3 Lighthouse report for the landing page', 'Lighthouse-Bericht Q3 für die Landingpage'), activity: L('💬 Done: the report is attached', '💬 Fertig: Bericht hängt an'), source: 'desktop', updatedAt: T - 900, messageCount: 4 }),
  ]

  const messages = new Map<string, ThreadMessage[]>()
  messages.set('demo-site', [
    { id: 1, role: 'user', ts: T - 3600, text: L('The landing page build fails, please fix it. Screenshot of the error attached.', 'Der Build der Landingpage schlägt fehl, bitte reparieren. Screenshot vom Fehler anbei.'), attachments: [{ kind: 'image', url: DEMO_IMAGE }] },
    { id: 2, role: 'tool', ts: T - 3590, toolName: 'terminal', summary: 'npm run build', text: '$ npm run build\nerror: Cannot find module "@astrojs/cloudflare"' },
    { id: 3, role: 'tool', ts: T - 3580, toolName: 'read_file', summary: 'astro.config.mjs', text: '' },
    { id: 4, role: 'assistant', ts: T - 3500, text: L(
      'Found it: the adapter package is missing from `package.json`.\n\n1. Install `@astrojs/cloudflare`\n2. Run the build again\n3. Check the preview\n\n```bash\nnpm install -D @astrojs/cloudflare\n```',
      'Gefunden: Das Adapter-Paket fehlt in `package.json`.\n\n1. `@astrojs/cloudflare` installieren\n2. Build neu starten\n3. Preview prüfen\n\n```bash\nnpm install -D @astrojs/cloudflare\n```') },
    { id: 5, role: 'event', ts: T - 3000, text: L('## Deploy failed\n\nThe staging site answers with status 500.', '## Deploy fehlgeschlagen\n\nDie Staging-Seite antwortet mit Status 500.'), event: { source: 'webhook', route: 'ci', title: L('Deploy failed', 'Deploy fehlgeschlagen') } },
    { id: 6, role: 'paseo', ts: T - 2900, text: '', paseo: { action: 'create', ref: 'demo-agent-fix', agentId: 'demo-agent-fix', title: 'Fix Astro build', account: null } },
    { id: 7, role: 'assistant', ts: T - 2000, text: L('A coding agent is fixing the build. Once it is done I will deploy to staging.', 'Ein Coding-Agent repariert den Build. Sobald er fertig ist, deploye ich auf Staging.') },
    { id: 8, role: 'user', ts: T - 600, text: L('Please post the Lighthouse scores afterwards.', 'Bitte danach auch die Lighthouse-Werte posten.') },
    { id: 9, role: 'assistant', ts: T - 60, text: L('Will do. To rebuild I need your approval.', 'Mache ich. Für den Neuaufbau brauche ich deine Freigabe.') },
  ])
  messages.set('demo-release', [
    { id: 1, role: 'user', ts: T - 900, text: L('Prepare release 1.4: changelog, version bump, release branch.', 'Bereite Release 1.4 vor: Changelog, Version erhöhen, Release-Branch.') },
    { id: 2, role: 'tool', ts: T - 880, toolName: 'terminal', summary: 'git log v1.3.0..HEAD --oneline', text: '24 commits' },
    { id: 3, role: 'assistant', ts: T - 300, text: L('The changelog is ready (24 commits, 3 features, 9 fixes). The branch `release/1.4` is 2 commits behind `main`.', 'Der Changelog steht (24 Commits, 3 Features, 9 Fixes). Der Branch `release/1.4` ist 2 Commits hinter `main`.') },
  ])
  messages.set('demo-research', [
    { id: 1, role: 'user', ts: T - 400, text: L('Compare three vector databases for a small self-hosted project: setup, memory use, licence.', 'Vergleiche drei Vektordatenbanken für ein kleines selbst gehostetes Projekt: Setup, Speicherbedarf, Lizenz.') },
    { id: 2, role: 'tool', ts: T - 380, toolName: 'web_search', summary: 'self-hosted vector database comparison', text: '' },
  ])
  messages.set(DEMO_FILES_SESSION, demoFileMessages(T, L))
  messages.set('demo-weekly', [
    { id: 1, role: 'user', ts: T - 2400, text: L('Summarise the week for the team.', 'Fass die Woche für das Team zusammen.') },
    { id: 2, role: 'assistant', ts: T - 1800, text: L(
      '**Week 47**\n\n- Release 1.3 shipped on Tuesday ([release notes](https://example.com/releases/1.3))\n- Build time down from 6 to 2 minutes\n- 2 open bugs, both with a fix in review\n\n| Area | Status |\n|---|---|\n| Release 1.3 | shipped |\n| Build time | 2 min (was 6) |\n| Open bugs | 2, fixes in review |\n\nNext week: release 1.4, see `CHANGELOG.md`.',
      '**KW 47**\n\n- Release 1.3 am Dienstag ausgeliefert ([Release Notes](https://example.com/releases/1.3))\n- Build-Zeit von 6 auf 2 Minuten gesenkt\n- 2 offene Bugs, beide mit Fix im Review\n\n| Bereich | Stand |\n|---|---|\n| Release 1.3 | ausgeliefert |\n| Build-Zeit | 2 min (vorher 6) |\n| Offene Bugs | 2, Fixes im Review |\n\nNächste Woche: Release 1.4, siehe `CHANGELOG.md`.') },
  ])

  const agents: PaseoAgent[] = [
    // The agents list carries `via` like the backend's (transcript = the chat started it).
    { ...chip('demo-agent-fix', 'Fix Astro build', 'running'), via: 'transcript', known: true, goal: L('Fix the landing page build', 'Landingpage-Build reparieren'), cwd: '~/projects/landing', model: 'claude', deepLink: null },
    { ...chip('demo-agent-lh', 'Lighthouse check', 'finished'), via: 'manual', known: true, cwd: '~/projects/landing', deepLink: null },
    { ...chip('demo-agent-smoke', 'Staging smoke test', 'running'), via: 'transcript', known: true, cwd: '~/projects/landing', deepLink: null },
  ]
  const timelines = new Map<string, PaseoItem[]>()
  timelines.set('demo-agent-fix', [
    { role: 'user', ts: T - 1500, text: L('Fix the landing page build.', 'Repariere den Build der Landingpage.') },
    { role: 'tool', ts: T - 1400, toolName: 'Bash', summary: 'npm install', text: 'added 1 package in 4.2s', status: 'completed' },
    { role: 'todo', ts: T - 1300, todos: [{ text: L('Install the adapter', 'Adapter installieren'), done: true }, { text: L('Check the build', 'Build prüfen'), done: false }] },
    { role: 'assistant', ts: T - 1200, text: L('The adapter is installed and the build works again.', 'Der Adapter ist installiert, der Build läuft wieder.') },
  ])

  const open: OpenItem[] = [
    { key: 'demo-o1', source: 'hermes', kind: 'approval', sessionId: 'demo-site', title: sessions[0].title, at: T - 40, prompt: approval },
    { key: 'demo-o2', source: 'hermes', kind: 'clarify', sessionId: 'demo-release', title: sessions[1].title, at: T - 90, prompt: clarify },
    {
      key: 'demo-o3', source: 'paseo', kind: 'permission', sessionId: 'demo-site', title: sessions[0].title, at: T - 200, canRespond: true,
      agent: { id: 'demo-agent-fix', title: 'Fix Astro build', account: null, cwd: '~/projects/landing', deepLink: null },
      permission: { id: 'demo-perm', kind: 'tool', name: 'Bash', title: 'Bash: git push', description: L('Pushes the fix to the feature branch.', 'Pusht den Fix auf den Feature-Branch.'), command: 'git push origin fix/astro-adapter', actions: null },
    },
  ]
  const items: InboxItem[] = [
    { id: 'demo-i1', kind: 'done', source: 'hermes', sessionId: 'demo-weekly', title: sessions[4].title, text: L('The summary is in the thread.', 'Bericht steht im Thread.'), at: T - 1800, read: false },
    { id: 'demo-i2', kind: 'paseo-done', source: 'paseo', sessionId: 'demo-site', title: sessions[0].title, agentTitle: 'Lighthouse check', agentId: 'demo-agent-lh', text: L('Performance 98, accessibility 100.', 'Performance 98, Barrierefreiheit 100.'), at: T - 2400, read: false },
    { id: 'demo-i3', kind: 'error', source: 'hermes', sessionId: 'demo-invoices', title: sessions[6].title, text: L('Mail API: quota exceeded', 'Mail-API: Kontingent erschöpft'), at: T - 5000, read: true },
  ]
  items.push(...automationItems(T))
  items.sort((a, b) => b.at - a.at)
  return { sessions: new Map(sessions.map((x) => [x.id, x])), messages, open, items, agents, timelines }
}

/** Automation entries (backend: server/src/automations.mjs, server/src/notify.mjs), folded into groups by the inbox. */
function automationItems(T: number): InboxItem[] {
  const DAY = 86400
  const auto = (id: string, source: InboxItem['source'], group: string, at: number, p: Partial<InboxItem>): InboxItem =>
    ({ id, kind: 'automation', source, group, status: 'ok', sessionId: null, title: null, text: '', at, read: true, ...p })
  const report = (day: string, issues: number, build: string) => L(
    `## Daily report, ${day}\n\n- **${issues} new issues**, 2 closed\n- Build on \`main\`: ${build}\n- Nightly backup: ok (4.2 GB)\n\n| Service | Uptime | p95 |\n|---|---|---|\n| api | 100 % | 180 ms |\n| web | 99.9 % | 240 ms |\n\nNothing needs you today.`,
    `## Tagesbericht, ${day}\n\n- **${issues} neue Issues**, 2 geschlossen\n- Build auf \`main\`: ${build}\n- Nächtliches Backup: ok (4,2 GB)\n\n| Dienst | Verfügbarkeit | p95 |\n|---|---|---|\n| api | 100 % | 180 ms |\n| web | 99,9 % | 240 ms |\n\nHeute braucht nichts dich.`)
  const green = L('green', 'grün')
  return [
    // cron "daily-report": an agent job, its newest run has a chat (demo-daily).
    auto('cron:job-daily:run-3', 'cron', 'daily-report', T - 1500, {
      sessionId: 'demo-daily', read: false, jobId: 'job-daily',
      title: L('Daily report: 3 new issues, build green', 'Tagesbericht: 3 neue Issues, Build grün'),
      text: L('Daily report – 3 new issues, 2 closed, build on main green, nightly backup ok', 'Tagesbericht – 3 neue Issues, 2 geschlossen, Build auf main grün, Backup ok'),
      body: report(L('today', 'heute'), 3, green),
    }),
    auto('cron:job-daily:run-2', 'cron', 'daily-report', T - 1500 - DAY, {
      jobId: 'job-daily', title: L('Daily report: 1 new issue, build green', 'Tagesbericht: 1 neues Issue, Build grün'),
      text: L('Daily report – 1 new issue, 2 closed, build on main green', 'Tagesbericht – 1 neues Issue, 2 geschlossen, Build auf main grün'),
      body: report(L('yesterday', 'gestern'), 1, green),
    }),
    auto('cron:job-daily:run-1', 'cron', 'daily-report', T - 1500 - 2 * DAY, {
      jobId: 'job-daily', title: L('Daily report: 5 new issues, build red', 'Tagesbericht: 5 neue Issues, Build rot'),
      text: L('Daily report – 5 new issues, build on main red (flaky test)', 'Tagesbericht – 5 neue Issues, Build auf main rot (wackliger Test)'),
      body: report(L('two days ago', 'vorgestern'), 5, L('red, a flaky test', 'rot, ein wackliger Test')),
    }),
    // cron "disk-alert": a script without an agent (no chat); the same failure three times, folded.
    auto('cron:job-disk:run-7', 'cron', 'disk-alert', T - 420, {
      status: 'error', repeat: 3, read: false, jobId: 'job-disk',
      title: L('Run failed: /var is 93 % full', 'Lauf fehlgeschlagen: /var zu 93 % voll'),
      text: L('check-disk.sh exited with code 1: /var is 93 % full (limit 90 %)', 'check-disk.sh endete mit Code 1: /var zu 93 % voll (Grenze 90 %)'),
      body: L(
        '## Error\n\n`check-disk.sh` exited with code 1.\n\n```\nFilesystem  Size  Used  Avail  Use%  Mounted on\n/dev/sda1    40G   37G   2.8G   93%  /var\n```\n\nLargest folders: `/var/log/journal` (11 GB), `/var/lib/docker` (9 GB).',
        '## Fehler\n\n`check-disk.sh` endete mit Code 1.\n\n```\nFilesystem  Size  Used  Avail  Use%  Mounted on\n/dev/sda1    40G   37G   2.8G   93%  /var\n```\n\nGrößte Ordner: `/var/log/journal` (11 GB), `/var/lib/docker` (9 GB).'),
    }),
    // cron "backup-check": Hermes blocked the run before it started.
    auto('cron:job-backup:run-4', 'cron', 'backup-check', T - 3 * 3600, {
      status: 'error', jobId: 'job-backup',
      title: L('BLOCKED (configuration): BACKUP_TARGET is not set', 'BLOCKED (configuration): BACKUP_TARGET ist nicht gesetzt'),
      text: L('The job needs BACKUP_TARGET in its environment; the run was not started.', 'Der Job braucht BACKUP_TARGET in seiner Umgebung; der Lauf wurde nicht gestartet.'),
      body: L(
        'The run was **not started**: the job needs `BACKUP_TARGET` in its environment.\n\nSet it in the job\'s configuration, then run it again:\n\n```bash\nhermes cron run backup-check\n```',
        'Der Lauf wurde **nicht gestartet**: Der Job braucht `BACKUP_TARGET` in seiner Umgebung.\n\nIn der Konfiguration des Jobs setzen und neu starten:\n\n```bash\nhermes cron run backup-check\n```'),
    }),
    // webhook "ci-pipeline": a run in the landing page chat.
    auto('webhook:ci-pipeline:run-482', 'webhook', 'ci-pipeline', T - 2 * 3600, {
      sessionId: 'demo-site',
      title: L('Pipeline #482 passed on main', 'Pipeline #482 auf main erfolgreich'),
      text: L('All 4 stages passed in 3 min 12 s; preview deployed.', 'Alle 4 Stufen in 3 min 12 s bestanden; Preview deployt.'),
      body: L(
        '**Pipeline #482** on `main` passed.\n\n1. Lint – 18 s\n2. Unit tests – 1 min 40 s (212 passed)\n3. Build – 52 s\n4. Preview deploy – 22 s\n\nThe preview is up; nothing failed.',
        '**Pipeline #482** auf `main` erfolgreich.\n\n1. Lint – 18 s\n2. Unit-Tests – 1 min 40 s (212 bestanden)\n3. Build – 52 s\n4. Preview-Deploy – 22 s\n\nDie Preview steht; nichts ist fehlgeschlagen.'),
    }),
    // notify "deploy": messages a deploy script sent (hermes-ui notify), one of them with level error and a link.
    auto('notify:3f6c1e2a-demo-deploy-2', 'notify', 'deploy', T - 240, {
      status: 'error', level: 'error', read: false, link: 'https://example.com/deploys/1042',
      title: L('Deploy failed: health check timed out', 'Deploy fehlgeschlagen: Health-Check abgelaufen'),
      text: L('web 1.4.0 – /healthz did not answer within 60 s, rolled back to 1.3.2', 'web 1.4.0 – /healthz antwortete nicht in 60 s, zurück auf 1.3.2'),
      body: L(
        'The health check of **web 1.4.0** did not answer within 60 s.\n\n- Rolled back to `1.3.2`\n- Logs: `deploy-1042.log`',
        'Der Health-Check von **web 1.4.0** antwortete nicht in 60 s.\n\n- Zurückgerollt auf `1.3.2`\n- Logs: `deploy-1042.log`'),
    }),
    auto('notify:9a41d7b0-demo-deploy-1', 'notify', 'deploy', T - 5400, {
      level: 'info',
      title: L('Deploy finished: api 2.8.1', 'Deploy fertig: api 2.8.1'),
      text: L('Rolled out to 3 of 3 hosts in 48 s', 'Auf 3 von 3 Hosts ausgerollt in 48 s'),
      body: L('Rolled out **api 2.8.1** to 3 of 3 hosts in 48 s.', '**api 2.8.1** auf 3 von 3 Hosts ausgerollt in 48 s.'),
    }),
  ]
}

/** GET /api/models of the demo: two signed-in providers, one model rate-limited for the next hour. */
function demoModels(): ModelOptions {
  const inAnHour = new Date(Math.ceil((Date.now() + 3600_000) / 60_000) * 60_000).toISOString()
  return {
    current: { model: 'claude-opus-5-5', provider: 'anthropic' },
    providers: [
      { slug: 'anthropic', name: 'Anthropic', models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'] },
      { slug: 'openrouter', name: 'OpenRouter', models: ['google/gemini-2.5-pro', 'openai/gpt-5'], limited: { 'openai/gpt-5': inAnHour } },
    ],
  }
}

// ---------- the stand-in backend ----------
type Json = Record<string, unknown>
const reply = (status: number, body: unknown) => {
  const text = JSON.stringify(body)
  return { status, ok: status >= 200 && status < 300, text: async () => text, cancel() {} }
}

// ---------- Chat tab (ADR 0022): short questions, each its own session, never on the board ----------
function addQuick(d: Data) {
  const T = now()
  const today = new Date()
  const at = (daysAgo: number, h: number, m: number) => Math.floor(new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysAgo, h, m).getTime() / 1000)
  // Fixed clock times (yesterday evening, this morning), but never in the future on an early morning.
  const past = (ts: number, fallback: number) => (ts < T - 120 ? ts : fallback)
  const q = (id: string, title: string, ts: number, msgs: [ThreadMessage['role'], string, number][], p: Partial<Session> = {}) => {
    const last = msgs.at(-1)![2]
    d.sessions.set(id, {
      id, title, source: 'chat', system: false, column: 'waiting', autoColumn: 'waiting', override: false, running: false, activity: '',
      initialPrompt: msgs[0][1], createdAt: ts, updatedAt: last, messageCount: msgs.length, test: false, pending: [], paseo: [], paseoNote: '', quick: true, ...p,
    })
    d.messages.set(id, msgs.map(([role, text, t], i) => ({ id: 9000 + i, role, text, ts: t, attachments: [] })))
  }
  const y = past(at(1, 18, 12), T - 86400)
  q('demo-q-tokio', L('Time in Tokyo and Sydney', 'Uhrzeit in Tokio und Sydney'), y, [
    ['user', L('What time is it in Tokyo right now?', 'Wie spät ist es gerade in Tokio?'), y],
    ['assistant', L('It is **02:12** in Tokyo (JST, UTC+9), tomorrow already.', 'In Tokio ist es **02:12** (JST, UTC+9), dort ist schon morgen.'), y + 6],
    ['user', L('And in Sydney?', 'Und in Sydney?'), y + 40],
    ['assistant', L('**04:12** in Sydney (AEDT, UTC+11).', 'In Sydney ist es **04:12** (AEDT, UTC+11).'), y + 44],
  ])
  const a = past(at(0, 8, 47), T - 7200)
  q('demo-q-regex', L('Regex for a German postcode', 'Regex für eine deutsche PLZ'), a, [
    ['user', L('Regex for a German postcode?', 'Regex für eine deutsche Postleitzahl?'), a],
    ['assistant', L('Five digits:\n\n```\n^\\d{5}$\n```\n\nIf you also want to rule out 00xxx: `^(?!00)\\d{5}$`.', 'Fünf Ziffern:\n\n```\n^\\d{5}$\n```\n\nWenn 00xxx ausgeschlossen sein soll: `^(?!00)\\d{5}$`.'), a + 5],
  ])
  const b = past(at(0, 9, 31), T - 2400)
  q('demo-q-branch', L('Rename a Git branch', 'Git-Branch umbenennen'), b, [
    ['user', L('How do I rename a git branch locally and on the remote?', 'Wie benenne ich einen Git-Branch lokal und auf dem Remote um?'), b],
    ['assistant', L('```bash\ngit branch -m old new\ngit push origin -u new\ngit push origin --delete old\n```', '```bash\ngit branch -m alt neu\ngit push origin -u neu\ngit push origin --delete alt\n```'), b + 8],
    ['user', L('Do open pull requests move along?', 'Ziehen offene Pull Requests mit um?'), b + 90],
    ['assistant', L('On GitHub, yes: when you rename the branch there (Settings → Branches), open PRs are retargeted. A push of a new name does not do that.', 'Auf GitHub ja, wenn du den Branch dort umbenennst (Settings → Branches); offene PRs werden umgehängt. Ein Push unter neuem Namen macht das nicht.'), b + 97],
    ['user', L('Thanks!', 'Danke!'), b + 120],
  ])
  const c = T - 25
  q('demo-q-summary', L('Summarise the release notes', 'Release Notes zusammenfassen'), c, [
    ['user', L('Summarise the release notes of Node 24 in three bullet points.', 'Fasse die Release Notes von Node 24 in drei Stichpunkten zusammen.'), c],
  ], { column: 'doing', autoColumn: 'doing', running: true, activity: L('Reading the release notes …', 'Liest die Release Notes …') })
}

const quickItem = (s: Session, messages: ThreadMessage[]): QuickChat => {
  const sum = threadSummary(messages)
  return { ...s, quick: true, message: { text: sum.message?.text ?? s.initialPrompt, ts: sum.message?.ts ?? s.createdAt, attachments: sum.message?.attachments ?? [] }, replies: sum.replies, lastReplyAt: sum.lastReplyAt, participants: sum.participants }
}

const REPLIES = [
  L('Sure. I am on it: first I look at what is there, then I make the change and check it.\n\n- Read the relevant files\n- Make the change\n- Run the tests\n\nThis is the **demo mode**: with your own backend, Hermes Agent answers here.',
    'Klar, ich kümmere mich darum: Erst schaue ich mir an, was da ist, dann ändere ich es und prüfe es.\n\n- Relevante Dateien lesen\n- Änderung machen\n- Tests laufen lassen\n\nDas ist der **Demo-Modus**: Mit deinem eigenen Backend antwortet hier Hermes Agent.'),
]

/** A long conversation for performance measurements and paging: markdown, code, lists, tool calls; and a long Chat-tab thread. */
function addLongThread(d: Data, n: number) {
  const T = now()
  const id = 'demo-long'
  const blocks = [
    L('Here is the plan for this step:\n\n1. Read the config\n2. Change the **retry policy**\n3. Run the tests\n\n```ts\nexport const retry = { attempts: 5, backoffMs: 250 }\n```', 'Hier der Plan für diesen Schritt:\n\n1. Config lesen\n2. **Retry-Policy** ändern\n3. Tests laufen lassen\n\n```ts\nexport const retry = { attempts: 5, backoffMs: 250 }\n```'),
    L('Done. The tests pass (128 of 128). Next I look at the logging, which still writes every request twice.', 'Erledigt. Die Tests laufen durch (128 von 128). Als Nächstes schaue ich mir das Logging an, das jede Anfrage noch doppelt schreibt.'),
    L('| Check | Result |\n|---|---|\n| Lint | ok |\n| Types | ok |\n| Unit tests | 128 / 128 |', '| Prüfung | Ergebnis |\n|---|---|\n| Lint | ok |\n| Typen | ok |\n| Unit-Tests | 128 / 128 |'),
  ]
  const list: ThreadMessage[] = []
  for (let i = 0; i < n; i++) {
    const ts = T - (n - i) * 60
    const k = i % 5
    if (k === 0) list.push({ id: i + 1, role: 'user', ts, text: L(`Step ${i / 5 + 1}: please continue with the next part.`, `Schritt ${i / 5 + 1}: bitte mit dem nächsten Teil weitermachen.`) })
    else if (k === 1 || k === 3) list.push({ id: i + 1, role: 'tool', ts, toolName: k === 1 ? 'terminal' : 'read_file', summary: k === 1 ? 'npm test' : 'src/retry.ts', text: k === 1 ? '$ npm test\n128 passing' : '' })
    else list.push({ id: i + 1, role: 'assistant', ts, text: blocks[i % blocks.length] })
  }
  d.messages.set(id, list)
  d.sessions.set(id, {
    id, title: L(`Long thread (${n} messages)`, `Langer Thread (${n} Nachrichten)`), source: 'desktop', system: false, column: 'waiting', autoColumn: 'waiting', override: false, running: false,
    activity: '', initialPrompt: '', createdAt: T - n * 60, updatedAt: T - 5, messageCount: n, test: false, pending: [], paseo: [], paseoNote: '',
  })
  // The same length in the Chat tab (ADR 0022): one message, n - 1 replies in its thread.
  const q = 'demo-q-long'
  const question = L('Walk me through the release checklist, one point at a time.', 'Geh mit mir die Release-Checkliste durch, Punkt für Punkt.')
  d.messages.set(q, Array.from({ length: n }, (_, i): ThreadMessage => ({
    id: 20000 + i, role: i % 2 ? 'assistant' : 'user', ts: T - (n - i) * 60, attachments: [],
    text: i === 0 ? question : i % 2 ? L(`Point ${(i + 1) / 2}: done, the next one is ready.`, `Punkt ${(i + 1) / 2}: erledigt, der nächste steht bereit.`) : L('Next, please.', 'Weiter, bitte.'),
  })))
  d.sessions.set(q, {
    id: q, title: L('Release checklist', 'Release-Checkliste'), source: 'chat', system: false, column: 'waiting', autoColumn: 'waiting', override: false, running: false,
    activity: '', initialPrompt: question, createdAt: T - n * 60, updatedAt: T - 60, messageCount: n, test: false, pending: [], paseo: [], paseoNote: '', quick: true,
  })
}

/**
 * Chats blocked by a usage limit (/demo?limits=1): a Paseo agent (archived, no successor yet) waiting for its
 * account's reset, Hermes itself out of model credentials, and one whose account is free again (resuming).
 */
function addLimits(d: Data) {
  const T = now()
  const msg = 'You\'ve hit your limit · resets 3pm (Europe/Berlin)'
  const agent = (id: string, title: string, account: string, archived = true): PaseoChip => ({
    id, title, state: archived ? 'archived' : 'error', status: 'error', rel: 'created', account, kind: 'claude', archived, pendingCount: 0,
    createdAt: new Date((T - 2400) * 1000).toISOString(), updatedAt: new Date((T - 90) * 1000).toISOString(),
  })
  const base = { source: 'kanban', system: false, column: 'doing' as const, autoColumn: 'waiting' as const, override: false, running: true, createdAt: T - 3000, updatedAt: T - 90, messageCount: 6, test: false, pending: [], initialPrompt: '' }
  const reset = T + 2 * 3600 + 10 * 60
  const paseo: Session = {
    ...base, id: 'demo-limit-paseo', title: L('Refactor the billing module', 'Billing-Modul refaktorieren'), updatedAt: T - 300,
    activity: '', paseo: [agent('demo-agent-limit-1', 'Refactor billing', 'Bot-03')], paseoNote: L('Usage limit reached: "Refactor billing" continues once an account is free', 'Limit erreicht: „Refactor billing“ geht weiter, sobald ein Account frei ist'),
    limit: { state: 'limited', source: 'paseo', agentId: 'demo-agent-limit-1', agentTitle: 'Refactor billing', account: 'Bot-03', since: T - 300, resetAt: reset, text: msg },
  }
  const hermes: Session = {
    ...base, id: 'demo-limit-hermes', title: L('Summarise the open pull requests', 'Offene Pull Requests zusammenfassen'), updatedAt: T - 120,
    activity: '', paseo: [], paseoNote: L('Usage limit reached: "Hermes" continues once an account is free', 'Limit erreicht: „Hermes“ geht weiter, sobald ein Account frei ist'),
    limit: { state: 'limited', source: 'hermes', agentId: null, agentTitle: 'Hermes', account: null, since: T - 120, resetAt: T + 40 * 60, text: 'Rate limited: resets in 40m' },
  }
  const resuming: Session = {
    ...base, id: 'demo-limit-resume', title: L('Migrate the API tests to the new client', 'API-Tests auf den neuen Client umstellen'),
    activity: '', paseo: [agent('demo-agent-limit-2', 'Migrate API tests', 'Bot-01', false)], paseoNote: L('Usage limit over: "Migrate API tests" continues', 'Limit vorbei: „Migrate API tests“ geht weiter'),
    limit: { state: 'resuming', source: 'paseo', agentId: 'demo-agent-limit-2', agentTitle: 'Migrate API tests', account: 'Bot-01', since: T - 5 * 3600, resetAt: null, text: msg },
  }
  for (const s of [paseo, hermes, resuming]) {
    d.sessions.set(s.id, s)
    const msgs: ThreadMessage[] = [{ id: 1, role: 'user', ts: T - 3000, text: s.title }]
    if (s.paseo.length) {
      msgs.push(
        { id: 2, role: 'paseo', ts: T - 2400, text: '', paseo: { action: 'create', ref: s.paseo[0].id, agentId: s.paseo[0].id, title: s.paseo[0].title, account: s.paseo[0].account } },
        { id: 3, role: 'assistant', ts: T - 2300, text: L('A coding agent is on it. I will report back when it is done.', 'Ein Coding-Agent ist dran. Ich melde mich, sobald er fertig ist.') },
      )
    } else msgs.push({ id: 2, role: 'assistant', ts: T - 120, text: L('Looking at the open pull requests …', 'Ich sehe mir die offenen Pull Requests an …') })
    d.messages.set(s.id, msgs)
  }
}

/** A big board: n finished chats in Done (performance measurements, /demo?board=250). */
function addBoard(d: Data, n: number) {
  const T = now()
  const topics = [L('Update the dependencies', 'Abhängigkeiten aktualisieren'), L('Answer the support ticket', 'Support-Ticket beantworten'), L('Write the release notes', 'Release Notes schreiben'), L('Check the nightly backup', 'Nächtliches Backup prüfen'), L('Tidy up the issue tracker', 'Issue-Tracker aufräumen')]
  for (let i = 0; i < n; i++) {
    const id = `demo-board-${i + 1}`
    d.sessions.set(id, {
      id, title: `${topics[i % topics.length]} #${i + 1}`, source: i % 3 ? 'kanban' : 'cli', system: false, column: 'done', autoColumn: 'done', override: false, running: false,
      activity: L('💬 Done', '💬 Fertig'), initialPrompt: topics[i % topics.length], createdAt: T - 90000 - i * 600, updatedAt: T - 86400 - i * 600, messageCount: 2 + (i % 9), test: false, pending: [], paseo: [], paseoNote: '',
    })
  }
}

/**
 * For the UI tests (e2e/), in demo mode only: every request the app made (`GET /api/…`), and `hold`, a
 * promise older thread pages wait for (to look at the view right before a page lands).
 */
type DemoProbe = { requests: string[]; hold: Promise<unknown> | null }
const probe = (): DemoProbe => ((globalThis as { __hkDemo?: DemoProbe }).__hkDemo ??= { requests: [], hold: null })

export class DemoBackend implements Backend {
  readonly gateway = { endpointId: 'demo' }
  readonly endpointId = 'demo'
  private data: Data
  private listeners = new Set<(event: string, data: string) => void>()
  private timers = new Set<ReturnType<typeof setTimeout>>()
  private nextId = 1000
  /** The Skills & MCPs tab's sample data (demo-library.ts). */
  private library = new DemoLibrary((event, data) => this.emit(event, data))

  private plugins: DemoPlugins
  /** Projects and labels (ADR 0024): two labels, two projects; switching only changes the active one. */
  private labels: Label[] = [
    { id: DEFAULT_LABEL, name: 'Default', color: 'gray', path: null, isDefault: true },
    { id: 'p_work', name: L('Work', 'Arbeit'), color: 'blue', path: '~/hermes-projects/default/work', isDefault: false },
    { id: 'p_home', name: L('Home', 'Privat'), color: 'green', path: '~/hermes-projects/default/home', isDefault: false },
  ]
  private projects: ProjectProfile[] = [
    { name: 'default', label: 'Hermes', description: '', isDefault: true, active: true, hasAvatar: false, bereich: GENERAL_BEREICH },
    { name: 'research', label: L('Research', 'Recherche'), description: L('Reads papers and sources', 'Liest Paper und Quellen'), isDefault: false, active: false, hasAvatar: false, bereich: GENERAL_BEREICH },
    { name: 'client-x', label: 'client-x', description: L('A client agent with its own soul', 'Ein Kundenagent mit eigener Persönlichkeit'), isDefault: false, active: false, hasAvatar: false, bereich: 'sec-work' },
  ]
  /** Bereiche and agents (ADR 0025): Allgemein with two agents, Arbeit with one; a demo routine and group chat. */
  private bereiche = [{ id: GENERAL_BEREICH, name: L('General', 'Allgemein') }, { id: 'sec-work', name: L('Work', 'Arbeit') }]
  private activeBereich = GENERAL_BEREICH
  private routines: Record<string, Routine[]> = { default: [{ job_id: 'job_demo', name: L('Morning plan', 'Morgenplan'), schedule: '0 8 * * *', prompt_preview: L('Plan my day from calendar and inbox', 'Plane meinen Tag aus Kalender und Posteingang'), enabled: true, deliver: 'bot-chat' }] }
  private rooms: { room: GroupRoom; events: GroupEvent[] }[] = [{
    room: { room_id: 'room-demo', name: L('Weekly review', 'Wochenrückblick'), latest_seq: 2, updated_at: now(), members: [{ member_id: 'default', profile: 'default', handle: 'default', display_name: 'Hermes' }, { member_id: 'research', profile: 'research', handle: 'research', display_name: L('Research', 'Recherche') }] },
    events: [
      { seq: 1, event_id: 'e1', kind: 'message.user', actor: { kind: 'user', id: 'user' }, payload: { text: L('@all what did we finish this week?', '@all was haben wir diese Woche geschafft?') }, created_at: now() - 600 },
      { seq: 2, event_id: 'e2', kind: 'message.member', actor: { kind: 'member', id: 'research', profile: 'research' }, payload: { text: L('Three summaries are done, the fourth is waiting for your notes.', 'Drei Zusammenfassungen sind fertig, die vierte wartet auf deine Notizen.') }, created_at: now() - 590 },
    ],
  }]
  private agentsOfBereich() { return this.projects.filter((p) => p.bereich === this.activeBereich).map((p) => p.name) }
  private agentOf(s: Session) {
    const agents = this.agentsOfBereich()
    return s.agent && agents.includes(s.agent) ? s.agent : agents[[...s.id].reduce((a, c) => a + c.charCodeAt(0), 0) % agents.length]
  }
  /** Every third demo chat is Work, every third Home (by id, so it stays put). */
  private labelOf(s: Session) {
    if (s.label) return s.label
    const n = [...s.id].reduce((a, c) => a + c.charCodeAt(0), 0) % 3
    return n === 1 ? 'p_work' : n === 2 ? 'p_home' : DEFAULT_LABEL
  }
  private labelList() { return { supported: true, labels: this.labels, profile: this.projects.find((p) => p.active)!.name, bereich: this.activeBereich } }

  /**
   * `longThread`: adds a chat with that many messages (/demo?long=450); `board`: that many chats in Done (/demo?board=250);
   * `limits`: chats blocked by a usage limit (a Paseo agent, Hermes itself) and one being continued (/demo?limits=1);
   * `plugins: false`: no plugins (/demo?plugins=off), the home screen as without the plugin host; `enable`: plugins to
   * switch on that the demo leaves off (/demo?enable=example).
   */
  /** `models: false`: GET /api/models answers 503 like a backend whose gateway is offline (no model picker). */
  private models: boolean

  constructor(opts: { longThread?: number; board?: number; limits?: boolean; plugins?: boolean; enable?: string[]; quick?: boolean; models?: boolean } = {}) {
    this.data = build()
    this.models = opts.models !== false
    if (opts.quick !== false) addQuick(this.data)
    if (opts.limits) addLimits(this.data)
    if (opts.longThread) addLongThread(this.data, opts.longThread)
    if (opts.board) addBoard(this.data, opts.board)
    this.plugins = createDemoPlugins({
      on: opts.plugins !== false,
      enable: opts.enable,
      emit: (event, data) => this.emit(event, data),
      addInbox: (item) => { this.data.items.unshift(item); this.emit('inbox-item', item); this.emitInbox() },
      startChat: (title, text) => this.startChat(title, text),
    })
  }

  /** A chat a plugin prefilled ("open as chat"): a draft in New Task, like POST /api/sessions with draft. */
  private startChat(title: string | undefined, text: string) {
    const id = `demo-new-${this.nextId++}`
    const session: Session = {
      ...[...this.data.sessions.values()][0], id, title: title || text.slice(0, 60), source: 'kanban', column: 'new', autoColumn: 'new',
      running: false, draft: true, activity: '', initialPrompt: text, createdAt: now(), updatedAt: now(), messageCount: 1, pending: [], paseo: [], override: false,
    }
    this.data.sessions.set(id, session)
    this.data.messages.set(id, [{ id: this.nextId++, role: 'user', ts: now(), text }])
    this.emit('session', session)
    return id
  }

  connectionInfo() { return { kind: 'direct' as const, paths: [{ kind: 'demo', addr: 'demo', selected: true, rttMs: 0 }] } }
  relayProblem() { return null }

  close() { this.timers.forEach(clearTimeout); this.timers.clear(); this.listeners.clear() }

  events(_path: string, onEvent: (event: string, data: string) => void, onState?: (open: boolean) => void) {
    this.listeners.add(onEvent)
    setTimeout(() => { onState?.(true); onEvent('gateway', JSON.stringify({ connected: true })) }, 0)
    return () => { this.listeners.delete(onEvent) }
  }

  /** Web: the sample image as a data URL (no file system). */
  mediaUrl(path: string) {
    const file = demoFileUrl(path)
    if (file) return file
    if (path !== DEMO_IMAGE) throw new Error('not found')
    return DEMO_IMAGE_URI
  }

  async download(path: string, fileUri: string) {
    let bytes = demoFileBytes(path)
    if (!bytes) {
      if (path !== DEMO_IMAGE) return { status: 404 }
      const bin = atob(DEMO_IMAGE_URI.slice(DEMO_IMAGE_URI.indexOf(',') + 1))
      bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    }
    const file = new File(fileUri)
    if (file.exists) file.delete()
    file.create()
    file.write(bytes)
    return { status: 200 }
  }

  async fetch(path: string, init: { method?: string; json?: unknown } = {}) {
    await new Promise((r) => setTimeout(r, 120)) // a little latency, like a real connection
    const method = init.method || (init.json !== undefined ? 'POST' : 'GET')
    const body = (init.json || {}) as Json
    const [p, query = ''] = path.split('?')
    const params = new URLSearchParams(query)
    const d = this.data
    probe().requests.push(`${method} ${path}`)
    let m: RegExpMatchArray | null

    const lib = this.library.handle(p, method, body, params)
    if (lib) return reply(lib.status, lib.body)
    if (p === '/api/plugins' || p.startsWith('/api/plugins/')) {
      const r = await this.plugins.handle(method, p, init.json ?? null, params)
      return reply(r.status, r.body)
    }
    const fileText = demoFileText(path)
    if (fileText) return reply(fileText.status, fileText.body)
    if (p === '/api/sessions' && method === 'GET') {
      const only = params.get('labels')?.split(',')
      const agents = params.get('agents')?.split(',')
      const sessions = [...d.sessions.values()].filter((s) => !s.quick).map((s) => ({ ...s, label: this.labelOf(s), agent: this.agentOf(s) }))
        .filter((s) => (!only || only.includes(s.label)) && (!agents || agents.includes(s.agent)))
      return reply(200, { sessions, gateway: true })
    }
    if (p === '/api/labels' && method === 'GET') {
      const counts: Record<string, number> = {}
      for (const s of d.sessions.values()) if (!s.quick) counts[this.labelOf(s)] = (counts[this.labelOf(s)] || 0) + 1
      return reply(200, { ...this.labelList(), counts })
    }
    if (p === '/api/labels' && method === 'POST') {
      const name = String(body.name || '').trim()
      if (!name || this.labels.some((l) => l.name.toLowerCase() === name.toLowerCase())) return reply(400, { error: L('A label with this name exists', 'Ein Label mit diesem Namen gibt es schon') })
      const label: Label = { id: `p_${this.nextId++}`, name, color: isLabelColor(body.color) ? body.color : 'gray', path: `~/hermes-projects/default/${name.toLowerCase()}`, isDefault: false }
      this.labels.push(label)
      this.emit('labels', this.labelList())
      return reply(200, { label })
    }
    if ((m = p.match(/^\/api\/labels\/([^/]+)$/))) {
      const id = decodeURIComponent(m[1])
      const label = this.labels.find((l) => l.id === id)
      if (!label || label.isDefault) return reply(label ? 400 : 404, { error: 'Default cannot be changed' })
      if (method === 'DELETE') {
        this.labels = this.labels.filter((l) => l !== label)
        for (const s of d.sessions.values()) if (this.labelOf(s) === id) s.label = DEFAULT_LABEL
      } else Object.assign(label, { ...(body.name ? { name: String(body.name) } : {}), ...(isLabelColor(body.color) ? { color: body.color } : {}) })
      this.emit('labels', this.labelList())
      return reply(200, method === 'DELETE' ? { ok: true } : { label })
    }
    if (p === '/api/profiles' && method === 'GET') return reply(200, { supported: true, active: this.labelList().profile, bereich: this.activeBereich, profiles: this.projects })
    if (p === '/api/bereiche' && method === 'GET') {
      const bereiche = this.bereiche.map((b) => { const agents = this.projects.filter((x) => x.bereich === b.id).map((x) => x.name); return { ...b, agents, lead: agents[0] ?? null } })
      return reply(200, { active: this.activeBereich, bereiche })
    }
    if (p === '/api/bereiche' && method === 'POST') {
      const b = { id: `sec-${this.nextId++}`, name: String(body.name || '').trim() }
      this.bereiche.push(b)
      this.emit('profiles', {})
      return reply(200, { bereich: { ...b, agents: [], lead: null } })
    }
    if (p === '/api/bereiche/active' && method === 'POST') {
      this.activeBereich = String(body.id || GENERAL_BEREICH)
      const lead = this.agentsOfBereich()[0]
      for (const x of this.projects) x.active = x.name === lead
      this.emit('profile', { active: lead, bereich: this.activeBereich })
      return reply(200, { active: this.activeBereich })
    }
    if ((m = p.match(/^\/api\/bereiche\/([^/]+)$/))) {
      const id = decodeURIComponent(m[1])
      if (method === 'DELETE') { this.bereiche = this.bereiche.filter((b) => b.id !== id || b.id === GENERAL_BEREICH); for (const x of this.projects) if (x.bereich === id) x.bereich = GENERAL_BEREICH }
      else { const b = this.bereiche.find((x) => x.id === id); if (b && body.name) b.name = String(body.name) }
      this.emit('profiles', {})
      return reply(200, { ok: true })
    }
    if (p === '/api/usage' && method === 'GET') {
      const at = (h: number) => new Date(Date.now() + h * 3600_000).toISOString()
      const win = (id: string, kind: string, usedPct: number, h: number) => ({ id, kind, usedPct, resetsAt: at(h) })
      return reply(200, { paseo: true, accounts: [
        { key: 'paseo:bot-01', source: 'paseo', label: 'Claude (Bot-01)', active: true, windows: [win('five_hour', 'session', 64, 2), win('weekly', 'week', 38, 80)] },
        { key: 'paseo:bot-02', source: 'paseo', label: 'Claude (Bot-02)', windows: [win('five_hour', 'session', 100, 1), win('weekly', 'week', 91, 30)] },
        { key: 'hermes:default:c1', source: 'hermes', label: 'Claude Max', profile: 'default', windows: [win('five_hour', 'session', 12, 4), win('seven_day', 'week', 47, 100), win('seven_day_opus', 'opus', 20, 100)] },
      ] })
    }
    if (p === '/api/agents' && method === 'GET') {
      const lead = this.agentsOfBereich()[0]
      return reply(200, { bereich: this.bereiche.find((b) => b.id === this.activeBereich), lead, agents: this.agentsOfBereich().map((name) => ({ name, connected: true, botChat: null, lead: name === lead })) })
    }
    if ((m = p.match(/^\/api\/agents\/([^/]+)\/(bot-chat|routines)(?:\/([^/]+))?$/))) {
      const agent = decodeURIComponent(m[1])
      if (m[2] === 'bot-chat') return reply(200, { id: [...d.sessions.keys()][0] })
      const jobs = (this.routines[agent] ||= [])
      if (!m[3] && method === 'GET') return reply(200, { jobs })
      if (!m[3]) { jobs.push({ job_id: `job_${this.nextId++}`, name: String(body.name || 'job'), schedule: String(body.schedule), prompt_preview: String(body.prompt).slice(0, 80), enabled: true, deliver: body.botChat ? 'bot-chat' : 'origin' }); return reply(200, { success: true }) }
      const job = jobs.find((j) => j.job_id === decodeURIComponent(m![3]))
      if (job && method === 'DELETE') jobs.splice(jobs.indexOf(job), 1)
      else if (job) job.enabled = body.action === 'resume'
      return reply(200, { success: !!job })
    }
    if (p === '/api/groups' && method === 'GET') {
      const agents = this.agentsOfBereich()
      return reply(200, { supported: true, rooms: this.rooms.map((r) => r.room).filter((r) => r.members.every((x) => agents.includes(x.profile))) })
    }
    if (p === '/api/groups' && method === 'POST') {
      const members = (body.members as string[] || []).map((a) => ({ member_id: a, profile: a, handle: a }))
      const room = { room_id: `room-${this.nextId++}`, name: String(body.name || '') || members.map((x) => x.handle).join(', '), latest_seq: 0, updated_at: now(), members }
      this.rooms.push({ room, events: [] })
      return reply(200, { room })
    }
    if ((m = p.match(/^\/api\/groups\/([^/]+)(?:\/(messages|stop))?$/))) {
      const r = this.rooms.find((x) => x.room.room_id === decodeURIComponent(m![1]))
      if (!r) return reply(404, { error: 'unknown room' })
      if (!m[2] && method === 'GET') return reply(200, { events: r.events.filter((e) => e.seq > Number(params.get('since') || 0)), latest_seq: r.room.latest_seq })
      if (m[2] === 'messages') {
        const text = String(body.text || '')
        const add = (kind: string, actor: GroupEvent['actor'], t: string) => r.events.push({ seq: ++r.room.latest_seq, event_id: `e${this.nextId++}`, kind, actor, payload: { text: t }, created_at: now() })
        add('message.user', { kind: 'user', id: 'user' }, text)
        const named = r.room.members.filter((x) => text.includes(`@${x.handle}`))
        setTimeout(() => {
          for (const x of named.length ? named : r.room.members.slice(0, 1)) add('message.member', { kind: 'member', id: x.member_id, profile: x.profile }, L('Noted, I will take care of it.', 'Notiert, ich kümmere mich darum.'))
          this.emit('groups', {})
        }, 1200)
        return reply(200, { accepted: true })
      }
      if (method === 'PATCH') r.room.name = String(body.name || r.room.name)
      if (method === 'DELETE') this.rooms = this.rooms.filter((x) => x !== r)
      return reply(200, { ok: true })
    }
    if (p === '/api/profiles' && method === 'POST') {
      const name = String(body.name || '')
      if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name) || this.projects.some((x) => x.name === name)) return reply(400, { error: L('Invalid or existing name', 'Name ungültig oder schon vergeben') })
      this.projects.push({ name, label: name, description: String(body.description || ''), isDefault: false, active: false, hasAvatar: false })
      this.emit('profiles', {})
      return reply(200, { name })
    }
    if (p === '/api/profiles/active' && method === 'POST') {
      const name = String(body.name || '')
      if (!this.projects.some((x) => x.name === name)) return reply(404, { error: 'unknown project' })
      for (const x of this.projects) x.active = x.name === name
      this.emit('profile', { active: name })
      return reply(200, { active: name })
    }
    if ((m = p.match(/^\/api\/profiles\/([^/]+)$/))) {
      const project = this.projects.find((x) => x.name === decodeURIComponent(m![1]))
      if (!project) return reply(404, { error: 'unknown project' })
      if (method === 'PATCH' && typeof body.description === 'string') project.description = body.description
      if (method === 'PATCH' && typeof body.bereich === 'string') { project.bereich = body.bereich; this.emit('profile', { active: this.labelList().profile, bereich: this.activeBereich }) }
      return reply(200, { name: project.name, description: project.description, soul: L('You are Hermes, helpful and brief.', 'Du bist Hermes, hilfsbereit und knapp.'), model: { provider: '', default: '' } })
    }
    // The Chat tab's feed: only its own sessions (ADR 0022).
    if (p === '/api/quick' && method === 'GET') {
      const items = [...d.sessions.values()].filter((s) => s.quick).map((s) => quickItem(s, d.messages.get(s.id) ?? [])).sort((a, b) => b.createdAt - a.createdAt)
      return reply(200, { items, nextCursor: null, profile: { id: 'default', label: 'Default' }, gateway: true })
    }
    if (p === '/api/quick' && method === 'POST') {
      const id = `demo-q-${this.nextId++}`
      const text = String(body.text || '') || L('(voice message)', '(Sprachnachricht)')
      const session: Session = {
        id, title: text.slice(0, 60), source: 'chat', system: false, column: 'doing', autoColumn: 'doing', override: false, running: true, activity: '',
        initialPrompt: text, createdAt: now(), updatedAt: now(), messageCount: 1, test: false, pending: [], paseo: [], paseoNote: '', quick: true,
      }
      d.sessions.set(id, session)
      d.messages.set(id, [{ id: this.nextId++, role: 'user', ts: now(), text, attachments: [] }])
      this.play(id)
      return reply(200, { item: quickItem(d.sessions.get(id)!, d.messages.get(id)!) })
    }
    // The "new chat" model picker: two providers, one model rate-limited for the next hour.
    if (p === '/api/models' && method === 'GET') {
      if (!this.models) return reply(503, { error: 'Hermes gateway not connected' })
      return reply(200, demoModels())
    }
    if (p === '/api/sessions' && method === 'POST') {
      const id = `demo-new-${this.nextId++}`
      const text = String(body.text || '') || L('(voice message)', '(Sprachnachricht)')
      const draft = !!body.draft
      // A draft keeps its model + provider pair (both or neither, like the backend) and its card shows the model.
      const model = draft && typeof body.model === 'string' && body.model && typeof body.provider === 'string' && body.provider ? body.model : undefined
      const session: Session = {
        ...[...d.sessions.values()][0], id, label: typeof body.label === 'string' ? body.label : DEFAULT_LABEL, agent: typeof body.agent === 'string' ? body.agent : this.agentsOfBereich()[0], title: String(body.title || '') || text.slice(0, 60), source: 'kanban', column: draft ? 'new' : 'doing', autoColumn: draft ? 'new' : 'doing',
        running: !draft, draft, activity: '', initialPrompt: text, createdAt: now(), updatedAt: now(), messageCount: 1, pending: [], paseo: [], override: false,
        ...(model ? { model } : {}),
      }
      d.sessions.set(id, session)
      d.messages.set(id, [{ id: this.nextId++, role: 'user', ts: now(), text }])
      if (!draft) this.play(id)
      return reply(200, { session })
    }
    if ((m = p.match(/^\/api\/sessions\/([^/]+)$/))) {
      const id = decodeURIComponent(m[1])
      const session = d.sessions.get(id)
      if (!session) return reply(404, { error: 'not found' })
      // Paged like the server: the latest window + hasMore, ?around=<id> back to a search hit.
      const around = params.get('around')
      return reply(200, { session, ...pageOf(d.messages.get(id) ?? this.placeholder(session), { around: around ? Number(around) : undefined }) })
    }
    if ((m = p.match(/^\/api\/sessions\/([^/]+)\/messages$/)) && method === 'GET') {
      const id = decodeURIComponent(m[1])
      const before = Number(params.get('before'))
      if (!Number.isInteger(before) || before < 1) return reply(400, { error: 'before must be a message id' })
      await probe().hold
      return reply(200, pageOf(d.messages.get(id) ?? [], { before }))
    }
    if ((m = p.match(/^\/api\/sessions\/([^/]+)\/messages$/))) {
      const id = decodeURIComponent(m[1])
      const list = d.messages.get(id) ?? []
      list.push({ id: this.nextId++, role: 'user', ts: now(), text: String(body.text || '') || L('(voice message)', '(Sprachnachricht)') })
      d.messages.set(id, list)
      this.play(id)
      return reply(200, { session: d.sessions.get(id), ...pageOf(list) })
    }
    if ((m = p.match(/^\/api\/sessions\/([^/]+)\/respond$/))) {
      const id = decodeURIComponent(m[1])
      const s = d.sessions.get(id)
      if (!s) return reply(404, { error: 'not found' })
      const prompt = s.pending.find((x) => x.promptId === body.promptId)
      this.update(id, { pending: s.pending.filter((x) => x.promptId !== body.promptId) })
      d.open = d.open.filter((o) => !(o.source === 'hermes' && o.prompt.promptId === body.promptId))
      if (prompt) d.items.unshift({ id: `demo-r-${this.nextId++}`, kind: prompt.kind, source: 'hermes', sessionId: id, title: s.title, text: prompt.command || prompt.question || '', at: now(), read: true, resolution: { at: now(), by: 'ui', choice: body.choice as string | undefined, answer: (body.answer as string) || (body.answers as string[] | undefined)?.join(', '), device: 'Demo' } })
      this.emitInbox()
      if (body.choice !== 'deny') this.play(id)
      return reply(200, { session: d.sessions.get(id) })
    }
    if ((m = p.match(/^\/api\/sessions\/([^/]+)\/interrupt$/))) { this.finish(decodeURIComponent(m[1]), true); return reply(200, {}) }
    if ((m = p.match(/^\/api\/sessions\/([^/]+)\/column$/))) {
      const id = decodeURIComponent(m[1])
      const col = body.column === 'auto' ? d.sessions.get(id)?.autoColumn : body.column
      return reply(200, { session: this.update(id, { column: col as Session['column'], override: body.column !== 'auto' }) })
    }
    if ((m = p.match(/^\/api\/sessions\/([^/]+)\/paseo$/))) {
      const s = d.sessions.get(decodeURIComponent(m[1]))
      const ids = new Set((s?.paseo ?? []).map((c) => c.id))
      return reply(200, { connected: true, source: 'demo', agents: d.agents.filter((a) => ids.has(a.id)) })
    }
    if ((m = p.match(/^\/api\/paseo\/agents\/([^/]+)\/timeline$/))) {
      const agent = d.agents.find((a) => a.id === m![1])
      return reply(200, { agent, items: d.timelines.get(m[1]) ?? [{ role: 'assistant', ts: now() - 600, text: L('All checks passed.', 'Alle Prüfungen bestanden.') }], hasOlder: false })
    }
    if ((m = p.match(/^\/api\/paseo\/agents\/[^/]+\/permissions\/(.+)$/))) {
      d.open = d.open.filter((o) => !(o.source === 'paseo' && o.permission.id === decodeURIComponent(m![1])))
      this.emitInbox()
      return reply(200, {})
    }
    if (p === '/api/inbox') return reply(200, { open: d.open, items: d.items, unread: this.unread(), paseo: { connected: true, canRespond: true } })
    if (p === '/api/inbox/read') {
      const ids = body.ids as string[] | 'all'
      d.items = d.items.map((x) => (ids === 'all' || ids.includes(x.id) ? { ...x, read: true } : x))
      return reply(200, { unread: this.unread() })
    }
    if (p === '/api/search') {
      const q = (params.get('q') || '').toLowerCase()
      const all = [...d.sessions.values()]
      const title = all.filter((s) => s.title.toLowerCase().includes(q)).map((session) => ({ session }))
      const content = all.flatMap((session) => {
        const hit = (d.messages.get(session.id) ?? []).find((x) => x.text.toLowerCase().includes(q))
        if (!q || !hit) return []
        const i = hit.text.toLowerCase().indexOf(q)
        const snippet = `… ${hit.text.slice(Math.max(0, i - 40), i)}\u0002${hit.text.slice(i, i + q.length)}\u0003${hit.text.slice(i + q.length, i + q.length + 60)} …`
        return [{ session, hit: { msgId: hit.id ?? 0, role: hit.role, ts: hit.ts ?? 0, snippet, hits: 1 } }]
      })
      return reply(200, { q, title, content })
    }
    // Everything else (push registration, read markers, …) succeeds without effect.
    return reply(200, {})
  }

  // ---------- simulation ----------
  private emit(event: string, data: unknown) {
    const s = JSON.stringify(data)
    this.listeners.forEach((l) => l(event, s))
  }
  private later(ms: number, fn: () => void) {
    const t = setTimeout(() => { this.timers.delete(t); fn() }, ms)
    this.timers.add(t)
  }
  private unread() { return this.data.items.filter((x) => !x.read).length }
  private emitInbox() { this.emit('inbox', { open: this.data.open, unread: this.unread() }) }
  private update(id: string, patch: Partial<Session>) {
    const s = this.data.sessions.get(id)
    if (!s) return null
    const next = { ...s, ...patch, updatedAt: now() }
    this.data.sessions.set(id, next)
    if (next.quick) this.emit('quick', quickItem(next, this.data.messages.get(id) ?? []))
    else this.emit('session', next)
    return next
  }
  private placeholder(s: Session): ThreadMessage[] {
    const list: ThreadMessage[] = [
      { id: 1, role: 'user', ts: s.createdAt, text: s.initialPrompt || s.title },
      ...(s.draft ? [] : [{ id: 2, role: 'assistant' as const, ts: s.updatedAt, text: L('Done. The details are above; tell me if you want changes.', 'Erledigt. Die Details stehen oben; sag Bescheid, wenn du Änderungen willst.') }]),
    ]
    this.data.messages.set(s.id, list)
    return list
  }

  private playing = new Set<string>()
  /** Plays a reply: Doing, the text streamed word by word, then Waiting and a "done" inbox entry. */
  private play(id: string) {
    if (this.playing.has(id)) return
    this.playing.add(id)
    this.update(id, { running: true, column: 'doing', autoColumn: 'doing', override: false, draft: false, activity: L('Thinking …', 'Denkt nach …') })
    const words = REPLIES[0].split(/(?<=\s)/)
    let text = ''
    words.forEach((w, i) => this.later(700 + i * 45, () => {
      if (!this.playing.has(id)) return
      text += w
      this.emit('delta', { id, text: w })
    }))
    this.later(800 + words.length * 45, () => {
      if (!this.playing.has(id)) return
      const message: ThreadMessage = { id: this.nextId++, role: 'assistant', ts: now(), text }
      this.data.messages.set(id, [...(this.data.messages.get(id) ?? []), message])
      this.emit('message', { id, message })
      this.finish(id, false)
    })
  }
  private finish(id: string, stopped: boolean) {
    if (!this.playing.delete(id)) return
    this.emit('reload', { id, final: true })
    const s = this.update(id, { running: false, column: 'waiting', autoColumn: 'waiting', activity: stopped ? L('Stopped', 'Gestoppt') : L('💬 Done', '💬 Fertig') })
    const item: InboxItem = { id: `demo-done-${this.nextId++}`, kind: 'done', source: 'hermes', sessionId: id, title: s?.title ?? null, text: stopped ? L('Stopped', 'Gestoppt') : L('Reply ready', 'Antwort ist da'), at: now(), read: false, ...(s?.quick ? { quick: true } : {}) }
    this.data.items.unshift(item)
    this.emit('inbox-item', item)
    this.emitInbox()
  }
}
