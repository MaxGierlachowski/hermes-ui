# Security

Hermes UI gives remote control over an agent that can run commands on your machine. Treat a paired
device like a logged-in terminal. This page describes what protects the backend, what crosses the
network, and what is stored where. Architecture details: [architecture.md](architecture.md).

## Threat model

**Assets:** the ability to start and steer Hermes sessions and to answer approval prompts; the content
of chats, transcripts and images; the device secrets that grant that access.

**Trusted:** the host machine and its user account, the Hermes gateway, and devices you paired yourself.

**Not trusted:** the network, iroh relays, tunnel providers, a static host that serves the web app,
push services, and any device that has not been paired.

**Out of scope:** a compromised host, a compromised paired device, and the security of Hermes Agent
or Paseo themselves.

## Controls

### Loopback only

The backend binds to `127.0.0.1`. The host is not configurable (`server/src/config.mjs`). Remote modes
start a tunnel as a child process that connects from inside; there is no open port.

A request counts as *local* only if it arrives on loopback with a loopback `Host` header and carries
none of `X-Forwarded-For`, `X-Forwarded-Host`, `Cf-Connecting-Ip`, `Tailscale-User-Login` or
`X-Iroh-Remote-Id`. Tunnels also connect from loopback, but they add these headers.

### Local browsers: token and device cookie

- On first start the backend generates `HERMES_UI_TOKEN` (24 random bytes) and appends it to `.env`
  with file mode `0600`.
- `POST /api/login` with the token issues a device cookie `hk_device`: `HttpOnly`, `SameSite=Strict`,
  `Path=/`, `Secure` for remote requests, valid for 90 days. The web app the backend serves signs in
  this way on its pairing screen and then only sends same-origin requests; "Forget connection" calls
  `POST /api/logout`, which revokes the device and clears the cookie. The app never stores the token in
  the browser.
- The cookie holds a device id and a 32-byte random secret. Only the SHA-256 hash of the secret is
  stored (`data/devices.json`). Comparisons are constant-time.
- Scripts may send the token as `Authorization: Bearer …`. The backend also accepts `?token=` in the
  URL for older clients; avoid it, because URLs end up in logs and history.
- `HERMES_UI_NOTIFY_TOKEN` (optional) is a second bearer token that may call `POST /api/notify` and
  nothing else: give it to scripts and other Hermes profiles that only report into the inbox. Notify
  bodies are limited to 64 KB; links must be `http`/`https`.

### Pairing

```mermaid
sequenceDiagram
  participant H as Host (CLI)
  participant B as Backend
  participant G as iroh-gateway
  participant D as New device
  H->>B: POST /api/pair (local requests only)
  B->>B: one-time code, 128 bits, 10 min
  B->>G: open pairing window (reload config)
  B-->>H: link + QR (endpoint id, relay and code in the URL fragment)
  D->>G: QUIC connect with its own stable key
  G->>B: POST /api/pair/redeem + X-Iroh-Remote-Id
  B->>B: bind the verified endpoint id to a new device
  B->>G: allow-list = paired ids (window closed)
```

- **Only the host can create codes.** `POST /api/pair` returns 403 for any non-local request, so a
  leaked remote session cannot add devices.
- **The code is single-use.** It is stored only as a hash and expires after 10 minutes.
- **The code travels in the URL fragment** (`#…`). Browsers never send the fragment to a web server,
  so the static host that serves the web app does not see it. The app removes it from the address bar
  once read.
- In tunnel modes the link is `<tunnel-url>/pair#<code>` and redeeming it sets the device cookie.

### iroh: allow-list at connection time

- Every client has a stable iroh key. In a browser iroh-fetch keeps it in `localStorage` of the web
  app's origin (any script on that origin could read it; the web app loads no third-party scripts). The
  phone apps keep it in the Android Keystore or iOS Keychain through `expo-secure-store`, the desktop app
  in the macOS Keychain.
- The gateway admits only the endpoint ids in `IROH_ALLOW_CLIENTS`. An unpaired device is refused
  during the connection handshake, even if it knows the token or guesses a pairing code.
- With no paired device and no open pairing window, the gateway refuses every path
  (`IROH_ALLOW_PATHS=/__closed__`). It forwards only `/api`.
- The gateway config also sets a request rate limit (`IROH_RATE_LIMIT=30`, `IROH_RATE_BURST=120`).
- **Second check in the backend.** The gateway puts the endpoint id it verified into
  `X-Iroh-Remote-Id`. The backend trusts that header only in iroh mode and only on loopback
  connections, that is, from its own gateway child. For such requests only the paired identity counts;
  tokens and cookies are ignored.

