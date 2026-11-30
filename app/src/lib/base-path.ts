// Behind a reverse proxy (an agentbox serves Hermes UI below /hermes) every request path of a backend
// connection is sent as {base}/api/…: API calls, the event stream, media and downloads alike. The
// pairing call too, which the agentbox answers itself (its Caddy maps {base}/api/pair/redeem to its own
// device registry). Kept free of platform imports, so it is the same for every transport and testable.
import type { Backend } from './connection'

/**
 * Prefixes every request path with `prefix` (already cleaned, e.g. /hermes: cleanBasePath in
 * shared/pairing.ts); without one the backend is returned as is.
 */
export function withBase(b: Backend, prefix: string | undefined): Backend {
  if (!prefix) return b
  const at = (path: string) => (path.startsWith('/') && !path.startsWith(`${prefix}/`) ? prefix + path : path)
  return {
    get gateway() { return b.gateway },
    get endpointId() { return b.endpointId },
    fetch: (path, init) => b.fetch(at(path), init),
    events: (path, onEvent, onState) => b.events(at(path), onEvent, onState),
    ...(b.download ? { download: (path: string, fileUri: string) => b.download!(at(path), fileUri) } : {}),
    ...(b.mediaUrl ? { mediaUrl: (path: string) => b.mediaUrl!(at(path)) } : {}),
    connectionInfo: () => b.connectionInfo(),
    relayProblem: () => b.relayProblem(),
  }
}
