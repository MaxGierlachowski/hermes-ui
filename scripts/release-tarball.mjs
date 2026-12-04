#!/usr/bin/env node
// Builds the self-contained backend release: dist/hermes-ui-<version>.tgz + .sha256 (sha256sum format).
//
//   hermes-ui/
//     bin/hermes-ui.mjs        entry point (runs server/bin/hermes-ui.mjs)
//     server/                  backend: bin/ src/ plugins/ scripts/ server.mjs package.json
//     shared/                  TypeScript shared with the UIs (the backend imports file-refs.ts)
//     app/dist-web/            prebuilt web app (the app's web export; app/package.json marks the layout, no sources)
//     node_modules/            the backend's production dependencies (pure JavaScript, checked below)
//     package.json package-lock.json README.md LICENSE CHANGELOG.md
//
// Installing needs no network and no npm: unpack and run `node hermes-ui/bin/hermes-ui.mjs serve`
// (Node >= 24, which runs the .ts files of shared/ itself). Building needs npm and the registry.
//
// Usage: npm run release:tarball [-- --skip-build] [--no-verify]

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const serverPkg = JSON.parse(fs.readFileSync(path.join(root, 'server', 'package.json'), 'utf8'));
const version = pkg.version;
if (serverPkg.version !== version) throw new Error(`version mismatch: package.json ${version}, server/package.json ${serverPkg.version}`);
const distDir = path.join(root, 'dist');
const name = `hermes-ui-${version}.tgz`;
const log = (m) => console.log(`release: ${m}`);

