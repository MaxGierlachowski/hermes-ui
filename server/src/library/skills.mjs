// Skills of a target: directories with a SKILL.md (YAML frontmatter `name`, `description`) plus
// supporting files (references/, scripts/, templates/, assets/). Hermes groups them in category
// folders (<skills>/<category>/<name>/SKILL.md); Claude Code and Codex keep them flat. A skill dir
// may be a symlink: it is shown as "linked" and edits go to its target.

import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { cleanName, cleanRel, dirHash, inside, listFiles, sha256, writeAtomic } from './fsutil.mjs';

const MAX_SKILL_BYTES = 5 * 1024 * 1024;
export const SKILL_TEMPLATE = (name, description = '') => `---
name: ${name}
description: ${description || 'What this skill does and when to use it (one or two sentences).'}
---

# ${name}

## When to use

- …

## Steps

1. …
`;

/** Frontmatter of a SKILL.md: { data, body, error }. */
export function frontmatter(text) {
  const m = String(text ?? '').match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!m) return { data: {}, body: String(text ?? ''), error: 'missing frontmatter (--- name / description ---)' };
  try {
    const data = YAML.parse(m[1]) || {};
    if (typeof data !== 'object' || Array.isArray(data)) return { data: {}, body: text.slice(m[0].length), error: 'frontmatter is not a mapping' };
    return { data, body: text.slice(m[0].length), error: null };
  } catch (err) {
    return { data: {}, body: text.slice(m[0].length), error: `frontmatter: ${err.message.split('\n')[0]}` };
  }
}

/** Checks a SKILL.md for the client's editor and before every write. Returns a list of problems. */
export function validateSkillMd(text, dirName) {
  const problems = [];
  const { data, error } = frontmatter(text);
  if (error) return [error];
  if (!data.name) problems.push('frontmatter needs a name');
  else if (typeof data.name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(data.name)) problems.push('name: letters, digits, - _ . only (max. 64)');
  else if (dirName && data.name !== dirName) problems.push(`name "${data.name}" differs from the folder "${dirName}"`);
  if (!data.description) problems.push('frontmatter needs a description');
  else if (typeof data.description !== 'string') problems.push('description must be text');
  else if (data.description.length > 1024) problems.push('description is longer than 1024 characters');
  return problems;
}

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

/**
 * Every skill of a skills directory: { name, category, dir, linked, linkTarget }. Flat
 * (<dir>/<name>/SKILL.md) and one category level (<dir>/<category>/<name>/SKILL.md); hidden folders skipped.
 */
export function scanSkillDirs(skillsDir) {
  const out = [];
  const entries = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => !e.name.startsWith('.')).sort((a, b) => a.name.localeCompare(b.name)); } catch { return []; } };
  const add = (dir, name, category) => {
    let linked = false, linkTarget = null;
    try { linked = fs.lstatSync(dir).isSymbolicLink(); if (linked) linkTarget = fs.realpathSync(dir); } catch { /* broken link */ }
    out.push({ name, category, dir, linked, linkTarget });
  };
  for (const e of entries(skillsDir)) {
    const d = path.join(skillsDir, e.name);
    if (!isDir(d)) continue;
    if (fs.existsSync(path.join(d, 'SKILL.md'))) { add(d, e.name, null); continue; }
    for (const s of entries(d)) {
      const sd = path.join(d, s.name);
      if (isDir(sd) && fs.existsSync(path.join(sd, 'SKILL.md'))) add(sd, s.name, e.name);
    }
  }
  return out;
}

/** One skill with its metadata: name from the folder, description from the frontmatter, size, hash. */
export function readSkill(entry) {
  const files = listFiles(entry.dir);
  let text = '';
  try { text = fs.readFileSync(path.join(entry.dir, 'SKILL.md'), 'utf8'); } catch { /* unreadable */ }
  const { data, error } = frontmatter(text);
  return {
    ...entry,
    title: typeof data.name === 'string' ? data.name : entry.name,
    description: typeof data.description === 'string' ? data.description.trim() : '',
    problem: error,
    files: files.length,
    size: files.reduce((n, f) => n + f.size, 0),
    mtimeMs: Math.max(0, ...files.map((f) => f.mtimeMs)),
    hash: dirHash(entry.dir, files),
  };
}

/** Where a new skill goes in a target (Hermes: in its category folder when one is given). */
export function skillDir(target, name, category) {
  cleanName(name, 'skill name');
  if (category && target.kind === 'hermes') return path.join(target.skillsDir, cleanName(category, 'category'), name);
  return path.join(target.skillsDir, name);
}

/**
 * Writes files into a skill dir (creating it). `files`: { relPath: content | null } (null deletes).
 * Each file is written atomically with a .bak of the old one. Returns undo records.
 */
export function writeSkillFiles(dir, files) {
  const undo = [];
  let total = 0;
  for (const [rel, content] of Object.entries(files)) {
    const clean = cleanRel(rel);
    if (clean.endsWith('.bak')) throw Object.assign(new Error('*.bak files are backups, not skill files'), { status: 400 });
    const file = inside(dir, clean);
    if (content == null) {
      if (fs.existsSync(file)) {
        const backup = `${file}.bak`;
        fs.copyFileSync(file, backup);
        const hash = sha256(fs.readFileSync(backup));
        fs.rmSync(file);
        undo.push({ file, backup, hash: null, backupHash: hash });
      }
      continue;
    }
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    total += buf.length;
    if (total > MAX_SKILL_BYTES) throw Object.assign(new Error(`skill larger than ${MAX_SKILL_BYTES / 1024 / 1024} MB`), { status: 413 });
    if (clean === 'SKILL.md') {
      // The folder name is checked when a skill is created; existing skills may differ (their agent uses the folder).
      const problems = validateSkillMd(buf.toString('utf8'));
      if (problems.length) throw Object.assign(new Error(`SKILL.md: ${problems.join('; ')}`), { status: 400 });
    }
    undo.push(writeAtomic(file, buf));
  }
  return undo;
}

/** Reads one text file of a skill (for the editor). */
export function readSkillFile(dir, rel) {
  const file = inside(dir, rel);
  const st = fs.statSync(file);
  if (!st.isFile()) throw Object.assign(new Error('not a file'), { status: 400 });
  if (st.size > 1024 * 1024) return { path: cleanRel(rel), size: st.size, binary: true, text: null };
  const buf = fs.readFileSync(file);
  const binary = buf.subarray(0, 8192).includes(0);
  return { path: cleanRel(rel), size: st.size, binary, text: binary ? null : buf.toString('utf8') };
}

/** All files of a skill as { relPath: Buffer } (sync, import, diff). */
export function readSkillTree(dir) {
  return Object.fromEntries(listFiles(dir, { max: 5000 }).map((f) => [f.path, fs.readFileSync(path.join(dir, f.path))]));
}
