export type Column = 'new' | 'doing' | 'waiting' | 'done'
export const COLUMNS: { id: Column; label: string }[] = [
  { id: 'new', label: 'New Task' },
  { id: 'doing', label: 'Doing' },
  { id: 'waiting', label: 'Waiting' },
  { id: 'done', label: 'Done' },
]

export type PendingPrompt = {
  promptId: string
  kind: 'approval' | 'clarify'
  generation: number | null
  command: string | null
  description: string | null
  question: string | null
  choices: string[]
  multiSelect: boolean
  edit: unknown
  timeoutS: number | null
  at: number
}

// 'background': the agent's turn ended, but its background tasks (subagents, shells, monitors) still run.
export type AgentState = 'running' | 'background' | 'idle' | 'closed' | 'error' | 'needs-attention' | 'finished' | 'archived' | 'unknown'
// provider 'hermes': an agent Hermes started itself (delegate_task subagent, kind 'subagent'; a terminal
// `hermes chat` run, kind 'terminal'; a terminal command in the background, kind 'process'). match says how it was tied to the chat: 'id' / 'goal' / 'order'
// (Hermes' own parent link) or 'prompt' / 'time' (terminal runs: a heuristic, shown as such).
export type AgentProvider = 'paseo' | 'hermes'
export type AgentMatch = 'id' | 'goal' | 'order' | 'prompt' | 'time' | null
// How a Paseo agent is tied to the chat besides its transcript (server/src/agent-links.mjs): a label naming the
// session, the successor of a linked agent (labels.predecessor), or attached by hand. Absent = transcript.
/** How an agent is tied to a chat; `transcript` (the chat's own calls) only in the agents list, not on the chips. */
export type AgentVia = 'transcript' | 'label' | 'successor' | 'manual'
export type PaseoChip = { id: string; title: string | null; state: AgentState; status: string; rel: 'created' | 'steers' | 'watches'; account: string | null; kind: string | null; archived: boolean; pendingCount: number; createdAt?: string | null; updatedAt?: string | null; provider?: AgentProvider; match?: AgentMatch; via?: AgentVia; successorOf?: string | null; predecessorTitle?: string | null; backgroundTasks?: number }
export type PaseoAgent = PaseoChip & {
  known: boolean
  pendingPermissions?: { kind: string; name: string; title: string | null }[]
  attentionReason?: string | null
  lastError?: string | null
  goal?: string | null
  phase?: string | null
  model?: string | null
  cwd?: string | null
  updatedAt?: string | null
  createdAt?: string | null
  deepLink?: string | null
  // What still runs in the background (paseo-mcp >= 0.6); kind agent | shell | monitor | other.
  backgroundTaskList?: { id: string; kind: string; description: string | null; startedAt: string }[]
  // provider 'hermes'
  profile?: string | null
  sessionId?: string | null
  command?: string | null
}
export type PaseoItem = {
  role: 'user' | 'assistant' | 'tool' | 'todo' | 'error' | 'notice'
  text?: string
  ts: number
  toolName?: string
  status?: string
  summary?: string
  level?: string
  images?: string[]
  todos?: { text: string; done: boolean }[]
}

/**
 * Something the chat waits for (one of its Paseo agents, or Hermes' own model credentials) hit a usage
 * limit and nobody carries the work on yet; the card stays in Doing (server src/agent-limit.mjs).
 * limited: blocked, free again at resetAt if known; resuming: free again, the work is being continued.
 * No target account: only the account the work actually continues on counts. Times in unix seconds.
 */
export type SessionLimit = {
  state: 'limited' | 'resuming'
  source: 'paseo' | 'hermes'
  agentId: string | null
  agentTitle: string
  account: string | null
  since: number
  resetAt: number | null
  text: string
}

export type Session = {
  id: string
  title: string
  source: string
  system: boolean
  column: Column
  autoColumn: Column
  override: boolean
  running: boolean
  draft?: boolean
  activity: string
  initialPrompt: string
  createdAt: number
  updatedAt: number
  messageCount: number
  test: boolean
  pending: PendingPrompt[]
  paseo: PaseoChip[]
  paseoNote: string
  limit?: SessionLimit
  /** A Chat-tab session (ADR 0022): never a board card, shown in the Chat tab's feed. */
  quick?: boolean
  /** Drafts only: the model the chat will start with (none = the gateway's default). */
  model?: string
}

/**
 * One entry of the Chat tab's feed (GET /api/quick, SSE `quick`; ADR 0022): a message that started its
 * own Hermes session, and the thread line under it like in Slack (replies, last reply, who wrote).
 */
