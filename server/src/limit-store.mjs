// What the usage-limit handling must remember across restarts (docs/features.md "Usage limits"):
//   hermes   the limit Hermes' last turn of a chat ended with (message.complete), until a turn runs or ends
//            without one: the gateway does not replay it after a restart.
//   resumes  every continuation sent, by limit event (blockKey): exactly one per limit, also after a restart.
// <dataDir>/limits.json, written atomically; entries older than maxAge are dropped.
import fs from 'node:fs';
import path from 'node:path';

const MAX_AGE_S = 7 * 86400;

export class LimitStore {
  constructor(dataDir, { now = () => Date.now() / 1000 } = {}) {
    this.file = dataDir ? path.join(dataDir, 'limits.json') : null;
    this.now = now;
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
