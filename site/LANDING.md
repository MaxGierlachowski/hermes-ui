# The landing page and the GitHub Pages layout

`index.html` is the product page at <https://maxgierlachowski.github.io/hermes-ui/>. The web app (the
app's web export, `app/dist-web`) lives below it, at <https://maxgierlachowski.github.io/hermes-ui/app/>.

`scripts/build-pages.mjs` assembles the Pages site in `_site/` (`.github/workflows/pages.yml` runs it):

| Source | Published at |
|---|---|
| `site/*` (landing page, `assets/`, `privacy/`, `support/`; no `*.md`) | `/` |
| `app/dist-web`, base path set to `/<repo>/app` by `app/scripts/web-base.mjs` | `/app/` |
| `app/dist-web/sw.js` with `self.HERMES_UI_APP_PATH = 'app/'` prepended, and the icons | `/` |

The script refuses any file of `site/` that would overwrite another one at the site root (`app`, `sw.js`,
`favicon.svg`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png`). The workflow checks the layout:
worker at the root and not in `/app/`, the manifest `id`, the bundle under `/<repo>/app/`, no placeholder
base left, no redirect on the landing page.

Local preview: `node scripts/build-pages.mjs` (or `--skip-build` after `npm run build`), then serve
`_site/` under `/hermes-ui/`, so that the base path and the worker scope match GitHub Pages.
`PAGES_BASE=/<path>/` builds for another path.

## Why the service worker stays at the root

Before the landing page, the web app lived at the root, and every install registered `/hermes-ui/sw.js`
with scope `/hermes-ui/`; Web Push subscriptions belong to that registration. The Pages build therefore
keeps the worker there: `/app/index.html` carries `<meta name="hermes-ui-sw" content="../sw.js">` and
registers that, which is the same registration, so push subscriptions carry over without anything to do.
`HERMES_UI_APP_PATH` limits the worker to the app's URLs: it caches and serves only below `/app/`, and a
notification click opens or focuses `/app/`. It never handles the landing page.

Pairing carries over too: the old web UI kept it in `localStorage` under `hk_remote`, the app takes it
over on its first start (same origin), and iroh-fetch's device identity is in the same `localStorage`.

A backend that serves the web app itself (`npm run build`, `HERMES_UI_DIR=app/dist-web`) has no landing
page: the worker sits next to `index.html` and handles its own scope.

## Nothing forwards to /app/ by itself

The landing page never redirects: no script, no meta refresh, no `404.html`, and the root worker does not
answer navigations outside `/app/`. An earlier version forwarded installed apps, `#/…` routes and pairing
links in its `<head>`; together with Chrome's link capturing of the old install (scope `/hermes-ui/`),
that pulled even plain links to `/` and `/?x` into the app window and on to `/app/`.

Instead, a bar under the skip link offers the way on with one click when the visit looks like it was
meant for the web app:

| Situation | Bar | Button goes to |
|---|---|---|
| pairing link at the root (`#iroh=…&pair=…`, backend `HERMES_UI_URL` without `/app`) | "You opened a pairing link …" | `app/` + the fragment ("Continue pairing in the app") |
| installed app from before the move (`display-mode: standalone` etc., iOS `navigator.standalone`) | "The Hermes UI web app moved to /app/." | `app/` + query |
| this browser holds a pairing (`localStorage` `hermes-ui.target`, or the old `hk_remote`) | "This browser is paired …" | `app/` ("Open your board") |
| app route from history or a bookmark (`#/board`, `#/inbox/…`) | "Looking for the web app? …" | `app/` + the route |

## Installs from before the move

They have no manifest `id`, so Chrome knows them by their `start_url`, the root. The landing page links
the app's manifest (`<link rel="manifest" href="app/manifest.webmanifest">`), and `build-pages.mjs`
gives that manifest the root as `id` (`PAGES_BASE`, default `/hermes-ui/`). Chrome then treats it as the
same app and, on the next visit to the landing page or launch of the app, moves its `start_url` and
`scope` to `/app/` (Chrome updates both when the `id` matches). From then on the installed app starts in
`/app/` directly and no longer captures links to the landing page. Fresh installs, from the landing page
or `/app/`, get scope `/app/`. iOS keeps the start URL it saved; such installs show the bar.

GitHub Pages caches HTML for up to 10 minutes, so an old copy can show until then.

## Rules for the page

- Self-contained: inline CSS and JS, no external fonts, scripts, images, cookies or trackers. Geist is
  served from `assets/fonts/` (OFL, see `OFL-Geist.txt`).
- Light and dark through `prefers-color-scheme`; every screenshot exists in both (`*-light.webp`,
  `*-dark.webp`). `prefers-reduced-motion` stops the hero video and shows the walkthrough as a still.
- Generic product, no company names; screenshots show made-up demo data only.
- Weight: first screen (HTML, font, poster, hero video) stays under ~3 MB; everything below the hero is
  `loading="lazy"`.
- Relative links only (`app/`, `assets/…`), so the site also works below another path or domain.
  Absolute URLs only where they must be (canonical, `og:image`).

## Assets

- `assets/hero.mp4` / `hero.webm` / `hero-poster.*`: the concept clip, rendered with the motion-broll
  engine (clip source and storyboard are kept outside the repo; re-render there and replace the files).
- `assets/shots/`: desktop screenshots (1440×900) and the app's store screenshots, as WebP. The desktop
  shots still show the web UI removed in 0.4.0; new ones come from the app's demo mode (`/demo`, see
  [docs/development.md](../docs/development.md#screenshots)).
- `assets/og.png`: social preview, 1200×630.
