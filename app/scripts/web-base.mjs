// A static copy of the web build (dist-web) for one fixed base path: the desktop app (at /), GitHub Pages
// (/<repo>/app) and the UI tests. The build carries a placeholder base (npm run web:export); the backend
// replaces it while serving (server/src/page.mjs), this script replaces it in the files.
//   node scripts/web-base.mjs <dir> [base]      base: '' (default) or '/prefix'
import fs from 'node:fs'
import path from 'node:path'
import { needsBasePath, renderIndex, withBasePath } from '../../server/src/page.mjs'

const dir = path.resolve(process.argv[2] || 'dist-web')
const base = (process.argv[3] || '').replace(/\/+$/, '')
if (base && !/^(\/[A-Za-z0-9._~-]+)+$/.test(base)) throw new Error(`bad base path: ${base}`)
let n = 0
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name)
    if (e.isDirectory()) { walk(p); continue }
    const rel = path.relative(dir, p).split(path.sep).join('/')
    if (!needsBasePath(rel)) continue
    const text = fs.readFileSync(p, 'utf8')
    // index.html: <base href> and an empty page config, as the backend would render it without a backend.
    fs.writeFileSync(p, rel === 'index.html' ? renderIndex(text, { basePath: base }).replace(/\s*<meta name="hermes-ui-config"[^>]*>/, '') : withBasePath(text, base))
    n++
  }
}
walk(dir)
console.log(`web-base: ${n} files of ${path.relative(process.cwd(), dir) || '.'} → base "${base || '/'}"`)
