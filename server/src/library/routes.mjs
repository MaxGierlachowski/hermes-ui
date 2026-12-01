// HTTP API of the library (/api/library/…). Called by server.mjs after the auth check, so every route
// needs the same token, device cookie, iroh identity or proxy headers as the rest of the API.
//
//   GET    /api/library                              targets + one row per skill and MCP server
//   GET    /api/library/sources | template | registry?q=
//   POST   /api/library/skills                       create  { name, category?, skillMd, files?, targets, mode?, autoSync? }
//   POST   /api/library/skills/import                { source: paste|upload|git|registry, targets, … }
//   GET    /api/library/skills/:name?target=         files + SKILL.md of one copy
//   GET    /api/library/skills/:name/file?target=&path=
//   PUT    /api/library/skills/:name                 { target, files: { path: text | null } }
//   DELETE /api/library/skills/:name?targets=a,b
//   POST   /api/library/skills/:name/enabled         { target, enabled }
//   POST   /api/library/skills/:name/sync            { source, targets, mode?, dryRun? }
//   POST   /api/library/mcps                         { name?, input? | paste?, targets }
//   PUT    /api/library/mcps/:name                   { target, input }
//   DELETE /api/library/mcps/:name?targets=a,b
//   POST   /api/library/mcps/:name/enabled | sync | test
//   PUT    /api/library/items/:kind/:name            { targets | null, autoSync?, mode? }
//   POST   /api/library/undo                         { id }

const NAME = '([^/]+)';
const re = (s) => new RegExp(`^/api/library${s}$`);
const ROUTES = {
  skill: re(`/skills/${NAME}`),
  skillFile: re(`/skills/${NAME}/file`),
  skillAction: re(`/skills/${NAME}/(enabled|sync)`),
  mcp: re(`/mcps/${NAME}`),
  mcpAction: re(`/mcps/${NAME}/(enabled|sync|test)`),
  item: re(`/items/(skill|mcp)/${NAME}`),
};

/** A name from the URL: whatever the folder or key is called, but never a path. */
function nameOf(raw) {
  const s = decodeURIComponent(raw);
  if (!s || s.length > 200 || /[/\\\0]/.test(s) || s === '.' || s === '..') throw Object.assign(new Error('invalid name'), { status: 400 });
  return s;
}
const list = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);