export type QuickChat = Session & {
  quick: true
  /** author 'hermes': a cron or webhook run Hermes posted itself; the text is its headline. */
  message: { text: string; ts: number; attachments: Attachment[]; outbox?: OutboxState; author?: 'hermes' }
  /** A post by Hermes (server/src/proactive.mjs): how urgent, which automation, how often it came again. */
  post?: { urgency: 'critical' | 'suggestion'; source: string; repeats?: { count: number; lastAt: number; headline: string; sessionId: string } }
  replies: number
  lastReplyAt: number | null
  /** Who wrote in the thread, the latest first (the avatars of the thread line). */
  participants: ('hermes' | 'user')[]
}
/** The Hermes profile the feed belongs to (this backend's HERMES_HOME): "default" → label "Default". */
export type QuickProfile = { id: string; label: string }

// A local file the backend confirmed for this chat (exists, allowed, not on the denylist; see
// docs/security.md "Files in chats"). `key` is the path as the message wrote it (shared/file-refs.ts),
// `url` serves it (preview; `&download=1` as attachment), `text` its first MB as JSON for text previews.
export type FileInfo = { key: string; path: string; name: string; size: number; mtime: number; mime: string; url: string; preview: boolean }

export type Attachment = { kind: 'image'; url: string } | { kind: 'audio'; url: string } | { kind: 'file'; name: string; file?: FileInfo }

// Sent while Hermes works, not in the transcript yet: sending → queued (Hermes' FIFO, next turn) → started →
// gone once it is in the transcript; lost / failed → send again. id null = queued from another client.
export type OutboxState = { id: string | null; status: 'sending' | 'waiting' | 'queued' | 'started' | 'lost' | 'failed'; mode?: string; error?: string }

export type ThreadMessage = {
  id?: number
  // Row key when one transcript row yields several items (a delegate_task call starting several subagents).
  key?: string
  // event: delivered to the session but not typed by the user (webhook, cron, background notices)
  role: 'user' | 'assistant' | 'tool' | 'system' | 'event' | 'paseo'
  text: string
  ts?: number
  toolName?: string
  summary?: string
  live?: boolean
  attachments?: Attachment[]
  /** Local files this message mentions that may be opened (file chips in the text, tool output). */
  files?: FileInfo[]
  event?: { source: string; route?: string; title: string }
  meta?: { kind: 'reply' | 'origin'; text: string }[]
  steer?: boolean
  threadContext?: string
  outbox?: OutboxState
  // Paseo tool call at this point of the chat; live state comes from the session's paseo chips.
  paseo?: { action: 'create' | 'message' | 'archive' | 'permission'; ref: string; agentId: string | null; title?: string | null; account?: string | null; text?: string; provider?: AgentProvider; kind?: string | null }
}

export type RemoteState = {
  mode: string
  status: 'off' | 'starting' | 'online' | 'reconnecting' | 'needs-login' | 'needs-approval' | 'error'
  url: string | null
  loginUrl: string | null
  error: string | null
  /** token = standalone (board token, device cookies); proxy = signed in by a reverse proxy (HERMES_UI_AUTH). */
  auth?: 'token' | 'proxy'
  /** Proxy mode: the proxy's device pairing page (HERMES_UI_PAIRING_URL). */
  pairingUrl?: string | null
  /** The URL prefix the backend is served under (HERMES_UI_BASE_PATH), '' at the root. */
  basePath?: string
  endpointId?: string | null
  relayUrl?: string | null
  uiUrl?: string | null
  connections?: number
}

export type Device = { id: string; name: string; via: string; remote: boolean; irohId?: string | null; createdAt: number; lastSeen: number; expiresAt: number }

export type Upload = { name?: string; type: string; data: string }
/** `model` + `provider` (both or neither) pin a NEW chat's model; omitted, the gateway's default applies. */
export type OutgoingMessage = { text: string; title?: string; test?: boolean; draft?: boolean; model?: string; provider?: string; images: Upload[]; audio: Upload | null }

/** GET /api/models: what the "new chat" picker offers (Hermes' `model.options` of this backend's profile, usable providers only). */
export type ModelChoice = { model: string; provider: string }

