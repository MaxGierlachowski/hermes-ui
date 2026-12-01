// The Claude account pool of paseo-multi-account, for the usage-limit indicator (src/agent-limit.mjs):
// which accounts are free now and when a limited one is free again, and which account an agent runs on.
//   usage    `paseo-claude-accounts list --usage` (JSON on stdout; the daemon caches usage for 2 minutes).
//            Read on demand only while a card shows a limit, at most every `ttl` ms.
//   agents   $PASEO_HOME/claude-accounts.json `agents` (agent id -> account id), re-read when it changes.
// Off (null pool) when the command is not configured or fails: the indicator then works from the limit
// message alone.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { poolFromList } from './agent-limit.mjs';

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
      const before = JSON.stringify(this.list ? poolFromList(this.list) : null);
      this.list = next;
      if (JSON.stringify(next ? poolFromList(next) : null) !== before) this.emit('change');
    });
  }

  /** The account an agent runs on (paseo-multi-account's assignment), or null. */
  accountOf(agentId) {
    if (!this.mapFile || !agentId) return null;
    try {
      const st = fs.statSync(this.mapFile);
      if (st.mtimeMs !== this.map.mtime) this.map = { mtime: st.mtimeMs, agents: JSON.parse(fs.readFileSync(this.mapFile, 'utf8')).agents || {} };
    } catch { return null; }
    return this.map.agents[agentId] || null;
  }
}