### Rate limiting

`/api/login` and `/api/pair/redeem` allow 10 failed attempts per client per 10 minutes, then answer
429. The client is keyed by `Cf-Connecting-Ip`, `X-Forwarded-For` or the socket address.

### Device revocation

Removing a device in the remote-access dialog (`DELETE /api/devices/:id`) deletes its record and its
push subscriptions, and rewrites the gateway allow-list. The device is refused at its next connection,
and the backend's per-request check rejects it at once. "Sign out" on a device removes its own record
and subscriptions the same way (the gateway allow-list follows within 30 s). Pairing again later
issues a new device record.

### HTTP hardening

- Static files and `/api/file` responses send `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`
  and `X-Content-Type-Options: nosniff`.
- `/api/file` responses also send `Content-Security-Policy: default-src 'none'; sandbox`.
- API responses are `Cache-Control: no-store`. JSON request bodies are capped at 60 MB.

## What passes through relays and third parties

| Party | Sees | Does not see |
|---|---|---|
| iroh relay (public n0 relays or your own) | Endpoint ids, IP addresses, timing and size of traffic | Content: QUIC traffic is end-to-end encrypted between device and gateway |
| Direct path (mobile app) | Your network sees UDP between the two IP addresses | Content |
| Static host of the web app (e.g. GitHub Pages) | Page and asset requests | The pairing fragment, API traffic, data |
| Cloudflare quick tunnel (`cloudflare` mode) | Everything: TLS ends at Cloudflare's edge | – |
| Tailscale (`tailscale-*` modes) | Metadata; TLS or WireGuard ends on your own machine | Content |
| Web push services (Apple, Google, Mozilla) | Delivery metadata; the payload is encrypted for the browser | – |
| FCM (Android app, optional) | Chat title and kind, the deep link and badge count: FCM messages are not end-to-end encrypted | Chat content |