/** Settings → Hermes (GET/PUT /api/settings, server/src/settings.mjs). null model = the gateway's default. */
export type HermesSettings = {
  models: { chat: ModelChoice | null; automation: ModelChoice | null; cleanup: ModelChoice | null }
  proactive: {
    budgetPerDay: number
    pauseMinutes: number
    dedupeDays: number
    quietHours: { from: string; to: string } | null
    quietCritical: boolean
    /** Automation key ("cron:<job>", "webhook:<route>", "notify:<group>") -> level; missing = off. */
    sources: Record<string, 'critical' | 'all'>
  }
  cleanup: { enabled: boolean; intervalMinutes: number; idleHours: number; maxCards: number }
}
export type CleanupLogEntry = { at: number; id: string; title: string; kind: 'idle' | 'done-activity' | 'hidden'; action: 'done' | 'waiting' | 'card'; reason: string }
export type SettingsView = {
  settings: HermesSettings
  automations: { key: string; source: string; group: string; lastAt: number | null }[]
  proactive: { postsToday: number }
  cleanup: { enabled: boolean; running: boolean; lastRunAt: number | null; lastResult: { checked: number; answered?: number; changed: number } | null; log: CleanupLogEntry[] }
}
/** `limited`: rate-limited models of the provider -> ISO time they free up (null = unknown). */
export type ModelOptions = { current: { model: string; provider: string | null } | null; providers: { slug: string; name: string; models: string[]; limited?: Record<string, string | null> }[] }

/** A home tab: board, the Chat tab (ADR 0022), inbox, the Skills & MCPs library or a plugin's tab (`plugin:<id>`, shared/plugins.ts). */
export type Tab = 'board' | 'chat' | 'inbox' | 'library' | `plugin:${string}`

export type PaseoPermission = {
  id: string
  kind: string
  name: string
  title: string | null
  description: string | null
  command: string | null
  actions: { id: string; label: string; behavior: 'allow' | 'deny' }[] | null
}

/** Something that needs the user now (derived live by the backend). */
export type OpenItem =
  | { key: string; source: 'hermes'; kind: 'approval' | 'clarify'; sessionId: string; title: string; at: number; prompt: PendingPrompt; quick?: boolean }
  | {
      key: string; source: 'paseo'; kind: 'permission'; sessionId: string | null; title: string | null; at: number
      agent: { id: string; title: string | null; account: string | null; cwd: string | null; deepLink: string | null }
      permission: PaseoPermission
      canRespond: boolean
      quick?: boolean
    }

export type InboxKind = 'approval' | 'clarify' | 'permission' | 'done' | 'error' | 'paseo-done' | 'paseo-error' | 'paseo-limit' | 'automation'

/** Where an inbox entry comes from: chats, agents, or automations (cron runs, webhook runs, `POST /api/notify`, plugins). */
export type InboxSource = 'hermes' | 'paseo' | 'cron' | 'webhook' | 'notify' | 'plugin'
export const AUTOMATION_SOURCES: readonly InboxSource[] = ['cron', 'webhook', 'notify', 'plugin']

/** One entry of the inbox history (backend data/inbox.json). */
export type InboxItem = {
  id: string
  kind: InboxKind
  source: InboxSource
  sessionId: string | null
  title: string | null
  text: string
  at: number
  read: boolean
  agentId?: string
  agentTitle?: string
  /** The entry is about a Chat-tab session (ADR 0022): opening it goes to the Chat tab, not the board. */
  quick?: boolean
  resolution?: { at: number; by: 'ui' | 'elsewhere' | 'cancelled' | 'expired'; choice?: string; answer?: string; decision?: string; device?: string }
  // Automations (kind 'automation', source cron | webhook | notify):
  /** Job name (cron), route name (webhook) or the caller's group (notify); the inbox groups by it. */
  group?: string
  /** ok = a run that reported something (or notify info/warn); error = a failed or blocked run, notify level error. */
  status?: 'ok' | 'error'
  /** notify only: the level the caller sent. */
  level?: 'info' | 'warn' | 'error'
  /** The full report as Markdown (bounded), shown when the entry is expanded. `text` is the one-line preview. */
  body?: string
  /** notify only: a link the caller attached (http/https). */
  link?: string
  /** cron only: the Hermes job id. */
  jobId?: string
  /** The same error again (same group, same text): folded into this entry instead of a new one. */
  repeat?: number
  /** source plugin: the plugin's id, and the item an entry is about (opens `#/plugin:<id>/<item>`). */
  plugin?: string
  pluginItem?: string
}

export type PushSettings = {
  approval: boolean
  done: boolean
  error: boolean
  paseo: boolean
  /** Automations that reported something (cron, webhook). */
  automations: boolean
  /** Automations that failed or were blocked. */
  automationErrors: boolean
  /** Messages sent with `POST /api/notify` / `hermes-ui notify` (level error counts as automationErrors). */
  notify: boolean
  /** Plugins with the push capability (`plugins`). */
  plugins?: boolean
  /** Hermes' own posts in the Chat tab, critical and suggestions (server/src/proactive.mjs). */
  proactive?: boolean
  skipWhenVisible: boolean
  quiet: { enabled: boolean; from: string; to: string }
  tz: string | null
}
