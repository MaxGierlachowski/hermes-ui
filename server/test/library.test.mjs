// The library (src/library/): target discovery, inventory and drift, the three MCP formats, atomic
// writes with .bak, secret masking, path checks, sync, undo — all on a throwaway HOME with neutral
// example skills (brainstorming, pdf) and servers (github, filesystem, time).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import YAML from 'yaml';
import * as TOML from 'smol-toml';
import { discoverTargets } from '../src/library/targets.mjs';
import { Library } from '../src/library/index.mjs';
import { fromInput, maskArgs, maskUrl, parsePasted, readServers, toClaude, toCodex, toHermes, view, writeClaudeServer, writeCodexServer, writeHermesServer, MASK } from '../src/library/mcp.mjs';
import { cleanRel, inside, lineDiff, writeAtomic, restoreBackup } from '../src/library/fsutil.mjs';
import { unzip, treeFromFiles } from '../src/library/sources.mjs';
import { validateSkillMd } from '../src/library/skills.mjs';
import { startServer } from './helpers/server.mjs';

const SECRET = 'ghp_TESTSECRET0123456789abcdefABCDEF';
const HEADER_SECRET = 'Bearer sk-test-header-secret-0123456789';
const skillMd = (name, description = `Use ${name} for examples.`, body = `# ${name}\n`) => `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}`;
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

/** A home with Hermes (+ a profile), two Claude dirs (one via a Paseo provider), Codex and a linked skill. */
function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-ui-lib-'));
  const h = (...p) => path.join(home, ...p);
  write(h('.hermes', 'config.yaml'), `# Hermes config (comment kept)\nmodel: test-model # inline comment\n\nmcp_servers:\n  # the GitHub server\n  github:\n    command: npx\n    args: ["-y", "@modelcontextprotocol/server-github"]\n    env:\n      GITHUB_TOKEN: ${SECRET}\n    timeout: 30\n    tools:\n      include: [search_repositories]\nskills:\n  disabled: []\n`);
  write(h('.hermes', 'skills', 'creative', 'brainstorming', 'SKILL.md'), skillMd('brainstorming'));
  write(h('.hermes', 'skills', 'creative', 'brainstorming', 'references', 'methods.md'), '- six hats\n');
  write(h('.hermes', 'profiles', 'work', 'config.yaml'), 'model: other\n');
  write(h('.hermes', 'profiles', 'work', 'skills', 'brainstorming', 'SKILL.md'), skillMd('brainstorming', 'An older text.'));
  write(h('.claude', 'skills', 'pdf', 'SKILL.md'), skillMd('pdf'));
  write(h('.claude.json'), `${JSON.stringify({ numStartups: 3, projects: { '/tmp/x': { allowedTools: [] } }, mcpServers: { filesystem: { type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'], env: {} } } }, null, 2)}\n`);
  write(h('shared-skills', 'brainstorming', 'SKILL.md'), skillMd('brainstorming'));
  write(h('shared-skills', 'brainstorming', 'references', 'methods.md'), '- six hats\n');
  fs.mkdirSync(h('.claude', 'skills'), { recursive: true });
  fs.symlinkSync(h('shared-skills', 'brainstorming'), h('.claude', 'skills', 'brainstorming'));
  write(h('.paseo', 'config.json'), JSON.stringify({ agents: { providers: { claude: { enabled: true }, 'claude-alt': { extends: 'claude', label: 'Claude (Alt)', env: { CLAUDE_CONFIG_DIR: h('.claude-alt') }, enabled: false }, codex: { enabled: false } } } }));
  write(h('.claude-alt', '.claude.json'), '{\n  "mcpServers": {}\n}\n');
  write(h('.codex', 'config.toml'), `# Codex config\nmodel = "m"\n\n[mcp_servers.time]\ncommand = "uvx"\nargs = ["mcp-server-time"]\n\n[profiles.fast]\nmodel = "small" # stays\n`);
  return home;
}
const newLib = (home, extra = {}) => new Library({ dataDir: path.join(home, 'data'), home, hermesHome: path.join(home, '.hermes'), paseoHome: path.join(home, '.paseo'), env: {}, hermesBin: '', ...extra });
const row = (inv, kind, name) => inv[kind === 'skill' ? 'skills' : 'mcps'].find((r) => r.name === name);

