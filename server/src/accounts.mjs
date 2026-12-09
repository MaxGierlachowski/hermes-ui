// The Claude account pool of paseo-multi-account, for the usage-limit indicator (src/agent-limit.mjs):
// which accounts are free now and when a limited one is free again, and which account an agent runs on.
//   usage    `paseo-claude-accounts list --usage` (JSON on stdout; the daemon caches usage for 2 minutes).
//            Read on demand only while a card shows a limit, at most every `ttl` ms.
//   agents   $PASEO_HOME/claude-accounts.json `agents` / `pinned` (agent id -> account id), re-read when it
//            changes. An agent stays on that account: only its reset frees it (other free accounts do not).
// Off (null pool) when the command is not configured or fails: the indicator then works from the limit
// message alone.
// HermesPool: Hermes' own credential pool (~/.hermes/auth.json `credential_pool`), status fields only, for
// when a chat Hermes could not continue is free again. The gateway has no event for it; the file is read
// on demand while a card shows a Hermes limit and re-parsed only when it changed. Tokens are never kept.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { hermesPoolFromAuth, poolFromList } from './agent-limit.mjs';

const onPath = (bin) => (process.env.PATH || '').split(path.delimiter).some((d) => d && fs.existsSync(path.join(d, bin)));

/** The command to run: an explicit one (a path to the .mjs works too), else the CLI if it is on PATH. */
export function accountsCommand(configured) {
  const c = String(configured ?? '').trim();
  if (c === 'off') return null;
  const cmd = c || (onPath('paseo-claude-accounts') ? 'paseo-claude-accounts' : '');
  if (!cmd) return null;
  return /\.m?js$/.test(cmd) ? { file: process.execPath, args: [cmd] } : { file: cmd, args: [] };
}

export class Accounts extends EventEmitter {
  constructor({ command, paseoHome, ttl = 60_000, run = execFile } = {}) {
    super();
    this.cmd = accountsCommand(command);
    this.mapFile = paseoHome ? path.join(paseoHome, 'claude-accounts.json') : null;
    this.ttl = ttl;
    this.run = run;
    this.list = null; // last `list --usage` JSON
    this.fetchedAt = 0;
    this.listAt = 0; // unix s of the last successful read
    this.inFlight = false;
    this.map = { mtime: 0, agents: {} };
  }

  get enabled() { return !!this.cmd; }

  /** The pool as of the last read (null: unknown); starts a refresh in the background when stale. */
  pool(now = Date.now()) {
    if (!this.cmd) return null;
    if (now - this.fetchedAt > this.ttl) this.refresh();
    return this.list ? poolFromList(this.list, { now: now / 1000 }) : null;
  }

  refresh() {
    if (!this.cmd || this.inFlight) return;
    this.inFlight = true;
    this.fetchedAt = Date.now();
    this.run(this.cmd.file, [...this.cmd.args, 'list', '--usage'], { timeout: 20_000, maxBuffer: 1 << 20 }, (err, stdout) => {
      this.inFlight = false;
      let next = null;
      if (!err) { try { next = JSON.parse(String(stdout)); } catch { next = null; } }
      if (next) this.listAt = Date.now() / 1000;
      const before = JSON.stringify(this.list ? poolFromList(this.list) : null);
      this.list = next;
      this.emit('read');
      if (JSON.stringify(next ? poolFromList(next) : null) !== before) this.emit('change');
    });
  }

  /** The raw `list --usage` JSON for the usage overview, read again when older than `maxAge` ms (null: off or failed). */
  async usage(maxAge = this.ttl) {
    if (!this.cmd) return null;
    if (Date.now() - this.fetchedAt > maxAge) this.refresh();
    if (this.inFlight) await new Promise((r) => this.once('read', r));
    return this.list;
  }

  /** The account an agent runs on (paseo-multi-account's assignment, else the account it is pinned to), or null. */
  accountOf(agentId) {
    if (!this.mapFile || !agentId) return null;
    try {
      const st = fs.statSync(this.mapFile);
      if (st.mtimeMs !== this.map.mtime) {
        const doc = JSON.parse(fs.readFileSync(this.mapFile, 'utf8'));
        this.map = { mtime: st.mtimeMs, agents: doc.agents || {}, pinned: doc.pinned || {} };
      }
    } catch { return null; }
    return this.map.agents[agentId] || this.map.pinned?.[agentId] || null;
  }
}

export class HermesPool {
  constructor({ hermesHome, readFile = fs.readFileSync, stat = fs.statSync } = {}) {
    this.file = hermesHome ? path.join(hermesHome, 'auth.json') : null;
    this.io = { readFile, stat };
    this.cache = { mtimeMs: -1, size: -1, pools: null };
  }

  /** [{ provider, label, status, until, clearedAt }] of one provider (or all), or null when unreadable. */
  credentials(provider) {
    if (!this.file) return null;
    try {
      const st = this.io.stat(this.file);
      if (st.mtimeMs !== this.cache.mtimeMs || st.size !== this.cache.size) {
        let pools = null;
        try {
          // Keep only the status fields of each credential; the parsed document is dropped right away.
          const doc = JSON.parse(this.io.readFile(this.file, 'utf8'));
          pools = Object.fromEntries(Object.entries(doc?.credential_pool || {}).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, v.map((c) => ({
            label: c?.label, last_status: c?.last_status, last_status_at: c?.last_status_at, last_error_reset_at: c?.last_error_reset_at, status_cleared_at: c?.status_cleared_at,
          }))]));
        } catch { pools = null; }
        this.cache = { mtimeMs: st.mtimeMs, size: st.size, pools };
      }
    } catch { return null; }
    return this.cache.pools ? hermesPoolFromAuth({ credential_pool: this.cache.pools }, provider) : null;
  }
}
