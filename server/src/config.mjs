// All configuration in one place: CLI flags > environment > .env file > defaults.
// Nothing here is specific to one machine or user; every path can be overridden.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

// The backend package (server/). In a checkout of the repository, ROOT is the repository root: `.env`,
// `data/` and the built UI (`app/dist-web`, the app's web export) live there, next to server/ and app/.
export const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.dirname(PKG);
export const ROOT = fs.existsSync(path.join(repo, 'app', 'package.json')) && fs.existsSync(path.join(repo, 'server', 'package.json')) ? repo : PKG;
const expand = (p) => (p ? p.replace(/^~(?=$|\/)/, os.homedir()) : p);

function readEnvFile(file) {
  const env = {};
  if (!fs.existsSync(file)) return env;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return env;
}

function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const [k, v] = a.slice(2).split('=', 2);
    flags[k] = v ?? (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true');
  }
  return flags;
}

// Variables are named HERMES_UI_*; the older KANBAN_* names still work as aliases.
const ALIASES = {
  HERMES_UI_ENV_FILE: 'KANBAN_ENV_FILE',
  HERMES_UI_TOKEN: 'KANBAN_TOKEN',
  HERMES_UI_PORT: 'KANBAN_PORT',
  HERMES_UI_DATA_DIR: 'KANBAN_DATA_DIR',
  HERMES_UI_LANG: 'KANBAN_LANG',
  HERMES_UI_SERVE_UI: 'KANBAN_UI',
  HERMES_UI_DIR: 'KANBAN_UI_DIR',
  HERMES_UI_URL: 'KANBAN_UI_URL',
  HERMES_UI_REMOTE: 'KANBAN_REMOTE',
  HERMES_UI_PASEO: 'KANBAN_PASEO',
};

/** '/hermes/' → '/hermes', '/' or '' → ''. Only plain path characters, no '..'. */
export function normalizeBasePath(raw) {
  let p = String(raw || '').trim();
  if (!p || p === '/') return '';
  if (!p.startsWith('/')) p = `/${p}`;
  p = p.replace(/\/+$/, '');
  if (!/^(\/[A-Za-z0-9._~-]+)+$/.test(p) || p.split('/').some((s) => s === '.' || s === '..')) {
    throw new Error(`HERMES_UI_BASE_PATH must be a URL path like /hermes, not "${raw}"`);
  }
  return p;
}

