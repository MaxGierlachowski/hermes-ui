# 0017: Installing plugins from a ZIP or a URL, and Settings inside the app shell

- **Status:** Proposed
- **Date:** 2026-12

## Context

[ADR 0015](0015-plugin-host.md) loaded only plugins bundled in `server/plugins/`. Adding one meant a
pull request and a backend release; removing or reloading one meant a restart. The app had no way to
install a plugin, no menu per plugin and no place to see why one failed.

Settings were a stack screen (`/settings`, `/plugins/<id>`) with their own header. On the desktop the app
header (logo, project switcher, tabs, search, new chat) disappeared while they were open, and the page
was one long column of unevenly styled cards at full width.

## Decision

1. **Install = stage, then confirm.** `POST /api/plugins/install` takes `{ file: { name, data } }` (a ZIP,
   base64) or `{ url }` (https only: a ZIP, a GitHub repository, tree, release or tag page, resolved
   through the GitHub API). The backend downloads or decodes it, unpacks it into
   `<data>/plugin-packages/.staging/<token>/` and checks it; **no plugin code runs**. The answer describes
   the package (name, version, id, source, size, capabilities, tabs, an installed version it would
   replace) for the app's confirmation dialog. `POST /api/plugins/install/confirm { token, replace? }`
   moves it to `<data>/plugin-packages/<id>/<sha256>/` and loads it without a restart. A token expires after
   10 minutes; staging is wiped on start.
2. **Checks before anything is written:** our own ZIP reader (stored and deflate only, no ZIP64, no
   encryption); entry names must be relative, no `..`, no backslashes, drive letters, NUL or control
   characters (Zip-Slip); symlinks and other special entries are refused; limits 10 MB packed, 50 MB
   unpacked, 500 entries, each entry inflated with its declared size as the ceiling and its CRC checked
   (zip bombs). `plugin.json` must be valid (id `[a-z][a-z0-9-]{0,39}`, `apiVersion` 1, a version, known
   capabilities); ids of bundled plugins and reserved ids are refused. Every `.mjs` passes the same import
   lint as bundled plugins (ADR 0015) before it is written.
3. **Installed plugins start switched off.** Switching on is the existing consent flow (capabilities, a
   yes). An update (`replace: true`, only after the app showed "Update: replaces version X") keeps the
   switch and the grants; a version that asks for more is stopped until the user consents again.
4. **Remove, reload, logs.** `DELETE /api/plugins/:id` removes an installed plugin with its code, settings,
   secrets and storage; bundled ones answer 409 (they can only be switched off). `POST
   /api/plugins/:id/reload` stops, re-imports (a fresh module URL) and starts a plugin. `GET
   /api/plugins/:id/logs` returns the last 200 log lines (install, start, errors, the plugin's own
   `ctx.log`).
5. **Settings live in the app shell.** On the desktop Settings are an area of the home screen under the
   same header as Board and Inbox: sections on the left (General, Board, Notifications, Connection &
   devices, Plugins, About), the open one on the right at 720 px, rows of "label and description left,
   control right". A plugin's settings open in the same place (Plugins › name). Esc goes back one level,
   a tab or ⌘B leaves Settings. On a phone `/settings` lists the sections, `/settings?section=<id>` is one
   section and `/settings/plugins/<id>` a plugin's settings; on the desktop these addresses open the same
   place inside the home screen. The old `/plugins/<id>` redirects.
6. **Demo:** installing is simulated (any ZIP or https URL stages the fictional plugin "Lesezeichen";
   file names or URLs with "broken" / "fail" show the error paths).

## Consequences

- Third-party code now runs in the backend process with the backend's rights. The import lint and the
  capabilities limit what a plugin can do *through Hermes UI's API*; they are not a sandbox. The
  confirmation dialog says so in plain words, and installing needs the same authentication as every other
  route (a paired device or the token). A child-process runner remains the next step before plugins from
  untrusted sources are reasonable.
- No signature or registry: the user decides by source. The confirmation shows exactly where a package
  came from (as entered and as downloaded).
- The ZIP travels base64 in JSON (≤ 15 MB request) so it works over every transport the app uses (HTTP,
  iroh, proxy) without multipart.

## Alternatives considered

- **Installing into `server/plugins/`:** mixes user code with the release and is overwritten by updates.
  Rejected for a data directory.
- **npm packages:** dependency trees, install scripts and a registry; far more attack surface than a
  folder of `.mjs` files. Not for now.
- **Unpacking with a system `unzip`:** platform-dependent behaviour for symlinks and paths. A small
  reader with explicit checks is easier to reason about and to test.
- **Settings as a modal over the board:** keeps the header, but nests poorly with the plugin consent and
  install dialogs and has no room for a section list.

See also: [plugins.md](../plugins.md#installing-a-plugin), [security.md](../security.md#plugins).