// ---------- discovery ----------
test('discovery: Hermes home + profiles, Claude dirs from Paseo providers, Codex, extra targets', () => {
  const home = fixture();
  const ts = discoverTargets({ home, env: { HERMES_UI_LIBRARY_TARGETS: `claude=${path.join(home, 'extra-claude')}=Lab` } });
  const byId = Object.fromEntries(ts.map((t) => [t.id, t]));
  assert.deepEqual(ts.map((t) => t.id), ['hermes', 'hermes:work', 'claude', 'claude:claude-alt', 'codex', 'claude:lab']);
  assert.equal(byId.hermes.mcpFile, path.join(home, '.hermes', 'config.yaml'));
  assert.equal(byId['hermes:work'].profile, 'work');
  assert.equal(byId.claude.mcpFile, path.join(home, '.claude.json'), 'default dir: user MCPs in ~/.claude.json');
  assert.equal(byId['claude:claude-alt'].mcpFile, path.join(home, '.claude-alt', '.claude.json'));
  assert.equal(byId['claude:claude-alt'].label, 'Claude (Alt)');
  assert.equal(byId['claude:claude-alt'].enabled, false, 'disabled providers are listed as optional targets');
  assert.equal(byId.codex.enabled, false);
  assert.equal(byId['claude:lab'].label, 'Lab');
  assert.ok(ts.every((t) => t.writable));
});

test('discovery: nothing installed → no targets; HERMES_HOME elsewhere is respected', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-ui-lib-empty-'));
  assert.deepEqual(discoverTargets({ home, env: {} }), []);
  write(path.join(home, 'custom-hermes', 'config.yaml'), 'x: 1\n');
  assert.deepEqual(discoverTargets({ home, env: { HERMES_HOME: path.join(home, 'custom-hermes') } }).map((t) => t.root), [path.join(home, 'custom-hermes')]);
});

// ---------- inventory + drift ----------
test('inventory: one row per skill and server, with a status per target', () => {
  const home = fixture();
  const inv = newLib(home).inventory();
  const b = row(inv, 'skill', 'brainstorming');
  assert.equal(b.status.hermes, 'same');
  assert.equal(b.status.claude, 'same', 'the linked copy has the same content');
  assert.equal(b.status['hermes:work'], 'different');
  assert.equal(b.status.codex, 'missing');
  assert.equal(b.copies.claude.linked, true);
  assert.equal(b.copies.claude.linkTarget, '~/shared-skills/brainstorming');
  assert.equal(b.copies.hermes.category, 'creative');
  assert.equal(b.outOfSync, true, 'unmanaged: two different versions');
  const pdf = row(inv, 'skill', 'pdf');
  assert.equal(pdf.outOfSync, false, 'unmanaged and only in one place: not drift');
  assert.deepEqual(inv.mcps.map((r) => r.name), ['filesystem', 'github', 'time']);
  assert.equal(row(inv, 'mcp', 'time').copies.codex.command, 'uvx');
  assert.equal(row(inv, 'mcp', 'github').copies.hermes.tools.include[0], 'search_repositories');
});

test('drift: a managed item missing or changed in one of its targets is out of sync', () => {
  const home = fixture();
  const lib = newLib(home);
  lib.setItem('skill', 'pdf', { targets: ['claude', 'hermes'] });
  let r = row(lib.inventory(), 'skill', 'pdf');
  assert.equal(r.managed, true);
  assert.equal(r.outOfSync, true, 'missing in hermes');
  lib.syncSkill('pdf', { source: 'claude', targets: ['hermes'] });
  r = row(lib.inventory(), 'skill', 'pdf');
  assert.equal(r.outOfSync, false);
  assert.equal(r.status.hermes, 'same');
  // An outside change (an agent edits its copy) shows as drift, nothing is overwritten.
  write(path.join(home, '.hermes', 'skills', 'pdf', 'SKILL.md'), skillMd('pdf', 'Changed by an agent.'));
  r = row(lib.inventory(), 'skill', 'pdf');
  assert.equal(r.outOfSync, true);
  assert.equal(r.status.hermes, 'different');
  assert.match(fs.readFileSync(path.join(home, '.claude', 'skills', 'pdf', 'SKILL.md'), 'utf8'), /Use pdf/);
});

