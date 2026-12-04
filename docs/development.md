# Development

From a fresh clone to a running setup on a new Mac. Related: [architecture.md](architecture.md) ·
[app.md](app.md) · [secrets-and-state.md](secrets-and-state.md) · [releasing.md](releasing.md).

## One command

```bash
git clone https://github.com/MaxGierlachowski/hermes-ui.git && cd hermes-ui
scripts/bootstrap.sh                 # backend + web app: Node check, npm ci (root and app/), iroh-gateway, checks, tests, build
scripts/bootstrap.sh --mobile        # + app toolchain and the native iroh library (Android, iOS)
scripts/bootstrap.sh --mobile --yes  # install missing tools without asking (Homebrew, sdkmanager, rustup)
scripts/bootstrap.sh --start         # afterwards: the backend and the app's dev server
```

Or with make: `make setup`, `make setup-mobile`, `make start`, `make verify` (see `Makefile`).

Moving from another machine? Restore the secrets and state first ([secrets-and-state.md](secrets-and-state.md)):
`scripts/import-secrets.sh ~/hermes-ui-secrets-….tar.gz.age`. Then the backend keeps its iroh identity
and every paired device keeps working.

## Versions

Pinned in the repo; `bootstrap.sh` checks or installs them.

| Tool | Version | Pinned in | Install |
|---|---|---|---|
| Node.js | 24.20.0 (≥ 24 works) | `.nvmrc`, `.node-version`, `mise.toml` | mise, nvm or fnm |
| npm | the one bundled with Node 24 (11.x) | — | — |
| JDK | 17 (Temurin) | `mise.toml`, `Brewfile` | `brew install --cask temurin@17` |
| Android SDK | platform 37 (compileSdk), build-tools 37.0.0, platform-tools | `scripts/bootstrap.sh` | Android Studio or `brew install --cask android-commandlinetools` |
| Android NDK | 27.1.12297006 (React Native) and 28.2.13676358 (iroh library) | `scripts/bootstrap.sh` | `sdkmanager "ndk;…"` |
| Rust | 1.100.0, targets `aarch64-linux-android`, `x86_64-linux-android`, `aarch64-apple-ios`, `aarch64-apple-ios-sim` | `app/modules/expo-iroh/rust/rust-toolchain.toml` | rustup (`brew install rustup`); installs the pin on first use |
| cargo-ndk | 4.1.2 | `scripts/bootstrap.sh` | `cargo install cargo-ndk --locked` |
| uniffi-bindgen | from the crate itself (`--features bindgen`) | `Cargo.lock` | nothing to install |
| Xcode | 26 or later (App Store uploads need the iOS 26 SDK) | — | App Store |
| CocoaPods | 1.17 | `Brewfile` | `brew install cocoapods` |
| Watchman | any (optional, faster Metro) | `Brewfile` | `brew install watchman` |
| age | any (encrypted backups) | `Brewfile` | `brew install age` |

`brew bundle` installs everything in the `Brewfile`. Use rustup's `cargo` (`~/.cargo/bin` first on
`PATH`): Homebrew's `cargo` has no Android or iOS targets.

## Layout

```
server/       backend + CLI (Node, no build step); package "hermes-ui"
app/          the app for iOS, Android, web and desktop (Expo) + native iroh module (own lockfile,
              not an npm workspace); its web export app/dist-web is the web app the backend serves
desktop-app/  Tauri 2 shell around the web export (macOS)
shared/       TypeScript shared by backend and app (types, SSE parser, pairing links, texts)
docs/         this manual            store/   listing texts, review notes, graphics, screenshots
site/         GitHub Pages: landing page, privacy, support (the web app goes to /app/)
scripts/      bootstrap, secrets backup, release tarball, Pages build    bin/   `node bin/hermes-ui.mjs` entry point
data/, .env   local state and secrets (git-ignored; docs/secrets-and-state.md)
```

npm workspaces (`server`, `shared`) share one `package-lock.json` at the root. `app/` keeps its own:
Expo pins React / React Native exactly and its native autolinking expects its own tree. Root scripts
that build or test the app call `npm --prefix app …`, so run `npm --prefix app ci` once.

## Everyday commands

