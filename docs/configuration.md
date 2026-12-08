# Configuration

All settings of the backend. A template with every variable: [`.env.example`](../.env.example).
Related: [self-hosting.md](self-hosting.md) · [security.md](security.md) · [architecture.md](architecture.md).


Settings come from CLI flags, then environment variables, then `.env`, then the defaults. The former `KANBAN_*` names (from when the project was called hermes-kanban) still work as aliases, and `hermes-kanban` is still accepted as the CLI name.

| Env var | Flag | Default | Purpose |
|---|---|---|---|
| `HERMES_UI_PORT` | `--port` | `8787` | Local port. |
| `HERMES_UI_HOST` | `--host` | `127.0.0.1` | Address to bind. Loopback only (`127.0.0.1`, `::1`, `localhost`); anything else is refused. |
| `HERMES_UI_TOKEN` | `--token` | generated | Login token (`HERMES_UI_AUTH=token`): the web app's sign-in on the backend's own page, the desktop app's "Backend on this machine". |
| `HERMES_UI_AUTH` | `--auth` | `token` | `token`: board token, device cookies and pairing (standalone). `proxy`: a reverse proxy such as an agentbox signs users in ([agentbox.md](agentbox.md)). |
| `HERMES_UI_PROXY_SECRET` | – (env or `.env` only) | – | Proxy mode: the shared secret the proxy sends as `X-Agentbox-Proxy-Secret`. At least 16 characters; never a flag. |
| `HERMES_UI_BASE_PATH` | `--base-path` | – | URL prefix the browser sees, e.g. `/hermes`. Requests may arrive with the prefix stripped (Caddy `handle_path`) or kept. The backend writes it into the web app it serves (`index.html` and the bundles). |
| `HERMES_UI_PAIRING_URL` | `--pairing-url` | – | Proxy mode: the page the "Pair device" button opens (e.g. `/devices/?pair=1`), instead of minting codes here. |
| `HERMES_UI_SERVE_UI` | `--ui` | `on` | `off` = headless, API only. |
| `HERMES_UI_DIR` | `--ui-dir` | `app/dist-web` | The web app to serve (the app's web export, `npm run build`). |
| `HERMES_UI_URL` | `--ui-url` | – | Public URL of the web app (e.g. `https://<user>.github.io/hermes-ui/app/`), used in iroh pairing links. |
| `HERMES_UI_CORS_ORIGINS` | `--cors-origins` | – | Extra origins (comma separated) whose pages may call the API with the token (Bearer, no cookies). The desktop app's `tauri://localhost` is always allowed. |
| `HERMES_UI_REMOTE` | `--remote` | `off` | `off` \| `iroh` \| `tailscale-funnel` \| `tailscale-serve` \| `cloudflare`. Always `off` in proxy mode. |
| `HERMES_UI_LANG` | `--lang` | `en` | Language of server-generated texts (`en`, `de`). The app follows the language of the browser or the system. |
| `HERMES_UI_DATA_DIR` | `--data-dir` | `./data` | Everything Hermes UI keeps: `board.json` (columns, drafts, links), `inbox.json`, `automations.json`, `media/`, paired devices, tunnel state, VAPID keys and push subscriptions. Moving it moves the board. |
| `HERMES_UI_IMAGE_ROOTS` | `--image-roots` | – | Extra directories (separated by `:`) whose images transcripts may show. Always allowed: Hermes' image cache, `PASEO_HOME` and Paseo's `paseo-attachments-*` temp dirs. |
| `HERMES_UI_FILE_ROOTS` | `--file-roots` | home directory | Directories (separated by `:`) whose files chats may open in the preview and download, hidden directories excluded. MEDIA attachments are allowed outside them. Rules and denylist: [security.md](security.md#files-in-chats). |
| `HERMES_UI_FILE_PREVIEW_MB` | `--file-preview-mb` | `25` | Largest image, audio or PDF shown inline in the file preview. |
| `HERMES_UI_FILE_DOWNLOAD_MB` | `--file-download-mb` | `200` | Largest file (and video) served for download. |
| `PASEO_HOME` | `--paseo-home` | `~/.paseo` | Paseo home, allowed as an image root. |
| `HERMES_HOME` | `--hermes-home` | `~/.hermes` | Hermes data dir: `state.db`, `gateway.sock`. The board stays empty until `state.db` exists. |
| `HERMES_UI_PROJECTS_DIR` | `--projects-dir` | `~/hermes-projects` | Where a new label gets its folder: `<dir>/<area>/<label>`, the same in every agent of the area ([ADR 0025](decisions/0025-bereiche-and-agents.md)). |
| `HERMES_UI_PASEO` | `--paseo` | `auto` | `off` disables the Paseo integration. |
| `HERMES_UI_PASEO_SOURCE` | `--paseo-source` | `auto` | `mcp` (paseo-mcp ≥ 0.4.0 events), `daemon` (direct connection) or `auto` (mcp when available, otherwise daemon). |
| `PASEO_MCP_COMMAND` | `--paseo-mcp-command` | `paseo-mcp` if it is on `PATH` | stdio command for paseo-mcp. The event subscription runs with `PASEO_MCP_READONLY=1`; only an answer to a permission from the inbox starts a second, short-lived client without it. |
| `PASEO_MCP_URL`, `PASEO_MCP_TOKEN` | `--paseo-mcp-url`, `--paseo-mcp-token` | – | Paseo plugin's Streamable HTTP endpoint instead of stdio. Use a token with the `read` scope. |
| `PASEO_MCP_WRITE_TOKEN` | `--paseo-mcp-write-token` | – | HTTP only: a token allowed to call `paseo_respond_permission`. |
| `HERMES_UI_PASEO_RESPOND` | `--paseo-respond` | `on` | `off` = the inbox shows Paseo permissions but cannot answer them. |
| `HERMES_UI_PUSH` | `--push` | `on` | `off` disables Web Push. |
| `HERMES_UI_PUSH_SUBJECT` | `--push-subject` | `HERMES_UI_URL` if https | VAPID subject (`mailto:` or `https:`); Apple rejects anything else. |
| `HERMES_UI_FCM_SERVICE_ACCOUNT` | `--fcm-service-account` | – | Firebase service-account JSON: push to the native Android app through FCM, next to Web Push. See [app.md](app.md). |
| `HERMES_UI_INBOX_DAYS`, `HERMES_UI_INBOX_MAX` | `--inbox-days`, `--inbox-max` | `30`, `1000` | How long / how many inbox entries are kept. |
| `HERMES_UI_AUTOMATIONS` | `--automations` | `on` | `off` = no cron / webhook runs in the inbox ([ADR 0014](decisions/0014-automations-in-the-inbox.md)). |
| `HERMES_UI_AUTOMATIONS_BACKFILL_HOURS` | `--automations-backfill-hours` | `0` | First start only: also add the runs of the last N hours. Later starts continue where the last one stopped. |
| `HERMES_UI_AUTOMATIONS_IGNORE` | `--automations-ignore` | – | Job names, job ids or webhook routes (comma separated, case-insensitive) that never go into the inbox. |
| `HERMES_UI_AUTOMATIONS_INTERVAL` | `--automations-interval` | `15` | Seconds between scans of `$HERMES_HOME/cron/output` and the webhook sessions (minimum 5). |
| `HERMES_UI_LIBRARY` | `--library` | `on` | `off` = no Skills & MCPs tab (the API answers 404). See [Library](#library-skills--mcps). |
| `HERMES_UI_ACCOUNTS_CMD` | `--accounts-cmd` | `paseo-claude-accounts` if on PATH | paseo-multi-account's CLI for the account pool of the usage-limit indicator (a path to its `.mjs` works); `off` = from the limit message alone. See [features.md, Usage limits](features.md#usage-limits). |
| `HERMES_UI_LIMIT_RESUME` | `--limit-resume` | `on` | Continue blocked work once its account is free again (a Paseo agent via `paseo_send_message`, else a turn of its chat; once per limit). `off` = indicator only. [ADR 0021](decisions/0021-limit-blocks-until-work-goes-on.md). |
| `HERMES_UI_LIMIT_GRACE_MINUTES` | `--limit-grace-minutes` | `2` | Minutes after a reset time before the work counts as free again. |
| `HERMES_UI_LIBRARY_TARGETS` | `--library-targets` | – | Extra library targets, separated by `:`: `kind=path[=label]` with kind `hermes`, `claude` or `codex`. |
| `HERMES_UI_LIBRARY_INTERVAL` | `--library-interval` | `10` | Seconds between scans for outside changes to skills and MCP configs (minimum 2). |
| `HERMES_UI_CLAUDE_DIR` | `--claude-dir` | `~/.claude` | The default Claude Code config dir (user MCPs then in `<dir>/.claude.json` instead of `~/.claude.json`). |
| `CODEX_HOME` | `--codex-home` | `~/.codex` | Codex home (a library target when it exists). |
| `HERMES_UI_HERMES_BIN` | `--hermes-bin` | `hermes` | The Hermes CLI, for *Test connection* of Hermes servers and the skills registry. `off` = never call it. |
| `HERMES_UI_PLUGINS` | `--plugins` | `on` | `off` = no plugin is loaded and `/api/plugins` answers with an empty list ([plugins.md](plugins.md)). Which plugins are on and their settings live in `data/plugins/config.json`, set in Settings → Plugins. |
| `HERMES_UI_PLUGINS_DEV` | `--plugins-dev` | `off` | `on` = also list developer plugins (the example plugin). |
| `HERMES_UI_PLUGIN_<ID>_<KEY>` | – | – | A plugin's secret setting from the environment (wins over the one saved in Settings), e.g. `HERMES_UI_PLUGIN_EXAMPLE_TOKEN`. |
| `HERMES_UI_NOTIFY_TOKEN` | `--notify-token` | – | Optional second token that may only call `POST /api/notify` (scripts, other Hermes profiles). `hermes-ui notify` prefers it. In proxy mode it is the only way for scripts, and only on direct loopback. |
| `PASEO_DAEMON_URL` | `--paseo-url` | from `PASEO_MCP_CONFIG`, else `ws://127.0.0.1:6767/ws` | Paseo daemon. |
| `PASEO_MCP_CONFIG` | `--paseo-mcp-config` | `~/.config/paseo-mcp/config.json` | Where the daemon URL is read from. |
| `PASEO_OPS_FILE` | `--paseo-ops-file` | `$HERMES_HOME/ops-loop/paseo.json` | Optional agent goal / phase file. |
| `IROH_GATEWAY_BIN` | `--iroh-gateway-bin` | auto-download | Path to an `iroh-gateway` binary. |
| `IROH_RELAY_URL` / `IROH_RELAY_TOKEN` | `--iroh-relay` | n0 public relays | Your own [iroh-relay](https://github.com/irohkit/iroh-bridge/blob/main/deploy/relay/README.md). |
| `TS_AUTHKEY`, `TS_HOSTNAME` | `--ts-authkey` | – / `hermes-ui` | Tailscale modes. |
| `CLOUDFLARED_BIN`, `TAILSCALE_BIN`, `TAILSCALED_BIN` | – | from `PATH` | Tunnel binaries. |

## Library (Skills & MCPs)

The library tab finds its targets itself ([ADR 0016](decisions/0016-library-skills-and-mcp-servers.md)):

| Target | Found at | Skills | MCP servers |
|---|---|---|---|
| Hermes (id `hermes`) | `HERMES_HOME` (default `~/.hermes`) | `skills/[<category>/]<name>/SKILL.md`, off: `skills.disabled` | `mcp_servers:` in `config.yaml` |
| Hermes profile (`hermes:<name>`) | `<home>/profiles/<name>/` | same | same |
| Claude Code (`claude`) | `HERMES_UI_CLAUDE_DIR` or `~/.claude` | `<dir>/skills/<name>/SKILL.md` | `mcpServers` in `~/.claude.json` |
| Claude per Paseo provider (`claude:<provider>`) | `agents.providers.<id>.env.CLAUDE_CONFIG_DIR` in `PASEO_HOME/config.json`, for providers with `extends: "claude"` | `<dir>/skills/` | `mcpServers` in `<dir>/.claude.json` |
| Codex (`codex`) | `CODEX_HOME` or `~/.codex`, if it exists | `skills/` | `[mcp_servers.*]` in `config.toml` |
| Extra | `HERMES_UI_LIBRARY_TARGETS=claude=/srv/claude-ci=CI:hermes=/opt/hermes-lab` | by kind | by kind |

Disabled Paseo providers are listed as optional targets (not preselected). A target whose folder is not
writable is read-only in the UI. What Hermes UI keeps for the library, in `HERMES_UI_DATA_DIR`:

- `library.json` (`0600`): per item the target set ("always synced"), the hash of the last edit, copy or link, auto-sync.
- `library/disabled-mcp.json` (`0600`): Claude servers switched off (Claude Code has no off switch), with their values.
- `library/disabled/<target>/`: Claude and Codex skills switched off.
- `library/trash/`: removed or replaced skill folders (for undo; delete it whenever you like).

## Remote modes compared

| Mode | Account needed | App on the phone | Stable address | Notes |
|---|---|---|---|---|
| **`iroh`** (recommended) | none | no; the web app runs iroh in the browser (WASM), the phone apps natively | yes: the endpoint id plus the web app's URL | End-to-end encrypted, browsers through a relay (n0's public relays or your own), the phone apps directly where they can. The gateway allow-lists paired devices. For browsers the web app has to be hosted somewhere static once (GitHub Pages works). |
| `tailscale-funnel` | Tailscale (free) | no | yes: `https://<host>.<tailnet>.ts.net` | Runs its own userspace `tailscaled` (state in the data dir). Public URL, protected by device cookies. |
| `tailscale-serve` | Tailscale | Tailscale app | yes | Reachable only inside the tailnet. |
| `cloudflare` (fallback) | none | no | no: a new `trycloudflare.com` URL on every start | Quick tunnels have no SLA, and Cloudflare documents no SSE support for them. Kept as a fallback only. |

In every mode the backend stays on `127.0.0.1`:

- New devices can only be paired from the host.
- Failed logins are rate-limited.
- iroh requests are authorised by the gateway-verified `X-Iroh-Remote-Id`. It is trusted only from the local gateway child, and tokens and cookies are ignored for these requests.

## Autostart (macOS)

```bash
node server/scripts/launchd-plist.mjs --remote iroh > ~/Library/LaunchAgents/io.github.hermes-ui.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/io.github.hermes-ui.plist
```

`server/examples/io.github.hermes-ui.plist` shows the shape of the plist. Checks, restart and removal:
[self-hosting.md](self-hosting.md#macos-launchagent).

