#!/usr/bin/env node
// Assembles the GitHub Pages site in _site/ (used by .github/workflows/pages.yml, runnable locally):
//
//   /              landing page (site/index.html, site/assets/)
//   /app/          the web app (app/dist-web, the app's web export, with the base path /<repo>/app)
//   /sw.js         the app's service worker, kept at the root where installs from before the landing
//                  page registered it, so they keep their registration and Web Push subscription; it
//                  only handles the app's URLs (self.HERMES_UI_APP_PATH = 'app/')
//   /privacy/ …    the other static pages of site/
//
// PAGES_BASE is the site's path on its host (GitHub Pages: /<repo>/, default /hermes-ui/).
// Usage: node scripts/build-pages.mjs [--skip-build] [--out <dir>]

import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const out = path.resolve(root, args.includes('--out') ? args[args.indexOf('--out') + 1] : '_site')
const dist = path.join(root, 'app', 'dist-web')
const base = `/${(process.env.PAGES_BASE || '/hermes-ui/').replace(/^\/+|\/+$/g, '')}/`.replace(/^\/\/$/, '/')
const run = (cmd, argv) => { const r = spawnSync(cmd, argv, { cwd: root, stdio: 'inherit' }); if (r.status !== 0) process.exit(r.status ?? 1) }

if (!args.includes('--skip-build')) run('npm', ['--prefix', 'app', 'run', 'web:export'])
if (!fs.existsSync(path.join(dist, 'index.html'))) throw new Error('app/dist-web is missing; build the web app first (npm run build)')

fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })

// The app under /app/, for that fixed base path. Its worker lives at the root (below).
const app = path.join(out, 'app')
fs.cpSync(dist, app, { recursive: true })
fs.rmSync(path.join(app, 'sw.js'), { force: true })
fs.rmSync(path.join(app, 'metadata.json'), { force: true })
run(process.execPath, [path.join(root, 'app', 'scripts', 'web-base.mjs'), app, `${base}app`])
const indexFile = path.join(app, 'index.html')
fs.writeFileSync(indexFile, fs.readFileSync(indexFile, 'utf8').replace(/<head>/i, '<head>\n    <meta name="hermes-ui-sw" content="../sw.js">'))

// Installs from before the move have no manifest id, so Chrome identifies them by their start_url, the
// site root. Giving the manifest that id makes Chrome treat it as the same app and move their start_url
// and scope to /app/ on the next launch (site/LANDING.md).
const manifestFile = path.join(app, 'manifest.webmanifest')
fs.writeFileSync(manifestFile, `${JSON.stringify({ id: base, ...JSON.parse(fs.readFileSync(manifestFile, 'utf8')) }, null, 2)}\n`)

// Root files: the worker (told where the app is) and the icons the landing page, notifications and
// older installs use.
fs.writeFileSync(path.join(out, 'sw.js'), `self.HERMES_UI_APP_PATH = 'app/'\n${fs.readFileSync(path.join(dist, 'sw.js'), 'utf8')}`)
const generated = new Set(['app', 'sw.js', 'favicon.svg', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png'])
for (const f of [...generated].filter((f) => f !== 'app' && f !== 'sw.js')) fs.copyFileSync(path.join(dist, f), path.join(out, f))

// site/ on top (landing page, privacy, support), refusing anything that would overwrite the files above.
const taken = new Set(generated)
for (const entry of fs.readdirSync(path.join(root, 'site'))) {
  if (/\.md$/.test(entry) || entry === '.DS_Store') continue
  if (taken.has(entry)) throw new Error(`site/${entry} collides with another file at the site root`)
  taken.add(entry)
  fs.cpSync(path.join(root, 'site', entry), path.join(out, entry), { recursive: true })
}
fs.writeFileSync(path.join(out, '.nojekyll'), '')
console.log(`Pages site for ${base} ready in ${path.relative(root, out)}/ (${[...taken].sort().join(', ')})`)
