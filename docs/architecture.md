# Architecture

Hermes UI shows every [Hermes Agent](https://hermes-agent.nousresearch.com) session as a card on a
Kanban board. It has one backend and one app that runs everywhere:

- **Backend** (`server/`): a headless Node 24 process on `127.0.0.1:8787`. It reads Hermes, writes
  through the Hermes gateway, and serves an HTTP API plus a live event stream. It also serves the web
  app (`app/dist-web`) at `/` or below `HERMES_UI_BASE_PATH`.
- **App** (`app/`): a React Native (Expo) app. On iOS and Android it has native screens and a native iroh
  client. Its web export (react-native-web) is the web app: an installable PWA, served by the backend or
  any static host (GitHub Pages: `/app/`).
- **Desktop app** (`desktop-app/`): a Tauri 2 shell around the same web export, optionally with the
  backend built in.

Related documents: [security.md](security.md), [self-hosting.md](self-hosting.md),
[app.md](app.md), [development.md](development.md), [design.md](design.md),
[mobile-audit.md](mobile-audit.md) and the [decision records](decisions/README.md).

## Overview

```mermaid
flowchart LR
  subgraph host["Your machine"]
    direction TB
    statedb[("~/.hermes/state.db<br/>read-only")]
    hgw["Hermes gateway<br/>gateway.sock + WS /api/ws"]
    paseo["Paseo<br/>paseo-mcp / daemon<br/>(optional)"]
    backend["hermes-ui backend<br/>127.0.0.1:8787<br/>API + SSE"]
    data[("data/<br/>board, devices, inbox,<br/>push, iroh key")]
    igw["iroh-gateway<br/>(child process)<br/>allow-list"]
    statedb --> backend
    hgw <-->|JSON-RPC over WS| backend
    paseo -->|events, transcripts| backend
    backend --- data
    igw -->|HTTP /api + X-Iroh-Remote-Id| backend
  end
  local["Browser on the backend's origin<br/>web app (PWA)"] -->|http://127.0.0.1:8787<br/>device cookie| backend
  desk["Desktop app (Tauri)<br/>app's web export"] -->|HTTP + token<br/>CORS tauri://localhost| backend
  relay(["iroh relay<br/>(public or your own)"])
  web["Web app on a static host (PWA)<br/>iroh-fetch WASM"]
  app["iOS / Android app<br/>expo-iroh (Rust)"]
  web <-->|QUIC, E2E encrypted<br/>always via relay| relay
  relay <--> igw
  app <-->|direct UDP after hole-punching| igw
  app -.->|start / fallback| relay
  backend -->|Web Push / FCM, outgoing HTTPS| pushsvc(["Push services"])
```

Nothing listens on a public interface. Remote clients reach the backend only through a tunnel that
the backend starts itself (iroh by default; see [self-hosting.md](self-hosting.md#remote-access)).

## Backend and Hermes

The backend never changes Hermes' files or configuration and never restarts the gateway.

**Library.** `server/src/library/` discovers targets (Hermes profiles, Claude config dirs from Paseo's
providers, Codex), reads skills and MCP configs into one inventory with drift per item, and writes
through one model in three formats (YAML / JSON / TOML), atomically with `.bak`. A 10 s stat poll marks
outside changes and emits the `library` SSE event. [ADR 0016](decisions/0016-library-skills-and-mcp-servers.md).

**Read path.** `server/src/store.mjs` opens `$HERMES_HOME/state.db` with `node:sqlite` in read-only
mode. A poll every 1.5 s uses a watermark (highest message id, last activity, running admissions and
turn leases) to find changed sessions. Sessions from every source appear this way: desktop app, chat
platforms, CLI, cron, webhooks. Search uses Hermes' own FTS5 index (`messages_fts`), also read-only.

**Board pages.** `GET /api/sessions` (`server/src/session-page.mjs`) returns one page of cards, newest
activity first. Every filter runs in SQL before the `LIMIT`, so a busy cron schedule cannot push real
chats off the page: without `system=1`, sessions from system sources (cron, tool, subagent, oneshot,
webhook, kanban, api_server) and cron deliveries mirrored into a chat are left out; with it, empty cron
shells are. Pages are keyset-paginated on `(COALESCE(last_activity_at, started_at), id)`:

| Parameter | Meaning |
|---|---|
| `limit` | Page size, 1–200 (default 50; without the parameter 200, for clients from before pagination) |
| `before` | Cursor `<timestamp>:<session id>` from the previous answer's `nextCursor` |
| `system=1` | Include cron and other system sessions |
| `days` | Optional time window in days (0 or missing = none) |

The answer is `{ sessions, nextCursor, gateway }`; `nextCursor` is `null` on the last page. Drafts and
pinned cards (created on the board, or moved by hand) come with the first page only and are never part
of the paged stream, so later pages cannot repeat them. The clients load the next page when a column is
scrolled to its end ("Load older chats" when it is too short to scroll) and, on a live reload, merge the
first page by id into what is loaded instead of dropping older pages.

**Write path.** `server/src/hermes-ws.mjs` speaks the same protocol as the Hermes desktop app:

1. It sends `identify` and then `session-ticket` as JSON lines on `$HERMES_HOME/gateway.sock`. The
   socket checks the Unix user. A ticket is single-use and short-lived.
2. It opens `ws://127.0.0.1:<port>/api/ws` with the ticket in the WebSocket subprotocol and no
   `Origin` header. The gateway refuses browsers, which is why a local process has to sit in between.
3. It uses JSON-RPC 2.0: `session.create`, `session.resume`, `prompt.submit`, `session.interrupt`,
   `approval.respond`, `clarify.respond`. Live events (`message.delta`, `tool.*`,
   `approval.request`, `clarify.request`, `sessions.changed`, …) update the board.
4. Image upload and speech-to-text use the gateway's REST endpoints with one ticket per request.

The connection reconnects with exponential backoff (1 s up to 30 s) and resubscribes to the sessions
it followed. Open interactive sessions are followed automatically (up to 60), so approval prompts
from other surfaces also appear on the board.

**Why not the Hermes API server?** See [ADR 0006](decisions/0006-hermes-gateway-websocket.md).

### Columns

`columnFor()` in `server/server.mjs` decides the column of each card:

| Column | When |
|---|---|
| New Task | A draft saved on the board, or a session without messages yet. |
| Doing | A turn is running (live event, admission or lease), or a Paseo agent the session started or steers is still running: in a turn, or idle with background tasks still running (state `background`, [ADR 0018](decisions/0018-background-tasks-keep-agents-busy.md)). |
| Waiting | An approval or clarify prompt is open, a Paseo agent of the session waits for a permission, or the turn is over and nothing runs. |
| Done | Only set by the user ([ADR 0007](decisions/0007-done-only-by-user.md)). Finished cron, webhook and one-shot runs also go here and are hidden behind the "Cron/system" filter. |

A manual column is stored in `data/board.json`. Done sticks until the user writes in the session again.

### Outbox

A message sent while a turn runs does not reach `state.db` until its own turn starts (Hermes queues
it). The backend keeps such messages in an outbox in `board.json`, so every device shows them as
"waiting" until Hermes takes them over. If nothing takes a message over, it is marked as not
delivered, with "send again" and "discard".

### Message parsing

Hermes stores webhook and cron deliveries, background notices and gateway metadata as user rows.
`server/src/user-markers.mjs` splits each user row into the user's own text, small meta lines and
attachments, or an "event" card. `server/src/media-tags.mjs` finds `MEDIA:<path>` attachments in
assistant replies with the same grammar Hermes uses.

## Paseo integration (optional)

`server/src/paseo.mjs` shows the [Paseo](https://paseo.sh) coding agents that a Hermes session
started or steers. It is read-only, with one exception ([ADR 0002](decisions/0002-paseo-integration-read-only.md)).

- **Which agents belong to a session** comes from Hermes' own transcript: `paseo_create_agent`
  results (`created`), `paseo_send_message` / `paseo_respond_permission` / `paseo_archive_agent`
  calls (`steers`) and read calls (`watches`). Both direct calls and calls through Hermes' `tool_call`
  wrapper count, and so does the terminal (`server/src/paseo-cli.mjs`): `paseo send|run|archive|permit`
  steer, `paseo logs|inspect|ls|wait` watch, ids also from `P=…/paseo; ID=<uuid>; $P send $ID` in the
  same command. A terminal command that may create an agent (`paseo run`, a client calling
  `agents.create`, paseo-mcp over stdio, a script about Paseo) links an id from its output as `created`,
  but only when the agent was created during the call (paseo-mcp reports no creation time: then only
  the one new id in the output of a command that names no other agent). Terminal links count only for
  ids the Paseo daemon knows.
- **Live state** comes from paseo-mcp (≥ 0.4.0) over stdio or HTTP: a subscription to the
  `paseo://agents` resource, so there is no polling. The stdio client runs with `PASEO_MCP_READONLY=1`.
- **Fallback:** a direct, read-only connection to the Paseo daemon (`@getpaseo/client`). When the
  daemon is reachable it also supplies richer transcripts and the deep link into the Paseo app.
- **The one write:** answering a Paseo permission from the inbox opens a second, short-lived
  paseo-mcp client that calls `paseo_respond_permission`. `HERMES_UI_PASEO_RESPOND=off` disables it.

## Remote access and iroh

With `HERMES_UI_REMOTE=iroh`, `server/src/iroh.mjs` runs
[iroh-gateway](https://github.com/irohkit/iroh-bridge) (MIT) as a child process:

- On first start it downloads the release binary for the platform and checks its published SHA-256.
- The gateway's key lives in `data/iroh/gateway.key`; its endpoint id is the address clients dial.
- It forwards only `/api` to `127.0.0.1:8787` and adds `X-Iroh-Remote-Id`, the endpoint id it
  verified in the QUIC handshake.
- Access is set in `data/iroh/gateway.env` and reloaded with SIGHUP (one debounced reload per burst of
  changes). `IROH_ALLOW_CLIENTS` lists the paired devices. While a pairing code is open, everyone may
  connect, but the backend only accepts the pairing call from unknown devices. With no paired device
  and no open code, the gateway refuses every path.

**Web app.** Paired over iroh, the web app loads `iroh-fetch` (WASM, loaded only for an iroh
connection). It routes requests, the event stream and uploads for the virtual origin
`https://hermes-ui.iroh` over iroh; media become object URLs. Browsers cannot send UDP, so this path
always goes through a relay. The service worker (`app/public/sw.js`) caches the app shell and handles
Web Push; it never touches `api/` or event streams.

How the web app finds its backend (`app/src/lib/transport.web.ts`, `pwa.web.ts`), in order:

1. a pairing fragment `#iroh=<endpoint>&relay=<relay>&pair=<code>[&base=…]` in the URL it was opened with,
2. in the desktop app: its built-in backend or a backend on this machine (URL + token),
3. served by a backend (the page-config meta tag is present): that backend on the page's own origin,
   with the device cookie, unless this browser was paired with another backend over iroh,
4. a backend remembered from an earlier pairing (`localStorage`; the old web UI's `hk_remote` is taken
   over once),
5. otherwise the pairing screen: paste a link, or, on a backend's own page, sign in with the token.

**Base path.** The web export is built with the placeholder base `/__hermes_ui_base__`, because Expo
Router writes its base URL into the bundle at build time. The backend replaces the placeholder with
`HERMES_UI_BASE_PATH` (empty at `/`) in `index.html` and the JS bundles while it serves them
(`server/src/page.mjs`, cached per file), and puts `<base href>` and a page-config meta tag (base path,
auth mode, pairing URL) into `index.html`. Static copies get the same replacement from
`app/scripts/web-base.mjs`. [ADR 0023](decisions/0023-web-app-is-the-expo-export.md).

**Mobile app.** `app/modules/expo-iroh` wraps iroh-bridge's own Rust client (`client-core`,
the one inside `iroh-fetch`) in a small crate and exposes it through UniFFI to Kotlin and Swift, and
from there to JavaScript as a fetch-like API with streaming bodies, SSE and file downloads. The
protocol is therefore the same as the browser's. The native client hole-punches a direct UDP path and
uses the relay only to start or as a fallback. See [ADR 0003](decisions/0003-native-app-expo-with-native-iroh.md).

Other remote modes (`tailscale-funnel`, `tailscale-serve`, `cloudflare`) run their tunnel binary as a
child process and use the token and device cookies instead of iroh identities. See
[ADR 0001](decisions/0001-iroh-instead-of-tunnels.md).

## Live updates

`GET /api/events` is a Server-Sent Events stream (`server/src/live.mjs`). It starts with `hello` (the
backend process's `bootId`, the UI build it serves, the heartbeat interval) and sends `ping` every 15 s.
Clients (`shared/live-stream.ts`, the same for every transport) replace a stream that delivered nothing
for three heartbeats, reconnect a broken one with backoff (1 s → 15 s, ±20 % jitter), and refetch their
state once after a reconnect or a new `bootId`. A browser tab on the backend's own origin that sees a
newer UI build offers to reload ("New version available"); unsent composer text survives the reload.
Other events include `session` (a card changed), `delta`
and `message` (streaming replies), `removed`, `reload`, `inbox`, `inbox-item`, `inbox-read`,
`gateway`, `remote`, `devices`, `plugins` (the plugin catalog changed) and `plugin` (`{ plugin, type, ids }`:
refetch that plugin's views). Clients ignore events they do not know. The pings also keep tunnels open. The response sets
`Cache-Control: no-store, no-transform` and `X-Accel-Buffering: no` so proxies do not buffer it.

Paseo agent changes push the cards of every session that references the agent. An open Paseo
transcript is refetched every 3 s while the agent runs.

## Media and files

| Route | What it serves |
|---|---|
| `/api/media/<dir>/<file>` | Copies of images and voice messages sent from the board, stored under `data/media/`. |
| `/api/file?path=…` | Local images that transcripts reference by path (image types only, only below the allowed roots, checked on the real path), plus exactly the files assistant replies attached with `MEDIA:<path>` (images and audio). At most 25 MB. |

Allowed roots are Hermes' image cache, `PASEO_HOME`, Paseo's `paseo-attachments-*` temp directories
and anything in `HERMES_UI_IMAGE_ROOTS`. Details in [security.md](security.md#files-and-media).

## Inbox and notifications

- **Open items** ("Needs you") are never stored. They are derived live from Hermes prompts and Paseo
  permissions.
- **History** lives in `data/inbox.json`: requests and how they were answered, finished chats, errors,
  and Paseo agents that finished, failed or hit a limit. Default limits: 30 days, 1000 entries.
- A chat counts as done only when Hermes' turn is over and none of its own Paseo agents still runs or
  waits ([ADR 0010](decisions/0010-inbox-done-rule.md)).
- **Web Push** (`server/src/push.mjs`, VAPID): keys are generated on first start into
  `data/vapid.json`; subscriptions belong to a paired device (`data/push.json`). The backend only
  makes outgoing HTTPS requests to the browser's push service.
- **FCM** (`server/src/push-fcm.mjs`): optional push to the Android app. It signs its own OAuth JWT
  and calls the FCM HTTP v1 API. It uses the same per-device settings as Web Push.
- **Per device:** kinds to push, quiet hours, and "skip while the app is visible" (the UI reports its
  visibility). The payload carries the chat title and the kind, nothing from the chat itself.

## Plugins

Bundled plugins (`server/plugins/<id>/`: `plugin.json`, `server.mjs`, `demo.mjs`) add tabs. Design:
[ADR 0015](decisions/0015-plugin-host.md); writing one: [plugins.md](plugins.md).

```mermaid
flowchart LR
  client["App (phone, desktop, web build)<br/>GenericBoard, PluginDetail"] -->|"/api/plugins/* (auth gate)"| host
  subgraph backend["hermes-ui backend"]
    host["plugins/host.mjs<br/>load, import check, files"] --> core["plugins/core.mjs<br/>registry, capabilities,<br/>settings, approvals, routes"]
    core -->|ctx| plugin["server/plugins/&lt;id&gt;/server.mjs"]
    core --> files[("data/plugins/<br/>config, secrets, storage")]
    core --> inbox["inbox / push"]
  end
  core -->|"plugin.&lt;companion&gt;.* (JSON-RPC)"| hgw["Hermes gateway"]
  hgw --> companion["companion Hermes plugin<br/>ctx.call_mcp, ctx.llm.complete_structured"]
```

- `core.mjs` has no Node imports: `host.mjs` connects it to files, crypto, the gateway, inbox, push and
  HTTP; the app's demo mode connects it to memory (`app/src/lib/demo-plugins.ts`).
- Views are JSON (`shared/plugins.ts`, `viewVersion` 1). The app has one tab list (`lib/tabs.ts`) for the
  bottom bar, the header, ⌘5–⌘9 and the palette; a plugin item opens in the split pane (desktop) or as
  `/plugin/<id>/<item>` (phone).

## Caches

| Where | What |
|---|---|
| Backend | No cache of Hermes data: it reads `state.db` on demand and keeps live state in memory. The optional Paseo goal file is re-read at most every 15 s. |
| iOS / Android app | Stale-while-revalidate cache in the app's documents directory: board, inbox, the newest 80 messages of the 40 most recent chats, 20 Paseo transcripts. Media on disk, at most 200 MB. "Forget pairing" deletes both. See [ADR 0009](decisions/0009-offline-cache-swr.md). |
| Web app, desktop app | The same cache in IndexedDB; media in the browser's HTTP cache. The service worker keeps the app shell (offline start) and the content-hashed build files; API responses are `no-store` and never cached by it. |

## Repository layout

| Path | Contents |
|---|---|
| `server/` | Backend: `server.mjs` (HTTP API, SSE, column logic), `src/` (Hermes client, `state.db` reader, Paseo adapter, inbox, push, iroh, tunnels, devices, config, `plugins/` host), `plugins/` (bundled plugins), `bin/` (CLI), `scripts/` (LaunchAgent generator), `examples/`, `test/` (unit tests). |
| `hermes-plugins/` | Companion plugins for Hermes itself (Python, installed into `~/.hermes/plugins/`): `hermes-ui-mail` for the Mails plugin. |
| `app/` | Expo SDK 58 app (Expo Router, NativeWind) for iOS, Android and, through react-native-web, the web and the desktop app. Platform layers are `*.web.ts` files next to their native versions. `modules/expo-iroh/` is the native iroh client (Rust + UniFFI, Kotlin, Swift). `public/` holds the PWA files (`index.html` template, manifest, icons, `sw.js`); `e2e/` the Playwright tests (Chromium + WebKit). |
| `desktop-app/` | Tauri 2 shell (Rust) around the app's web build: menu, tray, Keychain, the backend as a sidecar ([desktop-app.md](desktop-app.md), [ADR 0012](decisions/0012-universal-app.md)). |
| `shared/` | TypeScript shared by the backend and the app: types, SSE parser, live-stream watchdog, pairing links, media-tag rules, English texts. |
| `docs/` | This documentation and the [decision records](decisions/README.md). |
| `store/` | App store listing texts and form drafts. |
| `site/` | The GitHub Pages site around the web app: landing page, privacy policy, support ([site/README.md](../site/README.md)). |
| `bin/` | Root wrapper for the `hermes-ui` CLI. |
| `scripts/` | Setup helpers for a fresh machine, the release tarball, the Pages build, screenshot scripts. |
| `data/` | Runtime state, created on first start, never committed ([secrets-and-state.md](secrets-and-state.md)). |
