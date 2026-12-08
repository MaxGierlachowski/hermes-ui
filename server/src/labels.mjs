// Labels inside a project = Hermes projects of the active profile (docs/decisions/0024-projects-and-labels.md).
// Hermes keeps them (`projects.list|create|update|delete` on the gateway); a chat belongs to one through
// its session row: `project_id` (newer Hermes) or else the folder it runs in (`cwd`, the project folder that
// contains it most closely, as Hermes' own project tree decides). Chats no project claims carry `default`.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_LABEL, LABEL_COLORS, isLabelColor, labelColorOf } from '../../shared/labels.ts';

const NAME_MAX = 40;

export const slugify = (name) => String(name).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'label';

const within = (dir, p) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : `${dir}${path.sep}`);

/** The label of a session row ({ cwd, project_id }) among the active projects. */
export function labelOfRow(row, projects) {
  if (row?.project_id && projects.some((p) => p.id === row.project_id)) return row.project_id;
  const cwd = row?.cwd ? path.resolve(row.cwd) : '';
  if (!cwd) return DEFAULT_LABEL;
  let best = null;
  let depth = -1;
  for (const p of projects) {
    for (const f of p.folders || []) {
      const dir = path.resolve(f.path);
      if (within(dir, cwd) && dir.length > depth) { best = p.id; depth = dir.length; }
    }
  }
  return best || DEFAULT_LABEL;
}

const isUnsupported = (err) => err?.code === -32601 || /method not found|unknown method/i.test(err?.message || '');
const badRequest = (msg) => Object.assign(new Error(msg), { status: 400 });

const sameName = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const listProjects = async (call) => ((await call('projects.list', {}, 15000))?.projects || []).filter((p) => p && !p.archived && p.id);

export class Labels {
  /**
   * `dir()`: where new labels get their folder (`<projects dir>/<Bereich>/<slug>`). `peers()`: the other
   * agents of the Bereich (ADR 0025); every label exists in each of them as a Hermes project of the same
   * name and folder, the lead agent's project id is the label's id.
   */
  constructor({ gateway, dir, peers = () => [], onChange = () => {} }) {
    this.gateway = gateway;
    this.dir = dir;
    this.peers = peers;
    this.onChange = onChange;
    this.reset();
  }

  /** Forget the projects of the previous profile. */
  reset() {
    this.supported = false;
    this.projects = [];
    this.peerProjects = new Map(); // agent -> its projects
    this.sig = '';
  }

  #peerCall(agent) { return (m, p, ms) => this.gateway.callAs(agent, m, p, ms); }
  #livePeers() { return this.peers().filter((a) => this.gateway.of?.(a)?.connected); }

  /** Re-reads the projects of every agent from Hermes, brings each the labels it lacks; `onChange` when the set changed. */
  async refresh() {
    if (!this.gateway.connected) return;
    let projects = [];
    let supported = true;
    try {
      projects = await listProjects((m, p, ms) => this.gateway.call(m, p, ms));
    } catch (err) {
      if (!isUnsupported(err)) return; // keep what we have (connection trouble)
      supported = false;
    }
    this.supported = supported;
    this.projects = projects;
    if (supported) await this.#syncPeers();
    const sig = JSON.stringify(this.projects.map((p) => [p.id, p.name, p.color, p.primary_path, (p.folders || []).map((f) => f.path)]));
    if (sig !== this.sig) { this.sig = sig; this.onChange(); }
  }

  // Labels are per Bereich: what one agent has, the others get too (same name, folder and colour).
  async #syncPeers() {
    for (const name of [...this.peerProjects.keys()]) if (!this.peers().includes(name)) this.peerProjects.delete(name);
    const all = [{ call: (m, p, ms) => this.gateway.call(m, p, ms), lead: true }, ...this.#livePeers().map((a) => ({ agent: a, call: this.#peerCall(a) }))];
    for (const a of all) {
      if (a.lead) { a.projects = this.projects; continue; }
      try { a.projects = await listProjects(a.call); } catch { a.projects = null; }
    }
    const known = all.filter((a) => a.projects);
    for (const a of known) {
      for (const b of known) {
        if (a === b) continue;
        for (const p of b.projects) {
          if (a.projects.some((q) => sameName(q.name, p.name))) continue;
          const folders = (p.folders || []).map((f) => f.path);
          const primary = p.primary_path || folders[0];
          try {
            const r = await a.call('projects.create', { name: p.name, folders: folders.length ? folders : [primary], primary_path: primary, color: p.color || LABEL_COLORS.gray }, 15000);
            if (r?.project) a.projects.push(r.project);
          } catch (err) { console.warn(`label ${p.name} for ${a.agent || 'lead'}: ${err.message}`); }
        }
      }
    }
    for (const a of known) if (a.agent) this.peerProjects.set(a.agent, a.projects);
  }