/** Handles a /api/library request; returns false when the path is not one of ours. */
export async function handleLibrary(lib, { req, res, p, url, send, readJson, actor }) {
  if (p !== '/api/library' && !p.startsWith('/api/library/')) return false;
  if (!lib) return send(res, 404, { error: 'library disabled (HERMES_UI_LIBRARY=off)' }), true;
  const M = req.method;
  const log = (what) => console.log(`library: ${what} by ${actor}`);
  let m;

  if (p === '/api/library' && M === 'GET') return send(res, 200, lib.inventory()), true;
  if (p === '/api/library/sources' && M === 'GET') return send(res, 200, { sources: lib.sources() }), true;
  if (p === '/api/library/template' && M === 'GET') return send(res, 200, { skillMd: lib.template(url.searchParams.get('name')) }), true;
  if (p === '/api/library/registry' && M === 'GET') return send(res, 200, { results: await lib.registrySearch(url.searchParams.get('q') || '') }), true;
  if (p === '/api/library/undo' && M === 'POST') {
    const { id } = await readJson(req);
    const r = lib.undo(String(id || ''));
    log(`undo ${r.label}`);
    return send(res, 200, r), true;
  }

  // ---- skills ----
  if (p === '/api/library/skills' && M === 'POST') {
    const b = await readJson(req);
    const files = { ...(b.files && typeof b.files === 'object' ? b.files : {}), 'SKILL.md': String(b.skillMd ?? '') };
    const r = lib.createSkill({ name: b.name, category: b.category || null, files, targets: b.targets, mode: b.mode, overwrite: !!b.overwrite, autoSync: !!b.autoSync });
    log(`create skill ${r.name} in ${r.targets.join(', ')}`);
    return send(res, 200, r), true;
  }
  if (p === '/api/library/skills/import' && M === 'POST') {
    const b = await readJson(req);
    const r = await lib.importSkill(b);
    if (!r.candidates) log(`import skill ${r.name} (${b.source}) into ${r.targets.join(', ')}`);
    return send(res, 200, r), true;
  }
  if ((m = p.match(ROUTES.skillFile)) && M === 'GET') {
    return send(res, 200, lib.skillFile(nameOf(m[1]), url.searchParams.get('target'), url.searchParams.get('path'))), true;
  }
  if ((m = p.match(ROUTES.skillAction)) && M === 'POST') {
    const name = nameOf(m[1]);
    const b = await readJson(req);
    if (m[2] === 'enabled') { const r = lib.setSkillEnabled(name, b); log(`${b.enabled ? 'enable' : 'disable'} skill ${name} in ${b.target}`); return send(res, 200, r), true; }
    const r = lib.syncSkill(name, { source: b.source, targets: list(b.targets?.join?.(',') ?? b.targets), mode: b.mode, dryRun: !!b.dryRun });
    if (!b.dryRun) log(`sync skill ${name} from ${b.source} to ${b.targets}`);
    return send(res, 200, r), true;
  }
  if ((m = p.match(ROUTES.skill))) {
    const name = nameOf(m[1]);
    if (M === 'GET') return send(res, 200, lib.skillDetail(name, url.searchParams.get('target'))), true;
    if (M === 'PUT') {
      const b = await readJson(req);
      const r = lib.updateSkill(name, { target: b.target, files: b.files, propagate: b.propagate !== false });
      log(`edit skill ${name} in ${b.target}${r.synced.length ? ` (+ ${r.synced.join(', ')})` : ''}`);
      return send(res, 200, r), true;
    }
    if (M === 'DELETE') {
      const r = lib.deleteSkill(name, { targets: list(url.searchParams.get('targets')) });
      log(`delete skill ${name} from ${url.searchParams.get('targets')}`);
      return send(res, 200, r), true;
    }
  }

  // ---- MCP servers ----
  if (p === '/api/library/mcps' && M === 'POST') {
    const b = await readJson(req);
    const r = lib.addMcp({ name: b.name, input: b.input, paste: b.paste, targets: b.targets, overwrite: !!b.overwrite, autoSync: !!b.autoSync });
    log(`add MCP ${r.names.join(', ')} to ${r.targets.join(', ')}`);
    return send(res, 200, r), true;
  }
  if ((m = p.match(ROUTES.mcpAction)) && M === 'POST') {
    const name = nameOf(m[1]);
    const b = await readJson(req);
    if (m[2] === 'enabled') { const r = lib.setMcpEnabled(name, b); log(`${b.enabled ? 'enable' : 'disable'} MCP ${name} in ${b.target}`); return send(res, 200, r), true; }
    if (m[2] === 'test') { log(`test MCP ${name} in ${b.target}`); return send(res, 200, await lib.testMcp(name, { target: b.target })), true; }
    const r = lib.syncMcp(name, { source: b.source, targets: list(b.targets?.join?.(',') ?? b.targets), dryRun: !!b.dryRun });
    if (!b.dryRun) log(`sync MCP ${name} from ${b.source} to ${b.targets}`);
    return send(res, 200, r), true;
  }
  if ((m = p.match(ROUTES.mcp))) {
    const name = nameOf(m[1]);
    if (M === 'PUT') {
      const b = await readJson(req);
      const r = lib.updateMcp(name, { target: b.target, input: b.input, propagate: b.propagate !== false });
      log(`edit MCP ${name} in ${b.target}${r.synced.length ? ` (+ ${r.synced.join(', ')})` : ''}`);
      return send(res, 200, r), true;
    }
    if (M === 'DELETE') {
      const r = lib.removeMcp(name, { targets: list(url.searchParams.get('targets')) });
      log(`remove MCP ${name} from ${url.searchParams.get('targets')}`);
      return send(res, 200, r), true;
    }
  }

  if ((m = p.match(ROUTES.item)) && M === 'PUT') {
    const b = await readJson(req);
    const r = lib.setItem(m[1], nameOf(m[2]), { targets: b.targets === null ? null : b.targets, autoSync: b.autoSync, mode: b.mode });
    log(`targets of ${m[1]} ${m[2]}: ${b.targets === null ? 'unmanaged' : (b.targets || []).join(', ')}${b.autoSync ? ' (auto)' : ''}`);
    return send(res, 200, r), true;
  }
  return send(res, 404, { error: 'not found' }), true;
}
