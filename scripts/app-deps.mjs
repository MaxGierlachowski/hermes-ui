#!/usr/bin/env node
// The web app is the app's web export, so `npm run build` needs the app's dependencies (app/ is its own
// npm project with its own lockfile). Installs them when they are missing or older than
// app/package-lock.json, so `npm ci && npm run build` keeps working for existing deployments.
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'app')
const installed = path.join(app, 'node_modules', '.package-lock.json')
const mtime = (f) => { try { return fs.statSync(f).mtimeMs } catch { return 0 } }
if (mtime(installed) >= mtime(path.join(app, 'package-lock.json'))) process.exit(0)
console.log('app/: installing dependencies (npm ci)')
const r = spawnSync('npm', ['ci', '--no-audit', '--no-fund'], { cwd: app, stdio: 'inherit' })
process.exit(r.status ?? 1)