export function loadConfig(argv = []) {
  const flags = parseFlags(argv);
  const fromEnv = (src, key) => src[key] ?? (ALIASES[key] ? src[ALIASES[key]] : undefined);
  const envFile = expand(flags['env-file'] || fromEnv(process.env, 'HERMES_UI_ENV_FILE') || path.join(ROOT, '.env'));
  const fileEnv = readEnvFile(envFile);
  const get = (key, flag, def) => flags[flag] ?? fromEnv(process.env, key) ?? fromEnv(fileEnv, key) ?? def;

  // Auth: "token" (standalone, the default: board token, device cookies, pairing) or "proxy" (behind a
  // reverse proxy such as agentbox's Caddy, which authenticates the user and adds X-Agentbox-User plus the
  // shared secret X-Agentbox-Proxy-Secret). See docs/configuration.md "Behind a reverse proxy".
  const auth = get('HERMES_UI_AUTH', 'auth', 'token');
  if (!['token', 'proxy'].includes(auth)) throw new Error(`HERMES_UI_AUTH must be token or proxy, not "${auth}"`);
  // The secret is read from the environment or the env file only, never from a command-line flag.
  const proxySecret = fromEnv(process.env, 'HERMES_UI_PROXY_SECRET') ?? fromEnv(fileEnv, 'HERMES_UI_PROXY_SECRET') ?? '';
  if (auth === 'proxy' && proxySecret.length < 16) throw new Error('HERMES_UI_AUTH=proxy needs HERMES_UI_PROXY_SECRET (at least 16 characters)');

  // Unknown modes are reported by the remote itself (status "error"), as before.
  let remote = get('HERMES_UI_REMOTE', 'remote', 'off');
  if (auth === 'proxy' && remote !== 'off') {
    // Remote access belongs to the proxy in front of us; a built-in gateway or tunnel would bypass it.
    console.warn(`HERMES_UI_AUTH=proxy: ignoring HERMES_UI_REMOTE=${remote}, built-in remote access stays off`);
    remote = 'off';
  }

  const host = get('HERMES_UI_HOST', 'host', '127.0.0.1');
  if (!['127.0.0.1', '::1', 'localhost'].includes(host)) throw new Error(`HERMES_UI_HOST must be a loopback address (127.0.0.1, ::1 or localhost), not "${host}"`);

  // In proxy mode there is no token login, so no token is generated (and nothing is written to the env file).
  let token = auth === 'proxy' ? '' : get('HERMES_UI_TOKEN', 'token', '');
  if (!token && auth !== 'proxy') {
    token = crypto.randomBytes(24).toString('base64url');
    fs.appendFileSync(envFile, `HERMES_UI_TOKEN=${token}\n`, { mode: 0o600 });
    console.log(`Generated HERMES_UI_TOKEN in ${envFile}`);
  }

  const dataDir = expand(get('HERMES_UI_DATA_DIR', 'data-dir', path.join(ROOT, 'data')));
  const hermesHome = expand(get('HERMES_HOME', 'hermes-home', path.join(os.homedir(), '.hermes')));
  const paseoMcpConfig = expand(get('PASEO_MCP_CONFIG', 'paseo-mcp-config', path.join(os.homedir(), '.config', 'paseo-mcp', 'config.json')));
  let paseoUrl = get('PASEO_DAEMON_URL', 'paseo-url', '');
  if (!paseoUrl) {
    try { paseoUrl = JSON.parse(fs.readFileSync(paseoMcpConfig, 'utf8')).daemonUrl || ''; } catch { /* no paseo-mcp config */ }
  }

  return {
    envFile,
    token,
    // Optional second token that may only call POST /api/notify (scripts, other Hermes profiles). Empty = off.
    notifyToken: get('HERMES_UI_NOTIFY_TOKEN', 'notify-token', ''),
    auth,
    proxySecret,
    // Loopback only: remote access goes through the iroh gateway, a tunnel or a reverse proxy, never an open port.
    host,
    // URL prefix the browser sees (e.g. /hermes behind a proxy that strips it); '' = served at the root.
    basePath: normalizeBasePath(get('HERMES_UI_BASE_PATH', 'base-path', '')),
    // Proxy mode: where the "Pair device" button sends the user (the proxy's own device pairing page).
    pairingUrl: get('HERMES_UI_PAIRING_URL', 'pairing-url', ''),
    port: Number(get('HERMES_UI_PORT', 'port', 8787)),
    dataDir,
    hermesHome,
    // Where a new label (a Hermes project) gets its folder: <projectsDir>/<profile>/<label>.
    projectsDir: expand(get('HERMES_UI_PROJECTS_DIR', 'projects-dir', path.join(os.homedir(), 'hermes-projects'))),
    lang: get('HERMES_UI_LANG', 'lang', 'en'),
    // Extra directories whose images transcripts may show (path-delimiter separated, e.g. "~/Pictures:~/notes").
    // Always allowed: Hermes' image cache, the Paseo home and Paseo's attachment temp dirs.
    imageRoots: (get('HERMES_UI_IMAGE_ROOTS', 'image-roots', '') || '').split(path.delimiter).map((x) => expand(x.trim())).filter(Boolean),
    // Files a chat mentions (file chips, preview, download): directories they may come from
    // (path-delimiter separated; default: the home directory, hidden directories excluded) and size limits.
    // See docs/security.md "Files in chats".
    files: {
      roots: (get('HERMES_UI_FILE_ROOTS', 'file-roots', '') || '').split(path.delimiter).map((x) => expand(x.trim())).filter(Boolean),
      maxPreviewMb: Number(get('HERMES_UI_FILE_PREVIEW_MB', 'file-preview-mb', 25)) || 25,
      maxDownloadMb: Number(get('HERMES_UI_FILE_DOWNLOAD_MB', 'file-download-mb', 200)) || 200,
    },
    paseoHome: expand(get('PASEO_HOME', 'paseo-home', path.join(os.homedir(), '.paseo'))),
    // Usage-limit indicator (src/agent-limit.mjs, docs/features.md "Usage limits"). accountsCmd: the
    // paseo-multi-account CLI for the account pool (default: `paseo-claude-accounts` if on PATH; a path to
    // its .mjs works too; "off" = from the limit message alone). resume: continue blocked work once its
    // account is free again ("off": only the indicator). grace: minutes after a reset before that.
    limits: {
      accountsCmd: expand(get('HERMES_UI_ACCOUNTS_CMD', 'accounts-cmd', '')),
      resume: get('HERMES_UI_LIMIT_RESUME', 'limit-resume', 'on') !== 'off',
      grace: Math.max(0, Number(get('HERMES_UI_LIMIT_GRACE_MINUTES', 'limit-grace-minutes', 2)) || 0) * 60,
    },
    // UI: serve the built UI from this backend ("on") or run headless ("off").
    ui: get('HERMES_UI_SERVE_UI', 'ui', 'on') !== 'off',
    uiDir: expand(get('HERMES_UI_DIR', 'ui-dir', path.join(ROOT, 'app', 'dist-web'))),
    // Public URL of the static UI (e.g. GitHub Pages) used in iroh pairing links. Empty = local UI only.
    uiUrl: (get('HERMES_UI_URL', 'ui-url', '') || '').replace(/\/$/, ''),
    // Extra origins (comma separated) whose pages may call the API with the token, e.g. a dev server
    // of the universal app. The desktop app (tauri://localhost) is always allowed. Bearer only: no cookies.
    corsOrigins: (get('HERMES_UI_CORS_ORIGINS', 'cors-origins', '') || '').split(',').map((x) => x.trim().replace(/\/$/, '')).filter(Boolean),
    remote, // off | iroh | tailscale-funnel | tailscale-serve | cloudflare (always off in proxy mode)
    iroh: {
      bin: expand(get('IROH_GATEWAY_BIN', 'iroh-gateway-bin', '')),
      version: get('IROH_GATEWAY_VERSION', 'iroh-gateway-version', 'v0.6.3'),
      relayUrl: get('IROH_RELAY_URL', 'iroh-relay', ''),
      relayToken: get('IROH_RELAY_TOKEN', 'iroh-relay-token', ''),
      adminPort: Number(get('IROH_ADMIN_PORT', 'iroh-admin-port', 0)) || null,
    },
    // Web Push: VAPID subject (mailto: or https: URL; defaults to the UI URL). Push itself needs no config.
    push: {
      enabled: get('HERMES_UI_PUSH', 'push', 'on') !== 'off',
      subject: get('HERMES_UI_PUSH_SUBJECT', 'push-subject', ''),
      // Native app push (Android, FCM): path to the Firebase service-account JSON. Empty = off.
      fcmServiceAccount: expand(get('HERMES_UI_FCM_SERVICE_ACCOUNT', 'fcm-service-account', '')),
    },
    inbox: {
      maxDays: Number(get('HERMES_UI_INBOX_DAYS', 'inbox-days', 30)),
      maxItems: Number(get('HERMES_UI_INBOX_MAX', 'inbox-max', 1000)),
    },
    // Cron and webhook runs that reported something, into the inbox (src/automations.mjs, ADR 0014).
    automations: {
      enabled: get('HERMES_UI_AUTOMATIONS', 'automations', 'on') !== 'off',
      // First start only: also pick up the runs of the last N hours (default 0 = from now on).
      backfillHours: Math.max(0, Number(get('HERMES_UI_AUTOMATIONS_BACKFILL_HOURS', 'automations-backfill-hours', 0)) || 0),
      // Job names, job ids or webhook routes to leave out (comma separated, case-insensitive).
      ignore: (get('HERMES_UI_AUTOMATIONS_IGNORE', 'automations-ignore', '') || '').split(',').map((x) => x.trim()).filter(Boolean),
      intervalS: Math.max(5, Number(get('HERMES_UI_AUTOMATIONS_INTERVAL', 'automations-interval', 15)) || 15),
    },
    // Library tab: skills and MCP servers of Hermes and the agents Paseo starts (src/library/, ADR 0016).
    library: {
      enabled: get('HERMES_UI_LIBRARY', 'library', 'on') !== 'off',
      // How often outside changes (agents writing skills, hand edits) are looked for, in seconds.
      intervalS: Math.max(2, Number(get('HERMES_UI_LIBRARY_INTERVAL', 'library-interval', 10)) || 10),
      // The hermes CLI ("Test connection" of Hermes servers, the skills registry); "off" = never call it.
      hermesBin: (() => { const b = get('HERMES_UI_HERMES_BIN', 'hermes-bin', 'hermes'); return b === 'off' ? '' : expand(b); })(),
      env: {
        HERMES_UI_LIBRARY_TARGETS: get('HERMES_UI_LIBRARY_TARGETS', 'library-targets', ''),
        HERMES_UI_CLAUDE_DIR: get('HERMES_UI_CLAUDE_DIR', 'claude-dir', ''),
        CODEX_HOME: get('CODEX_HOME', 'codex-home', ''),
      },
    },
    // Plugins (ADR 0015): bundled in server/plugins/<id>/, switched on and configured in Settings → Plugins.
    // off = no plugin is loaded and /api/plugins answers with an empty list. dev = also list dev plugins (example).
    plugins: {
      enabled: get('HERMES_UI_PLUGINS', 'plugins', 'on') !== 'off',
      dev: get('HERMES_UI_PLUGINS_DEV', 'plugins-dev', 'off') === 'on',
    },
    tailscale: { authKey: get('TS_AUTHKEY', 'ts-authkey', ''), hostname: get('TS_HOSTNAME', 'ts-hostname', 'hermes-ui') },
    paseo: {
      mode: get('HERMES_UI_PASEO', 'paseo', 'auto'), // auto | off
      source: get('HERMES_UI_PASEO_SOURCE', 'paseo-source', 'auto'), // auto | mcp | daemon
      mcp: {
        command: get('PASEO_MCP_COMMAND', 'paseo-mcp-command', ''),
        url: get('PASEO_MCP_URL', 'paseo-mcp-url', ''),
        token: get('PASEO_MCP_TOKEN', 'paseo-mcp-token', ''),
        // HTTP only: a token with write scope for answering permissions from the inbox (stdio needs none).
        writeToken: get('PASEO_MCP_WRITE_TOKEN', 'paseo-mcp-write-token', ''),
      },
      // Answer Paseo permission requests from the inbox via paseo-mcp's paseo_respond_permission.
      respond: get('HERMES_UI_PASEO_RESPOND', 'paseo-respond', 'on') !== 'off',
      url: paseoUrl || 'ws://127.0.0.1:6767/ws',
      opsLoopFile: expand(get('PASEO_OPS_FILE', 'paseo-ops-file', path.join(hermesHome, 'ops-loop', 'paseo.json'))),
    },
  };
}
