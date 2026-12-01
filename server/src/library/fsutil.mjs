// File helpers of the library (skills and MCP servers): atomic writes that keep a .bak, path checks that
// stay inside a root, content hashes and a small line diff for the sync preview.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

/**
 * Writes `file` atomically (temp file in the same directory + rename). An existing file is copied to
 * `<file>.bak` first. Keeps the old mode (0600 config files stay 0600). Returns what undo needs.
 */
export function writeAtomic(file, data, { mode } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let prev = null;
  try { prev = fs.statSync(file); } catch { /* new file */ }
  const backup = prev ? `${file}.bak` : null;
  if (backup) fs.copyFileSync(file, backup);
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  fs.writeFileSync(tmp, data, { mode: mode ?? (prev ? prev.mode & 0o777 : 0o644) });
  fs.renameSync(tmp, file);
  return { file, backup, hash: sha256(fs.readFileSync(file)), backupHash: backup ? sha256(fs.readFileSync(backup)) : null };
}

/** Puts a file back from its .bak (undo); `expect` guards against outside changes since our write. */
export function restoreBackup({ file, backup, hash, backupHash }) {
  const now = fs.existsSync(file) ? sha256(fs.readFileSync(file)) : null;
  if (now !== hash) throw Object.assign(new Error(`${path.basename(file)} changed since, not restored`), { status: 409 });
  if (!backup) { fs.rmSync(file, { force: true }); return; }
  if (!fs.existsSync(backup) || sha256(fs.readFileSync(backup)) !== backupHash) throw Object.assign(new Error(`${path.basename(backup)} is gone or changed`), { status: 409 });
  const tmp = `${file}.${process.pid}.restore.tmp`;
  fs.copyFileSync(backup, tmp);
  fs.renameSync(tmp, file);
}

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });

/**
 * A relative path inside a skill (SKILL.md, references/api.md, …): no absolute paths, no "..", no hidden
 * segments, no NUL, at most 8 levels. Returns the normalised POSIX form.
 */
export function cleanRel(rel) {
  const s = String(rel ?? '').replace(/\\/g, '/');
  if (!s || s.includes('\0') || s.startsWith('/') || /^[a-zA-Z]:/.test(s)) throw bad(`invalid path: ${JSON.stringify(rel)}`);
  const segs = s.split('/').filter((x) => x && x !== '.');
  if (!segs.length || segs.length > 8 || segs.some((x) => x === '..' || x.startsWith('.'))) throw bad(`invalid path: ${JSON.stringify(rel)}`);
  return segs.join('/');
}

/** Skill, category and MCP server names: letters, digits, "-", "_", "." (not leading), 1–64 chars. */
export const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export function cleanName(name, what = 'name') {
  const s = String(name ?? '').trim();
  if (!NAME_RE.test(s)) throw bad(`invalid ${what}: ${JSON.stringify(name)} (letters, digits, - _ . only)`);
  return s;
}

const real = (p) => { try { return fs.realpathSync(p); } catch { return null; } };

/**
 * `base/rel`, refused unless it stays inside `base` (lexically, and after resolving symlinks of the
 * parts that exist). `base` itself may be a symlink (a linked skill: its target is edited).
 */
export function inside(base, rel) {
  const file = path.join(base, cleanRel(rel));
  const rb = real(base) || path.resolve(base);
  // The deepest existing ancestor decides where a new file would really land.
  let probe = path.dirname(file);
  while (!fs.existsSync(probe) && probe.length > base.length) probe = path.dirname(probe);
  const rp = real(probe) || probe;
  if (rp !== rb && !rp.startsWith(rb + path.sep)) throw Object.assign(new Error('path outside the skill'), { status: 400 });
  if (fs.existsSync(file)) {
    const rf = real(file);
    if (!rf || (rf !== rb && !rf.startsWith(rb + path.sep))) throw Object.assign(new Error('path outside the skill'), { status: 400 });
  }
  return file;
}

