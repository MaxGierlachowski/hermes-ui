# site/ – the GitHub Pages site around the web app

Everything here is published at the **root of the GitHub Pages site**; the web app (the app's web export)
is published next to it at `/app/`. `scripts/build-pages.mjs` assembles the site and
`.github/workflows/pages.yml` runs it on every push to `main` that touches `app/`, `shared/` or `site/`.

| File | Published at |
|---|---|
| `index.html`, `assets/` (landing page) | https://maxgierlachowski.github.io/hermes-ui/ |
| – (`app/dist-web`) | https://maxgierlachowski.github.io/hermes-ui/app/ |
| `privacy/index.html` | https://maxgierlachowski.github.io/hermes-ui/privacy/ |
| `privacy/de/index.html` | https://maxgierlachowski.github.io/hermes-ui/privacy/de/ |
| `support/index.html` | https://maxgierlachowski.github.io/hermes-ui/support/ |
| `support/de/index.html` | https://maxgierlachowski.github.io/hermes-ui/support/de/ |

The landing page, why the app's service worker stays at the site root, how installs from before the move
are taken over, and the rules for the page: [LANDING.md](LANDING.md).

## Never add files that collide with the web app

The build puts the app's worker and icons at the site root. Do **not** create any of these here:
`app/`, `sw.js`, `favicon.svg`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png`.
`build-pages.mjs` refuses such a file. Markdown files (`*.md`) are not published.

## Rules for the privacy and support pages

- Self-contained: inline CSS only, light/dark through `prefers-color-scheme`, no external fonts,
  scripts, images, cookies or trackers (a check: open a page with the network tab open – zero requests
  besides the HTML itself).
- Relative links only (`../support/`, `de/`), so the pages also work below a custom domain or another
  path.
- The app name appears only in `<title>` and in the header (`<!-- APP NAME -->`); the texts say "the app".
- Placeholders to fill before publishing: `{{PROVIDER_NAME}}`, `{{PROVIDER_ADDRESS}}`,
  `{{CONTACT_EMAIL}}` (privacy: section 2 and contact; support: box and footer).
- Update the "Last updated" / "Stand" date in both privacy pages with every change of content, and keep
  English and German in sync.
- The pages reference `docs/self-hosting.md` on GitHub; keep that path stable.
