# 0023: The web app is the Expo export; web/ removed; development on main

- **Status:** Accepted
- **Date:** 2026-12-04
- **Follows:** [ADR 0012](0012-universal-app.md) (one codebase for phone, web and desktop)
- **Amends:** [ADR 0005](0005-headless-backend-standalone-ui.md) (the headless backend stays; the static
  UI is now the app's web export)

## Context

ADR 0012 measured the Expo app's web build against the Vite / shadcn web UI (`web/`) and recommended the
switch once the parity gaps were closed. Since then every feature landed in the app first and was ported
to `web/` later or not at all (plugin tabs, Skills & MCPs, the Chat tab, the model picker). The gaps
that mattered for the browser were serving by the backend with a cookie sign-in, the PWA (install,
offline shell, Web Push) and GitHub Pages. They are closed, so there is no reason left to build every
screen twice.

Two constraints shaped the details:

- **Installed copies of the old PWA** must keep working: their service worker, their Web Push
  subscription and their pairing. Nobody should have to reinstall or pair again.
- **Base path.** One build has to run at `/` (a local backend, the desktop app), below any prefix a
  reverse proxy puts in front (`HERMES_UI_BASE_PATH`, e.g. `/hermes` on an agentbox) and below
  `/<repo>/app/` on GitHub Pages. The old UI used relative asset paths. Expo Router cannot: it inlines
  `EXPO_BASE_URL` (`experiments.baseUrl`) into the bundle at build time, for asset and chunk URLs and for
  the router's own base.

## Decision

- **`app/` is the only UI.** iOS, Android, the browser and the desktop app (`desktop-app/`, a Tauri shell
  around the same web export) run the same code. `web/` is deleted, with its e2e suite, its screenshots,
  `scripts/measure-ui.mjs`, `scripts/ui-compare.mjs`, the `web` workspace and its CI job.
  `npm run build` at the root builds `app/dist-web` (`npm --prefix app run web:export`), the backend's
  default `HERMES_UI_DIR`.
- **One build, placeholder base.** `web:export` builds with the base `/__hermes_ui_base__`. The backend
  replaces it with `HERMES_UI_BASE_PATH` (empty at `/`) in `index.html` and the JS bundles while it
  serves them (`server/src/page.mjs`, cached per file mtime), and adds `<base href>` plus a page-config
  meta tag (base path, auth mode, pairing URL). Static copies (desktop app, GitHub Pages, the release's
  web zip, the UI tests) get the same replacement once, in the files, from `app/scripts/web-base.mjs`.
  A missing build file is a 404, never `index.html`, so the service worker cannot cache a page under a
  script's name.
- **Served by a backend = same origin.** The page-config meta tag tells the app a backend served it. The
  app then talks to that backend on its own origin with the HttpOnly device cookie (target kind `origin`,
  `app/src/lib/transport.web.ts`): in token mode after a sign-in with `HERMES_UI_TOKEN` on the pairing
  screen (`POST /api/login`), in proxy mode through the proxy's own sign-in (the app shows a notice).
  "Forget connection" signs out. Pairing with another backend over iroh from such a page still works.
- **PWA from `app/public/`:** an `index.html` template (theme colours, apple-touch-icon, manifest link),
  `manifest.webmanifest`, the old PWA's icons and `sw.js`:
  - app shell network-first with the last `index.html` as offline (and 404) fallback, hashed build files
    cache-first, vendor files and icons stale-while-revalidate; never `api/`, event streams, other
    origins or non-GET requests;
  - Web Push and notification clicks (focus an open window and navigate it to the `#/…` route, or open
    one there);
  - `skipWaiting` + `clients.claim`, and it deletes every cache it does not own.
- **Taking over old installs.**
  - Backend-served (`/` or the base path): the new `sw.js` sits at the old worker's path, so the browser
    sees a changed worker, installs it and it takes over at once; the old caches go. The manifest keeps
    the old `start_url` and `scope` and has **no `id`**, so the install keeps its identity. The device
    cookie is unchanged: still signed in.
  - GitHub Pages: the landing page sits at the site root, the app at `/app/` (`scripts/build-pages.mjs`).
    The worker stays at the root, where old installs registered it, and handles only the app's URLs
    (`self.HERMES_UI_APP_PATH = 'app/'`); the page registers `../sw.js`. The Pages manifest gets
    `id` = the site root, the identity Chrome gave the old install (it had no id and started at the
    root), so Chrome moves that install's `start_url` and scope to `/app/`.
  - Pairing: the old UI kept its iroh pairing in `localStorage` under `hk_remote`. The app takes it over
    once (as `hermes-ui.target`) and removes the old key. iroh-fetch keeps its device identity in its own
    `localStorage` entry on the same origin, so the allow-list still knows the device.
- **Start links on the web:** `#iroh=…` pairs; `#/board/<id>`, `#/inbox/…`, `#/chat/<id>` (push
  notifications) open their target; `?compose=<text>` opens a new chat with the text prefilled. The app
  removes them from the address bar once read.
- **Releases** are semver tags `vX.Y.Z`: the release workflow attaches the backend tarball (with
  `app/dist-web`) and a zip of the static web app; the desktop DMG is built on a Mac and attached by
  hand ([releasing.md](../releasing.md#release-vxyz)).
- **Development continues on `main`.** The `hermes/universal-spike` line, which carried the app's web
  and desktop work, is merged into `main`; the old top-level `server.mjs`, `src/`, `web/`, `mobile-app/`
  and `landing/` on `main` are gone with it.

## What a browser gets, compared with the native apps

| | iOS / Android app | Browser (PWA) | Desktop app |
|---|---|---|---|
| Connection | expo-iroh (Rust): direct UDP after hole-punching, relay as fallback | same origin with the device cookie when the backend served the page; otherwise iroh-fetch (WASM), **always through a relay** (no UDP in browsers) | HTTP to the built-in or a local backend with the token; iroh-fetch for remote |
| Pairing | QR scanner in the app, deep link, pasted link | scan the QR code with the phone's camera app (it opens the `#iroh=…` link), or paste it; no scanner in the page | pasted link |
| Pairing and device identity stored in | Keychain / Keystore | `localStorage` (the iroh key is iroh-fetch's own entry) | macOS Keychain |
| Cache | JSON files | IndexedDB | IndexedDB |
| Notifications with the app closed | FCM (Android, optional); keep-alive foreground service while the agent works (Android) | Web Push (VAPID). On iOS only for an app installed to the home screen. No keep-alive: a tab receives live events only while it is open | system notifications while the app runs (it stays in the tray) |
| Share sheet "Share → Hermes UI" | Android | no share target; `?compose=<text>` instead | – |
| Camera, microphone | expo-camera, expo-audio | `getUserMedia` and `MediaRecorder` (WebM/Opus in Chromium, MP4/AAC in WebKit); the browser asks per site | the same APIs in WKWebView; macOS asks once per app |
| Haptics | yes | no | no |
| Files from chats | share sheet | download through the browser | Downloads folder, Open in default app |
| Install | stores / APK | Chrome's install prompt, Safari's Add to Home Screen (Settings → General → Install app) | DMG |
| New UI version | store update | "New version available" when the backend that served the page has a newer build | a new app build |

## Consequences

- Every feature is built once. Platform differences live in `*.web.ts(x)` files next to their native
  versions ([app.md](../app.md#web-and-desktop-builds)).
- The UI tests are the app's Playwright suite (`app/e2e/`, Chromium and WebKit), including
  `backend.spec.ts` against a real backend: token sign-in, proxy mode below `/hermes`, `#/` routes,
  manifest and worker scope, the old-PWA takeover.
- The backend rewrites `index.html` and the JS bundles once per build file (in memory), not per request.
- The old UI's pixel baselines and its touch-target and phone-gesture specs are gone with it. The app's
  touch sizing rules ([ADR 0011](0011-touch-sizing-desktop-unchanged.md)) stay in its base components.
- Initial JS is larger than the old UI's (ADR 0012: about 680 KB vs. 360 KB gzip); the shell cache of
  the service worker makes the second start independent of it.
- Still missing compared with the old UI: a "Pair device" dialog in the UI (pair with `hermes-ui pair`
  on the host) and the Paseo deep link.
- The landing page and its screenshots live in `site/` ([site/README.md](../../site/README.md)).

## Alternatives considered

- **Keep `web/` as the browser UI:** every feature twice, and it was already behind the app.
- **Relative asset paths like the old build:** Expo Router writes absolute URLs and its base at build
  time; rewriting them relative would mean patching the router.
- **One build per base path:** a release could not serve an arbitrary `HERMES_UI_BASE_PATH`, and the
  backend would need a build step at start.
- **Base path at runtime only (`<base href>`):** covers `index.html`'s relative URLs, not the bundle's
  chunk URLs or the router's base; the placeholder covers both with one string replacement.
- **A new manifest `id` and a fresh start for old installs:** simpler, but every user would reinstall,
  pair again and re-enable push.
