# App (Android, iOS, web, desktop)

The app in [`app/`](../app). Related: [releasing.md](releasing.md) ·
[development.md](development.md) · [architecture.md](architecture.md) · [security.md](security.md).

A React Native app (Expo SDK 58, New Architecture, Expo Router) for the hermes-ui backend, and the only
UI of Hermes UI: the same code runs on iOS and Android, in the browser (its web export is the web app
the backend serves) and in the desktop app. On phones it is not a WebView wrapper: the screens are
native, and the connection to the backend is a **native iroh client** (`modules/expo-iroh`, Rust through
UniFFI) that speaks the same protocol as the browser's `iroh-fetch`. The backend and its `iroh-gateway`
stay unchanged.

```
 Phone (Android / iOS)                                     your machine
┌─────────────────────────────────────────────┐          ┌───────────────────────────────────────┐
│ React Native screens (NativeWind)           │          │ iroh-gateway ──HTTP──▶ hermes-ui       │
│  board · thread · composer · inbox · …      │          │  (allow-list of        backend         │
│        │ fetch-like API, SSE, downloads     │  QUIC    │   paired devices)      127.0.0.1:8787  │
│ expo-iroh (Kotlin / Swift)                  │◀────────▶│                                       │
│  └─ libhermes_iroh (Rust, UniFFI)           │ direct   └───────────────────────────────────────┘
│      iroh-bridge client-core v0.6.3         │ UDP, or
│      iroh 1.4.1, native preset (UDP)        │ via relay
└─────────────────────────────────────────────┘
```

- **Direct paths.** The browser build can only use a relay; the native client hole-punches a direct UDP
  path to the gateway and uses the relay only until then (measured on a LAN: 3–4 ms RTT direct).
- **Stable identity.** The device's iroh secret key lives in the platform keystore (`expo-secure-store`:
  Android Keystore / iOS Keychain), so the gateway's allow-list keeps recognising the device.
- **Same pairing links** on every platform: scan the QR code of `hermes-ui pair`, open
  `hermesui://pair?iroh=…&relay=…&pair=…`, open the `https://<ui>/#iroh=…` link, or paste it.
- **Shared code.** Types, the SSE parser, pairing links, media-tag rules and the English texts come
  from [`shared/`](../shared), which the backend uses too.

## What works

| Area | Status |
|---|---|
| Pairing: QR scan, deep link, pasted link; identity in the keystore | ✅ |
| Board: the columns as a swipe pager (tabs follow the finger, counts, last column remembered), live status dots, Paseo chips, pull to refresh, live via SSE | ✅ |
| Thread: Markdown, streaming replies, tool chips, event cards, inline Paseo cards, images with pinch-zoom lightbox, audio | ✅ |
| Composer: text, gallery / camera images, voice messages, send / stop, above the keyboard | ✅ |
| Inbox: open approvals and clarify questions (answer in place), Paseo permissions, history | ✅ |
| New chat, search, Paseo agents + read-only transcripts, settings (path, theme, board, notifications) | ✅ |
| Share sheet "Share → Hermes UI" (text, image) starts a new chat | ✅ (Android) |
| Hardware back (closes lightbox / sheets first), haptics, edge-to-edge system bars in theme colours | ✅ |
| Cache: board, inbox, newest messages per chat, Paseo transcripts and images on the device; shown at once, refreshed in the background (progress bar), last state offline | ✅ |
| Notifications while the app runs; in the background via a keep-alive foreground service (Android) | ✅ |
| Push with the app closed (FCM) | prepared, needs a Firebase project (below) |
| Demo mode: "Try the demo" on the pairing screen, sample data with streamed replies, no backend | ✅ |
| iOS | Swift module + XCFramework; the app runs in the simulator (pairing, board, threads, direct path 2 ms). No device / TestFlight build (needs an Apple account) |

## Build (Android)

Requirements (all installed / checked by `scripts/bootstrap.sh --mobile`, versions in
[development.md](development.md)): Node 24, JDK 17, Android SDK (platform 37, build-tools 37), NDK
27.1 (React Native) and 28.2 (iroh library), Rust from `rust-toolchain.toml` via rustup, `cargo-ndk`.

```bash
cd app
npm ci
npm run release:android     # iroh library → prebuild → AAB + one APK per ABI in dist/
```

Step by step: `npm run iroh:android` (Rust → `libhermes_iroh.so` + Kotlin bindings), `npx expo prebuild
--platform android --clean`, `npm run aab` / `npm run apk`. Development: `npx expo run:android` (debug
build + Metro). `EXPO_PUBLIC_E2E_TEST=1 npx expo start` marks chats created by test runs as `TEST · …`.

There is no universal APK: prebuilt AARs carry 32-bit libraries without the iroh library. Install the
APK for the phone's ABI (`arm64-v8a` for every current phone, `x86_64` for emulators).

### Signing

