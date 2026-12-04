// Getting a plugin package: a URL (https only; GitHub repository, tree, release and tag pages resolve to a
// ZIP through the GitHub API) downloaded with a timeout and a hard byte cap, and the files of a ZIP laid
// out as a plugin folder (plugin.json at the root or in a single top-level folder, as in GitHub zipballs).
// Nothing here runs plugin code; host.mjs validates, lints, stages and installs (docs/plugins.md).

import { readZip, fmtBytes } from './zip.mjs';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });

const GH_PART = /^[A-Za-z0-9_.-]{1,100}$/;
const enc = (s) => s.split('/').map(encodeURIComponent).join('/');

/**
 * What to fetch for a URL as entered: `{ zip }` (download it) or `{ release }` (a GitHub release in the API:
 * its first .zip asset, else its zipball).
 * @returns {{ zip: string } | { release: string }}
 */
export function resolvePackageUrl(input) {
  let u;
  try { u = new URL(String(input || '').trim()); } catch { throw fail('not a valid URL'); }
  if (u.protocol !== 'https:') throw fail('only https URLs can be installed');
  if (u.username || u.password) throw fail('URLs with credentials are not allowed');
  if (u.hostname.toLowerCase() !== 'github.com') return { zip: u.href };
  const parts = u.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
  if (parts.length < 2 || !GH_PART.test(parts[0]) || !GH_PART.test(parts[1])) return { zip: u.href };
  const [owner, repo0, kind, ...rest] = parts;
  const repo = repo0.replace(/\.git$/, '');
  const api = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  if (!kind) return { zip: `${api}/zipball` };
  if (kind === 'tree' && rest.length) return { zip: `${api}/zipball/${enc(rest.join('/'))}` };
  if (kind === 'releases' && rest[0] === 'latest' && rest.length === 1) return { release: `${api}/releases/latest` };
  if (kind === 'releases' && rest[0] === 'tag' && rest.length >= 2) return { release: `${api}/releases/tags/${enc(rest.slice(1).join('/'))}` };
  return { zip: u.href };
}

/**
 * GET with a timeout and a byte cap; redirects are followed but must end on https.
 * Network errors and non-2xx answers are 502 ("download failed: …"), more than `max` bytes 413.
 */
export async function download(fetchImpl, url, { max, timeoutMs, accept = '*/*', what = 'the download' }) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const why = (err) => (ac.signal.aborted ? `timed out after ${Math.round(timeoutMs / 1000)} s` : err?.cause?.message || err?.message || String(err));
  const tooBig = () => fail(`${what} is larger than ${fmtBytes(max)}`, 413);
  try {
    let res;
    try {
      res = await fetchImpl(url, { redirect: 'follow', signal: ac.signal, headers: { Accept: accept, 'User-Agent': 'hermes-ui' } });
    } catch (err) { throw fail(`download failed: ${why(err)}`, 502); }
    const final = res.url || url;
    if (!/^https:\/\//i.test(final)) throw fail('download failed: redirected to a URL that is not https', 502);
    if (!res.ok) throw fail(`download failed: HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`, 502);
    if (Number(res.headers?.get?.('content-length')) > max) { ac.abort(); throw tooBig(); }
    const chunks = [];
    let size = 0;
    try {
      for await (const c of res.body || []) {
        size += c.length;
        if (size > max) { ac.abort(); throw tooBig(); }
        chunks.push(Buffer.from(c));
      }
    } catch (err) {
      if (err?.status) throw err;
      throw fail(`download failed: ${why(err)}`, 502);
    }
    return { buf: Buffer.concat(chunks), url: final };
  } finally { clearTimeout(timer); }
}

/** Downloads the ZIP behind a URL as entered. `resolved`: the URL that was downloaded in the end. */
export async function fetchPackage(fetchImpl, input, { maxZip, timeoutMs }) {
  const r = resolvePackageUrl(input);
  let zipUrl = r.zip;
  if (r.release) {
    const { buf } = await download(fetchImpl, r.release, { max: 1024 * 1024, timeoutMs, accept: 'application/vnd.github+json', what: 'the release' });
    let rel;
    try { rel = JSON.parse(buf.toString('utf8')); } catch { throw fail('download failed: the GitHub release is not JSON', 502); }
    const asset = (Array.isArray(rel?.assets) ? rel.assets : []).find((a) => typeof a?.name === 'string' && a.name.toLowerCase().endsWith('.zip') && typeof a.browser_download_url === 'string');
    zipUrl = asset?.browser_download_url || (typeof rel?.zipball_url === 'string' ? rel.zipball_url : null);
    if (!zipUrl) throw fail('download failed: the GitHub release has no ZIP', 502);
    if (!/^https:\/\//i.test(zipUrl)) throw fail('download failed: the release points to a URL that is not https', 502);
  }
  const { buf, url } = await download(fetchImpl, zipUrl, { max: maxZip, timeoutMs, accept: 'application/zip, application/octet-stream, */*', what: 'the ZIP' });
  return { buf, resolved: url };
}

// Archive noise from macOS and editors, dropped before the layout is checked.
const JUNK = (name) => name.startsWith('__MACOSX/') || /(^|\/)\.DS_Store$/.test(name);

/**
 * The files of a plugin package: plugin.json at the root, or in a single top-level folder that is stripped.
 * Assets may sit in subfolders; modules (.mjs) only next to plugin.json, and server.mjs must be one of them.
 * @returns {{ files: { rel: string, data: Buffer }[], manifestText: string }}
 */
export function readPackage(buf, { maxEntries, maxUnpacked }) {
  const entries = readZip(buf, { maxEntries, maxUnpacked }).filter((e) => !JUNK(e.name));
  const files = entries.filter((e) => !e.dir);
  let prefix = '';
  if (!files.some((f) => f.name === 'plugin.json')) {
    const tops = new Set(entries.map((e) => e.name.split('/')[0]));
    const top = tops.size === 1 ? [...tops][0] : null;
    if (!top || !files.some((f) => f.name === `${top}/plugin.json`) || entries.some((e) => !e.name.startsWith(`${top}/`))) {
      throw fail('plugin.json not found (it must be at the root of the ZIP or in its single top-level folder)');
    }
    prefix = `${top}/`;
  }
  const out = files.map((f) => ({ rel: f.name.slice(prefix.length), data: f.data }));
  for (const f of out) if (f.rel.endsWith('.mjs') && f.rel.includes('/')) throw fail(`${f.rel}: modules (.mjs) must sit next to plugin.json, not in a subfolder`);
  if (!out.some((f) => f.rel === 'server.mjs')) throw fail('server.mjs is missing next to plugin.json');
  return { files: out, manifestText: out.find((f) => f.rel === 'plugin.json').data.toString('utf8') };
}
