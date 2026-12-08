# 0024 – Projects are Hermes profiles, labels are Hermes projects

- Status: accepted
- Date: 2026-12-08

## Context

Work for different clients or areas of life mixes on one board. Hermes already has two levels of
separation. A **profile** (`~/.hermes/profiles/<name>`) has its own soul, memory, skills, config and
`state.db`; since v0.23 one gateway serves every profile (`gateway.multiplex_profiles`), and a ticket
binds a WebSocket connection to one profile. A Hermes **project** (`projects.*`) groups the sessions of a
profile by folder: a session belongs to it by `project_id`, else by the longest project folder around its
`cwd`. The discussion in PR #26 settled on using both instead of a model of hermes-ui's own.

## Decision

**Project switcher = Hermes profiles (full isolation).**

- The switcher sits next to the logo (desktop: a menu with the projects, "New project …" and "Manage
  projects …"; phone: Settings → Projects). Everything is set up in **Settings → Projects**: switch,
  create (name, optional description, optional logo via `profiles.set_asset`, optional guided setup),
  edit the description, the logo and `SOUL.md`.
- The active project is **backend wide** and kept in `<data-dir>/profile.json`; every device follows the
  SSE event `profile`. Switching reconnects the gateway with a ticket for the new profile, reads its
  `state.db` and swaps hermes-ui's own state: the launch profile keeps `<data-dir>/`, every other profile
  gets `<data-dir>/profiles/<name>/` (board columns, drafts, inbox, Chat tab, limits). Card ids are
  Hermes session ids of that profile's `state.db`, so nothing crosses projects.
- The existing install is the project of the profile the backend was started with (shown as "Default"
  for `~/.hermes`). A profile the gateway does not serve (multiplexing off) is refused with 409 and a hint
  at `gateway.multiplex_profiles`; nothing switches.
- **Guided setup:** a new project can start a chat in it that asks a few questions, one at a time, and
  then writes `$HERMES_HOME/SOUL.md` (server/src/i18n.mjs `setupPrompt`).

**Labels inside a project = Hermes projects.**

- Exactly **one label per chat**, chosen in the New Chat dialog (desktop and phone), **fixed afterwards**.
  A new chat with a label is created with `session.create` `cwd` (the label's folder, `cwd_explicit`) and,
  where the gateway lists it in `runtime.describe`, `project_id`. A label created in hermes-ui gets its
  own folder `<HERMES_UI_PROJECTS_DIR>/<profile>/<slug>`; another folder can be given.
- **Default** is mandatory and cannot be renamed or deleted: it is every chat no Hermes project claims.
  Deleting a label deletes the Hermes project; its folder stays and its chats count as Default.
- **Colours** come from a fixed palette (`shared/labels.ts`, theme tokens `label-<key>`). Hermes stores
  the hex value; a colour picked elsewhere (the Hermes desktop app) maps to the nearest swatch.
- **Board:** an OR chip filter bar above the columns. It filters on the server (`GET
  /api/sessions?labels=a,b`), so a filtered column also finds chats that are not loaded yet; the counts
  are over all chats of the project, not the loaded cards. The gear to Settings → Labels sits outside the
  scrolling row, chips are 44 px on touch screens. The filter is kept per project on the device; a
  label deleted anywhere leaves it. ⌘K finds "Filter by label: …", "Switch project: …" and both
  settings pages.
- **Older gateways** without `projects.*` (probed, `-32601`): only Default, no chip bar, a label other
  than Default is refused. Without `profiles.*`: only the launch profile.

## Consequences

- One backend shows one project at a time on every device; two people who want different projects at
  once need two backends.
- hermes-ui never writes `state.db` (ADR 0006): labels live in Hermes, the assignment is Hermes' own
  (`project_id`, `cwd`). A chat started elsewhere in a label's folder shows under that label too.
- Deleting a project (profile) is not offered; `hermes profile delete` does that.
- ADR 0020 still holds inside a project: the board shows the active profile's chats only.
- API: `GET/POST /api/profiles`, `POST /api/profiles/active`, `GET/PATCH /api/profiles/:name`,
  `GET/PUT /api/profiles/:name/avatar`, `GET /api/labels[?counts=1]`, `POST /api/labels`,
  `PATCH/DELETE /api/labels/:id`; SSE events `labels`, `profiles`, `profile`.
- Tests: `server/test/profiles-labels.test.mjs` and `app/e2e/projects-labels.spec.ts` run the real
  server against a gateway shaped after Hermes' contracts (`server/test/helpers/fake-gateway.mjs`).