Run your own relay with `IROH_RELAY_URL` to keep metadata off public relays
([self-hosting.md](self-hosting.md#own-iroh-relay)).

## Push payloads

A push carries the chat title, the kind of event as a fixed label ("Approval needed", "Done",
"Error", …), a deep link to the thread or inbox, a tag and the unread count. It never carries
messages, commands or answers. Where notification actions are reliable (not Apple's push service),
Hermes approvals get *Allow* / *Deny* actions. They only open the app with a confirmation dialog; they
never answer by themselves.

Automations (cron runs, webhook runs, `POST /api/notify`) are the exception to "no content": their push
carries the job, route or notify group and the entry's one-line title (a report replaces a chat-channel
message), never the full report. Each device can switch these pushes off.

Plugins (below) may push only with the `push` capability, under the device switch *Plugins*. Their
push should carry no content ("3 new mails"); the bundled Mails plugin sends counts only.

## Files and media

The UI shows images from transcripts. The backend serves local files only under these rules
(`server/src/local-files.mjs`):

- **Allowed roots:** Hermes' image cache (`$HERMES_HOME/cache`), `PASEO_HOME`, directories named
  `paseo-attachments-*` directly in the temp directory, and the directories in `HERMES_UI_IMAGE_ROOTS`.
  From these, only image types (png, jpg, gif, webp, avif).
- **Real-path check:** the path is resolved with `realpath` (symlinks and `..`) before the root check.
  Relative paths and NUL bytes are refused.
- **MEDIA attachments:** a file named by `MEDIA:<path>` in a stored assistant reply becomes readable
  individually (images and audio), wherever it lives. Nothing else in that directory does.
- Files over 25 MB, directories and unknown types return 404.
- `/api/media/…` serves only the board's own copies under `data/media/`.

Keep `HERMES_UI_IMAGE_ROOTS` narrow: every image below those directories becomes readable by paired
devices.

## Files in chats

Paths a chat mentions (`/Users/…`, `~/…`, `file://…` in prose, inline code or Markdown links, in
assistant replies and tool output) and `MEDIA:<path>` attachments of any type become file chips and
cards that open an in-app preview with a download. Detection: `shared/file-refs.ts`; access:
`server/src/file-access.mjs`; endpoint: `GET /api/sessions/:id/file?path=…` (`&download=1`,
`/file/text` for text previews). A file is served only if **all** of these hold:

1. **The chat mentions it.** The `path` must be a reference found in that session's own transcript
   (MEDIA tag, path, `file://` link, or a file the user attached). Another chat's files, or any path
   typed into the URL, return 404. Detection skips fenced code blocks, routes like `/api/…`, URLs,
   relative paths and inline code that looks like a command.
2. **Allowed location.** The real path (`realpath`: symlinks and `..` resolved) is a regular file
   below a root in `HERMES_UI_FILE_ROOTS` (default: the home directory), and **no directory or file
   on the way below the root is hidden** (`~/.config/…`, `~/project/.git/…` are refused). Files
   attached with `MEDIA:<path>` (or attached by the user) may live outside the roots.
3. **Not on the denylist** (applies inside roots and to MEDIA files, checked on the real path and the
   path as written): `.ssh/`, `.gnupg/`, `.aws/`, `.azure/`, `.kube/`, `.docker/`, `.password-store/`,
   `Library/Keychains/`; `.env`, `.env.*`, `*.env`, `.envrc`; `*.pem`, `*.key`, `*.p12`, `*.pfx`,
   `*.crt`, `*.kdbx`, `*.gpg` and similar; `id_*` (SSH keys); `.netrc`, `.npmrc`, `.pgpass`,
   `.git-credentials`; any name containing `secret`, `token`, `credential`, `password` or
   `private-key`; SQLite and other app databases (`*.db`, `*.sqlite*`, …) below `Library/`,
   `AppData/` or a hidden directory. The list is deliberately conservative (a `tokenizer.py` is
   refused too).
4. **Size limits.** Inline previews (images, audio, PDF) up to `HERMES_UI_FILE_PREVIEW_MB` (25),
   video and downloads up to `HERMES_UI_FILE_DOWNLOAD_MB` (200). Text previews read at most the
   first 1 MB and say so.

Responses never render active content: inline only for images (not SVG), audio, video and PDF;
HTML, SVG and everything else are shown as source text (JSON) or downloaded as
`application/octet-stream` with `Content-Disposition: attachment`. All carry
`X-Content-Type-Options: nosniff` and a CSP (`default-src 'none'`, `sandbox` for images and
downloads). Authentication is unchanged (device cookie, bearer token or the iroh allow-list); over
iroh the preview goes through the same media path as images.

PDFs are drawn by pdf.js (bundled, no CDN) onto canvases in the app's own page, on the web and in
the desktop app: no browser PDF plugin and no frame. The desktop app's navigation guard therefore
stays strict (only the bundled UI navigates; `blob:` and `data:` frames are refused), and its CSP
has no `frame-src` exception.

The desktop app adds two commands (`desktop-app/src-tauri/src/files.rs`): saving a download into
the Downloads folder (never overwriting) and **Open in default app**, offered only when the backend
runs on the same machine. It refuses directories, executables (any `x` bit) and programs, scripts,
installers and link files by extension.

Keep `HERMES_UI_FILE_ROOTS` as narrow as your use allows: any non-hidden, non-denylisted file below
it that a chat mentions becomes readable by paired devices.

## Plugins

Plugins ([ADR 0015](decisions/0015-plugin-host.md), [plugins.md](plugins.md)) add tabs whose data and
actions come from a backend module. What protects what:

| Risk | Control |
|---|---|
| Plugin code in the backend (full Node authority) | Bundled plugins (`server/plugins/<id>/`) are reviewed like any other code. Plugins the user installs (Settings → Plugins, ZIP or https URL; [ADR 0017](decisions/0017-installing-plugins-and-settings-layout.md)) run with the same authority: the confirmation dialog says so before anything is installed, shows the exact source and what the plugin asks for, and installed plugins start **switched off** until the user consents. Every module, bundled or installed, may import only `src/plugins/api.mjs` and its own `./*.mjs` files and must not use `process`, `globalThis` (or `global` / `window` / `self`), a bare `fetch`, network objects, `eval`, `new Function`, `require` or `import()`: the host refuses it before it is written or loaded. The network goes only through `ctx.http.fetch` to declared hosts (below). A tripwire, not a sandbox: install only plugins from sources you trust; a child-process runner is the next step. |
| A malicious or broken package (Zip-Slip, symlinks, zip bombs, oversized downloads) | Installing is two steps: the backend unpacks into a staging folder and checks, nothing runs; only the confirmation installs. Own ZIP reader (stored/deflate, no ZIP64, no encryption); entry names must be relative without `..`, backslashes, drive letters, NUL or control characters; symlinks and special entries are refused; 10 MB packed, 50 MB unpacked, 500 entries, every entry inflated with its declared size as the ceiling and CRC-checked. URLs: https only, no credentials, the final URL after redirects must be https, 30 s timeout, a hard byte cap while streaming. Ids of bundled plugins and reserved ids are refused; an installed id is replaced only with an explicit `replace` (an update the dialog names). Code lands in `data/plugin-packages/<id>/<sha256>/` (`0600`, directories `0700`), never in `server/`. Install routes sit behind the normal authentication. |
| Plugin code in the clients (XSS, token theft) | None: plugins return declarative JSON views rendered by the app's own components. Markdown goes through the app's renderer, which shows raw HTML as text. Unknown sections become a placeholder. |
| A plugin doing more than it said | Capabilities, default deny (`storage`, `inbox`, `push`, `hermes.chat`, `hermes.llm`, `hermes.rpc:<companion>`, `net:<host>`, `oauth`), granted by the user when switching it on; a version that asks for more is stopped until the user consents again. No raw network, file or environment access in the API. |
| A plugin talking to the internet ([ADR 0024](decisions/0024-plugins-with-network-and-oauth.md)) | Only `ctx.http.fetch`, only https, only hosts declared as `net:<host>` (one per host, no wildcards) and granted; the consent dialog names each host. Redirects are followed by hand and only to declared hosts (Authorization dropped on a host change); timeout, answer size (25 MB) and request size bounded; no `Host`, `Cookie` or proxy headers. |
| Account tokens (OAuth) | The host runs the flow: PKCE (S256), a random one-time `state` that expires after 10 minutes, the redirect to the backend's own loopback address. The callback is the only plugin route outside the auth gate and accepts nothing but a valid, unused state of that plugin (400 otherwise; a static page with CSP `default-src 'none'`). Tokens live in `data/plugins/oauth.json` (`0600`), never in an API answer, `config.json` or logs; plugins get the access token only through `ctx.oauth.token()` / `ctx.http.fetch(…, { oauth: true })`. `invalid_grant` drops them and asks to reconnect; disconnect revokes at the provider. The user's own OAuth client (id and secret as plugin settings, the secret write-only). Mails asks for exactly `gmail.modify` (read, labels, drafts, send; no permanent delete). |
| Secrets in responses, files or logs | Settings of type `secret` are write-only: stored in `data/plugins/secrets.json` (0600) or `HERMES_UI_PLUGIN_<ID>_<KEY>`, never part of an API response (the UI shows "set"), never in `config.json`. |
| An irreversible action from a stolen session, a stale draft or a prompt injection | Actions declare an effect. `external` ones need the plugin's own setting (default off), a confirmation that shows the backend's summary of exactly what will happen, and a one-time approval token (5 minutes) bound to the item's revision and a hash of the content; a change in between makes the backend refuse it. Every external action leaves an inbox entry with the device or user that approved it. |
| Mail content steering an agent | The Mails plugin reads and writes the mailbox only through its own provider connection (today the Gmail API with the OAuth tokens above); Hermes never touches the mailbox and has no tool, MCP server or plugin for it ([ADR 0025](decisions/0025-mails-provider-only.md)). The AI work is one completion without tools (`ctx.hermes.complete` → the gateway's `llm.oneshot`, capability `hermes.llm`) on the thread the plugin hands over, between markers and declared as untrusted data; the answer is parsed as JSON data and nothing in it is run. Hermes UI holds no model keys. The Google provider never calls delete, trash, spam or "mark as read". Mailbox changes without approval are only reversible ones (`effect: internal`): archive / unarchive (remove or add `INBOX`) and adding or removing the user's own labels (never system labels). Labels come only from the mailbox's own list (model output outside it is dropped), and the plugin removes only labels it set itself. Drafts to addresses outside the thread are flagged; sending needs the setting and an approval of the exact text. |
| Bypassing authentication | All plugin routes sit behind the same gate as the rest of `/api` (token, device cookie, iroh allow-list, or the proxy in proxy mode). Plugins cannot add routes of their own. |
| A crashing plugin | Hook errors are caught (502, logged), hooks time out (30 s, actions 180 s), timers go through `ctx.every` / `ctx.after`, which catch. The rest of the backend keeps running. |

Known limits: any paired device or proxy user can approve an external action and install a plugin
(there are no per-device scopes yet); bundled and installed plugins run in the backend process with its
permissions; packages are not signed (the user decides by source).

## What is stored where

| Location | Contents | Protection |
|---|---|---|
| `.env` | `HERMES_UI_TOKEN` and settings | File mode `0600`; git-ignored |
| `data/devices.json` | Paired devices: name, iroh endpoint id, hash of the cookie secret, timestamps | `0600` |
| `data/iroh/` | Gateway key, gateway access config, gateway log, downloaded binary | Directory `0700`, config `0600` |
| `data/vapid.json`, `data/push.json` | Web Push key pair; push subscriptions and FCM tokens per device | `0600` |
| `data/inbox.json` | Inbox history: chat titles, short excerpts of requests and replies, answers; automation reports (up to 8,000 characters each) | `0600` |
| `data/automations.json` | How far the cron / webhook scan got (timestamps and recent run ids) | `0600` |
| `data/board.json`, `data/media/` | Manual columns, drafts, outbox, copies of sent media | – |
| `data/plugins/config.json` | Which plugins are on, the capabilities granted, their settings (no secrets) | `0600`, directory `0700` |
| `data/plugins/secrets.json` | Secret plugin settings (write-only in the UI) | `0600` |
| `data/plugins/oauth.json` | OAuth tokens of plugins with the `oauth` capability (access, refresh, expiry, the account's name); never sent to a client | `0600` |
| `data/plugins/<id>/` | A plugin's own storage (e.g. the Mails plugin's thread cache, with retention) | `0600`, directory `0700` |
| `data/plugin-packages/` | Installed plugins' code (`<id>/<sha256>/`), `installed.json` (source, version, time), `.staging/` (checked, not yet confirmed; wiped on start) | `0600`, directories `0700` |
| `data/tailscale/` | State of the userspace Tailscale daemon (Tailscale modes) | Directory `0700` |
| Browser (web app) | iroh key and remembered endpoint (`localStorage`), the device cookie (HttpOnly), preferences, the offline cache (IndexedDB), the service worker's cache of the app shell (never API responses) | Browser storage of the web app's origin |
| Phone app | iroh key and gateway in Keystore / Keychain; cache and media in the app's documents directory | OS app sandbox |
| Desktop app | token or pairing in the macOS Keychain; cache in the webview's IndexedDB | App sandbox, Keychain |

The backend writes to `$HERMES_HOME` (and to Claude Code's and Codex's config) only through the Skills & MCPs
library, on your action: one MCP server entry, `skills.disabled`, skill folders; atomically with a `.bak`,
never `auth.json`, token stores or `.credentials.json` (see [Library](#library-skills-and-mcp-servers)).
Backups and moving to a new machine:
[secrets-and-state.md](secrets-and-state.md).

## Library (skills and MCP servers)

- Every `/api/library/…` route is behind the same auth as the rest of the API.
- **Secrets:** MCP env and header values never leave the server. Views carry key names, a "set" flag
  and `${VAR}` reference names; secret-looking arguments and URL query values are masked. Updates are
  write-only (a key without a value keeps the stored one). Nothing logs them; *Test connection* output
  is scrubbed of them. Disabled Claude servers parked in `data/library/disabled-mcp.json` keep their
  values (`0600`).
- **Paths:** skill files are addressed relative to their skill folder; absolute paths, `..`, hidden
  segments and symlinks that lead out of the folder are refused (checked on the real path). Names of
  new skills and servers: letters, digits, `- _ .`. Uploads: at most 500 files and 10 MB.
- **Processes:** *Test connection* starts the server (stdio) or calls it (HTTP), only on an explicit
  click, with a timeout. Git import clones only public https URLs (no credentials in the URL, no
  prompts). The registry runs `hermes skills install` into a scratch home, never with `--force`.

## Known limits

- Any process on the host can reach `127.0.0.1:8787`. In iroh mode such a process could send a forged
  `X-Iroh-Remote-Id`. It would need the endpoint id of a paired device, but endpoint ids are public
  keys, not secrets. On a shared multi-user machine, other local users count as trusted.
- An approval answered from a device runs on the host with Hermes' permissions. A stolen, unlocked
  phone is as dangerous as an open terminal: revoke it from the host.
- The public relays are run by a third party. They cannot read content, but they see who talks to
  whom and when.

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's private vulnerability reporting: the repository's
**Security** tab → **Report a vulnerability**. Include the affected version or commit, the steps to
reproduce, and the impact you see. Fixes are released as normal commits and noted in the changelog
once users can update.
