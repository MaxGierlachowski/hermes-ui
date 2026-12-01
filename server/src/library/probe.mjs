// "Test connection" for an MCP server: starts it (stdio) or calls it (http/sse), runs the MCP
// handshake and tools/list, and stops it again. Only ever on an explicit click in the UI.
//
// Hermes targets use `hermes mcp test <name>` (Hermes resolves its own .env, OAuth tokens and
// transports exactly like a chat would); everything else, and Hermes without the CLI, the
// initialize + tools/list handshake below. No output that could carry a secret leaves the server.

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';

const TIMEOUT_MS = 30_000;

/** KEY=value lines of an env file (Hermes keeps API keys in <home>/.env). */
function envFile(file) {
  const out = {};
  try {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* none */ }
  return out;
}

/** ${VAR} / ${env:VAR} references resolved from `vars` (Hermes, Claude and Codex all interpolate them). */
const interpolate = (s, vars) => String(s ?? '').replace(/\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, k) => vars[k] ?? '');

/** Replaces every secret value (env, headers, args, url) in a text with ••••••. */
export function scrub(text, model) {
  let out = String(text ?? '');
  const secrets = [...Object.values(model.env || {}), ...Object.values(model.headers || {})].filter((v) => v && v.length >= 4);
  for (const v of secrets.sort((a, b) => b.length - a.length)) out = out.split(v).join('••••••');
  return out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1••••••').replace(/([?&](?:[^=&\s]*(?:key|token|secret)[^=&\s]*)=)[^&\s]+/gi, '$1••••••');
}

const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what}: no answer within ${ms / 1000} s`)), ms))]);

/** The MCP handshake: { ok, tools: [{ name, description }], error, ms }. */
export async function handshake(model, { vars = {}, timeoutMs = TIMEOUT_MS } = {}) {
  const started = Date.now();
  const env = { ...process.env, ...vars };
  const resolved = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, interpolate(v, env)]));
  let transport;
  if (model.transport === 'stdio') {
    transport = new StdioClientTransport({
      command: interpolate(model.command, env),
      args: (model.args || []).map((a) => interpolate(a, env)),
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([, v]) => typeof v === 'string')), ...resolved(model.env) },
      cwd: model.cwd || undefined,
      stderr: 'ignore',
    });
  } else {
    const url = new URL(interpolate(model.url, env));
    const requestInit = { headers: resolved(model.headers) };
    transport = model.transport === 'sse' ? new SSEClientTransport(url, { requestInit }) : new StreamableHTTPClientTransport(url, { requestInit });
  }
  const client = new Client({ name: 'hermes-ui-library', version: '1' });
  try {
    await withTimeout(client.connect(transport), timeoutMs, 'connect');
    const { tools = [] } = await withTimeout(client.listTools(), timeoutMs, 'tools/list');
    return { ok: true, tools: tools.map((t) => ({ name: t.name, description: (t.description || '').split('\n')[0].slice(0, 200) })), error: null, ms: Date.now() - started };
  } catch (err) {
    return { ok: false, tools: [], error: scrub(err?.message || String(err), model).slice(0, 500), ms: Date.now() - started };
  } finally {
    client.close().catch(() => {});
  }
}

/** `hermes mcp test <name>` in the target's HERMES_HOME; tools parsed from its listing. */
export function hermesTest(bin, target, model, { timeoutMs = 60_000 } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    let out = '';
    let child;
    try {
      child = spawn(bin, ['mcp', 'test', model.name], { env: { ...process.env, HERMES_HOME: target.root, NO_COLOR: '1', TERM: 'dumb' }, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) { resolve({ ok: false, tools: [], error: err.message, ms: 0, via: 'hermes' }); return; }
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    child.stdout.on('data', (d) => { if (out.length < 200_000) out += d; });
    child.stderr.on('data', (d) => { if (out.length < 200_000) out += d; });
    child.on('error', (err) => { clearTimeout(timer); resolve({ ok: false, tools: [], error: err.code === 'ENOENT' ? 'hermes CLI not found' : err.message, ms: Date.now() - started, via: 'hermes', missing: err.code === 'ENOENT' }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const text = out.replace(/\x1b\[[0-9;]*m/g, '');
      const lines = text.split('\n');
      const at = lines.findIndex((l) => /Tools discovered/i.test(l));
      const tools = at < 0 ? [] : lines.slice(at + 1).map((l) => l.match(/^\s{2,}(\S+)\s{2,}(.*)$/) || l.match(/^\s{2,}(\S+)\s*$/)).filter(Boolean).map((m) => ({ name: m[1], description: (m[2] || '').trim() }));
      const failed = lines.find((l) => /Connection failed|not found|error/i.test(l));
      resolve({ ok: code === 0, tools, error: code === 0 ? null : scrub((failed || `exit code ${code}`).trim(), model).slice(0, 500), ms: Date.now() - started, via: 'hermes' });
    });
  });
}

/** Test one server of one target. Hermes: the CLI when present, else the handshake with <home>/.env. */
export async function testServer(target, model, { hermesBin = 'hermes' } = {}) {
  if (target.kind === 'hermes' && hermesBin) {
    const r = await hermesTest(hermesBin, target, model);
    if (!r.missing) return r;
  }
  const vars = target.kind === 'hermes' ? envFile(path.join(target.root, '.env')) : {};
  return { ...(await handshake(model, { vars })), via: 'handshake' };
}
