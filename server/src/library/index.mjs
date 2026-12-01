// The library: skills and MCP servers of every target (src/library/targets.mjs) in one view, with
// drift between the copies, actions that write to several targets at once, and a small manifest
// (<data-dir>/library.json) that remembers which targets an item should be on ("always synced").
//
// Source of truth: the last edit made through the UI (its hash is in the manifest). Changes made
// outside (an agent writing a skill, a hand edit of config.yaml) are detected by polling and shown as
// drift; only items with autoSync on propagate them to their other targets by themselves.
// See docs/decisions/0015-library-skills-and-mcp-servers.md.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import YAML from 'yaml';
import { discoverTargets, targetView } from './targets.mjs';
import { copyDir, lineDiff, listFiles, move, restoreBackup, sha256, writeAtomic, cleanName } from './fsutil.mjs';
import { readSkill, readSkillFile, readSkillTree, scanSkillDirs, skillDir, validateSkillMd, writeSkillFiles, SKILL_TEMPLATE } from './skills.mjs';
import { extraFor, fromInput, mcpHash, parsePasted, readServers, toFormat, view, writeServer, portable, maskArgs, maskUrl } from './mcp.mjs';
import { testServer } from './probe.mjs';
import { gitSource, hermesRegistry, treeFromFiles, unzip, LIMITS } from './sources.mjs';

const err = (msg, status = 400) => Object.assign(new Error(msg), { status });
const UNDO_TTL_MS = 15 * 60 * 1000;
const GROUPS = ['all', 'kind:hermes', 'kind:claude', 'kind:codex'];

export class Library extends EventEmitter {
  /**
   * @param {object} o
   * @param {string} o.dataDir     Hermes UI's data dir (library.json, library/ for parked and deleted items)
   * @param {string} [o.home]      the user's home
   * @param {string} [o.hermesHome]
   * @param {string} [o.paseoHome]
   * @param {object} [o.env]       HERMES_UI_CLAUDE_DIR, CODEX_HOME, HERMES_UI_LIBRARY_TARGETS
   * @param {string} [o.hermesBin] the hermes CLI ('' = never call it)
   * @param {number} [o.intervalS] polling interval for outside changes
   */
  constructor({ dataDir, home = os.homedir(), hermesHome, paseoHome, env = process.env, hermesBin = 'hermes', intervalS = 10 }) {
    super();
    this.home = home;
    this.opts = { home, hermesHome, paseoHome, env };
    this.hermesBin = hermesBin;
    this.intervalS = intervalS;
    this.dir = path.join(dataDir, 'library');
    this.manifestFile = path.join(dataDir, 'library.json');
    this.stashFile = path.join(this.dir, 'disabled-mcp.json');
    this.manifest = this.#load(this.manifestFile, { version: 1, items: {} });
    this.manifest.items ||= {};
    this.undos = new Map();
    this.skillCache = new Map(); // dir -> { sig, skill }
    this.fileCache = new Map(); // config file -> { sig, servers }
    this.rev = 0;
    this.lastRows = '';
    this.refresh();
  }

  // ---------- state ----------
  #load(file, def) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return structuredClone(def); } }
  #saveManifest() { writeAtomic(this.manifestFile, `${JSON.stringify(this.manifest, null, 2)}\n`, { mode: 0o600 }); }
  #stash() { return this.#load(this.stashFile, {}); }
  // Parked Claude entries keep their secrets: 0600, never sent to the client.
  #saveStash(s) { writeAtomic(this.stashFile, `${JSON.stringify(s, null, 2)}\n`, { mode: 0o600 }); }
  #skillStashDir(t) { return path.join(this.dir, 'disabled', t.id.replace(/[^A-Za-z0-9._-]/g, '_')); }

  refresh() { this.targets = discoverTargets(this.opts); return this.targets; }
  target(id) {
    const t = this.targets.find((x) => x.id === id) || this.refresh().find((x) => x.id === id);
    if (!t) throw err(`unknown target ${id}`, 404);
    return t;
  }
  #writable(t) { if (!t.writable) throw err(`${t.label} is read-only`, 403); return t; }

