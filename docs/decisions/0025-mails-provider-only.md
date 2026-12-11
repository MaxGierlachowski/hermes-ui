# 0025: Mails reaches the mailbox only through its own providers; Hermes does only the AI work

- **Status:** Accepted
- **Date:** 2026-12
- **Supersedes:** the `hermes` connector of [ADR 0024](0024-plugins-with-network-and-oauth.md) §4 and the
  mailbox half of [ADR 0015](0015-plugin-host.md) §7.

## Context

Since ADR 0024, Mails had two ways to the mailbox: its own Gmail connection (`connector: google`) and the
companion Hermes plugin `hermes-ui-mail`, which called a mail MCP server through Hermes' `ctx.call_mcp`
(`connector: hermes`). The second way was the one that broke (no tool schemas, parked MCP sessions, servers
without send, archive or labels, no change feed) and needed most of the code: adapter presets, a custom
mapping, argument aliases, `mcp_allowlist`, a capability report (`caps`) with "cannot archive / cannot send"
paths on the board, and a Python package installed into `~/.hermes/plugins/`. The owner's decision: the
plugin talks to mail providers directly; more providers may come, but no MCP or other AI-driven mailbox
access.

With `google`, the companion was still needed for the AI half (`analyze`, `classify_labels`). Those are a
single tool-less, structured completion on a thread the plugin already has. The Hermes gateway offers exactly
that to every client: `llm.oneshot` (instructions + input → text, no session, no tools, the model from
`auxiliary.<task>` or Hermes' default).

## Decision

1. **Providers only.** Mails reads and writes the mailbox only through provider modules inside the plugin.
   `providers.mjs` defines the interface (`ready`, `sync`, `mailbox` with `getThread`, `listLabels`, `label`,
   `unlabel`, `archive`, `unarchive`, `createDraft`, `send`) and lists the providers; `google.mjs` is the first
   (the Gmail connection of ADR 0024, unchanged). Every provider supports the whole interface, so the board has
   no degraded paths. Setting `provider` (options: `google`) replaces `connector`; `server`, `adapter` and
   `mapping` are gone. A further provider (Microsoft Graph, IMAP/SMTP …) is a new module plus an option; one
   that needs OAuth needs the host to support more than one `oauth` block (or a block per provider), which is
   not built yet.
2. **AI through a generic host capability.** New capability `hermes.llm`: `ctx.hermes.complete({ instructions,
   input, task, maxTokens, temperature, timeoutMs })` calls the gateway's `llm.oneshot` and returns `{ text }`.
   No tools, no session, bounded input (200 000 characters) and output (≤ 16 000 tokens). Mails' `ai.mjs`
   builds the prompt (the thread as JSON between `MAIL_THREAD_UNTRUSTED` markers, the user's style, language,
   feedback, labels and rules as trusted parts), asks for one JSON object with a fixed shape, parses and bounds
   it, and keeps only labels from the offered list. `task: hermes_ui_mail` lets the user pick a model in Hermes
   (`auxiliary.hermes_ui_mail.model`, `.timeout`).
3. **The companion is removed.** `hermes-plugins/hermes-ui-mail` (MCP adapters, presets, `mcp_allowlist`,
   `fit_args` / argument aliases, all mailbox RPCs, `analyze`, `classify_labels`, its tests and docs) is
   deleted, with its CI job, npm script and the folder in the release tarball. Mails no longer declares
   `requires.hermesPlugins` or `hermes.rpc:hermes-ui-mail`. The generic `hermes.rpc:<companion>` capability
   stays in the host for other plugins.
4. **Migration.** Stored `connector` / `server` / `adapter` / `mapping` values are ignored; `provider`
   defaults to `google`, so an instance that used the Hermes connector lands in setup ("Connect your Google
   account") until Google is connected. Board state is kept: cards are Gmail thread ids either way; the
   companion's `caps`, `messageIds` and its error kinds are dropped on load, the cursor `gmail` becomes
   `cursor`. The new capability `hermes.llm` (and the dropped `hermes.rpc:…`) means the update stops Mails
   until the user consents again.

## Consequences

- Hermes never reads mail on its own and has no mailbox tool, MCP server or plugin for it; it sees exactly the
  thread Mails hands it, as data, in a call without tools.
- Nothing to install in Hermes: a Hermes with `llm.oneshot` is enough. An older one gets a board hint ("update
  Hermes"); threads wait in *New*, the mailbox keeps syncing. While the gateway is away the same.
- `llm.oneshot` has no JSON-schema mode; the shape is in the instructions and the answer is parsed leniently
  (a fenced or surrounded object); a non-JSON answer is an error on that card.
- Only Gmail today. Users of other mail servers lose Mails until a provider for theirs exists.
- About 2 000 lines of Python and their tests are gone; the plugin's code has one path per operation.

## Not now

- IMAP/SMTP and Microsoft Graph providers; several accounts or providers at once.
- A structured-output (JSON schema) parameter for `llm.oneshot` in Hermes.
