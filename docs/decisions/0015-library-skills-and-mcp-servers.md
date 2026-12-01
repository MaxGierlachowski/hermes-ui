# 0015: Skills and MCP servers managed in one place (the library)

- **Status:** Proposed
- **Date:** 2026-12

## Context

Hermes and the coding agents Paseo starts each read their own skills and MCP servers:

- **Hermes** per profile (`$HERMES_HOME`, default `~/.hermes`; profiles in `<home>/profiles/<name>/`):
  skills in `skills/[<category>/]<name>/SKILL.md`, MCP servers under `mcp_servers:` in `config.yaml`,
  skills switched off in `skills.disabled`, servers in `mcp_servers.<name>.enabled`.
- **Claude Code** per config dir: `~/.claude` plus one per Paseo provider that `extends: "claude"` with
  its own `env.CLAUDE_CONFIG_DIR` (several accounts). Skills in `<dir>/skills/<name>/SKILL.md`,
  user-scope MCP servers in `mcpServers` of `~/.claude.json` (default dir) or `<dir>/.claude.json`.
- **Codex** (`~/.codex`): `[mcp_servers.<name>]` in `config.toml`, skills in `skills/`.

These copies drift: different skill counts per account, a server edited in one place and not the others,
duplicates. Editing them by hand means editing YAML, JSON and TOML with secrets in them, in up to a
dozen files. The UI should manage all of them from one tab, keep them in sync, and stay generic: no
machine, account or path built in.

Hermes' gateway has MCP and skill methods (`mcp.servers.add/remove/test`, `skills.manage`), but only
for the profile the running gateway serves; Claude and Codex have no API at all.

## Decision

1. **Targets are discovered, never configured per machine.** `server/src/library/targets.mjs` finds the
   Hermes home and its profiles, the default Claude dir and every Claude dir of a Paseo provider
   (enabled ones as normal targets, disabled ones listed as optional), and Codex when `~/.codex` exists.
   Extra targets come from `HERMES_UI_LIBRARY_TARGETS` (`kind=path[=label]`). One target per real
   directory.
2. **One file-based path for every target**, also for Hermes, instead of the gateway: the same code for
   all profiles and kinds, testable on a throwaway home, and it works while the gateway is down. MCP
   changes apply to new chats; the UI says so.
3. **One model, three formats.** An MCP server is read into `{ transport, command, args, env, cwd, url,
   headers, enabled, tools, extra }` and written back in each target's format. `extra` (timeouts, auth,
   …) survives only writes to the same format. Writes change one server only:
   - YAML through the `yaml` library's document API: comments and every other key stay;
   - JSON by replacing `mcpServers.<name>` (indentation kept);
   - TOML by replacing the server's own `[mcp_servers.<name>…]` sections in the text, checked by parsing
     the result (everything else must be unchanged, otherwise the write is refused).
   Every write is atomic (temp file + rename) and keeps `<file>.bak`.
4. **Source of truth: the last edit made through the UI.** `<data-dir>/library.json` remembers per item
   its target set (target ids or groups such as `kind:claude`, so new profiles and accounts join), the
   content hash of that last edit, the source target and copy vs. link. An edit goes to every target
   of its set. The inventory compares every copy with that hash (or, for items not in the manifest,
   with the newest copy): *same*, *different*, *missing*, *off*. Out of sync = a target of the set
   misses it or differs; for unmanaged items, two copies differ.
5. **Outside changes are drift, not overwritten.** Agents write skills too. A poll (every 10 s, stats
   only; hashes are recomputed when a file's time, size or count changed) marks them. Only an item with
   *auto-sync* switched on propagates an outside change of one copy to its other targets, and only when
   exactly one new version exists; conflicting edits stay drift. Changes reach the clients as a
   `library` SSE event; they refetch.
6. **Syncing is explicit and previewed.** The client picks the winning copy and the targets; the
   server answers a dry run with per target create / update / same and a diff of SKILL.md (skills) or of
   the masked config (servers). Skills sync as a copy (default) or a symlink; a linked copy stays a
   link and its target directory is updated.
7. **Secrets never reach the client.** Env and header values are sent as key names with a "set" flag
   (`${VAR}` references by name); secret-looking args (`--token X`, `KEY=…`, token-shaped values) and URL
   query values are masked. Editing is write-only: a key without a value keeps the stored one, a value
   replaces it, an empty value clears it; masked args sent back unchanged keep their stored value.
   Sync copies values server-side. Nothing logs them; test output is scrubbed of them.
8. **Off without deleting.** Hermes: `skills.disabled` and `enabled: false`; Codex: `enabled = false`.
   Claude has no switch: a disabled Claude server is parked in `<data-dir>/library/disabled-mcp.json`
   (`0600`), a disabled Claude or Codex skill in `<data-dir>/library/disabled/<target>/`.
9. **Undo.** Deleted or replaced skill folders go to `<data-dir>/library/trash/`; config files keep
   `.bak`. Each action returns an undo id (15 minutes); undo restores only if the file is still what
   the action wrote.
10. **Starting processes needs a click.** "Test connection" runs `hermes mcp test <name>` for Hermes
    targets (Hermes resolves its `.env`, OAuth and transports like a chat) and an MCP `initialize` +
    `tools/list` handshake (30 s timeout) otherwise. Nothing is ever started by a scan. Git import is a
    shallow clone of a public https URL; the registry source runs `hermes skills install` into a scratch
    home (Hermes' own scan, never `--force`).
11. **Never touched:** `auth.json`, OAuth token stores, `.credentials.json`, any key other than the one
    server or `skills.disabled`.

## Consequences

- The backend now writes below `$HERMES_HOME` (`config.yaml`, `skills/`) and into Claude / Codex
  config, but only on a user action in the library (or for an item with auto-sync on). Everything else
  stays read-only.
- `.claude.json` is rewritten by Claude Code itself; a write races only within the few milliseconds
  between our read and the rename (the `.bak` keeps the previous state).
- Tool filters exist in Hermes and Codex but not in Claude Code; syncing to Claude drops them and the
  preview says so. Codex has no SSE transport.
- Skill folders with dependencies installed (`node_modules`, `__pycache__`) are synced and hashed
  without them.
- A curated catalog can be added later as one more source next to paste / upload / git / registry
  (`server/src/library/sources.mjs`): a `search()` and a `fetch()` that return a skill tree or a server
  model.

## Alternatives considered

- **The Hermes gateway's MCP and skill methods.** Only the gateway's own profile, nothing for Claude or
  Codex, and unavailable while the gateway is down. Kept in mind for live reloads (`reload.mcp`).
- **`hermes mcp add/remove` for every Hermes write.** Interactive prompts (tool selection), no way to
  set an env value without a terminal, and one process per profile and change.
- **Symlink everything to one shared folder.** Simple for skills, impossible for MCP configs (one key in
  a large JSON file), and agents writing into a shared skill would silently change every account.
- **A file watcher (fs.watch).** Recursive watching is unreliable across platforms and folders that are
  symlinks; polling stats every 10 s is cheap at hundreds of files.