  /** Target set of a manifest entry → current target ids (groups like "kind:claude" follow new targets). */
  resolve(set = []) {
    const ids = new Set();
    for (const s of set) {
      if (s === 'all') this.targets.forEach((t) => ids.add(t.id));
      else if (s.startsWith('kind:')) this.targets.filter((t) => t.kind === s.slice(5)).forEach((t) => ids.add(t.id));
      else if (this.targets.some((t) => t.id === s)) ids.add(s);
    }
    return [...ids];
  }
  #cleanSet(set) {
    if (!Array.isArray(set)) throw err('targets must be a list');
    const out = [...new Set(set.map(String))].filter((s) => GROUPS.includes(s) || this.targets.some((t) => t.id === s));
    if (!out.length) throw err('no known target selected');
    return out;
  }

  // ---------- reading ----------
  #hermesDisabled(t) {
    try { return new Set((YAML.parse(fs.readFileSync(t.mcpFile, 'utf8'))?.skills?.disabled || []).map(String)); } catch { return new Set(); }
  }
  #readSkillCached(entry) {
    // Stats only (no reads): the hash is computed again when a file's time, size or count changed.
    const files = listFiles(entry.dir);
    const sig = `${files.length}:${Math.max(0, ...files.map((f) => f.mtimeMs))}:${files.reduce((n, f) => n + f.size, 0)}:${entry.linkTarget || ''}`;
    const c = this.skillCache.get(entry.dir);
    if (c && c.sig === sig) return { ...c.skill, ...entry };
    const skill = readSkill(entry);
    this.skillCache.set(entry.dir, { sig, skill });
    return skill;
  }
  /** Skills of a target: { name → copy } (a disabled Claude/Codex skill sits in the stash dir). */
  skillsOf(t) {
    const out = {};
    const disabled = t.kind === 'hermes' ? this.#hermesDisabled(t) : new Set();
    for (const e of scanSkillDirs(t.skillsDir)) if (!out[e.name]) out[e.name] = { ...this.#readSkillCached(e), enabled: !disabled.has(e.name), stashed: false };
    if (t.kind !== 'hermes') for (const e of scanSkillDirs(this.#skillStashDir(t))) if (!out[e.name]) out[e.name] = { ...this.#readSkillCached(e), enabled: false, stashed: true };
    return out;
  }
  /** MCP servers of a target as models (cached by the config file's mtime and size). */
  serversOf(t, stash = this.#stash()) {
    let sig = '';
    try { const st = fs.statSync(t.mcpFile); sig = `${st.mtimeMs}:${st.size}`; } catch { sig = 'none'; }
    const parked = stash[t.id] || {};
    sig += `:${sha256(JSON.stringify(parked))}`;
    const c = this.fileCache.get(t.id);
    if (c && c.sig === sig) return c.servers;
    let servers = {}, error = null;
    try { servers = readServers(t, parked); } catch (e) { error = `${path.basename(t.mcpFile)}: ${e.message.split('\n')[0]}`; }
    this.fileCache.set(t.id, { sig, servers, error });
    return servers;
  }
  #fileError(t) { return this.fileCache.get(t.id)?.error || null; }

  /** One row per skill and per MCP server, with each target's copy and the drift between them. */
  inventory() {
    const stash = this.#stash();
    const skills = new Map(), mcps = new Map();
    for (const t of this.targets) {
      for (const [n, s] of Object.entries(this.skillsOf(t))) { if (!skills.has(n)) skills.set(n, {}); skills.get(n)[t.id] = s; }
      for (const [n, m] of Object.entries(this.serversOf(t, stash))) { if (!mcps.has(n)) mcps.set(n, {}); mcps.get(n)[t.id] = m; }
    }
    const row = (kind, name, copies, hashOf) => {
      const item = this.manifest.items[`${kind}:${name}`];
      const set = item ? this.resolve(item.targets) : [];
      const present = Object.entries(copies);
      const newest = present.sort(([, a], [, b]) => (b.mtimeMs || 0) - (a.mtimeMs || 0))[0];
      const refHash = item && present.some(([, c]) => hashOf(c) === item.hash) ? item.hash : newest ? hashOf(newest[1]) : null;
      const ref = present.find(([, c]) => hashOf(c) === refHash)?.[0] ?? null;
      const status = {};
      for (const t of this.targets) {
        const c = copies[t.id];
        status[t.id] = !c ? 'missing' : !c.enabled ? 'disabled' : hashOf(c) === refHash ? 'same' : 'different';
      }
      const hashes = new Set(present.map(([, c]) => hashOf(c)));
      const outOfSync = item
        ? set.some((id) => !copies[id] || hashOf(copies[id]) !== refHash) || (item.hash && refHash !== item.hash)
        : hashes.size > 1;
      return { name, managed: !!item, targetSet: item?.targets ?? null, resolved: set, autoSync: !!item?.autoSync, mode: item?.mode || 'copy', ref, outOfSync, status, differs: Object.fromEntries(present.map(([id, c]) => [id, hashOf(c) !== refHash])) };
    };
    const skillRows = [...skills].map(([name, copies]) => {
      const r = row('skill', name, copies, (c) => c.hash);
      const main = copies[r.ref] || Object.values(copies)[0];
      return {
        ...r, kind: 'skill', description: main.description, category: main.category,
        copies: Object.fromEntries(Object.entries(copies).map(([id, c]) => [id, {
          enabled: c.enabled, linked: c.linked, linkTarget: c.linkTarget ? this.#short(c.linkTarget) : null, category: c.category,
          files: c.files, size: c.size, mtimeMs: c.mtimeMs, hash: c.hash.slice(0, 12), problem: c.problem, title: c.title, description: c.description,
        }])),
      };
    }).sort((a, b) => a.name.localeCompare(b.name));
    const mcpRows = [...mcps].map(([name, copies]) => {
      const r = row('mcp', name, copies, mcpHash);
      const main = copies[r.ref] || Object.values(copies)[0];
      return {
        ...r, kind: 'mcp', transport: main.transport, summary: main.transport === 'stdio' ? [main.command, ...maskArgs(main.args)].join(' ') : maskUrl(main.url),
        copies: Object.fromEntries(Object.entries(copies).map(([id, m]) => [id, view(m)])),
      };
    }).sort((a, b) => a.name.localeCompare(b.name));
    return {
      rev: this.rev,
      targets: this.targets.map((t) => ({ ...targetView(t, this.home), error: this.#fileError(t) })),
      skills: skillRows,
      mcps: mcpRows,
      hermesCli: !!this.hermesBin,
    };
  }
  #short(p) {
    if (!p) return p;
    for (const h of [this.home, realHome(this.home)]) if (p.startsWith(h + path.sep)) return `~/${p.slice(h.length + 1)}`;
    return p;
  }

  // ---------- watcher ----------
  start() {
    this.timer = setInterval(() => this.scan(), this.intervalS * 1000);
    this.timer.unref?.();
  }
  stop() { clearInterval(this.timer); }
  /** Re-reads everything; auto-sync items propagate outside changes; emits "change" when a row changed. */
  scan(reason = 'poll') {
    try {
      this.refresh();
      let inv = this.inventory();
      if (this.#autoSync(inv)) inv = this.inventory();
      const rows = JSON.stringify([inv.targets, inv.skills, inv.mcps]);
      if (rows !== this.lastRows) {
        this.lastRows = rows;
        this.rev++;
        inv.rev = this.rev;
        this.emit('change', { rev: this.rev, reason });
      }
      return inv;
    } catch (e) {
      console.error('library scan', e);
      return null;
    }
  }
  /** Items with autoSync: one copy in the set changed outside → the others follow it. Conflicts stay drift. */
  #autoSync(inv) {
    let changed = false;
    for (const [key, item] of Object.entries(this.manifest.items)) {
      if (!item.autoSync) continue;
      const [kind, name] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
      const row = (kind === 'skill' ? inv.skills : inv.mcps).find((r) => r.name === name);
      if (!row) continue;
      const set = this.resolve(item.targets);
      const hashes = kind === 'skill'
        ? Object.fromEntries(set.filter((id) => row.copies[id]).map((id) => [id, this.skillsOf(this.target(id))[name]?.hash]))
        : Object.fromEntries(set.filter((id) => row.copies[id]).map((id) => [id, mcpHash(this.serversOf(this.target(id))[name])]));
      const moved = Object.entries(hashes).filter(([, h]) => h && h !== item.hash);
      const distinct = new Set(moved.map(([, h]) => h));
      const missing = set.filter((id) => !row.copies[id]);
      if (distinct.size > 1 || (!moved.length && !missing.length)) continue;
      const source = moved[0]?.[0] ?? Object.keys(hashes)[0];
      if (!source) continue;
      const targets = set.filter((id) => id !== source && hashes[id] !== hashes[source] && this.target(id).writable);
      if (!targets.length) continue;
      try {
        if (kind === 'skill') this.syncSkill(name, { source, targets, auto: true });
        else this.syncMcp(name, { source, targets, auto: true });
        console.log(`library: auto-synced ${key} from ${source} to ${targets.join(', ')}`);
        changed = true;
      } catch (e) { console.error(`library: auto-sync of ${key} failed: ${e.message}`); }
    }
    return changed;
  }

  // ---------- transactions and undo ----------
  #tx(label) {
    const steps = [];
    const self = this;
    let stashBefore = null, manifestBefore = null;
    return {
      file(rec) { if (rec) steps.push({ t: 'file', rec }); },
      files(recs) { for (const r of recs || []) if (r) steps.push({ t: 'file', rec: r }); },
      moved(from, to) { steps.push({ t: 'moved', from, to }); },
      created(p) { steps.push({ t: 'created', p }); },
      stash(fn) {
        const s = self.#stash();
        if (!stashBefore) { stashBefore = structuredClone(s); steps.push({ t: 'stash', prev: stashBefore }); }
        fn(s);
        for (const k of Object.keys(s)) if (!Object.keys(s[k]).length) delete s[k];
        self.#saveStash(s);
      },
      manifest(fn) {
        if (!manifestBefore) { manifestBefore = structuredClone(self.manifest.items); steps.push({ t: 'manifest', prev: manifestBefore }); }
        fn(self.manifest.items);
        self.#saveManifest();
      },
      commit() {
        if (!steps.length) return null;
        const id = crypto.randomBytes(9).toString('base64url');
        self.undos.set(id, { label, at: Date.now(), steps });
        for (const [k, u] of self.undos) if (Date.now() - u.at > UNDO_TTL_MS) self.undos.delete(k);
        return id;
      },
    };
  }
  #trashPath(name) { return path.join(this.dir, 'trash', `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`, name); }

  /** Reverts one operation: files from their .bak, moved directories back, the manifest as it was. */
  undo(id) {
    const u = this.undos.get(id);
    if (!u) throw err('nothing to undo (expired?)', 404);
    this.undos.delete(id);
    const problems = [];
    for (const s of [...u.steps].reverse()) {
      try {
        if (s.t === 'file') restoreBackup(s.rec);
        else if (s.t === 'moved') { if (fs.existsSync(s.from) || isLink(s.from)) throw err(`${path.basename(s.from)} exists again`, 409); move(s.to, s.from); }
        else if (s.t === 'created') { if (fs.existsSync(s.p) || isLink(s.p)) move(s.p, this.#trashPath(path.basename(s.p))); }
        else if (s.t === 'stash') this.#saveStash(s.prev);
        else if (s.t === 'manifest') { this.manifest.items = s.prev; this.#saveManifest(); }
      } catch (e) { problems.push(e.message); }
    }
    this.skillCache.clear();
    this.scan('undo');
    if (problems.length) throw err(`partly undone: ${problems.join('; ')}`, 409);
    return { ok: true, label: u.label };
  }

  // ---------- skills ----------
  #skillCopy(t, name) { const c = this.skillsOf(t)[name]; if (!c) throw err(`${name} is not in ${t.label}`, 404); return c; }

  /** Detail of one skill in one target: its files and the SKILL.md text. */
  skillDetail(name, targetId) {
    const t = this.target(targetId);
    const c = this.#skillCopy(t, name);
    const files = Object.keys(readSkillTree(c.dir)).map((p) => ({ path: p, size: fs.statSync(path.join(c.dir, p)).size }));
    return { name, target: t.id, linked: c.linked, linkTarget: c.linkTarget ? this.#short(c.linkTarget) : null, enabled: c.enabled, category: c.category, files, skillMd: readSkillFile(c.dir, 'SKILL.md').text };
  }
  skillFile(name, targetId, rel) { const t = this.target(targetId); return readSkillFile(this.#skillCopy(t, name).dir, rel); }

  /** Creates a skill (SKILL.md + supporting files) in `targets`; the first writable one gets it first, the rest a copy or link. */
  createSkill({ name, category = null, files, targets, mode = 'copy', overwrite = false, autoSync = false }, label = 'create') {
    name = cleanName(name, 'skill name');
    if (category) category = cleanName(category, 'category');
    const set = this.#cleanSet(targets);
    const ids = this.resolve(set);
    if (!files || typeof files !== 'object' || typeof files['SKILL.md'] !== 'string' && !Buffer.isBuffer(files['SKILL.md'])) throw err('SKILL.md is required');
    const problems = validateSkillMd(String(files['SKILL.md']), name);
    if (problems.length) throw err(`SKILL.md: ${problems.join('; ')}`);
    const existing = ids.filter((id) => this.skillsOf(this.target(id))[name]);
    if (existing.length && !overwrite) throw err(`${name} exists already in ${existing.map((id) => this.target(id).label).join(', ')}`, 409);
    const [first, ...rest] = ids.map((id) => this.#writable(this.target(id)));
    const tx = this.#tx(`${label} skill ${name}`);
    const dir = this.skillsOf(first)[name]?.dir || skillDir(first, name, category);
    if (fs.existsSync(dir)) {
      // Overwrite: the old copy goes to the trash (undo brings it back).
      const real = fs.realpathSync(dir);
      const trash = this.#trashPath(name);
      move(real, trash); tx.moved(real, trash);
      fs.mkdirSync(real, { recursive: true }); tx.created(real);
      tx.files(writeSkillFiles(real, files));
    } else {
      fs.mkdirSync(dir, { recursive: true }); tx.created(dir);
      tx.files(writeSkillFiles(dir, files));
    }
    this.skillCache.delete(dir);
    if (rest.length) this.#syncSkillTx(tx, name, first, rest, mode);
    const hash = this.skillsOf(first)[name].hash;
    tx.manifest((items) => { items[`skill:${name}`] = { targets: set, hash, source: first.id, mode, autoSync: !!autoSync, updatedAt: Date.now() }; });
    const undo = tx.commit();
    this.scan(label);
    return { ok: true, undo, name, targets: ids };
  }

  /** Edits files of one copy; a managed skill's other targets get the change too. */
  updateSkill(name, { target, files, propagate = true }) {
    const t = this.#writable(this.target(target));
    const c = this.#skillCopy(t, name);
    if (!files || typeof files !== 'object' || !Object.keys(files).length) throw err('nothing to change');
    const tx = this.#tx(`edit skill ${name}`);
    tx.files(writeSkillFiles(c.dir, files));
    this.skillCache.delete(c.dir);
    const hash = this.skillsOf(t)[name].hash;
    const item = this.manifest.items[`skill:${name}`];
    let synced = [];
    if (item && propagate) {
      synced = this.resolve(item.targets).filter((id) => id !== t.id && this.target(id).writable && !sameReal(this.skillsOf(this.target(id))[name]?.dir, c.dir));
      if (synced.length) this.#syncSkillTx(tx, name, t, synced.map((id) => this.target(id)), item.mode || 'copy');
    }
    tx.manifest((items) => { if (items[`skill:${name}`]) Object.assign(items[`skill:${name}`], { hash, source: t.id, updatedAt: Date.now() }); });
    const undo = tx.commit();
    this.scan('edit');
    return { ok: true, undo, synced };
  }

  /** Copies (or links) the source copy into the targets; `dryRun` returns the plan with diffs only. */
  syncSkill(name, { source, targets, mode, dryRun = false, auto = false, track = true }) {
    const src = this.target(source);
    const c = this.#skillCopy(src, name);
    const item = this.manifest.items[`skill:${name}`];
    mode = mode || item?.mode || 'copy';
    if (!['copy', 'symlink'].includes(mode)) throw err('mode must be copy or symlink');
    const dests = [...new Set(targets)].filter((id) => id !== src.id).map((id) => this.target(id));
    if (dryRun) return { source: src.id, mode, changes: dests.map((t) => this.#skillPlan(name, c, t)) };
    dests.forEach((t) => this.#writable(t));
    const tx = this.#tx(`sync skill ${name}`);
    this.#syncSkillTx(tx, name, src, dests, mode);
    if (track) {
      tx.manifest((items) => {
        const key = `skill:${name}`;
        const prev = items[key];
        const set = [...new Set([...(prev?.targets || []), src.id, ...dests.map((t) => t.id)])];
        items[key] = { ...prev, targets: set, hash: c.hash, source: src.id, mode, autoSync: !!prev?.autoSync, updatedAt: Date.now() };
      });
    }
    const undo = auto ? null : tx.commit();
    if (!auto) this.scan('sync');
    return { ok: true, undo };
  }
  #skillPlan(name, c, t) {
    const d = this.skillsOf(t)[name];
    if (d && sameReal(d.dir, c.dir)) return { target: t.id, action: 'same', note: 'linked to the source' };
    if (!t.writable) return { target: t.id, action: 'skip', note: 'read-only' };
    if (d && d.hash === c.hash) return { target: t.id, action: 'same' };
    const a = d ? readSkillTree(d.dir) : {};
    const b = readSkillTree(c.dir);
    const files = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()
      .map((p) => ({ path: p, change: !a[p] ? 'added' : !b[p] ? 'removed' : a[p].equals(b[p]) ? null : 'changed' })).filter((f) => f.change);
    const md = (x) => (x ? x.toString('utf8') : '');
    return { target: t.id, action: d ? 'update' : 'create', linked: !!d?.linked, files, diff: lineDiff(md(a['SKILL.md']), md(b['SKILL.md'])).lines.slice(0, 400) };
  }
  #syncSkillTx(tx, name, src, dests, mode) {
    const c = this.skillsOf(src)[name];
    const srcReal = fs.realpathSync(c.dir);
    for (const t of dests) {
      const d = this.skillsOf(t)[name];
      if (d && sameReal(d.dir, c.dir)) continue;
      if (d && d.hash === c.hash && (mode === 'copy' || d.linked)) continue;
      if (d) {
        if (d.linked && mode === 'copy') {
          // A linked copy stays a link: its target is updated in place.
          const real = fs.realpathSync(d.dir);
          const trash = this.#trashPath(name);
          move(real, trash); tx.moved(real, trash);
          copyDir(srcReal, real); tx.created(real);
        } else {
          const trash = this.#trashPath(name);
          move(d.dir, trash); tx.moved(d.dir, trash);
          place(d.dir);
        }
        this.skillCache.delete(d.dir);
      } else {
        const category = t.kind === 'hermes' && src.kind === 'hermes' ? c.category : null;
        place(skillDir(t, name, category));
      }
    }
    function place(dir) {
      if (mode === 'symlink') { fs.mkdirSync(path.dirname(dir), { recursive: true }); fs.symlinkSync(srcReal, dir, 'dir'); }
      else copyDir(srcReal, dir);
      tx.created(dir);
    }
  }

  /** Removes a skill from targets (to the trash; undo brings it back). A link is removed, not its target. */
  deleteSkill(name, { targets }) {
    const ids = [...new Set(targets || [])];
    if (!ids.length) throw err('no target selected');
    const tx = this.#tx(`delete skill ${name}`);
    for (const id of ids) {
      const t = this.#writable(this.target(id));
      const c = this.skillsOf(t)[name];
      if (!c) continue;
      const trash = this.#trashPath(name);
      move(c.dir, trash); tx.moved(c.dir, trash);
      this.skillCache.delete(c.dir);
    }
    tx.manifest((items) => {
      const key = `skill:${name}`;
      if (!items[key]) return;
      const left = this.resolve(items[key].targets).filter((id) => !ids.includes(id));
      if (!left.length) delete items[key];
      else items[key].targets = left;
    });
    const undo = tx.commit();
    this.scan('delete');
    return { ok: true, undo };
  }

  #setHermesSkillEnabled(tx, t, name, on) {
    const text = fs.existsSync(t.mcpFile) ? fs.readFileSync(t.mcpFile, 'utf8') : '';
    const doc = YAML.parseDocument(text);
    if (doc.errors.length) throw err(`config.yaml does not parse: ${doc.errors[0].message}`, 409);
    const cur = (doc.getIn(['skills', 'disabled'])?.toJSON?.() ?? doc.getIn(['skills', 'disabled']) ?? []).map(String);
    const next = on ? cur.filter((x) => x !== name) : [...new Set([...cur, name])].sort();
    if (JSON.stringify(next) === JSON.stringify(cur)) return;
    if (!YAML.isMap(doc.get('skills', true))) doc.set('skills', doc.createNode({}));
    doc.setIn(['skills', 'disabled'], doc.createNode(next));
    tx.file(writeAtomic(t.mcpFile, doc.toString({ lineWidth: 0 })));
    this.fileCache.delete(t.id);
  }

  /** On/off per target. Hermes: skills.disabled in config.yaml; Claude/Codex: parked in Hermes UI's data dir. */
  setSkillEnabled(name, { target, enabled }) {
    const t = this.#writable(this.target(target));
    const c = this.#skillCopy(t, name);
    const tx = this.#tx(`${enabled ? 'enable' : 'disable'} skill ${name}`);
    if (t.kind === 'hermes') this.#setHermesSkillEnabled(tx, t, name, !!enabled);
    else if (!enabled && !c.stashed) { const to = path.join(this.#skillStashDir(t), name); move(c.dir, to); tx.moved(c.dir, to); }
    else if (enabled && c.stashed) { const to = path.join(t.skillsDir, name); if (fs.existsSync(to)) throw err(`${name} exists in ${t.label}`, 409); move(c.dir, to); tx.moved(c.dir, to); }
    this.skillCache.clear();
    const undo = tx.commit();
    this.scan('toggle');
    return { ok: true, undo };
  }

  /** A new skill from a source: paste (files), upload (files / zip), git, registry. */
  async importSkill({ source, targets, mode = 'copy', overwrite = false, category = null, ...rest }) {
    let tree;
    if (source === 'paste' || source === 'upload') {
      if (rest.zip) tree = treeFromFiles(unzip(Buffer.from(String(rest.zip), 'base64')));
      else if (Array.isArray(rest.files)) {
        if (rest.files.length > LIMITS.files) throw err(`more than ${LIMITS.files} files`, 413);
        tree = treeFromFiles(rest.files.map((f) => ({ path: f.path, data: f.base64 != null ? Buffer.from(String(f.base64), 'base64') : Buffer.from(String(f.text ?? ''), 'utf8') })));
      } else if (typeof rest.skillMd === 'string') tree = treeFromFiles([{ path: 'SKILL.md', data: Buffer.from(rest.skillMd) }]);
      else throw err('nothing to import');
    } else if (source === 'git') {
      const r = await gitSource(rest.url, { subdir: rest.subdir });
      if (r.candidates) return { candidates: r.candidates };
      tree = r.tree;
    } else if (source === 'registry') {
      if (!this.hermesBin) throw err('the Hermes registry needs the hermes CLI', 501);
      tree = await hermesRegistry(this.hermesBin).fetch(rest.id);
    } else throw err(`unknown source ${source}`);
    if (rest.name) tree.name = cleanName(rest.name, 'skill name');
    const files = { ...tree.files, 'SKILL.md': tree.files['SKILL.md'].toString('utf8') };
    return this.createSkill({ name: tree.name, category: category || tree.category || null, files, targets, mode, overwrite }, `import (${source})`);
  }
  registrySearch(q) {
    if (!this.hermesBin) throw err('the Hermes registry needs the hermes CLI', 501);
    return hermesRegistry(this.hermesBin).search(q);
  }

  // ---------- MCP servers ----------
  #server(t, name) { const m = this.serversOf(t)[name]; if (!m) throw err(`${name} is not in ${t.label}`, 404); return m; }

  /** Writes a model into a target in its format; Claude: disabled entries live in the stash, not in .claude.json. */
  #putServer(tx, t, name, model, { enabled = model.enabled !== false, extra = {} } = {}) {
    const entry = toFormat(t.mcpFormat, { ...model, enabled }, extra);
    if (t.mcpFormat === 'claude-json') {
      if (enabled) { tx.file(writeServer(t, name, entry)); if (this.#stash()[t.id]?.[name]) tx.stash((s) => { delete s[t.id][name]; }); }
      else { tx.file(writeServer(t, name, null)); tx.stash((s) => { (s[t.id] ||= {})[name] = entry; }); }
    } else tx.file(writeServer(t, name, entry));
    this.fileCache.delete(t.id);
  }
  #dropServer(tx, t, name) {
    tx.file(writeServer(t, name, null));
    if (t.mcpFormat === 'claude-json' && this.#stash()[t.id]?.[name]) tx.stash((s) => { delete s[t.id][name]; });
    this.fileCache.delete(t.id);
  }

  /** Adds servers (form input or pasted config) to `targets`. */
  addMcp({ name, input, paste, targets, overwrite = false, autoSync = false }) {
    const set = this.#cleanSet(targets);
    const ids = this.resolve(set);
    const models = paste != null ? parsePasted(paste, name ? cleanName(name, 'server name') : null) : [fromInput(cleanName(name, 'server name'), input)];
    for (const m of models) {
      cleanName(m.name, 'server name');
      if (m.transport === 'stdio' ? !m.command : !m.url) throw err(`${m.name}: needs a command or a url`);
    }
    const clash = models.flatMap((m) => ids.filter((id) => this.serversOf(this.target(id))[m.name]).map((id) => `${m.name} (${this.target(id).label})`));
    if (clash.length && !overwrite) throw err(`exists already: ${clash.join(', ')}`, 409);
    const tx = this.#tx(`add MCP ${models.map((m) => m.name).join(', ')}`);
    for (const id of ids) {
      const t = this.#writable(this.target(id));
      for (const m of models) this.#putServer(tx, t, m.name, { ...m, enabled: true }, { extra: extraFor(t, m, { mcpFormat: FORMAT_FROM_PASTE(paste) }) });
    }
    tx.manifest((items) => { for (const m of models) items[`mcp:${m.name}`] = { targets: set, hash: mcpHash(m), source: ids[0], autoSync: !!autoSync, updatedAt: Date.now() }; });
    const undo = tx.commit();
    this.scan('add');
    return { ok: true, undo, names: models.map((m) => m.name), targets: ids };
  }

  /** Edits one target's copy (write-only secrets merged from it); a managed server's other targets follow. */
  updateMcp(name, { target, input, propagate = true }) {
    const t = this.#writable(this.target(target));
    const prev = this.#server(t, name);
    const m = fromInput(name, input, prev);
    const tx = this.#tx(`edit MCP ${name}`);
    this.#putServer(tx, t, name, m, { enabled: prev.enabled, extra: prev.extra });
    const item = this.manifest.items[`mcp:${name}`];
    let synced = [];
    if (item && propagate) {
      synced = this.resolve(item.targets).filter((id) => id !== t.id && this.target(id).writable);
      for (const id of synced) {
        const t2 = this.target(id);
        const p2 = this.serversOf(t2)[name];
        this.#putServer(tx, t2, name, m, { enabled: p2 ? p2.enabled : true, extra: p2?.extra || {} });
      }
    }
    tx.manifest((items) => { if (items[`mcp:${name}`]) Object.assign(items[`mcp:${name}`], { hash: mcpHash(m), source: t.id, updatedAt: Date.now() }); });
    const undo = tx.commit();
    this.scan('edit');
    return { ok: true, undo, synced };
  }

  syncMcp(name, { source, targets, dryRun = false, auto = false, track = true }) {
    const src = this.target(source);
    const m = this.#server(src, name);
    const dests = [...new Set(targets)].filter((id) => id !== src.id).map((id) => this.target(id));
    if (dryRun) return { source: src.id, changes: dests.map((t) => this.#mcpPlan(name, m, t)) };
    dests.forEach((t) => this.#writable(t));
    const tx = this.#tx(`sync MCP ${name}`);
    for (const t of dests) {
      const p = this.serversOf(t)[name];
      if (p && mcpHash(p) === mcpHash(m)) continue;
      this.#putServer(tx, t, name, { ...m, tools: t.mcpFormat === src.mcpFormat || t.kind !== 'claude' ? m.tools : {} }, { enabled: p ? p.enabled : true, extra: p?.extra || extraFor(t, m, src) });
    }
    if (track) {
      tx.manifest((items) => {
        const key = `mcp:${name}`;
        const prev = items[key];
        items[key] = { ...prev, targets: [...new Set([...(prev?.targets || []), src.id, ...dests.map((t) => t.id)])], hash: mcpHash(m), source: src.id, autoSync: !!prev?.autoSync, updatedAt: Date.now() };
      });
    }
    const undo = auto ? null : tx.commit();
    if (!auto) this.scan('sync');
    return { ok: true, undo };
  }
  #mcpPlan(name, m, t) {
    const p = this.serversOf(t)[name];
    if (!t.writable) return { target: t.id, action: 'skip', note: 'read-only' };
    if (p && mcpHash(p) === mcpHash(m)) return { target: t.id, action: 'same' };
    const show = (x) => (x ? JSON.stringify({ ...portable({ ...x, args: maskArgs(x.args), url: maskUrl(x.url) }), env: keysMasked(x.env), headers: keysMasked(x.headers) }, null, 2) : '');
    const notes = [];
    if (t.kind === 'claude' && (m.tools?.include || m.tools?.exclude)) notes.push('tool filters are not supported by Claude Code and are left out');
    if (t.kind === 'codex' && m.transport === 'sse') notes.push('Codex speaks streamable HTTP, not SSE');
    if (p) {
      const changedSecrets = Object.keys({ ...m.env, ...m.headers }).filter((k) => (m.env?.[k] ?? m.headers?.[k]) !== (p.env?.[k] ?? p.headers?.[k]) && k in { ...p.env, ...p.headers });
      if (changedSecrets.length) notes.push(`values change for ${changedSecrets.join(', ')}`);
    }
    return { target: t.id, action: p ? 'update' : 'create', notes, diff: lineDiff(show(p), show(m)).lines };
  }

  removeMcp(name, { targets }) {
    const ids = [...new Set(targets || [])];
    if (!ids.length) throw err('no target selected');
    const tx = this.#tx(`remove MCP ${name}`);
    for (const id of ids) {
      const t = this.#writable(this.target(id));
      if (this.serversOf(t)[name]) this.#dropServer(tx, t, name);
    }
    tx.manifest((items) => {
      const key = `mcp:${name}`;
      if (!items[key]) return;
      const left = this.resolve(items[key].targets).filter((id) => !ids.includes(id));
      if (!left.length) delete items[key];
      else items[key].targets = left;
    });
    const undo = tx.commit();
    this.scan('remove');
    return { ok: true, undo };
  }

  setMcpEnabled(name, { target, enabled }) {
    const t = this.#writable(this.target(target));
    const m = this.#server(t, name);
    const tx = this.#tx(`${enabled ? 'enable' : 'disable'} MCP ${name}`);
    this.#putServer(tx, t, name, m, { enabled: !!enabled, extra: m.extra });
    const undo = tx.commit();
    this.scan('toggle');
    return { ok: true, undo };
  }

  /** Starts / calls the server once (explicit click only) and lists its tools. */
  async testMcp(name, { target }) {
    const t = this.target(target);
    return testServer(t, this.#server(t, name), { hermesBin: this.hermesBin });
  }

  /** The target set of an item ("always synced") and whether outside changes propagate by themselves. */
  setItem(kind, name, { targets, autoSync, mode }) {
    if (!['skill', 'mcp'].includes(kind)) throw err('kind must be skill or mcp');
    const key = `${kind}:${name}`;
    const inv = this.inventory();
    const row = (kind === 'skill' ? inv.skills : inv.mcps).find((r) => r.name === name);
    if (!row) throw err(`${name} not found`, 404);
    const tx = this.#tx(`targets of ${name}`);
    tx.manifest((items) => {
      if (targets === null) { delete items[key]; return; }
      const prev = items[key];
      const set = targets ? this.#cleanSet(targets) : prev?.targets || Object.keys(row.copies);
      const ref = row.ref && (kind === 'skill' ? this.skillsOf(this.target(row.ref))[name]?.hash : mcpHash(this.serversOf(this.target(row.ref))[name]));
      items[key] = { ...prev, targets: set, hash: prev?.hash || ref, source: prev?.source || row.ref, autoSync: autoSync ?? !!prev?.autoSync, mode: mode || prev?.mode || 'copy', updatedAt: Date.now() };
    });
    const undo = tx.commit();
    this.scan('targets');
    return { ok: true, undo };
  }

  sources() {
    return [
      { id: 'paste', kind: 'skill', available: true },
      { id: 'upload', kind: 'skill', available: true },
      { id: 'git', kind: 'skill', available: true },
      { id: 'registry', kind: 'skill', available: !!this.hermesBin },
      { id: 'paste', kind: 'mcp', available: true },
    ];
  }
  template(name) { return SKILL_TEMPLATE(name || 'my-skill'); }
}

const realHome = (h) => { try { return fs.realpathSync(h); } catch { return h; } };
const isLink = (p) => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } };
const sameReal = (a, b) => { try { return !!a && !!b && fs.realpathSync(a) === fs.realpathSync(b); } catch { return false; } };
const keysMasked = (o) => Object.fromEntries(Object.keys(o || {}).sort().map((k) => [k, '••••••']));
// Pasted Hermes YAML keeps its Hermes-only keys when written to Hermes targets (and TOML to Codex).
const FORMAT_FROM_PASTE = (paste) => (paste == null ? null : /\[mcp_servers\./.test(paste) ? 'codex-toml' : /^\s*mcp_servers\s*:/m.test(paste) ? 'hermes-yaml' : 'claude-json');
