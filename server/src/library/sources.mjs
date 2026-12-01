// Where a new skill can come from. Every source ends in the same shape, a skill tree
// { name, category?, files: { relPath: Buffer } }, which the library then writes to the chosen targets.
//
//   paste     a SKILL.md typed or pasted in the editor
//   upload    a folder (files with relative paths) or a .zip
//   git       a public https git repository (shallow clone; one skill or a pick of the ones in it)
//   registry  Hermes' skills hub (`hermes skills search --json`, `hermes skills install` into a scratch home)
//
// A curated catalog can plug in later as one more source with search() and fetch().

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFile } from 'node:child_process';
import { cleanName, cleanRel, listFiles } from './fsutil.mjs';
import { frontmatter, scanSkillDirs } from './skills.mjs';

export const LIMITS = { files: 500, bytes: 10 * 1024 * 1024 };
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

/** Files under a common top folder lose it (a zip of "my-skill/…"); the skill is where SKILL.md is. */
export function treeFromFiles(entries) {
  let files = {};
  let total = 0;
  for (const { path: p, data } of entries) {
    const rel = String(p).replace(/\\/g, '/').replace(/^\/+/, '');
    if (!rel || rel.endsWith('/') || rel.split('/').some((s) => s.startsWith('.') || s === '__MACOSX')) continue;
    total += data.length;
    if (total > LIMITS.bytes) throw bad(`upload larger than ${LIMITS.bytes / 1024 / 1024} MB`, 413);
    files[rel] = data;
    if (Object.keys(files).length > LIMITS.files) throw bad(`more than ${LIMITS.files} files`, 413);
  }
  const skillMds = Object.keys(files).filter((f) => f === 'SKILL.md' || f.endsWith('/SKILL.md')).sort((a, b) => a.split('/').length - b.split('/').length);
  if (!skillMds.length) throw bad('no SKILL.md in the upload');
  const prefix = skillMds[0].slice(0, -'SKILL.md'.length);
  files = Object.fromEntries(Object.entries(files).filter(([f]) => f.startsWith(prefix)).map(([f, d]) => [cleanRel(f.slice(prefix.length)), d]));
  const fm = frontmatter(files['SKILL.md'].toString('utf8')).data;
  const name = cleanName(typeof fm.name === 'string' ? fm.name : prefix.split('/').filter(Boolean).pop() || '', 'skill name');
  return { name, files };
}

/** A minimal zip reader (stored and deflated entries, no zip64, no encryption). */
export function unzip(buf) {
  const out = [];
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw bad('not a zip file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  if (count > LIMITS.files * 2) throw bad('too many entries in the zip', 413);
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw bad('broken zip directory');
    const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20), size = buf.readUInt32LE(p + 24), nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    if (flags & 1) throw bad('encrypted zip entries are not supported');
    total += size;
    if (total > LIMITS.bytes) throw bad(`zip content larger than ${LIMITS.bytes / 1024 / 1024} MB`, 413);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + compSize);
    const data = method === 0 ? Buffer.from(raw) : method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: LIMITS.bytes }) : null;
    if (!data) throw bad(`zip method ${method} not supported`);
    out.push({ path: name, data });
  }
  return out;
}

const run = (cmd, args, opts = {}) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout: 90_000, maxBuffer: 8 * 1024 * 1024, ...opts, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', NO_COLOR: '1', ...opts.env } }, (err, stdout, stderr) => {
    if (err) reject(Object.assign(new Error((stderr || err.message).toString().trim().split('\n').slice(-3).join(' ').slice(0, 400)), { status: err.code === 'ENOENT' ? 501 : 502 }));
    else resolve(stdout);
  });
});

/** Shallow clone of a public https repository; returns the skills in it ({ name, rel }) and a reader. */
export async function gitSource(url, { subdir } = {}) {
  let u;
  try { u = new URL(String(url)); } catch { throw bad('not a URL'); }
  if (u.protocol !== 'https:' || u.username || u.password) throw bad('only public https git URLs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-ui-skill-'));
  try {
    await run('git', ['clone', '--depth', '1', '--quiet', '--no-tags', '--', u.toString(), path.join(tmp, 'repo')]);
    const repo = path.join(tmp, 'repo');
    const found = [];
    const walk = (dir, rel, depth) => {
      if (fs.existsSync(path.join(dir, 'SKILL.md'))) { found.push(rel); return; }
      if (depth >= 4) return;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules') walk(path.join(dir, e.name), rel ? `${rel}/${e.name}` : e.name, depth + 1);
    };
    walk(repo, '', 0);
    if (!found.length) throw bad('no SKILL.md in this repository');
    const pick = subdir != null ? found.find((f) => f === cleanRelOrRoot(subdir)) : found.length === 1 ? found[0] : null;
    if (pick == null) return { candidates: found.map((rel) => ({ rel, name: path.basename(rel || u.pathname.replace(/\.git$/, '')) })) };
    const dir = path.join(repo, pick);
    const entries = listFiles(dir, { max: LIMITS.files + 1 }).map((f) => ({ path: f.path, data: fs.readFileSync(path.join(dir, f.path)) }));
    return { tree: treeFromFiles(entries.map((e) => ({ ...e, path: `skill/${e.path}` }))) };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
const cleanRelOrRoot = (s) => (String(s).replace(/^\/+|\/+$/g, '') ? cleanRel(s) : '');

/** Hermes' skills hub through its CLI. */
export function hermesRegistry(bin) {
  return {
    async search(q, limit = 20) {
      const stdout = await run(bin, ['skills', 'search', String(q).slice(0, 100), '--json', '--limit', String(limit)], { timeout: 45_000 });
      let data;
      try { data = JSON.parse(stdout); } catch { throw bad('unexpected answer from hermes skills search', 502); }
      const rows = Array.isArray(data) ? data : data.results || data.skills || [];
      return rows.slice(0, limit).map((r) => ({
        id: String(r.identifier || r.id || r.name || ''),
        name: String(r.name || r.identifier || ''),
        description: String(r.description || '').slice(0, 300),
        source: String(r.source || r.provider || ''),
      })).filter((r) => r.id);
    },
    /** Installs into a scratch HERMES_HOME (Hermes' own download and scan; never --force), then reads the tree. */
    async fetch(id) {
      if (!/^[A-Za-z0-9@:/._~+-]{1,300}$/.test(String(id))) throw bad('invalid registry id');
      const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-ui-registry-'));
      try {
        await run(bin, ['skills', 'install', String(id), '--yes'], { env: { HERMES_HOME: home }, timeout: 120_000 });
        const [skill] = scanSkillDirs(path.join(home, 'skills'));
        if (!skill) throw bad('the registry install produced no skill', 502);
        const entries = listFiles(skill.dir, { max: LIMITS.files + 1 }).map((f) => ({ path: `skill/${f.path}`, data: fs.readFileSync(path.join(skill.dir, f.path)) }));
        return { ...treeFromFiles(entries), category: skill.category };
      } finally {
        fs.rmSync(home, { recursive: true, force: true });
      }
    },
  };
}