Release builds are signed with a local keystore that is **never committed** (`app/.secrets/`
is git-ignored). It is the Play **upload key** ([releasing.md](releasing.md)). Create one once:

```bash
mkdir -p .secrets && keytool -genkeypair -storetype PKCS12 -keystore .secrets/release.keystore \
  -alias hermes-ui -keyalg RSA -keysize 4096 -validity 10000
cat > .secrets/keystore.properties <<EOF
storeFile=/absolute/path/to/app/.secrets/release.keystore
storePassword=…
keyAlias=hermes-ui
keyPassword=…
EOF
```

Or point `HERMES_UI_KEYSTORE_PROPERTIES` at a properties file elsewhere. Without one the release build
is debug-signed (fine for trying it out, refused by Play). **Back it up**
([secrets-and-state.md](secrets-and-state.md)): an update installs over the existing app only with the
same key.

### Configuration

Build-time settings come from `app/.env` (see [`.env.example`](../app/.env.example)):
app name and id, URL scheme, pairing-link hosts, Apple team id, EAS project id, ABIs, foreground-service
type, Firebase files. Version and build number: [`version.json`](../app/version.json).

## Web and desktop builds

The same app builds for the web (`npm run web`, `npm run web:export`) and runs in the desktop app
([desktop-app.md](desktop-app.md)). Where a native module has no web version, a `*.web.ts(x)` file next to
the native one takes its place, with the same exports; Metro picks it for the web build, TypeScript checks
both:

| Native | Web / desktop |
|---|---|
| `lib/transport.ts` (expo-iroh) | `lib/transport.web.ts` (same origin with the device cookie when a backend served the page; HTTP to 127.0.0.1 with the token in the desktop app; iroh-fetch WASM otherwise) |
| `lib/cache.ts` (files) | `lib/cache.web.ts` (IndexedDB) |
| `lib/media.ts`, `lib/upload.ts` | `lib/media.web.ts`, `lib/upload.web.ts` |
| `lib/notify.ts`, `lib/haptics.ts`, `lib/keepalive.ts` | `.web.ts` (Tauri notifications / Notification API and Web Push, no-ops) |
| `lib/pwa.ts` (no-ops) | `lib/pwa.web.ts` (service worker, start links, install prompt, Web Push) |
| `lib/recorder.ts`, `components/CameraCapture.tsx` | `.web.ts(x)` (`MediaRecorder`, `getUserMedia`) |
| `lib/desktop.ts`, `lib/web-input.ts` (no-ops) | `.web.ts` (Tauri bridge; keyboard, paste / drop, drag & drop, resize) |
| `components/Pager.tsx`, `PlatformShell.tsx`, `thread/ThreadList.tsx` | `.web.tsx` (scroll snap; shell; a natively scrolling thread) |

The layout follows the window width (`lib/nav.ts`): phone (< 700), tablet (two columns), desktop (≥ 1024:
four columns, chat in a split pane). The web export uses one bundle (`asyncRoutes` off) and tree shaking;
`public/vendor/` (iroh-fetch, pdf.js and the font for the browser) is copied by `scripts/web-vendor.mjs`.

| Desktop browser (WebKit, dark) | Phone browser (WebKit, light) | Phone browser (Chromium, dark) |
|---|---|---|
| <img src="images/app/webkit-dark-1440-thread.png" width="480" alt="Board with a chat and an approval open in the split pane"> | <img src="images/app/webkit-light-390-board.png" width="180" alt="The board on a phone, Waiting column"> | <img src="images/app/chromium-dark-390-thread.png" width="180" alt="A chat with an approval on a phone"> |

### The web app (PWA)

`npm run web:export` builds `app/dist-web` with a placeholder base path (`/__hermes_ui_base__`); the
backend serves it at `/` or below `HERMES_UI_BASE_PATH` and replaces the placeholder, static copies get
it from `scripts/web-base.mjs` ([ADR 0023](decisions/0023-web-app-is-the-expo-export.md)). The files of
`public/` become the PWA:

- `index.html`: the template (theme colours, apple-touch-icon, manifest link); the backend adds
  `<base href>` and the page config (base path, auth mode), which tells the app a backend served it.
- `manifest.webmanifest`: `start_url` and `scope` `./`, no `id` (installs of the old web UI keep their
  identity; GitHub Pages sets one, see [site/LANDING.md](../site/LANDING.md)).
- `sw.js`: app shell network-first with an offline fallback, build files cache-first, vendor files
  stale-while-revalidate, never `api/`; Web Push and notification clicks (`#/board/<id>`, `#/inbox/…`,
  `#/chat/<id>`). It sits at the old web UI's worker path, so old installs update in place.

In the browser:

- **Sign-in.** On a backend's own page, the pairing screen asks for `HERMES_UI_TOKEN` once (token mode)
  and the backend sets the device cookie; behind a proxy the proxy signs you in. A pairing link
  (`#iroh=…`) connects to any other backend over iroh-fetch, always through a relay.
