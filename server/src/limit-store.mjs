// What the usage-limit handling must remember across restarts (docs/features.md "Usage limits"):
//   hermes   the limit Hermes' last turn of a chat ended with (message.complete), until a turn runs or ends
//            without one: the gateway does not replay it after a restart.
//   resumes  every continuation sent, by limit event (blockKey): exactly one per limit, also after a restart;
//            per agent (or chat) they also give the backoff before the next one (previous()).
// <dataDir>/limits.json, written atomically; entries older than maxAge are dropped.
import fs from 'node:fs';
import path from 'node:path';

const MAX_AGE_S = 7 * 86400;

export class LimitStore {
  constructor(dataDir, { now = () => Date.now() / 1000 } = {}) {
    this.now = now;
    this.use(dataDir);
  }

  /** Reads another data directory (a profile switch, src/profiles.mjs). */
  use(dataDir) {
    this.file = dataDir ? path.join(dataDir, 'limits.json') : null;
    this.data = { version: 1, hermes: {}, resumes: {} };
    try {
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (d?.version === 1) this.data = { version: 1, hermes: d.hermes || {}, resumes: d.resumes || {} };
    } catch { /* first run */ }
    this.prune();
  }

  prune() {
    const old = this.now() - MAX_AGE_S;
    for (const [k, v] of Object.entries(this.data.hermes)) if (!(v?.at > old)) delete this.data.hermes[k];
    for (const [k, v] of Object.entries(this.data.resumes)) if (!(v?.at > old)) delete this.data.resumes[k];
  }

  save() {
    if (!this.file) return;
    this.prune();
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch (err) { console.warn(`limits: ${err.message}`); }
  }

  hermesLimit(sessionId) { return this.data.hermes[sessionId] || null; }

  setHermesLimit(sessionId, lim) {
    const had = !!this.data.hermes[sessionId];
    if (lim) this.data.hermes[sessionId] = lim;
    else delete this.data.hermes[sessionId];
    if (lim || had) this.save();
  }

  resume(key) { return this.data.resumes[key] || null; }

  /** Continuations of one agent (or, for Hermes' own limits, one chat) in the last day: { count, lastAt } or null. */
  previous({ agentId = null, sessionId = null }, within = 86400) {
    const since = this.now() - within;
    const hits = Object.values(this.data.resumes).filter((r) => r?.at > since && (agentId ? r.agentId === agentId : !r.agentId && r.sessionId === sessionId));
    return hits.length ? { count: hits.length, lastAt: Math.max(...hits.map((r) => r.at)) } : null;
  }

  /** Records a continuation before it is sent (a crash in between must not send it twice). */
  markResume(key, entry) {
    this.data.resumes[key] = { at: this.now(), ...entry };
    this.save();
    return this.data.resumes[key];
  }

  updateResume(key, patch) {
    if (!this.data.resumes[key]) return;
    Object.assign(this.data.resumes[key], patch);
    this.save();
  }
}