function run(cmd, argv, opts = {}) {
  const r = spawnSync(cmd, argv, { stdio: 'inherit', ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${argv.join(' ')} failed (${r.status ?? r.signal})`);
  return r;
}

// 1. The web app (the app's web export with a placeholder base the backend replaces, so it works at /
// and below HERMES_UI_BASE_PATH). Needs the app's dependencies (npm --prefix app ci).
if (!args.includes('--skip-build')) {
  log('building app/dist-web');
  run('npm', ['--prefix', 'app', 'run', 'web:export'], { cwd: root });
}
if (!fs.existsSync(path.join(root, 'app', 'dist-web', 'index.html'))) throw new Error('app/dist-web is missing; build the web app first (npm run build)');

// 2. Stage hermes-ui/.
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-ui-release-'));
const top = path.join(stage, 'hermes-ui');
fs.mkdirSync(top);
const skip = (src) => !/(^|\/)(\.DS_Store|node_modules|test|tests|examples|__pycache__)(\/|$)/.test(path.relative(root, src));
const copy = (rel) => fs.cpSync(path.join(root, rel), path.join(top, rel), { recursive: true, filter: skip });
for (const rel of ['bin', 'server/bin', 'server/src', 'server/plugins', 'hermes-plugins', 'server/scripts', 'server/server.mjs', 'server/package.json', 'shared', 'app/dist-web', 'README.md', 'LICENSE', 'CHANGELOG.md', 'package-lock.json']) copy(rel);
// app/package.json (name and version only) tells the backend that this is the repository layout
// (server/src/config.mjs ROOT), so it serves app/dist-web. No scripts, no sources, no dependencies.
const strip = ({ scripts: _s, devDependencies: _d, ...rest }) => rest;
const appPkg = JSON.parse(fs.readFileSync(path.join(root, 'app', 'package.json'), 'utf8'));
fs.writeFileSync(path.join(top, 'app', 'package.json'), `${JSON.stringify({ name: appPkg.name, version: appPkg.version, private: true }, null, 2)}\n`);
fs.writeFileSync(path.join(top, 'package.json'), `${JSON.stringify({ ...strip(pkg), scripts: { start: 'node bin/hermes-ui.mjs serve' } }, null, 2)}\n`);

// 3. The backend's production dependencies, exactly as locked, without install scripts.
log('installing production dependencies (server workspace)');
run('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '-w', 'server', '--include-workspace-root=false'], { cwd: top });
// Workspace links (node_modules/hermes-ui → ../server, …) are not needed at runtime: the backend
// imports shared/ by relative path. Dependencies of the app are never installed.
const nm = path.join(top, 'node_modules');
for (const e of fs.readdirSync(nm, { withFileTypes: true })) {
  const p = path.join(nm, e.name);
  if (e.isSymbolicLink()) fs.rmSync(p);
  else if (e.name.startsWith('@') && e.isDirectory()) {
    for (const s of fs.readdirSync(p, { withFileTypes: true })) if (s.isSymbolicLink()) fs.rmSync(path.join(p, s.name));
    if (!fs.readdirSync(p).length) fs.rmdirSync(p);
  }
}
fs.rmSync(path.join(nm, '.package-lock.json'), { force: true });
fs.rmSync(path.join(nm, '.bin'), { recursive: true, force: true }); // CLI links of dependencies, unused
for (const dep of Object.keys(serverPkg.dependencies)) {
  if (!fs.existsSync(path.join(nm, dep, 'package.json'))) throw new Error(`dependency ${dep} missing from the staged node_modules`);
}
fs.rmSync(path.join(top, 'server', 'node_modules'), { recursive: true, force: true });

// 4. Platform independence: no compiled addons, no install scripts that would build one.
const native = [];
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) native.push(`${p} (symlink)`);
    else if (e.isDirectory()) { if (e.name === 'prebuilds') native.push(p); else walk(p); }
    else if (e.name.endsWith('.node') || e.name === 'binding.gyp') native.push(p);
    else if (e.name === 'package.json') {
      try {
        const s = JSON.parse(fs.readFileSync(p, 'utf8')).scripts || {};
        if (s.install || s.preinstall || s.postinstall) native.push(`${p} (install script)`);
      } catch { /* not a package manifest */ }
    }
  }
};
walk(nm);
if (native.length) throw new Error(`platform-specific files in node_modules, the tarball would not be portable:\n  ${native.map((p) => path.relative(stage, p)).join('\n  ')}`);

// 5. Tarball (owner/group normalised, no macOS metadata) + checksum.
fs.mkdirSync(distDir, { recursive: true });
const out = path.join(distDir, name);
const bsd = /bsdtar/.test(spawnSync('tar', ['--version'], { encoding: 'utf8' }).stdout || '');
const owner = bsd ? ['--uid', '0', '--gid', '0', '--uname', 'root', '--gname', 'root', '--no-mac-metadata', '--no-xattrs'] : ['--owner=0', '--group=0', '--numeric-owner', '--sort=name'];
run('tar', ['-czf', out, ...owner, '-C', stage, 'hermes-ui'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
const sum = crypto.createHash('sha256').update(fs.readFileSync(out)).digest('hex');
fs.writeFileSync(`${out}.sha256`, `${sum}  ${name}\n`);
fs.rmSync(stage, { recursive: true, force: true });
log(`${path.relative(root, out)} (${(fs.statSync(out).size / 1e6).toFixed(1)} MB)`);
log(`sha256 ${sum}`);

// 6. Smoke test: unpack into a fresh directory and start it, offline, in both modes.
if (!args.includes('--no-verify')) await verify(out);

async function verify(tgz) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-ui-verify-'));
  try {
    run('tar', ['-xzf', tgz, '-C', dir]);
    const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port: p } = s.address(); s.close(() => resolve(p)); }); });
    const start = async (env) => {
      const port = await freePort();
      const child = spawn(process.execPath, [path.join(dir, 'hermes-ui', 'bin', 'hermes-ui.mjs'), 'serve'], {
        cwd: dir,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          PATH: process.env.PATH, HOME: dir, HERMES_HOME: path.join(dir, 'hermes-home'), PASEO_HOME: path.join(dir, 'paseo-home'),
          HERMES_UI_DATA_DIR: path.join(dir, `data-${port}`), HERMES_UI_PORT: String(port), HERMES_UI_PASEO: 'off', HERMES_UI_PUSH: 'off',
          HERMES_UI_ENV_FILE: path.join(dir, `env-${port}`), ...env,
        },
      });
      let text = '';
      child.stdout.on('data', (d) => { text += d; });
      child.stderr.on('data', (d) => { text += d; });
      for (let i = 0; i < 200 && !/Hermes UI API on/.test(text) && child.exitCode === null; i++) await new Promise((r) => setTimeout(r, 50));
      return { base: `http://127.0.0.1:${port}`, out: () => text, stop: () => child.kill('SIGTERM') };
    };
    // Proxy mode below /hermes (what agentbox runs).
    const secret = crypto.randomBytes(24).toString('hex');
    const proxy = await start({ HERMES_UI_AUTH: 'proxy', HERMES_UI_PROXY_SECRET: secret, HERMES_UI_BASE_PATH: '/hermes' });
    try {
      const health = await fetch(`${proxy.base}/api/health`);
      const html = await (await fetch(`${proxy.base}/hermes/`)).text();
      const denied = (await fetch(`${proxy.base}/hermes/api/sessions`)).status;
      const allowed = (await fetch(`${proxy.base}/hermes/api/sessions`, { headers: { 'X-Agentbox-User': 'verify', 'X-Agentbox-Proxy-Secret': secret } })).status;
      const asset = html.match(/src="\/hermes\/(_expo\/static\/js\/web\/entry-[^"]+\.js)"/)?.[1];
      const bundle = asset ? await fetch(`${proxy.base}/hermes/${asset}`) : null;
      const assetStatus = bundle?.status ?? 0;
      // The bundle knows its base path: the placeholder is gone.
      if (bundle && (await bundle.text()).includes('__hermes_ui_base__')) throw new Error('proxy smoke test failed: the bundle still carries the placeholder base');
      if (health.status !== 200 || !html.includes('<base href="/hermes/">') || denied !== 401 || allowed !== 200 || assetStatus !== 200) {
        throw new Error(`proxy smoke test failed: health ${health.status}, base tag ${html.includes('<base href="/hermes/">')}, no-auth ${denied}, auth ${allowed}, asset ${assetStatus}\n${proxy.out()}`);
      }
    } finally { proxy.stop(); }
    // Standalone (token) at /.
    const token = crypto.randomBytes(24).toString('hex');
    const plain = await start({ HERMES_UI_TOKEN: token });
    try {
      const denied = (await fetch(`${plain.base}/api/sessions`)).status;
      const allowed = (await fetch(`${plain.base}/api/sessions`, { headers: { Authorization: `Bearer ${token}` } })).status;
      const html = await (await fetch(`${plain.base}/`)).text();
      if (denied !== 401 || allowed !== 200 || !html.includes('<base href="/">')) throw new Error(`token smoke test failed: no-auth ${denied}, auth ${allowed}\n${plain.out()}`);
    } finally { plain.stop(); }
    log('verified: the unpacked tarball serves /hermes/ in proxy mode and / in token mode');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
