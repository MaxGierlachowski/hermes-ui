// node --test (Node strips the types): the event stream's watchdog, backoff and resync rules
// (shared/live-stream.ts), shared by the web/desktop transport and the native iroh module.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BACKOFF_MS, backoffDelay, followEvents, isQuiet, newerBuild, ResyncGate, type StreamBody } from '../../shared/live-stream.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const until = async (fn: () => boolean, ms = 3000) => {
  const end = Date.now() + ms
  while (!fn()) { if (Date.now() > end) throw new Error('timed out'); await sleep(5) }
}

/** A fake stream: push text into it, end it, or leave it open and silent. */
function fakeStream() {
  const chunks: (string | null)[] = []
  let waiting: ((v: string | null) => void) | null = null
  let cancelled = false
  const body: StreamBody = {
    read: () => new Promise((r) => { if (chunks.length) r(chunks.shift()!); else waiting = r }),
    cancel: () => { cancelled = true; waiting?.(null) },
  }
  const push = (v: string | null) => { if (waiting) { const w = waiting; waiting = null; w(v) } else chunks.push(v) }
  return { body, push, get cancelled() { return cancelled } }
}
const hello = (bootId: string, heartbeatMs: number) => `retry: 2000\nevent: hello\ndata: ${JSON.stringify({ bootId, build: null, heartbeatMs })}\n\n`

test('backoff: 1 s → 15 s with ±20 % jitter', () => {
  assert.equal(backoffDelay(0, () => 0), 800)
  assert.equal(backoffDelay(0, () => 1), 1200)
  assert.equal(backoffDelay(0, () => 0.5), 1000)
  assert.equal(backoffDelay(99, () => 0.5), BACKOFF_MS.at(-1))
  for (let i = 0; i < 200; i++) {
    const d = backoffDelay(2)
    assert.ok(d >= 4000 && d <= 6000, String(d))
  }
})

test('resync gate: a restart resyncs exactly once, the first stream not at all', () => {
  const g = new ResyncGate()
  assert.equal(g.open(), false) // initial load, nothing missed
  assert.equal(g.hello('boot-1'), false)
  // The backend restarts: the reopened stream resyncs on open, its hello with the new boot id does not.
  assert.equal(g.open(), true)
  assert.equal(g.hello('boot-2'), false)
  // A plain reconnect to the same process: once, on open.
  assert.equal(g.open(), true)
  assert.equal(g.hello('boot-2'), false)
  // A new boot id on a stream whose open did not resync (no open seen in between): it resyncs.
  assert.equal(g.hello('boot-3'), true)
})

test('quiet: nothing for longer than one heartbeat plus slack', () => {
  assert.equal(isQuiet(1000, 15_000, 1000 + 20_000), false)
  assert.equal(isQuiet(1000, 15_000, 1000 + 20_001), true)
})

test('new build: only another, known build, once', () => {
  assert.equal(newerBuild('b2', 'b1', null), 'b2')
  assert.equal(newerBuild('b1', 'b1', null), null)
  assert.equal(newerBuild(null, 'b1', null), null)
  assert.equal(newerBuild('b2', null, null), null) // a dev build without an id
  assert.equal(newerBuild('b2', 'b1', 'b2'), null) // reloaded for or dismissed already
})

test('a stream that stays open but sends nothing for three heartbeats is replaced at once', async () => {
  const streams: ReturnType<typeof fakeStream>[] = []
  const events: string[] = []
  const states: boolean[] = []
  const stop = followEvents(async () => { const s = fakeStream(); streams.push(s); return s.body }, (e) => events.push(e), (o) => states.push(o), { checkMs: 10 })
  await until(() => streams.length === 1)
  streams[0].push(hello('boot-1', 40)) // heartbeat 40 ms: dead after 120 ms of silence
  await until(() => events.includes('hello'))
  const t0 = Date.now()
  await until(() => streams.length === 2)
  assert.ok(Date.now() - t0 >= 100, 'not before three heartbeats')
  assert.ok(streams[0].cancelled)
  assert.deepEqual(states.slice(0, 3), [true, false, true])
  stop()
})

test('pings keep a stream alive', async () => {
  const streams: ReturnType<typeof fakeStream>[] = []
  const stop = followEvents(async () => { const s = fakeStream(); streams.push(s); return s.body }, () => {}, undefined, { checkMs: 10 })
  await until(() => streams.length === 1)
  streams[0].push(hello('boot-1', 40))
  for (let i = 0; i < 10; i++) { await sleep(30); streams[0].push('event: ping\ndata: {"ts":1}\n\n') }
  assert.equal(streams.length, 1)
  stop()
})

test('a connect that hangs counts as silent too', async () => {
  let calls = 0
  const stop = followEvents((signal) => { calls++; return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))) }, () => {}, undefined, { checkMs: 10, heartbeatMs: 20 })
  await until(() => calls >= 2)
  stop()
})

test('a broken stream is reopened after a jittered backoff that grows', async () => {
  const opened: number[] = []
  let fail = 3
  const stop = followEvents(async () => {
    opened.push(Date.now())
    if (fail-- > 0) throw new Error('HTTP 502')
    return fakeStream().body
  }, () => {}, undefined, { random: () => 0 }) // 800 ms, 1600 ms, 4000 ms …: too slow, use the first two
  await until(() => opened.length >= 3, 4000)
  const gaps = [opened[1] - opened[0], opened[2] - opened[1]]
  assert.ok(gaps[0] >= 780 && gaps[0] < 1200, `first gap ${gaps[0]}`)
  assert.ok(gaps[1] >= 1580 && gaps[1] < 2200, `second gap ${gaps[1]}`)
  stop()
})

test('stop ends everything: no reconnect, the stream is cancelled', async () => {
  const streams: ReturnType<typeof fakeStream>[] = []
  const stop = followEvents(async () => { const s = fakeStream(); streams.push(s); return s.body }, () => {}, undefined, { checkMs: 10, heartbeatMs: 20 })
  await until(() => streams.length === 1)
  stop()
  await sleep(150)
  assert.equal(streams.length, 1)
  assert.ok(streams[0].cancelled)
})