/** Is `p` (after resolving symlinks) one of `roots` or below one? */
export function under(roots, p) {
  const rp = real(p) || path.resolve(p);
  return roots.some((r) => { const rr = real(r) || path.resolve(r); return rp === rr || rp.startsWith(rr + path.sep); });
}

// Build output a skill may carry (scripts with dependencies installed) is not part of it.
const SKIP_DIRS = new Set(['node_modules', '__pycache__']);

/** Files of a directory (relative POSIX paths); hidden entries, *.bak and dependency folders left out. */
export function listFiles(dir, { max = 500 } = {}) {
  const out = [];
  const walk = (abs, rel, depth) => {
    let entries;
    try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith('.') || e.name.endsWith('.bak') || out.length >= max) continue;
      const a = path.join(abs, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      let st;
      try { st = fs.statSync(a); } catch { continue; }
      if (st.isDirectory()) { if (depth < 8 && !SKIP_DIRS.has(e.name)) walk(a, r, depth + 1); } else if (st.isFile()) out.push({ path: r, size: st.size, mtimeMs: st.mtimeMs });
    }
  };
  walk(dir, '', 0);
  return out;
}

/** Content hash of a skill directory: relative paths and bytes of every file (see listFiles). */
export function dirHash(dir, files = listFiles(dir)) {
  const h = crypto.createHash('sha256');
  for (const f of files) {
    h.update(f.path); h.update('\0');
    try { h.update(fs.readFileSync(path.join(dir, f.path))); } catch { /* vanished */ }
    h.update('\0');
  }
  return h.digest('hex');
}

/** Copies a directory tree (files only, hidden entries and *.bak skipped). */
export function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const f of listFiles(from, { max: 5000 })) {
    const dst = path.join(to, f.path);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(from, f.path), dst);
    try { fs.chmodSync(dst, fs.statSync(path.join(from, f.path)).mode & 0o777); } catch { /* keep default */ }
  }
}

/** Moves a file or directory (rename, or copy + remove across devices). */
export function move(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try { fs.renameSync(from, to); return; } catch (err) { if (err.code !== 'EXDEV') throw err; }
  const st = fs.lstatSync(from);
  if (st.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(from), to);
  else if (st.isDirectory()) copyDir(from, to);
  else fs.copyFileSync(from, to);
  fs.rmSync(from, { recursive: true, force: true });
}

/**
 * Line diff (LCS) as hunks of unified-diff lines: ' ' same, '-' removed, '+' added, with `context`
 * unchanged lines around changes. Large inputs fall back to "all removed / all added".
 */
export function lineDiff(a, b, { context = 3 } = {}) {
  const A = String(a ?? '').split('\n');
  const B = String(b ?? '').split('\n');
  let ops;
  if (A.length * B.length > 4_000_000) {
    ops = [...A.map((l) => ['-', l]), ...B.map((l) => ['+', l])];
  } else {
    const n = A.length, m = B.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    ops = [];
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (A[i] === B[j]) { ops.push([' ', A[i]]); i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) ops.push(['-', A[i++]]); else ops.push(['+', B[j++]]);
    }
    while (i < n) ops.push(['-', A[i++]]);
    while (j < m) ops.push(['+', B[j++]]);
  }
  // Keep changes plus `context` lines around them.
  const keep = new Array(ops.length).fill(false);
  ops.forEach(([k], idx) => { if (k !== ' ') for (let d = -context; d <= context; d++) if (ops[idx + d]) keep[idx + d] = true; });
  const lines = [];
  let skipped = false;
  ops.forEach(([k, l], idx) => {
    if (keep[idx]) { lines.push(`${k}${l}`); skipped = false; } else if (!skipped) { lines.push('@@'); skipped = true; }
  });
  return { lines, added: ops.filter(([k]) => k === '+').length, removed: ops.filter(([k]) => k === '-').length };
}