```bash
npm start                 # build the web app (app/dist-web), start the backend on http://127.0.0.1:8787
npm run dev               # the app in the browser (Expo web dev server on :8081; connect with URL + token)
npm run verify            # backend syntax check + unit tests, app typecheck + unit tests, web build
npm run test:ui           # web build + the app's Playwright tests (Chromium and WebKit)
npm run release:tarball   # backend + web app → dist/hermes-ui-<version>.tgz (docs/agentbox.md)
node scripts/build-pages.mjs     # the GitHub Pages site in _site/ (site/LANDING.md)
cd app && npx expo run:android   # dev client on an emulator / phone
cd app && npm run web:export     # static web build → app/dist-web (placeholder base path)
node app/scripts/web-base.mjs <dir> [/base]   # set the base path of a static copy
cd desktop-app && npm ci && npm run build   # macOS desktop app (.app + .dmg), see desktop-app.md
node scripts/check-universal-web.mjs    # desktop-layout interaction check (dist-web on :8811)
```

Run a second backend next to one that is already running (e.g. your daily one on 8787):

```bash
HERMES_UI_PORT=8797 HERMES_UI_DATA_DIR=/tmp/hermes-ui-dev HERMES_UI_REMOTE=iroh node bin/hermes-ui.mjs serve
```

It gets its own token, iroh identity and devices in that data dir.

## Tests

- `npm test`: backend unit tests (`server/test/`, `node --test`).
- `npm run test:app`: the app's unit tests (`app/test/`, `node --test`: page config, live stream,
  models, …); `npm run typecheck` checks the app's TypeScript.
- `npm run test:ui`: the web build in Chromium and WebKit with Playwright (`app/e2e/`). Once per
  machine: `npx playwright install chromium webkit` in `app/`.
- `npm --prefix app run iroh:test` pairs the Rust client with a running backend (see
  [app.md](app.md#tests)).
- CI (`.github/workflows/ci.yml`) runs all of these without secrets, plus the release tarball's smoke
  test; the Pages workflow builds and checks the Pages layout on pull requests.

## Conventions

English in code, comments and docs; the UI is English and German (German source strings, English in
`shared/i18n-en.ts`). Conventional commit messages (`feat(app): …`). No personal data, company
names or real chat content in fixtures, tests or screenshots. See [CONTRIBUTING.md](../CONTRIBUTING.md).

## UI tests in detail

`app/playwright.config.ts` serves `app/dist-web` at `/` (`app/e2e/serve.mjs`, the placeholder base
replaced like a static host) and runs every spec in WebKit (the desktop app, Safari, iOS) and Chromium
(Chrome, Android), at 1440 × 900 unless a spec sets a phone viewport. Most specs use the demo mode
(`/demo?…`, sample data, no backend) or answer `/api` in the page; they never touch Hermes.

- `backend.spec.ts` starts a real backend: token sign-in and cookie, `?compose=`, `#/` routes cold and
  warm, proxy mode below `/hermes` behind a stand-in for the proxy (desktop and phone, nothing requested
  outside `/hermes/`), the signed-out proxy page, manifest and worker scope, and the takeover of an old
  PWA (old worker and cache replaced, still signed in).
- `live-sync.spec.ts` runs against a stand-in backend: a stream that stays silent is replaced and the
  board refetched, a restart refetches exactly once, and the "New version available" hint.
- Feature specs: layout, settings, Chat tab, model picker, inbox automations, library, plugins, mails,
  limit indicator, PDF preview, subagent pane.
- `design-shots.spec.ts` writes before/after screenshots only with `SHOTS_DIR=<dir>`
  ([design.md](design.md)).

The service worker is blocked in the tests (it would answer requests `page.route()` should see), except
where it is under test. `APP_UI_PORT` picks another port than 4180.

## Screenshots

Screenshots in the docs come from the web app with made-up data only:

- **Demo mode:** serve the build (`node app/e2e/serve.mjs 4199`) and open `/demo?…` with Playwright
  from `app/node_modules/@playwright/test` (parameters in `app/src/app/demo.tsx`: `tab`, `thread`,
  `item`, `plugins=off`, …). `docs/images/app/` holds the ones the README and [app.md](app.md) embed
  (`<engine>-<scheme>-<width>-<screen>.png`, 1440 × 900 at 1× and 390 × 844 at 2×).
- **Against the real backend:** `npm run build && node scripts/proxy-screens.mjs [out-dir]` starts a
  backend with a generic sample `state.db` in token mode at `/` and in proxy mode below `/hermes/`, in
  Chromium and WebKit (default output `docs/images/proxy-mode/`).