- **Install:** Settings → General → *Install app* (Chrome's prompt, or Safari's Add to Home Screen hint).
- **Push:** Settings → Notifications → *Push (Web Push)*. On iOS only for the app installed to the home
  screen. No keep-alive and no FCM: an open tab gets live events, a closed one Web Push.
- **Start links:** `#iroh=…` pairs, `#/…` opens a route, `?compose=<text>` opens a new chat prefilled.
- **New version:** a tab on the backend's origin shows "New version available" when the backend serves a
  newer build; unsent text in the composers survives the reload.
- Not in the browser: the QR scanner (scan with the phone's camera app instead), the share sheet,
  haptics. The full comparison: [ADR 0023](decisions/0023-web-app-is-the-expo-export.md#what-a-browser-gets-compared-with-the-native-apps).

## Demo mode

`/demo?long=450` (web) or `hermesui://demo?long=450` adds a chat with 450 messages for measurements (and a
Chat-tab thread as long); both are paged like the server, 60 messages per window. All parameters:
`app/src/app/demo.tsx`.

"Try the demo" on the pairing screen starts the app without a backend. `src/lib/demo.ts` stands in for
the iroh connection: it answers the same API paths and sends the same live events, from made-up sample
data in English or German (board with all columns, a thread with tool calls, an image and a Paseo
agent, an approval and a question in the inbox, search). Sending a message plays a streamed reply,
answering an approval continues the chat. Nothing is stored in the keystore and nothing leaves the
device; "Demo · exit" in the header (or Settings) returns to pairing. App reviewers use it
([`store/review-notes.md`](../store/review-notes.md)), and the store screenshots come from it.

## Cache

`src/lib/cache.ts` keeps what the screens showed last as small JSON files in the app's documents
directory: the board, the inbox, the newest 80 messages of the 40 most recent chats and of 20 Paseo
transcripts. Screens render from it in their first frame and refresh in the background; live events
update it directly. Images and audio are cached separately (`connection.ts`, at most 200 MB, oldest
first). "Forget pairing" deletes both.

## Push with the app closed (FCM)

Android stops a backgrounded app within seconds (cached-app freezer), so the live stream cannot deliver
then. Two ways around it:

1. **Keep-alive (built in, no account):** Settings → "Stay connected in the background". While Hermes
   works on a chat (default) or always, a quiet ongoing notification keeps the app running; finished
   turns and new approvals arrive as notifications. It is a foreground service of type `dataSync`
   (Android 15+ allows 6 h per 24 h; the service then stops and starts again with the next app start);
   `HERMES_UI_FGS_TYPE` selects `remoteMessaging` or `specialUse` instead
   ([releasing.md](releasing.md#foreground-service-android)).
2. **FCM (closed app, no ongoing notification):** create a Firebase project with an Android app for the
   package name, then
   - build the app with `GOOGLE_SERVICES_JSON=/path/to/google-services.json` (in `app/.env`),
   - start the backend with `HERMES_UI_FCM_SERVICE_ACCOUNT=/path/to/service-account.json` (Firebase →
     Project settings → Service accounts → Generate new private key),
   - in the app: Settings → "Enable push (FCM)". The backend then sends to FCM (HTTP v1) everything it
     sends as Web Push, with the same per-device settings.

## iOS

```bash
npm run iroh:ios                  # HermesIrohFFI.xcframework + Swift bindings (device + simulator)
npx expo prebuild --platform ios --clean && (cd ios && pod install)
npx expo run:ios                  # simulator (dev client)
```

Build for the simulator with a local ad-hoc signature (the default); with `CODE_SIGNING_ALLOWED=NO`
the keychain refuses `expo-secure-store` ("A required entitlement isn't present").

`build-ios.sh` compiles against a patched copy of `libc` (`scripts/ios-patches.py`): current libc
hides `net/route.h` constants on iOS that iroh's `netwatch` needs.

Store-relevant settings in `app.config.ts`: privacy manifest (required-reason APIs: UserDefaults,
file timestamps, system boot time, disk space; no data collected, no tracking), usage texts for camera,
microphone, photos and local network, `ITSAppUsesNonExemptEncryption`, no background audio mode, no
Face ID. A device build, TestFlight and push (APNs) need an Apple developer account
([releasing.md](releasing.md)).

## Tests

- `npm run iroh:test` with `HERMES_IROH_ENDPOINT`, `HERMES_IROH_PAIR` (and optionally
  `HERMES_IROH_RELAY`, `HERMES_IROH_KEY_FILE`): pairs the Rust client with a running backend, then
  requests, latency, the SSE stream and the connection path.
- `npm run typecheck`; `npm test` (unit tests in `test/`, `node --test`).
- `npm run test:ui`: the web export in Chromium and WebKit (Playwright, `e2e/`;
  [development.md](development.md#ui-tests-in-detail)).
