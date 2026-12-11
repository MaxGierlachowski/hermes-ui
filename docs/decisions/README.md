# Decision records

Short records of decisions that shaped Hermes UI. Each one has the same parts: Context, Decision,
Consequences, Alternatives considered. A record is not edited when a decision changes; a new record
supersedes it and says so.

| # | Decision | Status |
|---|---|---|
| [0001](0001-iroh-instead-of-tunnels.md) | iroh for remote access instead of tunnels | Accepted |
| [0002](0002-paseo-integration-read-only.md) | Paseo integration is read-only (except answering permissions) | Accepted |
| [0003](0003-native-app-expo-with-native-iroh.md) | Native mobile app with Expo and a native iroh client (UniFFI) | Accepted |
| [0004](0004-tauri-option.md) | Tauri 2 as an option for desktop or a universal app | Open (see 0012) |
| [0005](0005-headless-backend-standalone-ui.md) | Headless backend and a standalone static UI | Accepted (UI: see 0023) |
| [0006](0006-hermes-gateway-websocket.md) | Talk to Hermes through the gateway WebSocket, read `state.db` read-only | Accepted |
| [0007](0007-done-only-by-user.md) | Only the user moves interactive chats to Done | Accepted |
| [0008](0008-background-delivery-keepalive-and-fcm.md) | Android background delivery: keep-alive service plus optional FCM | Accepted |
| [0009](0009-offline-cache-swr.md) | Stale-while-revalidate cache in the mobile app | Accepted |
| [0010](0010-inbox-done-rule.md) | A chat is done only when its own Paseo agents are done too | Accepted |
| [0011](0011-touch-sizing-desktop-unchanged.md) | Touch sizing inside the base components, desktop pixel-identical | Accepted |
| [0012](0012-universal-app.md) | One codebase for phone, web and desktop (spike result, measurements, parity) | Accepted (see 0023) |
| [0013](0013-hermes-child-agents.md) | Hermes' own subagents and terminal `hermes chat` runs shown like Paseo agents | Proposed |
| [0014](0014-automations-in-the-inbox.md) | Cron runs, webhook runs and script messages in the inbox | Accepted |
| [0015](0015-plugin-host.md) | Plugins: bundled backend modules, declarative views, capabilities and approvals | Accepted |
| [0016](0016-library-skills-and-mcp-servers.md) | Skills and MCP servers of Hermes and Paseo's agents managed in one place | Proposed |
| [0017](0017-installing-plugins-and-settings-layout.md) | Installing plugins from a ZIP or a URL; Settings inside the app shell | Proposed |
| [0018](0018-background-tasks-keep-agents-busy.md) | A Paseo agent with running background tasks counts as busy | Accepted |
| [0019](0019-doing-until-nothing-is-pending.md) | A chat stays in Doing until nothing of its work is pending | Accepted |
| [0020](0020-other-profiles-on-the-board.md) | Other Hermes profiles show on the card of the chat that started their work | Accepted |
| [0021](0021-limit-blocks-until-work-goes-on.md) | A usage limit blocks a chat until its work goes on; Hermes UI continues it once | Accepted |
| [0022](0022-chat-tab-apart-from-the-board.md) | The Chat tab: one session per message, apart from the board | Accepted |
| [0023](0023-web-app-is-the-expo-export.md) | The web app is the Expo export; `web/` removed; development on `main` | Accepted |
| [0024](0024-plugins-with-network-and-oauth.md) | Plugins with network and OAuth capabilities (`net:<host>`, `oauth`); Mails' own Gmail connection | Accepted |
| [0025](0025-mails-provider-only.md) | Mails only through its own mail providers, no MCP / companion; AI through `hermes.llm` (`llm.oneshot`) | Accepted |

## Adding a record

1. Copy the structure of an existing record into `NNNN-short-title.md` with the next free number.
2. Set the status: Proposed, Accepted, Open, or Superseded by NNNN.
3. Add a row to the table above.

See also: [architecture.md](../architecture.md), [security.md](../security.md).
