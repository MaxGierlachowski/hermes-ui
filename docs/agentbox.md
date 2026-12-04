# Behind an agentbox (proxy mode)

Hermes UI runs on its own (the default, `HERMES_UI_AUTH=token`) or behind a reverse proxy that signs
users in and puts it below a path prefix. [agentbox](https://github.com/MaxGierlachowski/agentbox) runs it
the second way: its Caddy serves `/hermes/*` from `127.0.0.1:8787`, and agentbox owns sign-in, device
pairing and the iroh gateway. Nothing in this document is needed for a standalone install.

Related: [configuration.md](configuration.md) · [security.md](security.md) · [desktop-app.md](desktop-app.md) · [app.md](app.md).

## Settings

```bash
HERMES_UI_PORT=8787 HERMES_UI_HOST=127.0.0.1 HERMES_UI_REMOTE=off \
HERMES_UI_AUTH=proxy HERMES_UI_PROXY_SECRET=<from a root-only env file> \
HERMES_UI_BASE_PATH=/hermes HERMES_UI_DATA_DIR=/var/lib/agentbox/hermes-ui \
HERMES_UI_PAIRING_URL='/devices/?pair=1' HERMES_HOME=/home/agentbox/.hermes \
PASEO_MCP_URL=<paseo-mcp HTTP endpoint> PASEO_MCP_TOKEN=<read token> \
node hermes-ui/bin/hermes-ui.mjs serve
```

- **Auth (`HERMES_UI_AUTH=proxy`).** A request is authorised if and only if `X-Agentbox-Proxy-Secret`
  equals `HERMES_UI_PROXY_SECRET` (constant-time compare) **and** `X-Agentbox-User` is non-empty;
  otherwise `401`. The proxy must strip both headers from client requests before it sets them. In proxy
  mode token login, device cookies, pairing codes (`/api/pair`, `/api/pair/redeem`, `/api/devices`)
  and every built-in remote mode (iroh, tunnels) are off; no token is generated or written.
  `GET /api/health` answers without auth on a direct loopback request (no forwarding headers).
- **Scripts (`POST /api/notify`).** With `HERMES_UI_NOTIFY_TOKEN` set, scripts on the same machine call
  `http://127.0.0.1:8787/api/notify` (or `hermes-ui notify`) with that token. It is accepted only on
  direct loopback, never through the proxy, and opens nothing else.
- **Base path (`HERMES_UI_BASE_PATH=/hermes`).** The web app (`app/dist-web`) is built with a placeholder
  base; the backend replaces it with `/hermes` in `index.html` and the JS bundles while serving them, and
  adds `<base href="/hermes/">` and a `<meta name="hermes-ui-config">` tag (base path, auth mode,
  pairing URL) to `index.html`. Assets, API calls, the event stream, media, the service worker (scope
  `/hermes/`) and the manifest stay below `/hermes/`. Requests may arrive with the prefix stripped
  (Caddy `handle_path`) or kept; `/hermes` redirects to `/hermes/`. Signed out, the page shows "sign in
  at the proxy" with a retry button.
- **Pairing (`HERMES_UI_PAIRING_URL`).** Passed to the web app in the page config, for a link to the
  proxy's pairing page; the backend never mints codes in proxy mode. The app does not show that link
  yet: pair devices on the box (*Devices → Pair a device*).
- **Data (`HERMES_UI_DATA_DIR`).** `board.json`, `inbox.json`, `automations.json`, `media/`, push keys.
  Copy this directory to move a board (e.g. from a laptop to a box); the backend picks it up as is.
- **Prefilled chats.** `?compose=<text>` (e.g. `/hermes/?compose=Review%20PR%2042`) opens a new chat
  with the composer prefilled; nothing is sent until the user sends it.

Caddy, the shape agentbox uses (its `forward_auth` sets the user):

```caddyfile
redir /hermes /hermes/ 308
handle_path /hermes/* {
	request_header -X-Agentbox-User
	request_header -X-Agentbox-Proxy-Secret
	# forward_auth … copy_headers X-Agentbox-User
	reverse_proxy 127.0.0.1:8787 {
		header_up X-Agentbox-Proxy-Secret {env.HERMES_UI_PROXY_SECRET}
	}
}
```

## Pairing the apps with a box

A box pairs devices itself. *Devices → Pair a device* in the agentbox UI opens a pairing window (10
minutes) and shows a link and its QR code:

```
<ui-url>/#iroh=<box gateway endpoint id>&pair=<one-time code>&base=/hermes[&relay=<relay url>]
```

| Client | How |
|---|---|
| Phone browser (PWA) | Scan the QR code with the camera. The web app connects over iroh-fetch (through the relay) and stores the box. |
| Phone app (iOS / Android) | *Scan QR code* on the pairing screen (or paste the link, *Connect*). Native iroh, direct paths with relay fallback. |
| Desktop app (macOS) | Settings → *Forget connection* (if it is connected elsewhere), then paste the link into *Paste pairing link* → *Connect*. |

What happens, for every client the same: the app dials the box's iroh gateway (which admits anyone
only while the window is open), sends `POST /hermes/api/pair/redeem {code, name}` (the box's Caddy
hands that path to agentbox, which registers the device's iroh id) and stores endpoint and `base`. From
then on every request goes to `/hermes/api/…` over the same iroh connection; the box's gateway admits
only paired device ids, and agentbox signs each request in as the owner (`X-Agentbox-User`). Revoking
the device in *Devices* cuts it off; the app then asks to pair again.

Without `base` (a link from `hermes-ui pair`, or *Backend on this machine*) nothing changes. One app
holds one backend at a time: pairing with a box replaces the saved backend (the desktop app stops its
built-in backend when you choose *Forget connection*).

## Release tarball

```bash
npm run release:tarball      # → dist/hermes-ui-<version>.tgz and .sha256 (sha256sum format)
```

One directory `hermes-ui/`: `bin/hermes-ui.mjs`, `server/`, `shared/`, the prebuilt web app `app/dist-web`, the
backend's production `node_modules`, `README.md`, `LICENSE`, `CHANGELOG.md`. No network and no
`npm install` needed: unpack and run `node hermes-ui/bin/hermes-ui.mjs serve` (Node 24). All
dependencies are plain JavaScript; the build fails if a compiled addon, an install script or a symlink
shows up, so one tarball serves Linux x64/arm64 and macOS. The build ends with a smoke test of the
unpacked copy in proxy mode below `/hermes` and in token mode at `/` (and checks that no placeholder base
is left in the served bundle). A `vX.Y.Z` tag attaches the tarball to its GitHub Release
([releasing.md](releasing.md#release-vxyz)).

## Autostart (Linux, systemd)

```bash
node server/scripts/systemd-unit.mjs --user hermes --environment-file /etc/hermes-ui.env \
  --working-dir /opt/hermes-ui --node /usr/bin/node | sudo tee /etc/systemd/system/hermes-ui.service
sudo systemctl daemon-reload && sudo systemctl enable --now hermes-ui
```

Options: `--user`, `--group`, `--environment-file` (settings and secrets, never on the command line),
`--working-dir`, `--node`, `--set KEY=VALUE` (extra non-secret `Environment=` lines); arguments after
`--` go to `hermes-ui serve`. If you harden the unit with `ProtectSystem=strict`, give SQLite a writable
temp directory (`SQLITE_TMPDIR` / `TMPDIR`, e.g. below the data dir): large boards sort on disk.
