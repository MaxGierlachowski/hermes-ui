// A stand-in backend for live-sync.spec.ts: serves the web export (dist-web) and a small API on one local
// port, like a real backend serves this UI. /api/events is a real stream: hello (boot id, build,
// heartbeat) and the gateway state, then nothing (no ping ever follows, like a backend behind a tunnel
// that lost it) until endStreams(). `server` is read on every request (title, bootId, build …) and
// counts streams and board loads.
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { needsBasePath, renderIndex, withBasePath } from '../../server/src/page.mjs'

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.png': 'image/png', '.ttf': 'font/ttf' }
const T = Math.floor(Date.now() / 1000)
const session = (id, title) => ({
  id, title, source: 'kanban', system: false, column: 'waiting', autoColumn: 'waiting', override: false, running: false,
  activity: '', initialPrompt: '', createdAt: T - 3600, updatedAt: T - 300, messageCount: 4, test: false, pending: [], paseo: [], paseoNote: '',
})

/**
 * @param {{ bootId: string, build: string | null, heartbeatMs: number, title: string, streams: number, sessionLoads: number }} server
 * @param {string} testDir the e2e folder; the export is ../dist-web
 * @returns {Promise<{ origin: string, openStreams: () => number, endStreams: () => void, close: () => Promise<void> }>}
 */
export async function startBackend(server, testDir) {
  const DIST = path.resolve(testDir, '..', 'dist-web')
  const open = new Set()
  const endStreams = () => { for (const res of open) res.end(); open.clear() }
  const backend = http.createServer((req, res) => {
    const p = new URL(req.url || '/', 'http://x').pathname
    const json = (body) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)) }
    switch (p) {
      case '/api/events': {
        server.streams++
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
        const hello = { bootId: server.bootId, build: server.build, heartbeatMs: server.heartbeatMs, ts: Date.now() }
        res.write(`retry: 2000\nevent: hello\ndata: ${JSON.stringify(hello)}\n\nevent: gateway\ndata: {"connected":true}\n\n`)
        open.add(res)
        req.on('close', () => open.delete(res))
        return
      }
      case '/api/sessions':
        server.sessionLoads++
        return json({ sessions: [session('s1', server.title), session('s2', 'Logs vom Staging-Deploy prüfen')], nextCursor: null, gateway: true })
      case '/api/quick': return json({ items: [], nextCursor: null, profile: null, gateway: true })
      case '/api/inbox': return json({ open: [], items: [], unread: 0, paseo: { connected: false, canRespond: false } })
      case '/api/plugins': return json({ plugins: [], viewVersion: 1, enabled: false })
    }
    if (p.startsWith('/api/')) return json({})
    // The web export at / (its placeholder base replaced, like e2e/serve.mjs); index.html for every route.
    const f = path.join(DIST, decodeURIComponent(p))
    const file = f.startsWith(DIST) && fs.existsSync(f) && fs.statSync(f).isFile() ? f : path.join(DIST, 'index.html')
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' })
    const rel = path.relative(DIST, file).split(path.sep).join('/')
    if (!needsBasePath(rel)) return fs.createReadStream(file).pipe(res)
    const text = fs.readFileSync(file, 'utf8')
    res.end(rel === 'index.html' ? renderIndex(text).replace(/\s*<meta name="hermes-ui-config"[^>]*>/, '') : withBasePath(text))
  })
  await new Promise((r) => backend.listen(0, '127.0.0.1', () => r(null)))
  return {
    origin: `http://127.0.0.1:${backend.address().port}`,
    openStreams: () => open.size,
    endStreams,
    close: () => { endStreams(); backend.closeAllConnections(); return new Promise((r) => backend.close(() => r())) },
  }
}