test('auto-sync (opt-in): an outside change of one copy reaches the item\'s other targets', () => {
  const home = fixture();
  const lib = newLib(home);
  lib.syncSkill('pdf', { source: 'claude', targets: ['hermes', 'codex'] });
  lib.setItem('skill', 'pdf', { autoSync: true });
  write(path.join(home, '.hermes', 'skills', 'pdf', 'SKILL.md'), skillMd('pdf', 'Improved by an agent.'));
  lib.scan();
  for (const dir of [path.join(home, '.claude', 'skills', 'pdf'), path.join(home, '.codex', 'skills', 'pdf')]) {
    assert.match(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'), /Improved by an agent/);
  }
  assert.equal(row(lib.inventory(), 'skill', 'pdf').outOfSync, false);
});

// ---------- MCP formats ----------
test('format translation: Hermes YAML ↔ Claude JSON ↔ Codex TOML keep the portable config', () => {
  const m = fromInput('github', { transport: 'stdio', command: 'npx', args: ['-y', 'server-github'], env: [{ key: 'GITHUB_TOKEN', value: SECRET }], tools: { include: ['search'] } });
  const viaHermes = readServers({ mcpFormat: 'hermes-yaml', mcpFile: tmpFile(YAML.stringify({ mcp_servers: { github: toHermes(m) } })) }).github;
  const viaClaude = readServers({ mcpFormat: 'claude-json', mcpFile: tmpFile(JSON.stringify({ mcpServers: { github: toClaude(viaHermes) } })) }).github;
  const viaCodex = readServers({ mcpFormat: 'codex-toml', mcpFile: tmpFile(TOML.stringify({ mcp_servers: { github: toCodex(viaClaude) } })) }).github;
  for (const x of [viaHermes, viaClaude, viaCodex]) {
    assert.equal(x.command, 'npx');
    assert.deepEqual(x.args, ['-y', 'server-github']);
    assert.equal(x.env.GITHUB_TOKEN, SECRET);
  }
  assert.deepEqual(viaHermes.tools.include, ['search']);
  assert.deepEqual(toCodex(viaHermes).enabled_tools, ['search'], 'tool filters map to Codex enabled_tools');
  assert.equal(toClaude(viaHermes).type, 'stdio');
  const http = fromInput('remote', { transport: 'sse', url: 'https://mcp.example.com/sse', headers: [{ key: 'Authorization', value: HEADER_SECRET }] });
  assert.deepEqual(toHermes(http), { url: 'https://mcp.example.com/sse', headers: { Authorization: HEADER_SECRET }, transport: 'sse' });
  assert.deepEqual(toClaude(http), { type: 'sse', url: 'https://mcp.example.com/sse', headers: { Authorization: HEADER_SECRET } });
  assert.deepEqual(toCodex(http), { url: 'https://mcp.example.com/sse', http_headers: { Authorization: HEADER_SECRET } });
});
const tmpFile = (text) => { const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-ui-fmt-')), 'f'); fs.writeFileSync(f, text); return f; };

test('paste: Claude mcpServers JSON, a bare map, a fragment, a single config, Hermes YAML, Codex TOML', () => {
  assert.deepEqual(parsePasted('{"mcpServers":{"time":{"command":"uvx","args":["mcp-server-time"]}}}').map((m) => [m.name, m.command]), [['time', 'uvx']]);
  assert.deepEqual(parsePasted('{"time":{"command":"uvx"},"fs":{"type":"http","url":"https://x.example/mcp"}}').map((m) => [m.name, m.transport]), [['time', 'stdio'], ['fs', 'http']]);
  assert.deepEqual(parsePasted('"time": { "command": "uvx" }').map((m) => m.name), ['time']);
  assert.deepEqual(parsePasted('{"command":"uvx"}', 'time').map((m) => m.name), ['time']);
  assert.throws(() => parsePasted('{"command":"uvx"}'), /give it a name/);
  assert.deepEqual(parsePasted('mcp_servers:\n  time:\n    command: uvx\n').map((m) => m.name), ['time']);
  assert.deepEqual(parsePasted('[mcp_servers.time]\ncommand = "uvx"\n').map((m) => m.name), ['time']);
  assert.throws(() => parsePasted('hello'), /not a JSON, YAML or TOML MCP config|no MCP server/);
});

// ---------- writes ----------
test('atomic writes keep a .bak, and undo restores from it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-ui-atomic-'));
  const f = path.join(dir, 'a.txt');
  fs.writeFileSync(f, 'one');
  fs.chmodSync(f, 0o600);
  const rec = writeAtomic(f, 'two');
  assert.equal(fs.readFileSync(f, 'utf8'), 'two');
  assert.equal(fs.readFileSync(`${f}.bak`, 'utf8'), 'one');
  assert.equal(fs.statSync(f).mode & 0o777, 0o600, 'mode kept');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['a.txt', 'a.txt.bak'], 'no temp file left');
  restoreBackup(rec);
  assert.equal(fs.readFileSync(f, 'utf8'), 'one');
  // An outside change after our write: undo refuses instead of clobbering it.
  const rec2 = writeAtomic(f, 'three');
  fs.writeFileSync(f, 'edited elsewhere');
  assert.throws(() => restoreBackup(rec2), /changed since/);
});

