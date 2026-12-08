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

export class Labels {
  /** `dir()`: where new labels get their folder (`<projects dir>/<profile>/<slug>`). */
  constructor({ gateway, dir, onChange = () => {} }) {
    this.gateway = gateway;
    this.dir = dir;
    this.onChange = onChange;
    this.reset();
  }

  /** Forget the projects of the previous profile. */
  reset() {
    this.supported = false;
    this.projects = [];
    this.sig = '';
  }

  /** Re-reads the active profile's projects from Hermes; `onChange` when the set changed. */
  async refresh() {
    if (!this.gateway.connected) return;
    let projects = [];
    let supported = true;
    try {
      const r = await this.gateway.call('projects.list', {}, 15000);
      projects = (r?.projects || []).filter((p) => p && !p.archived && p.id);
    } catch (err) {
      if (!isUnsupported(err)) return; // keep what we have (connection trouble)
      supported = false;
    }
    this.supported = supported;
    this.projects = projects;
    const sig = JSON.stringify(projects.map((p) => [p.id, p.name, p.color, p.primary_path, (p.folders || []).map((f) => f.path)]));
    if (sig !== this.sig) { this.sig = sig; this.onChange(); }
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
    return this.supported ? labelOfRow(row, this.projects) : DEFAULT_LABEL;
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
    const r = await this.gateway.call('projects.update', patch, 15000);
    await this.refresh();
    return r?.project ? this.view(r.project) : null;
  }

  /** Deletes the Hermes project (its folder stays on disk); its chats carry Default from then on. */
  async remove(id) {
    if (id === DEFAULT_LABEL) throw badRequest('the Default label cannot be deleted');
    if (!this.byId(id)) throw Object.assign(new Error('label not found'), { status: 404 });
    await this.gateway.call('projects.delete', { id }, 15000);
    await this.refresh();
  }
}