  /** The project behind a label in one agent (its own id), or null. */
  projectFor(id, agent) {
    const lead = this.byId(id);
    if (!lead || !agent || !this.peerProjects.has(agent)) return lead;
    return this.peerProjects.get(agent).find((p) => sameName(p.name, lead.name)) || null;
  }

  // The same change in every other agent that has a project of that name.
  async #eachPeer(name, fn) {
    for (const a of this.#livePeers()) {
      const p = (this.peerProjects.get(a) || []).find((q) => sameName(q.name, name));
      if (p) await fn(this.#peerCall(a), p).catch((err) => console.warn(`label ${name} for ${a}: ${err.message}`));
    }
  }

  view(p) {
    return { id: p.id, name: p.name, color: labelColorOf(p.color), path: p.primary_path || p.folders?.[0]?.path || null, isDefault: false };
  }

  list() {
    return [{ id: DEFAULT_LABEL, name: 'Default', color: 'gray', path: null, isDefault: true }, ...this.projects.map((p) => this.view(p))];
  }

  byId(id) {
    return this.projects.find((p) => p.id === id) || null;
  }

  labelOf(row) {
    if (!this.supported) return DEFAULT_LABEL;
    const own = row?.agent && this.peerProjects.get(row.agent);
    if (!own) return labelOfRow(row, this.projects);
    const p = own.find((q) => q.id === labelOfRow(row, own));
    return (p && this.projects.find((q) => sameName(q.name, p.name))?.id) || DEFAULT_LABEL;
  }

  /** Chats per label over the whole database (not only what a client has loaded). */
  counts(rows) {
    const out = {};
    for (const row of rows) { const id = this.labelOf(row); out[id] = (out[id] || 0) + 1; }
    return out;
  }

  #checkName(name, except = null) {
    const n = String(name ?? '').trim();
    if (!n) throw badRequest('name required');
    if (n.length > NAME_MAX) throw badRequest(`name longer than ${NAME_MAX} characters`);
    const lower = n.toLowerCase();
    if (lower === DEFAULT_LABEL || this.projects.some((p) => p.id !== except && p.name.toLowerCase() === lower)) throw badRequest('a label with this name exists');
    return n;
  }

  /** A new Hermes project with its own folder: `folder` (an existing one) or `<dir>/<slug>`, created here. */
  async create({ name, color = 'gray', folder } = {}) {
    if (!this.supported) throw badRequest('this Hermes gateway has no projects');
    const n = this.#checkName(name);
    if (!isLabelColor(color)) throw badRequest('unknown color');
    let dir;
    if (folder) {
      const raw = String(folder).trim().replace(/^~(?=$|\/)/, os.homedir());
      if (!path.isAbsolute(raw)) throw badRequest('folder must be an absolute path');
      dir = path.resolve(raw);
    } else {
      const base = path.join(this.dir(), slugify(n));
      dir = base;
      for (let i = 2; this.projects.some((p) => (p.folders || []).some((f) => path.resolve(f.path) === dir)); i++) dir = `${base}-${i}`;
    }
    fs.mkdirSync(dir, { recursive: true });
    const r = await this.gateway.call('projects.create', { name: n, folders: [dir], primary_path: dir, color: LABEL_COLORS[color] }, 15000);
    await this.refresh();
    return r?.project ? this.view(r.project) : null;
  }

  async update(id, { name, color } = {}) {
    if (id === DEFAULT_LABEL) throw badRequest('the Default label cannot be changed');
    if (!this.byId(id)) throw Object.assign(new Error('label not found'), { status: 404 });
    const patch = { id };
    if (name !== undefined) patch.name = this.#checkName(name, id);
    if (color !== undefined) {
      if (!isLabelColor(color)) throw badRequest('unknown color');
      patch.color = LABEL_COLORS[color];
    }
    const old = this.byId(id).name;
    const r = await this.gateway.call('projects.update', patch, 15000);
    await this.#eachPeer(old, (call, p) => call('projects.update', { ...patch, id: p.id }, 15000));
    await this.refresh();
    return r?.project ? this.view(r.project) : null;
  }

  /** Deletes the Hermes project (its folder stays on disk); its chats carry Default from then on. */
  async remove(id) {
    if (id === DEFAULT_LABEL) throw badRequest('the Default label cannot be deleted');
    if (!this.byId(id)) throw Object.assign(new Error('label not found'), { status: 404 });
    const name = this.byId(id).name;
    await this.gateway.call('projects.delete', { id }, 15000);
    await this.#eachPeer(name, (call, p) => call('projects.delete', { id: p.id }, 15000));
    await this.refresh();
  }
}
