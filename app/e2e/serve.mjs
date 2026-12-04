// Serves the web export (dist-web) for the UI tests: static files, index.html for every route, with the
// build's placeholder base replaced by '' (at /), like a static host after scripts/web-base.mjs.
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { needsBasePath, renderIndex, withBasePath } from '../../server/src/page.mjs'

const root = path.resolve(import.meta.dirname, '..', 'dist-web')
const port = Number(process.argv[2]) || 4180
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.png': 'image/png', '.ttf': 'font/ttf', '.pfb': 'application/octet-stream', '.bcmap': 'application/octet-stream', '.icc': 'application/vnd.iccprofile' }

http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname))
  const file = p.startsWith(root) && fs.existsSync(p) && fs.statSync(p).isFile() ? p : path.join(root, 'index.html')
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' })
  const rel = path.relative(root, file).split(path.sep).join('/')
  if (!needsBasePath(rel)) return fs.createReadStream(file).pipe(res)
  const text = fs.readFileSync(file, 'utf8')
  res.end(rel === 'index.html' ? renderIndex(text).replace(/\s*<meta name="hermes-ui-config"[^>]*>/, '') : withBasePath(text))
}).listen(port, '127.0.0.1')
