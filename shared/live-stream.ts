// Keeps the backend's event stream (/api/events, Server-Sent Events) honest, the same for every
// transport that reads it chunk by chunk (fetch on the web and in the desktop app, the iroh module on
// phones). A stream can look open and still deliver nothing: a tunnel or iroh gateway that lost its
// backend, a suspended phone, a sleeping laptop. And every reconnect can miss events. So:
//   - the backend sends `hello` (boot id, UI build, heartbeat interval) first and `ping` every heartbeat;
//     nothing at all for three heartbeats = a dead stream, replaced by a new one right away;
//   - a stream that broke (network error, HTTP error such as a 502 while the backend restarts) is
//     reopened with backoff (1 s → 15 s, ±20 % jitter, so clients do not all come back at once);
//   - the store refetches its state after a reconnect or a new backend process, exactly once per
//     restart (ResyncGate).
// No platform imports: unit-tested with node --test (app/test/live-stream.test.ts).
import { SseParser } from './sse.ts'

export type Hello = { bootId: string; build: string | null; heartbeatMs: number; ts?: number }

export const BACKOFF_MS = [1000, 2000, 5000, 10_000, 15_000]
/** Heartbeat of a backend that sends no hello (older versions): pings were invisible SSE comments. */
export const DEFAULT_HEARTBEAT_MS = 15_000
export const MISSED_HEARTBEATS = 3
/** A stream that stayed open this long resets the backoff. */
export const HEALTHY_AFTER_MS = 20_000

/** Delay before reconnect attempt `attempt` (0-based): the backoff step ±20 %. */
export function backoffDelay(attempt: number, random: () => number = Math.random) {
  return Math.round(BACKOFF_MS[Math.min(Math.max(attempt, 0), BACKOFF_MS.length - 1)] * (0.8 + random() * 0.4))
}

/** One opened stream: decoded text chunks (null at the end) and a way to drop it. */
export type StreamBody = { read(): Promise<string | null>; cancel(): void }

export type FollowOptions = {
  random?: () => number
  /** How often the watchdog looks at the stream (ms). */
  checkMs?: number
  /** Heartbeat assumed until a hello names one. */
  heartbeatMs?: number
}

const untilAbort = <T,>(p: Promise<T>, signal: AbortSignal) => new Promise<T>((resolve, reject) => {
  if (signal.aborted) { reject(new Error('aborted')); return }
  signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
  p.then(resolve, reject)
})

/**
 * Follows the stream `open` returns until the returned stop function is called. `open` throws for an
 * HTTP error and should honour `signal`. Every event goes to `onEvent` (hello and ping included);
 * `onState(true)` once a stream is open, `onState(false)` when it broke or was replaced.
 */
export function followEvents(
  open: (signal: AbortSignal) => Promise<StreamBody>,
  onEvent: (event: string, data: string) => void,
  onState?: (open: boolean) => void,
  opts: FollowOptions = {},
): () => void {
  const checkMs = opts.checkMs ?? 1000
  let heartbeat = opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS
  let stopped = false
  let ctrl: AbortController | null = null
  let wake: (() => void) | null = null
  let attempt = 0

  const run = async () => {
    while (!stopped) {
      const mine = new AbortController()
      ctrl = mine
      let body: StreamBody | null = null
      let lastSeen = Date.now()
      let openedAt = 0
      let silent = false
      // The watchdog: a connect that hangs or an open stream without a byte for three heartbeats.
      const watch = setInterval(() => {
        if (Date.now() - lastSeen > heartbeat * MISSED_HEARTBEATS) { silent = true; mine.abort() }
      }, checkMs)
      try {
        body = await untilAbort(open(mine.signal), mine.signal)
        if (stopped) break
        lastSeen = openedAt = Date.now()
        onState?.(true)
        const parser = new SseParser((e) => {
          if (e.event === 'hello') {
            try { heartbeat = (JSON.parse(e.data) as Hello).heartbeatMs || heartbeat } catch { /* keep */ }
          }
          onEvent(e.event, e.data)
        })
        for (;;) {
          const chunk = await untilAbort(body.read(), mine.signal)
          if (chunk == null || stopped) break
          lastSeen = Date.now()
          parser.push(chunk)
        }
      } catch { /* reconnect below */ } finally {
        clearInterval(watch)
        try { body?.cancel() } catch { /* gone */ }
      }
      if (stopped) break
      onState?.(false)
      if (openedAt && Date.now() - openedAt >= HEALTHY_AFTER_MS) attempt = 0
      // A silent stream is replaced at once; a broken one waits for its backoff step.
      if (silent) continue
      const delay = backoffDelay(attempt++, opts.random)
      await new Promise<void>((r) => { const t = setTimeout(r, delay); wake = () => { clearTimeout(t); r() } })
      wake = null
    }
  }
  run()
  return () => { stopped = true; ctrl?.abort(); wake?.() }
}

/**
 * When the store refetches its state: after every reopened stream, and after a hello with a new boot id
 * (a new backend process), but only once per restart. A restart ends the stream, the reopened one fires
 * its open (resync) and then the hello with the new boot id, which must not resync a second time.
 * One gate per followed stream (the first open after following starts is the initial load, no resync).
 */
export class ResyncGate {
  private bootId: string | null = null
  private opened = false
  private resyncedOnOpen = false

  /** A stream opened: true = refetch (it is a reconnect). */
  open(): boolean {
    const reconnect = this.opened
    this.opened = true
    this.resyncedOnOpen = reconnect
    return reconnect
  }

  /** The stream's hello: true = refetch (another backend process, and the open did not refetch yet). */
  hello(bootId: string): boolean {
    const restarted = this.bootId !== null && this.bootId !== bootId
    this.bootId = bootId
    const resync = restarted && !this.resyncedOnOpen
    this.resyncedOnOpen = false
    return resync
  }
}

/** A stream counts as quiet when nothing arrived for longer than one heartbeat (plus slack). */
export const isQuiet = (lastEventAt: number, heartbeatMs: number, now = Date.now()) => now - lastEventAt > heartbeatMs + 5000

/**
 * Whether to offer a reload: the backend serves another UI build than the one running here. Only where
 * the backend serves this very UI (plain web from the backend's origin), never in the desktop app or a
 * native app, and at most once per build (`dismissed`: the build last reloaded for or dismissed).
 */
export function newerBuild(served: string | null | undefined, running: string | null | undefined, dismissed: string | null): string | null {
  if (!served || !running || served === running || served === dismissed) return null
  return served
}
