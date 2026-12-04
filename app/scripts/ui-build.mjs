// The id of this web build: printed for EXPO_PUBLIC_UI_BUILD (compiled into the bundle) and written to
// public/version.json (copied into the export). A backend that serves the export announces it in the
// hello of its event stream (server/src/live.mjs), so open tabs notice that a newer UI is being served.
// Run by `npm run web:export`.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const build = `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`
const out = path.resolve(import.meta.dirname, '..', 'public')
fs.mkdirSync(out, { recursive: true })
fs.writeFileSync(path.join(out, 'version.json'), `${JSON.stringify({ build })}\n`)
process.stdout.write(build)
