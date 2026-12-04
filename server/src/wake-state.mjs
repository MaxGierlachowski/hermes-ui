// "Something is still on its way to this chat": the wake state a Hermes plugin publishes per session.
//
// When a chat's helper finishes (a Paseo agent, or a descendant whose parent stopped), the
// hermes-paseo-bridge plugin injects a follow-up turn into exactly that chat. Between the agent's end
// and the start of that turn there are a few seconds (coalescing window, a gateway that is not up yet)
// in which neither an agent nor a turn runs, so the card would drop to Waiting and come back. The
// plugin writes `<HERMES_HOME>[/profiles/<p>]/plugin-data/hermes-paseo-bridge/wake-state.json`:
//
//   { version: 1, updated_at, heartbeat_seconds, sessions: [{ session_key, session_id, pending, since, injected_at, agents }] }
//
// A session waits for a wake while `pending > 0` (events not yet handed to Hermes) or while
// `injected_at` is newer than the chat's last activity (Hermes accepted the turn; it has not started
// or written anything yet). Once the turn runs, the chat's own state (admitted / running) takes over.
// Guards against a silent session: a file older than STALE_HEARTBEATS heartbeats is ignored (plugin
// unloaded, gateway gone), and so is any entry older than MAX_AGE_S. Contract: docs/features.md
// "Linking agents to chats" and docs/decisions/0019-doing-until-nothing-is-pending.md.

import fs from 'node:fs';
import path from 'node:path';

export const WAKE_FILE = path.join('plugin-data', 'hermes-paseo-bridge', 'wake-state.json');
export const STALE_HEARTBEATS = 3;
export const MAX_AGE_S = 15 * 60;
const LOCAL_ROUTE = ':local:dm:';

/** The session id an entry names: its session_id, else the id a gateway-local route key ends with. */
export function entrySessionId(e) {
  if (e?.session_id) return String(e.session_id);
  const key = String(e?.session_key || '');
  const i = key.lastIndexOf(LOCAL_ROUTE);
  return i >= 0 ? key.slice(i + LOCAL_ROUTE.length) : '';
}

/**
 * Waiting entries of one parsed file, by session id: { pending, since, injectedAt }. Empty when the file
 * is stale or not this format. Pure.
 */
export function wakeEntries(doc, now = Date.now() / 1000) {
  const out = new Map();
  if (!doc || doc.version !== 1 || !Array.isArray(doc.sessions)) return out;
  const beat = Number(doc.heartbeat_seconds) > 0 ? Number(doc.heartbeat_seconds) : 30;
  if (!(now - Number(doc.updated_at) <= STALE_HEARTBEATS * beat)) return out;
  for (const e of doc.sessions) {
    const sid = entrySessionId(e);
    if (!sid) continue;
    const pending = Number(e.pending) || 0;
    const since = Number(e.since) || null;
    const injectedAt = Number(e.injected_at) || null;
    const newest = Math.max(pending ? since || now : 0, injectedAt || 0);
    if (!newest || now - newest > MAX_AGE_S) continue;
    const prev = out.get(sid);
    out.set(sid, {
      pending: (prev?.pending || 0) + pending,
      since: since ?? prev?.since ?? null,
      injectedAt: Math.max(injectedAt || 0, prev?.injectedAt || 0) || null,
    });
  }
  return out;
}

/**
 * Whether a chat waits for a wake. `entry` from wakeEntries (merged over the chat's lineage);
 * `lastActivity` the chat's newest activity in seconds (a turn that started after the injection wrote it).
 */
export function wakePending(entry, lastActivity = 0) {
  if (!entry) return false;
  if (entry.pending > 0) return true;
  return !!entry.injectedAt && entry.injectedAt > (lastActivity || 0);
}

/**
 * Reads the wake files of the main home and every profile, re-parsing a file only when it changed.
 * `byRoot(rootOf)` gives the merged entries per root session (the card the board shows).
 */
export class WakeState {
  constructor({ hermesHome, now = () => Date.now() / 1000, readFile = fs.readFileSync, stat = fs.statSync, readdir = fs.readdirSync }) {
    this.home = hermesHome;
    this.now = now;
    this.io = { readFile, stat, readdir };
    this.cache = new Map(); // path -> { mtimeMs, size, doc }
  }

  files() {
    const out = [path.join(this.home, WAKE_FILE)];
    try {
      for (const p of this.io.readdir(path.join(this.home, 'profiles'))) out.push(path.join(this.home, 'profiles', p, WAKE_FILE));
    } catch { /* no profiles */ }
    return out;
  }

  docs() {
    const docs = [];
    for (const file of this.files()) {
      let st;
      try { st = this.io.stat(file); } catch { this.cache.delete(file); continue; }
      const hit = this.cache.get(file);
      if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) { if (hit.doc) docs.push(hit.doc); continue; }
      let doc = null;
      try { doc = JSON.parse(this.io.readFile(file, 'utf8')); } catch { /* being replaced, or not ours */ }
      this.cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, doc });
      if (doc) docs.push(doc);
    }
    return docs;
  }

  /** Map root session id -> merged entry. */
  byRoot(rootOf = (id) => id) {
    const out = new Map();
    const now = this.now();
    for (const doc of this.docs()) {
      for (const [sid, e] of wakeEntries(doc, now)) {
        const root = rootOf(sid) || sid;
        const prev = out.get(root);
        out.set(root, prev ? {
          pending: prev.pending + e.pending,
          since: prev.since ?? e.since,
          injectedAt: Math.max(prev.injectedAt || 0, e.injectedAt || 0) || null,
        } : e);
      }
    }
    return out;
  }
}