test('YAML: one server changes, comments and other keys stay', () => {
  const home = fixture();
  const file = path.join(home, '.hermes', 'config.yaml');
  writeHermesServer(file, 'time', { command: 'uvx', args: ['mcp-server-time'] });
  let text = fs.readFileSync(file, 'utf8');
  assert.match(text, /# Hermes config \(comment kept\)/);
  assert.match(text, /model: test-model # inline comment/);
  assert.match(text, /# the GitHub server/);
  assert.equal(YAML.parse(text).mcp_servers.time.command, 'uvx');
  assert.equal(YAML.parse(text).mcp_servers.github.timeout, 30);
  assert.ok(fs.existsSync(`${file}.bak`));
  writeHermesServer(file, 'time', null);
  text = fs.readFileSync(file, 'utf8');
  assert.equal(YAML.parse(text).mcp_servers.time, undefined);
  assert.match(text, /# the GitHub server/);
});

test('JSON: only mcpServers changes in .claude.json', () => {
  const home = fixture();
  const file = path.join(home, '.claude.json');
  writeClaudeServer(file, 'time', { type: 'stdio', command: 'uvx', args: [], env: {} });
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(data.numStartups, 3);
  assert.deepEqual(data.projects, { '/tmp/x': { allowedTools: [] } });
  assert.deepEqual(Object.keys(data.mcpServers), ['filesystem', 'time']);
  assert.ok(fs.readFileSync(file, 'utf8').startsWith('{\n  "numStartups"'));
});

test('TOML: the server\'s own sections are replaced, comments and other tables stay', () => {
  const home = fixture();
  const file = path.join(home, '.codex', 'config.toml');
  writeCodexServer(file, 'time', { command: 'uvx', args: ['mcp-server-time', '--local-timezone=UTC'], env: { TZ: 'UTC' } });
  let text = fs.readFileSync(file, 'utf8');
  assert.match(text, /# Codex config/);
  assert.match(text, /model = "small" # stays/);
  const data = TOML.parse(text);
  assert.deepEqual({ ...data.mcp_servers.time.env }, { TZ: 'UTC' });
  assert.equal(data.profiles.fast.model, 'small');
  writeCodexServer(file, 'time', null);
  text = fs.readFileSync(file, 'utf8');
  assert.equal(TOML.parse(text).mcp_servers, undefined);
  assert.match(text, /\[profiles\.fast\]/);
});

test('MCP: add to several targets in their formats, disable (Claude: parked), edit with write-only secrets, remove, undo', () => {
  const home = fixture();
  const lib = newLib(home);
  const r = lib.addMcp({ paste: '{"mcpServers":{"clock":{"command":"uvx","args":["mcp-server-time"],"env":{"API_KEY":"k-secret-value-1"}}}}', targets: ['hermes', 'claude', 'codex'] });
  assert.deepEqual(r.names, ['clock'].filter(() => true));
  assert.equal(YAML.parse(fs.readFileSync(path.join(home, '.hermes', 'config.yaml'), 'utf8')).mcp_servers.clock.env.API_KEY, 'k-secret-value-1');
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8')).mcpServers.clock.command, 'uvx');
  assert.equal(TOML.parse(fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8')).mcp_servers.clock.command, 'uvx');
  assert.throws(() => lib.addMcp({ paste: '{"clock":{"command":"x"}}', targets: ['hermes'] }), /exists already/);

  lib.setMcpEnabled('clock', { target: 'claude', enabled: false });
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8')).mcpServers.clock, undefined, 'Claude has no off switch: parked');
  assert.equal(row(lib.inventory(), 'mcp', 'clock').status.claude, 'disabled');
  lib.setMcpEnabled('clock', { target: 'hermes', enabled: false });
  assert.equal(YAML.parse(fs.readFileSync(path.join(home, '.hermes', 'config.yaml'), 'utf8')).mcp_servers.clock.enabled, false);

  // Edit: the key without a value keeps the stored secret; the change reaches every target of the item.
  lib.updateMcp('clock', { target: 'codex', input: { transport: 'stdio', command: 'uvx', args: ['mcp-server-time', '--local-timezone=UTC'], env: [{ key: 'API_KEY' }] } });
  const h = YAML.parse(fs.readFileSync(path.join(home, '.hermes', 'config.yaml'), 'utf8')).mcp_servers.clock;
  assert.deepEqual(h.args, ['mcp-server-time', '--local-timezone=UTC']);
  assert.equal(h.env.API_KEY, 'k-secret-value-1');
  assert.equal(h.enabled, false, 'the per-target switch stays');
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'data', 'library', 'disabled-mcp.json'), 'utf8')).claude.clock.args[1], '--local-timezone=UTC');

  const rm = lib.removeMcp('clock', { targets: ['hermes', 'codex'] });
  assert.equal(YAML.parse(fs.readFileSync(path.join(home, '.hermes', 'config.yaml'), 'utf8')).mcp_servers.clock, undefined);
  lib.undo(rm.undo);
  assert.equal(YAML.parse(fs.readFileSync(path.join(home, '.hermes', 'config.yaml'), 'utf8')).mcp_servers.clock.command, 'uvx');
  assert.equal(TOML.parse(fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8')).mcp_servers.clock.command, 'uvx');
});

// ---------- secrets ----------
test('secrets: no env, header or token value in any view, plan or inventory', () => {
  const home = fixture();
  const lib = newLib(home);
  lib.addMcp({ name: 'remote', input: { transport: 'http', url: `https://mcp.example.com/mcp?api_key=${SECRET}`, headers: [{ key: 'Authorization', value: HEADER_SECRET }] }, targets: ['hermes'] });
  lib.addMcp({ name: 'cli', input: { transport: 'stdio', command: 'tool', args: ['--token', SECRET, `--api-key=${SECRET}`, 'plain'], env: [{ key: 'X', value: 'x-secret-value' }] }, targets: ['claude'] });
  const out = JSON.stringify([
    lib.inventory(),
    lib.syncMcp('github', { source: 'hermes', targets: ['claude', 'codex'], dryRun: true }),
    lib.syncMcp('remote', { source: 'hermes', targets: ['claude'], dryRun: true }),
    lib.syncMcp('cli', { source: 'claude', targets: ['hermes'], dryRun: true }),
  ]);
  for (const s of [SECRET, HEADER_SECRET, 'sk-test-header-secret', 'x-secret-value']) assert.ok(!out.includes(s), `leaked ${s}`);
  const v = row(lib.inventory(), 'mcp', 'cli').copies.claude;
  assert.deepEqual(v.args, ['--token', MASK, `--api-key=${MASK}`, 'plain']);
  assert.deepEqual(v.env, [{ key: 'X', set: true, ref: null }]);
  assert.match(row(lib.inventory(), 'mcp', 'remote').copies.hermes.url, new RegExp(`api_key=${MASK}`));
  // Masked values sent back unchanged keep the stored ones.
  lib.updateMcp('cli', { target: 'claude', input: { transport: 'stdio', command: 'tool', args: v.args, env: [{ key: 'X' }] } });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8')).mcpServers.cli.args, ['--token', SECRET, `--api-key=${SECRET}`, 'plain']);
  assert.equal(view({ name: 'r', transport: 'stdio', command: 'x', args: [], env: { A: '${GITHUB_TOKEN}' }, headers: {} }).env[0].ref, 'GITHUB_TOKEN');
  assert.equal(maskUrl('https://user:pw@example.com/?q=1'), `https://user:${MASK}@example.com/?q=1`);
  assert.deepEqual(maskArgs(['-y', '@scope/pkg', '/tmp']), ['-y', '@scope/pkg', '/tmp']);
});

// ---------- paths ----------
test('path traversal is refused: "..", absolute paths, hidden parts, symlinks out of the skill', () => {
  for (const bad of ['../x', '/etc/passwd', 'a/../../x', '.git/config', 'refs/.hidden', '', 'a\0b']) assert.throws(() => cleanRel(bad), /invalid path/, bad);
  const home = fixture();
  const lib = newLib(home);
  assert.throws(() => lib.updateSkill('pdf', { target: 'claude', files: { '../evil.md': 'x' } }), /invalid path/);
  assert.throws(() => lib.skillFile('pdf', 'claude', '../../.claude.json'), /invalid path/);
  // A symlink inside the skill that points out of it.
  fs.symlinkSync(path.join(home, '.claude.json'), path.join(home, '.claude', 'skills', 'pdf', 'escape.json'));
  assert.throws(() => lib.skillFile('pdf', 'claude', 'escape.json'), /outside the skill/);
  assert.throws(() => inside(path.join(home, '.claude', 'skills', 'pdf'), 'escape.json'), /outside the skill/);
  assert.throws(() => lib.createSkill({ name: '../x', files: { 'SKILL.md': skillMd('x') }, targets: ['claude'] }), /invalid skill name/);
  assert.throws(() => lib.target('nope'), /unknown target/);
});

// ---------- skills ----------
test('skills: create with validation, edit a managed skill everywhere, sync as copy and as link, disable, delete, undo', () => {
  const home = fixture();
  const lib = newLib(home);
  assert.deepEqual(validateSkillMd('no frontmatter'), ['missing frontmatter (--- name / description ---)']);
  assert.match(validateSkillMd(skillMd('other'), 'mine').join(), /differs from the folder/);
  assert.throws(() => lib.createSkill({ name: 'notes', files: { 'SKILL.md': '---\nname: notes\n---\n' }, targets: ['claude'] }), /needs a description/);

  const c = lib.createSkill({ name: 'notes', category: 'productivity', files: { 'SKILL.md': skillMd('notes'), 'references/tips.md': 'tip' }, targets: ['hermes', 'claude'] });
  assert.ok(fs.existsSync(path.join(home, '.hermes', 'skills', 'productivity', 'notes', 'references', 'tips.md')));
  assert.ok(fs.existsSync(path.join(home, '.claude', 'skills', 'notes', 'SKILL.md')), 'Claude: flat');
  assert.throws(() => lib.createSkill({ name: 'notes', files: { 'SKILL.md': skillMd('notes') }, targets: ['claude'] }), /exists already/);

  lib.updateSkill('notes', { target: 'claude', files: { 'SKILL.md': skillMd('notes', 'Better text.') } });
  assert.match(fs.readFileSync(path.join(home, '.hermes', 'skills', 'productivity', 'notes', 'SKILL.md'), 'utf8'), /Better text/, 'managed: edit reaches every target');
  assert.ok(fs.existsSync(path.join(home, '.claude', 'skills', 'notes', 'SKILL.md.bak')));

  const plan = lib.syncSkill('notes', { source: 'claude', targets: ['codex', 'hermes'], dryRun: true });
  assert.deepEqual(plan.changes.map((x) => [x.target, x.action]), [['codex', 'create'], ['hermes', 'same']]);
  lib.syncSkill('notes', { source: 'claude', targets: ['claude:claude-alt'], mode: 'symlink' });
  assert.ok(fs.lstatSync(path.join(home, '.claude-alt', 'skills', 'notes')).isSymbolicLink());

  // Editing a linked copy edits its target (and the link stays a link).
  lib.updateSkill('brainstorming', { target: 'claude', files: { 'SKILL.md': skillMd('brainstorming', 'Edited through the link.') }, propagate: false });
  assert.ok(fs.lstatSync(path.join(home, '.claude', 'skills', 'brainstorming')).isSymbolicLink());
  assert.match(fs.readFileSync(path.join(home, 'shared-skills', 'brainstorming', 'SKILL.md'), 'utf8'), /Edited through the link/);

  // Differing versions: the plan shows the diff of SKILL.md.
  const p2 = lib.syncSkill('brainstorming', { source: 'hermes', targets: ['hermes:work'], dryRun: true });
  assert.equal(p2.changes[0].action, 'update');
  assert.ok(p2.changes[0].diff.some((l) => l.startsWith('-description: An older text.')));
  assert.deepEqual(p2.changes[0].files.map((f) => [f.path, f.change]), [['SKILL.md', 'changed'], ['references/methods.md', 'added']]);

  // Disable: Hermes via skills.disabled, Claude parked in the data dir.
  lib.setSkillEnabled('notes', { target: 'hermes', enabled: false });
  assert.deepEqual(YAML.parse(fs.readFileSync(path.join(home, '.hermes', 'config.yaml'), 'utf8')).skills.disabled, ['notes']);
  lib.setSkillEnabled('notes', { target: 'claude', enabled: false });
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'skills', 'notes')));
  const inv = lib.inventory();
  assert.equal(row(inv, 'skill', 'notes').status.claude, 'disabled');
  assert.equal(row(inv, 'skill', 'notes').status.hermes, 'disabled');
  lib.setSkillEnabled('notes', { target: 'claude', enabled: true });
  assert.ok(fs.existsSync(path.join(home, '.claude', 'skills', 'notes', 'SKILL.md')));

  // Delete goes to the trash; undo puts it back. Deleting a link leaves its target alone.
  const del = lib.deleteSkill('notes', { targets: ['hermes', 'claude', 'codex'] });
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'skills', 'notes')));
  lib.undo(del.undo);
  assert.ok(fs.existsSync(path.join(home, '.claude', 'skills', 'notes', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(home, '.hermes', 'skills', 'productivity', 'notes', 'SKILL.md')));
  lib.deleteSkill('brainstorming', { targets: ['claude'] });
  assert.ok(fs.existsSync(path.join(home, 'shared-skills', 'brainstorming', 'SKILL.md')));
  assert.ok(c.undo);
});

test('import: a zip with a top folder, and a folder upload', async () => {
  const home = fixture();
  const lib = newLib(home);
  const zip = makeZip({ 'weather/SKILL.md': skillMd('weather'), 'weather/scripts/get.sh': '#!/bin/sh\necho sun\n', '__MACOSX/._x': 'junk' });
  assert.deepEqual(Object.keys(treeFromFiles(unzip(zip)).files).sort(), ['SKILL.md', 'scripts/get.sh']);
  const r = await lib.importSkill({ source: 'upload', zip: zip.toString('base64'), targets: ['claude'] });
  assert.equal(r.name, 'weather');
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'skills', 'weather', 'scripts', 'get.sh'), 'utf8'), '#!/bin/sh\necho sun\n');
  const r2 = await lib.importSkill({ source: 'upload', files: [{ path: 'calendar/SKILL.md', text: skillMd('calendar') }, { path: 'calendar/.DS_Store', text: 'x' }], targets: ['codex'] });
  assert.equal(r2.name, 'calendar');
  assert.deepEqual(fs.readdirSync(path.join(home, '.codex', 'skills', 'calendar')), ['SKILL.md']);
  await assert.rejects(lib.importSkill({ source: 'git', url: 'http://example.com/repo.git', targets: ['claude'] }), /only public https/);
  await assert.rejects(lib.importSkill({ source: 'git', url: 'https://user:pw@example.com/repo.git', targets: ['claude'] }), /only public https/);
});

