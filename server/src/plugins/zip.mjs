// A minimal ZIP reader for plugin packages (no dependency): stored and deflate entries only, no ZIP64,
// no encryption, no symlinks. Paths are checked before anything is inflated, every entry is inflated with
// its declared size as the ceiling (zip bombs) and its CRC-32 checked. Errors carry an HTTP status:
// 400 for a broken or refused archive, 413 when it is too big.

import zlib from 'node:zlib';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });

const EOCD = 0x06054b50;
const CEN = 0x02014b50;
const LOC = 0x04034b50;
const ZIP64_LOCATOR = 0x07064b50;

export const fmtBytes = (n) => (n >= 1024 * 1024 ? `${+(n / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`);

/** Problems with an entry name (null = fine): relative, forward slashes, no `..`, no drive letter, no NUL. */
export function badEntryName(name) {
  if (!name) return 'an entry has no name';
  if (name.includes('\0')) return `entry name contains NUL`;
  if (name.includes('\\')) return `entry ${name}: backslashes are not allowed`;
  if (name.startsWith('/')) return `entry ${name}: absolute paths are not allowed`;
  if (/^[a-zA-Z]:/.test(name)) return `entry ${name}: drive letters are not allowed`;
  const parts = name.replace(/\/$/, '').split('/');
  if (parts.some((p) => p === '..')) return `entry ${name}: ".." is not allowed`;
  if (parts.some((p) => p === '' || p === '.')) return `entry ${name}: empty or "." path segments are not allowed`;
  if (/[\u0000-\u001f]/.test(name)) return `entry ${name}: control characters are not allowed`;
  return null;
}

/**
 * Reads a whole archive in memory.
 * @param {Buffer} buf
 * @param {{ maxEntries: number, maxUnpacked: number }} limits
 * @returns {{ name: string, dir: boolean, data: Buffer | null }[]}
 */
export function readZip(buf, { maxEntries, maxUnpacked }) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw fail('not a ZIP file');
  // End of central directory: the last 22 bytes plus a comment of up to 64 KB.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === EOCD && i + 22 + buf.readUInt16LE(i + 20) === buf.length) { eocd = i; break; }
  }
  if (eocd < 0) throw fail('not a ZIP file (or a truncated one)');
  if (eocd >= 20 && buf.readUInt32LE(eocd - 20) === ZIP64_LOCATOR) throw fail('ZIP64 archives are not supported');
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (buf.readUInt16LE(eocd + 4) !== 0 || buf.readUInt16LE(eocd + 8) !== count) throw fail('multi-disk ZIP archives are not supported');
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw fail('ZIP64 archives are not supported');
  if (count > maxEntries) throw fail(`the ZIP has ${count} entries, at most ${maxEntries} are allowed`, 413);
  if (cdOffset + cdSize > eocd) throw fail('corrupt ZIP: central directory out of bounds');

  const entries = [];
  const seen = new Set();
  let total = 0;
  let pos = cdOffset;
  for (let n = 0; n < count; n++) {
    if (pos + 46 > eocd || buf.readUInt32LE(pos) !== CEN) throw fail('corrupt ZIP: bad central directory');
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const crc = buf.readUInt32LE(pos + 16);
    const csize = buf.readUInt32LE(pos + 20);
    const usize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const extAttr = buf.readUInt32LE(pos + 38);
    const local = buf.readUInt32LE(pos + 42);
    if (pos + 46 + nameLen > eocd) throw fail('corrupt ZIP: bad central directory');
    const name = buf.toString('utf8', pos + 46, pos + 46 + nameLen);
    pos += 46 + nameLen + extraLen + commentLen;

    const bad = badEntryName(name);
    if (bad) throw fail(bad);
    if (flags & 0x1) throw fail(`entry ${name} is encrypted`);
    if (csize === 0xffffffff || usize === 0xffffffff || local === 0xffffffff) throw fail('ZIP64 archives are not supported');
    const type = (extAttr >>> 16) & 0o170000;
    if (type === 0o120000) throw fail(`entry ${name} is a symlink`);
    if (type && type !== 0o100000 && type !== 0o040000) throw fail(`entry ${name} is not a regular file`);
    const dir = name.endsWith('/');
    if (method !== 0 && method !== 8) throw fail(`entry ${name} uses compression method ${method} (only stored and deflate)`);
    const key = name.replace(/\/$/, '').toLowerCase();
    if (seen.has(key)) throw fail(`entry ${name} appears twice`);
    seen.add(key);
    total += usize;
    if (total > maxUnpacked) throw fail(`the ZIP unpacks to more than ${fmtBytes(maxUnpacked)}`, 413);
    entries.push({ name, dir, method, crc, csize, usize, local });
  }

  return entries.map((e) => {
    if (e.dir) return { name: e.name, dir: true, data: null };
    if (e.local + 30 > buf.length || buf.readUInt32LE(e.local) !== LOC) throw fail(`corrupt ZIP: bad local header of ${e.name}`);
    const start = e.local + 30 + buf.readUInt16LE(e.local + 26) + buf.readUInt16LE(e.local + 28);
    if (start + e.csize > buf.length) throw fail(`corrupt ZIP: ${e.name} is truncated`);
    const raw = buf.subarray(start, start + e.csize);
    let data;
    if (e.method === 0) data = Buffer.from(raw);
    else {
      try { data = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, e.usize) }); } catch (err) {
        if (err?.code === 'ERR_BUFFER_TOO_LARGE') throw fail(`entry ${e.name} inflates to more than its declared size`);
        throw fail(`corrupt ZIP: ${e.name} does not inflate`);
      }
    }
    if (data.length !== e.usize) throw fail(`entry ${e.name} does not match its declared size`);
    if (zlib.crc32(data) !== e.crc) throw fail(`corrupt ZIP: CRC mismatch in ${e.name}`);
    return { name: e.name, dir: false, data };
  });
}
