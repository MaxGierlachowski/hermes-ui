# Desktop app (macOS, Tauri 2)

The app in [`desktop-app/`](../desktop-app). Related: [decisions/0012-universal-app.md](decisions/0012-universal-app.md) ·
[app.md](app.md) · [releasing.md](releasing.md#desktop-app-macos) · [security.md](security.md).

The desktop app is the app's web export (`app/dist-web`, the same build as the web app) in a Tauri 2
window, plus what a browser tab cannot do: a menu bar, a tray icon, a global shortcut, the macOS
Keychain, launch at login, and optionally the backend itself, so one app contains everything.

```
 Hermes UI.app
┌──────────────────────────────────────────────────────────────┐
│ WKWebView: the app's web export                               │
│   board · split chat · inbox · ⌘K       ── HTTP + token ──┐   │
│ Tauri shell (Rust)                                        │   │
│   menu · tray · ⌥⇧H · Keychain · notifications            ▼   │
│   sidecar: Contents/MacOS/node + resources/server ──▶ 127.0.0.1:8799
└──────────────────────────────────────────────────────────────┘
```

## Install

The DMG (`Hermes UI_<version>_aarch64.dmg`, attached to the `vX.Y.Z` releases) is ad-hoc signed, not
notarized yet. macOS refuses to open it with a double click: **right-click the app → Open → Open**, once.
(Or `xattr -dr com.apple.quarantine "/Applications/Hermes UI.app"`.)

## Permissions (microphone, camera, notifications)

macOS asks once per permission, the first time the app needs it:

| Permission | Asked when | Text in the dialog |
|---|---|---|
| Notifications | after the first connection (also in the demo) | macOS's standard text |
| Microphone | the first voice message | "Record voice messages for your agent." |
| Camera | the first photo (camera button in the composer) | "Take photos for a chat." |

What makes this work: the usage texts in `src-tauri/Info.plist`, the hardened-runtime entitlements
`com.apple.security.device.audio-input` / `.camera` in `src-tauri/Entitlements.plist`, the webview
allowing microphone and camera for its own UI (`on_permission_request`), and notifications through
`UNUserNotificationCenter` (`src-tauri/src/macos_notify.rs`; the notification plugin's desktop backend never
asks). Without the texts and entitlements macOS refuses silently, without a dialog.

If a permission was refused, the composer (or Settings → Notifications) shows **Open System Settings**,
which opens *Privacy & Security → Microphone / Camera* or *Notifications*. A click on a notification
opens its chat.

**Unsigned builds and remembered decisions.** macOS remembers these decisions (and Keychain access) per
code signature. A plain ad-hoc signature changes with every build, so every new build would ask again.
`scripts/sign-adhoc.sh` (part of `npm run build`) signs ad hoc with the bundle identifier as the
designated requirement, so decisions survive rebuilds. They are still lost when the identifier or the
signing changes, e.g. the first time a Developer ID build replaces an ad-hoc one. To test the dialogs
again:

```bash
tccutil reset Microphone io.github.hermes-ui.desktop
tccutil reset Camera io.github.hermes-ui.desktop
# notifications: System Settings → Notifications → Hermes UI (remove or toggle)
```

`/demo?selftest=microphone` (or `camera`) asks for the device right after start, e.g.
`HERMES_UI_DESKTOP_ROUTE='/demo?selftest=microphone'`. WebKit asks only while the window is in front.

**Updating from the first build (`desktop-spike-1`).** That build was signed by code hash only; the Keychain entry it
created (the pairing) belongs to that signature. The first start of a newer build shows a Keychain
dialog asking for the login password: **Always Allow** keeps the pairing; **Deny** shows the pairing
screen again (pair once more). After that, rebuilds no longer ask.

## Connecting to a backend

On first start the app shows the pairing screen with four ways:

| Way | What happens |
|---|---|
| **Start built-in backend** | Starts the bundled backend (sidecar) on `127.0.0.1:8799` with its own data folder (`~/Library/Application Support/io.github.hermes-ui.desktop/backend`). Hermes must run on this Mac. The choice is remembered; the backend starts with the app and stops when you quit it. |
| **Backend on this machine** | URL + token of a backend that is already running (e.g. `http://127.0.0.1:8787` and `HERMES_UI_TOKEN` from its `.env`). Plain HTTP, no iroh. |
| **Pairing link** | `#iroh=…&relay=…&pair=…` from `hermes-ui pair`: the backend on another machine, over iroh (WASM, through the relay). An agentbox's link (*Devices → Pair a device*) also carries `&base=/hermes`; see [agentbox.md](agentbox.md#pairing-the-apps-with-a-box). |
| **Demo** | Sample data, no backend. |

The token and the pairing are kept in the macOS Keychain (service = the bundle identifier,
`io.github.hermes-ui.desktop`).
"Forget backend" in the settings removes them and stops the built-in backend.

## Keyboard and mouse

| | |
|---|---|
| ⌘K or `/` | Search and commands |
| ⌘N | New chat |
| ⌘1 … ⌘4 | Jump to a column |
| ↑ ↓ ← → (h j k l) | Move in the board; Enter opens |
| Esc | Close the topmost thing (menu, lightbox, dialog, then the chat) |
| ⌘B / ⌘I | Board / Inbox |
| ⌘, | Settings |
| Enter / ⇧Enter | Send / new line |
| ⌥⇧H (anywhere) | Show or hide the window |
| Right-click a card | Open, move to a column, copy title or id |
| Drag a card | Move it to another column |
| Drag the split line | Resize the chat |

Closing the window keeps the app in the tray (notifications keep coming); quit with ⌘Q or the tray menu.

## Links

Links in chats (Markdown, tool and Paseo output) and "Open image" open in the **default browser** (or
mail app for `mailto:`); right click → copy link keeps working. Three layers make sure nothing is
dropped and nothing replaces the app in its own window:

1. The page: `openExternal(url)` (`app/src/lib/desktop.web.ts`) and a click interceptor for `<a>`
   elements (plain, ⌘/Ctrl and middle click; also `window.open`) installed by `PlatformShell.web.tsx`.
2. The Rust command `open_external` (`src-tauri/src/external.rs`) opens only `http(s):` and `mailto:`
   through tauri-plugin-opener's Rust API; the page has no opener permission of its own.
3. A navigation guard (plugin `external-links`) and the main window's new-window handler send any other
   navigation or `target=_blank` / `window.open` to the browser as well. `javascript:`, `file:`, `data:`
   and custom schemes are dropped everywhere. The rules live twice, in `app/src/lib/links.ts` and
   `external.rs`, each with tests.

The main window is therefore built in `setup()` from its `tauri.conf.json` entry (`"create": false`).

## Configuration

`desktop.json` in `~/Library/Application Support/io.github.hermes-ui.desktop/` (written by the app; every
key also as an environment variable for development):

| Key | Env | Default | |
|---|---|---|---|
| `mode` | `HERMES_UI_DESKTOP_MODE` | `off` | `sidecar`, `connect` or `off` (pairing screen decides) |
| `port` | `HERMES_UI_DESKTOP_PORT` | `8799` | port of the built-in backend |
| `connectUrl`, `connectToken` | `HERMES_UI_DESKTOP_URL`, `_TOKEN` | – | `connect` mode |
| `sidecarArgs` | `HERMES_UI_DESKTOP_SIDECAR_ARGS` | `[]` | extra backend flags, e.g. `["--paseo", "off"]` |
| `dataDir` | `HERMES_UI_DESKTOP_DATA_DIR` | app data dir `/backend` | the built-in backend's state |
| `globalShortcut` | `HERMES_UI_DESKTOP_SHORTCUT` | `Alt+Shift+H` | empty = none |
| – | `HERMES_UI_DESKTOP_ROUTE` | – | open a route at start (e.g. `/demo`), for screenshots |

The built-in backend writes its log to `backend.log` in its data folder.

## Build

Needs Node 24, Rust (rustup) and Xcode's command line tools.

```bash
cd desktop-app
npm ci
npm run build     # web build of the app → dist-web, sidecar (esbuild bundle + node), tauri build
open "src-tauri/target/release/bundle/dmg/"
```

- `npm run web` exports the app (`app` → `dist-web`) and sets its base path to `/`
  (`app/scripts/web-base.mjs`), `npm run sidecar` bundles `server/` with
  esbuild into `src-tauri/resources/server/hermes-ui.mjs` and copies the running Node binary to
  `src-tauri/binaries/node-<target>`. Both are build output (git-ignored).
- `npm run dev` runs the shell against the Expo web dev server (`npm --prefix ../app run web`, port 8081).
- The Node binary needs the JIT entitlement under the hardened runtime (`src-tauri/Entitlements.plist`);
  without it the sidecar dies at start with "Failed to reserve virtual memory for CodeRange".
- `scripts/sign-adhoc.sh` re-signs the bundle ad hoc with a stable identity and builds the DMG (see
  [Permissions](#permissions-microphone-camera-notifications)); `HERMES_UI_DESKTOP_IDENTIFIER` for a build
  with another identifier (`tauri build --config '{"identifier":"…"}'`).
- The bundle is Apple silicon only for now (`aarch64`); a universal binary needs
  `rustup target add x86_64-apple-darwin` and an x86_64 Node.

The bundle version and the DMG's name come from `src-tauri/tauri.conf.json` (keep `Cargo.toml` and
`package.json` in step); Settings → About shows the app's version from `app/version.json`.
[releasing.md](releasing.md#release-vxyz) bumps the desktop version with every release.

## Security notes

- The webview may call only the commands listed in `src-tauri/capabilities/default.json`; the CSP allows
  connections to `127.0.0.1`, HTTPS / WSS (iroh relays), and `blob:` / `data:` (reading back the app's own
  in-memory files; without them `fetch(blob:)` failed, which broke voice messages in the early builds)
  and nothing else.
- The backend answers CORS only for `tauri://localhost` (and `HERMES_UI_CORS_ORIGINS`), and only with the
  Bearer token: no cookies across origins.
- The built-in backend listens on 127.0.0.1 only, like any hermes-ui backend. Other local processes can
  reach that port; the token is what protects it (see [security.md](security.md#known-limits)).