/** A zip (deflated entries) built with zlib, for the import test. */
function makeZip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text), comp = zlib.deflateRawSync(data), nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(comp.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBuf.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, comp); centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

test('lineDiff: changed lines with context', () => {
  const d = lineDiff('a\nb\nc\nd\ne\nf\ng\nh\ni', 'a\nb\nc\nd\nE\nf\ng\nh\ni', { context: 1 });
  assert.deepEqual(d.lines, ['@@', ' d', '-e', '+E', ' f', '@@']);
  assert.equal(d.added, 1);
});

// ---------- API ----------
test('API: behind auth, live inventory without secrets, add + test-free round trip', async () => {
  const TOKEN = 'library-test-token-0123456789';
  const srv = await startServer({ HERMES_UI_TOKEN: TOKEN, HERMES_UI_LIBRARY_INTERVAL: '2' }, {
    home: (dir) => {
      write(path.join(dir, 'hermes', 'config.yaml'), `mcp_servers:\n  github:\n    command: npx\n    env:\n      GITHUB_TOKEN: ${SECRET}\n`);
      write(path.join(dir, 'hermes', 'skills', 'pdf', 'SKILL.md'), skillMd('pdf'));
      write(path.join(dir, '.claude', 'skills', '.keep'), '');
    },
  });
  try {
    const api = (p, init = {}) => fetch(srv.base + p, { ...init, headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', ...init.headers } });
    for (const [p, method] of [['/api/library', 'GET'], ['/api/library/skills', 'POST'], ['/api/library/mcps/github', 'PUT'], ['/api/library/undo', 'POST']]) {
      assert.equal((await fetch(srv.base + p, { method })).status, 401, `${method} ${p} without auth`);
    }
    let inv = await (await api('/api/library')).json();
    assert.deepEqual(inv.targets.map((t) => t.id), ['hermes', 'claude']);
    assert.ok(!JSON.stringify(inv).includes(SECRET));
    assert.deepEqual(inv.mcps[0].copies.hermes.env, [{ key: 'GITHUB_TOKEN', set: true, ref: null }]);
    const add = await api('/api/library/mcps', { method: 'POST', body: JSON.stringify({ paste: '{"mcpServers":{"time":{"command":"uvx","args":["mcp-server-time"]}}}', targets: ['kind:claude', 'hermes'] }) });
    assert.equal(add.status, 200);
    const sync = await api('/api/library/skills/pdf/sync', { method: 'POST', body: JSON.stringify({ source: 'hermes', targets: ['claude'] }) });
    assert.equal(sync.status, 200);
    inv = await (await api('/api/library')).json();
    assert.equal(inv.mcps.find((r) => r.name === 'time').status.claude, 'same');
    assert.equal(inv.skills.find((r) => r.name === 'pdf').status.claude, 'same');
    assert.equal((await api('/api/library/skills/pdf/file?target=claude&path=../../hermes/config.yaml')).status, 400);
    assert.equal((await api('/api/library/skills/..%2F..%2Fx?target=claude')).status, 400);
    const undo = await api('/api/library/undo', { method: 'POST', body: JSON.stringify({ id: (await sync.json()).undo }) });
    assert.equal(undo.status, 200);
    assert.ok(!fs.existsSync(path.join(srv.home, '.claude', 'skills', 'pdf')));
    assert.doesNotMatch(srv.log(), new RegExp(SECRET));
  } finally { await srv.stop(); }
});
