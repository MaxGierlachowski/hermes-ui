#!/usr/bin/env node
// hermes-ui CLI: `serve` runs the headless backend (API + live stream on 127.0.0.1, optional UI and
// remote access); `pair` prints a one-time pairing link + QR for a phone/tablet; `status` shows state;
// `notify` puts a message from a script into the inbox (POST /api/notify); `promote` offers a cron or
// webhook run as Hermes' post in the Chat tab (POST /api/quick/promote, ADR 0024).

import QRCode from 'qrcode';
import { loadConfig } from '../src/config.mjs';

const [cmd = 'serve', ...rest] = process.argv.slice(2);
// `--name value` or `--name=value`
const opt = (name) => { const i = rest.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`)); if (i < 0) return undefined; const a = rest[i]; return a.includes('=') ? a.slice(a.indexOf('=') + 1) : rest[i + 1]; };

const HELP = `hermes-ui – Kanban board for Hermes Agent sessions

Usage:
  hermes-ui serve [options]   start the backend (default)
  hermes-ui pair              print a pairing link + QR code for a remote device
  hermes-ui status            show backend, Hermes, Paseo and remote status
  hermes-ui install-gateway   download + verify the iroh-gateway binary now (otherwise on the first iroh start)
  hermes-ui notify --title <t> [--group <g>] [--level info|warn|error] [--session <id>] [--url <url>] [--text <md>]
                              put a message into the inbox (text from --text or stdin, Markdown); uses
                              HERMES_UI_NOTIFY_TOKEN if set, else HERMES_UI_TOKEN
  hermes-ui promote --session <id> --headline <h> [--urgency critical|suggestion] [--fingerprint <fp>] [--source <key>]
                              offer a run as Hermes' post in the Chat tab; the backend decides (opt-in per
                              automation, daily budget, pause, dedupe by fingerprint). Same token as notify
  hermes-ui help

Options (each also as env var, see README):
  --port <n>            HERMES_UI_PORT         local port (default 8787)
  --host <addr>         HERMES_UI_HOST         loopback address to bind (127.0.0.1, ::1 or localhost)
  --remote <mode>       HERMES_UI_REMOTE       off | iroh | tailscale-funnel | tailscale-serve | cloudflare
  --auth token|proxy    HERMES_UI_AUTH         token (standalone, default) or proxy (behind a reverse proxy
                                               such as agentbox; needs HERMES_UI_PROXY_SECRET in the environment)
  --base-path <path>    HERMES_UI_BASE_PATH    URL prefix the browser sees, e.g. /hermes
  --pairing-url <url>   HERMES_UI_PAIRING_URL  proxy mode: the proxy's device pairing page
  --ui on|off           HERMES_UI_SERVE_UI     serve the bundled UI or run headless
  --ui-url <url>        HERMES_UI_URL          public URL of the static UI used in iroh pairing links
  --hermes-home <dir>   HERMES_HOME            Hermes data dir (default ~/.hermes)
  --paseo auto|off      HERMES_UI_PASEO        Paseo agent integration
  --paseo-url <ws-url>  PASEO_DAEMON_URL       Paseo daemon (default from paseo-mcp config or ws://127.0.0.1:6767/ws)
  --iroh-relay <url>    IROH_RELAY_URL         own iroh relay instead of the public n0 relays
  --data-dir <dir>      HERMES_UI_DATA_DIR     board, inbox, automations, media, devices, push keys
  --env-file <file>     HERMES_UI_ENV_FILE     .env file to read (default ./.env)
`;

async function api(path, init = {}, { notify = false } = {}) {
  const cfg = loadConfig(rest);
  // Proxy mode has no board token: only notify (with HERMES_UI_NOTIFY_TOKEN) and health work from here.
  if (cfg.auth === 'proxy' && !(notify && cfg.notifyToken) && path !== '/api/health') {
    throw new Error(notify ? 'HERMES_UI_AUTH=proxy: set HERMES_UI_NOTIFY_TOKEN to notify from scripts' : 'not available with HERMES_UI_AUTH=proxy (devices are paired by the proxy)');
  }
  const token = (notify && cfg.notifyToken) || cfg.token;
  const host = cfg.host.includes(':') ? `[${cfg.host}]` : cfg.host;
  const res = await fetch(`http://${host}:${cfg.port}${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers || {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `${res.status} ${res.statusText}`);
  return body;
}

if (cmd === 'serve') {
  process.argv = [process.argv[0], process.argv[1], ...rest];
  await import('../server.mjs');
} else if (cmd === 'pair') {
  try {
    const { link, expiresAt } = await api('/api/pair', { method: 'POST' });
    console.log(await QRCode.toString(link, { type: 'terminal', small: true }));
    console.log(link);
    console.log(`\nOne-time code, valid until ${new Date(expiresAt).toLocaleTimeString()}.`);
  } catch (err) { console.error(`pair failed: ${err.message} (is the backend running with --remote?)`); process.exit(1); }
} else if (cmd === 'status') {
  try {
    if (loadConfig(rest).auth === 'proxy') { console.log(JSON.stringify({ auth: 'proxy', hermesGateway: (await api('/api/health')).gateway }, null, 2)); process.exit(0); }
    const [h, r] = await Promise.all([api('/api/health'), api('/api/remote')]);
    console.log(JSON.stringify({ hermesGateway: h.gateway, remote: r.remote, devices: r.devices.map((d) => `${d.name} (${d.via}${d.irohId ? ` ${d.irohId.slice(0, 10)}…` : ''})`) }, null, 2));
  } catch (err) { console.error(`backend not reachable: ${err.message}`); process.exit(1); }
} else if (cmd === 'install-gateway') {
  try {
    const cfg = loadConfig(rest);
    const { ensureGatewayBinary } = await import('../src/iroh.mjs');
    console.log(await ensureGatewayBinary({ ...cfg.iroh, dataDir: cfg.dataDir }));
  } catch (err) { console.error(`install-gateway failed: ${err.message}`); process.exit(1); }
} else if (cmd === 'notify') {
  let text = opt('text');
  if (text === undefined && !process.stdin.isTTY) {
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    text = Buffer.concat(chunks).toString('utf8');
  }
  const body = { title: opt('title'), text: text ?? '', group: opt('group'), level: opt('level'), sessionId: opt('session'), url: opt('url') };
  for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
  if (!body.title) { console.error('notify: --title is required'); process.exit(2); }
  try {
    const { id } = await api('/api/notify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, { notify: true });
    console.log(id);
  } catch (err) { console.error(`notify failed: ${err.message}`); process.exit(1); }
} else if (cmd === 'promote') {
  const body = { sessionId: opt('session'), headline: opt('headline'), urgency: opt('urgency'), fingerprint: opt('fingerprint'), source: opt('source') };
  for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
  if (!body.sessionId || !body.headline) { console.error('promote: --session and --headline are required'); process.exit(2); }
  try {
    const r = await api('/api/quick/promote', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, { notify: true });
    console.log(r.posted ? `posted ${r.threadId}` : r.repeat ? `repeat ${r.count} on ${r.threadId}` : `not posted: ${r.reason}`);
  } catch (err) { console.error(`promote failed: ${err.message}`); process.exit(1); }
} else {
  console.log(HELP);
}
