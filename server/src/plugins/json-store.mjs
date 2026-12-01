// Small JSON files for the plugin host: the plugin config, the secrets and each plugin's own storage.
// Writes are atomic (temp file + rename) with mode 0600 in directories with mode 0700, like inbox.json.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/;
const MAX_BYTES = 5 * 1024 * 1024;

export function readJsonFile(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

export function writeJsonFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Key/value storage of one plugin: <dir>/<key>.json. Keys are plain names (no paths). */
export function createJsonStore(dir) {
  const fileOf = (key) => {
    if (typeof key !== 'string' || !KEY_RE.test(key) || key.includes('..')) throw Object.assign(new Error(`invalid storage key ${key}`), { status: 400, name: 'PluginError' });
    return path.join(dir, `${key}.json`);
  };
  return {
    async get(key) { return readJsonFile(fileOf(key), null); },
    async set(key, value) {
      const json = JSON.stringify(value ?? null);
      if (json.length > MAX_BYTES) throw Object.assign(new Error(`storage value ${key} is larger than 5 MB`), { status: 413, name: 'PluginError' });
      const file = fileOf(key);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, json, { mode: 0o600 });
      fs.renameSync(tmp, file);
    },
    async delete(key) { fs.rmSync(fileOf(key), { force: true }); },
    async list() {
      try { return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)); } catch { return []; }
    },
  };
}
