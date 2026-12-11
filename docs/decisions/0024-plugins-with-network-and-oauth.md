# 0024: Plugins with network and OAuth capabilities

- **Status:** Accepted; §4's `hermes` connector and the companion superseded by [ADR 0025](0025-mails-provider-only.md)
- **Date:** 2026-12

## Context

The Mails plugin ([ADR 0015](0015-plugin-host.md) §6) reached the mailbox only through Hermes: the plugin
called the companion `hermes-ui-mail` over the gateway, the companion called a mail MCP server through Hermes'
MCP client. With a hosted Gmail MCP server this path broke in several ways at once:

- Hermes passed no tool schema to the companion, so preset arguments went out unmapped and the server rejected
  them (`Unknown name "max_results"`): no sync for a day.
- The gateway parks idle MCP sessions; the board stalled until the next tool call woke it.
- The server had no send tool, and its scopes allowed neither archiving nor labels.
- Every sync was a full list plus a state check per card, because an MCP server has no change feed.

Mail I/O is plain HTTP to one well-known API. AI work (summary, proposed actions, reply draft, labels) is what
Hermes is for. The plugin sandbox (`lintPluginSource`) forbade any network access, and plugins had no routes
of their own, so a plugin could not hold a connection to an API itself.

## Decision

1. **`net:<host>`: https to a declared host.** A manifest lists every host it talks to as a capability
   (`net:gmail.googleapis.com`). `ctx.http.fetch(url, init)` reaches only https URLs whose host is declared
   and granted; redirects are followed by hand and only to declared hosts (Authorization is dropped when the
   host changes); 30 s default timeout (at most 120 s), the answer is read up to 25 MB, the request body is a
   string up to 10 MB, the methods GET/POST/PUT/PATCH/DELETE, no `Host`, `Cookie`, `Content-Length` or
   proxy headers. The answer is JSON-only (`{ status, ok, headers, text }`), like every other `ctx` call.
   The lint stays strict: a bare `fetch` (also aliased or via `global`/`window`/`self`) is refused; only
   `ctx.http.fetch` passes.
2. **`oauth`: an account connection the host keeps.** A manifest with the `oauth` capability declares an
   `oauth` block (`provider`, `authorizeUrl`, `tokenUrl`, `revokeUrl?`, `accountUrl?` + `accountField`,
   `scopes`, `pkce: true`, `clientIdSetting`, `clientSecretSetting?`, `extraParams?`, `when?`). Every host the
   backend itself calls (token, revoke, account) must also be a `net:` capability, so the consent dialog lists
   all of them. The client id and secret are the plugin's own settings (the user's OAuth client), never
   shipped with Hermes UI.
   - **Flow:** authorization code with PKCE (S256) and a random one-time `state` (10 minutes). The redirect
     goes to the backend's own loopback address, `http://127.0.0.1:<port><base>/api/plugins/<id>/oauth/callback`
     (a desktop-app OAuth client accepts any loopback port). This route is the only plugin route outside the
     auth gate, because a cross-site redirect carries no `SameSite=Strict` cookie; it accepts nothing but a
     valid, unused state of that plugin (else 400) and answers a small static page (CSP `default-src 'none'`).
   - **Devices elsewhere** (a phone over iroh): the flow starts there, the provider's redirect lands on the
     phone's own loopback and fails. The settings show the redirect address and take the address the browser
     ended up on (`POST …/oauth/complete { url }`, behind the auth gate, same state check).
   - **Tokens** live in `data/plugins/oauth.json` (`0600`), like secrets, never in an API answer; clients see
     `{ provider, scopes, connected, account, needsReconnect, … }`. Access tokens are refreshed a minute before
     they expire and once after a 401 (`ctx.http.fetch(url, { oauth: true })` adds the bearer token itself and
     retries once); concurrent refreshes share one request. `invalid_grant` (revoked, expired) drops the
     tokens, puts the plugin into setup "Reconnect <provider>" and fails calls with `code: 'reconnect'`.
     Disconnect revokes at the provider (`revokeUrl`) and forgets the tokens. Removing an installed plugin
     deletes its tokens.
   - **API:** `ctx.oauth.status()`, `ctx.oauth.token()`, `ctx.oauth.disconnect()`; after connecting or
     disconnecting the plugin restarts (or gets `oauthChanged(ctx, status)` if it defines it).
3. **Settings UI:** a generic *Connection* block in the plugin's settings (connected as …, not connected,
   connect again; connect, disconnect, the paste fallback), shown when the manifest has an `oauth` block and
   its `when` holds. Settings fields may carry `when: { <key>: value | [values] }` and are hidden otherwise,
   so one manifest can offer two connectors without showing the fields of the other.
4. **Mails uses both.** Setting `connector`: `google` (the plugin's own Gmail connection: Gmail REST API,
   scope exactly `gmail.modify`) or `hermes` (the companion and an MCP server, for any other mail server).
   With `google`, Hermes is used only for AI work (`analyze`, `classify_labels`, which get the thread from the
   plugin); sync, archive, labels, drafts and sending keep working while Hermes is away. The sync lists the
   search once (`threads.list`), then reads only `users.history.list` (messages added, labels added or
   removed, messages deleted) every minute, fetches metadata only for threads whose history moved, falls back
   to a full list on 404 (cursor too old) and every 6 hours. 429, 5xx and rate-limit 403s are retried with
   backoff. Drafts are written in the thread (In-Reply-To, References, RFC 2047 subject, UTF-8); sending goes
   through the existing approval flow and sends exactly the approved text (updating and sending the card's
   Gmail draft when there is one, else `messages.send` in the thread). Nothing is deleted, trashed, marked as
   spam or as read.

## Consequences

- A plugin can now talk to the internet, but only to hosts it names and the user granted; the consent dialog
  lists them ("talk to gmail.googleapis.com over the internet") and the account it connects (provider and
  scopes). Updating Mails to this version stops it until the user consents to the new capabilities.
- The plugin code still runs in the backend process: the lint is a tripwire, not a sandbox (unchanged, see
  [security.md](../security.md#plugins)). `net:` limits where `ctx.http.fetch` goes, not what a malicious
  plugin could do with Node itself.
- The user brings an OAuth client of their own. For a Google Workspace account an *Internal* consent screen
  needs no verification and its refresh tokens do not expire after 7 days; an *External* app in *Testing*
  loses its refresh token after 7 days (the plugin then asks to reconnect).
- Mail I/O no longer depends on the gateway's MCP session, a hosted MCP server's tool set or Hermes passing
  tool schemas; the companion stays the fallback for other mail servers and the AI half.

## Not now

- **Push instead of polling** (`users.watch` with Cloud Pub/Sub): needs a public endpoint or a pull
  subscriber and a Cloud project with Pub/Sub; the history poll every minute is cheap. A possible successor.
- Per-device scopes for who may connect or approve, signed packages, and a child-process runner for plugins
  (unchanged from ADR 0015 / 0017).

## Addendum (2026-12, Mails 0.4.0)

The `hermes` connector and the companion `hermes-ui-mail` are gone ([ADR 0025](0025-mails-provider-only.md)):
Mails reaches the mailbox only through its own providers (setting `provider`, today `google`), and its AI work
uses the new generic capability `hermes.llm` (the gateway's tool-less `llm.oneshot`) instead of companion RPCs.
Everything in this record about `net:<host>`, `oauth`, `when` and the Gmail sync stays as written.
