// Usage limits: something a chat waits for (one of its Paseo agents, or Hermes' own model credentials) hit
// its session/usage limit. The chat is not done and does not need the user. The card shows one general
// indicator, "Limit reached" (with "free from HH:MM" when the reset is known), and stays in Doing while
// the work is blocked (docs/features.md "Usage limits", docs/decisions/0021-limit-blocks-until-work-goes-on.md).
//
//   limited   blocked: the limited agent (or Hermes' last turn) has nobody who took over, and the account
//             it would continue on is not free yet
//   resuming  the account is free again: the work is being continued (once per limit, by the server) and
//             the indicator goes away as soon as it runs; if it does not start, after `resumeTimeout`
//
// It ends by itself when the work goes on: the agent runs again, a successor (labels.predecessor) or a
// later agent of the chat took over, Hermes' next turn starts or ends without a limit. No target account
// is ever promised: only the account the work actually continues on decides.
// Pure: no I/O here; the caller passes agents, pools and the clock.

/** Text of a usage/session limit (not a context-window or output-token limit). */
const LIMIT_HIT = /\b(?:usage|session|weekly|daily|monthly|hourly|\d+-hour|opus|sonnet|plan|account|rate)\s+limit\b|\blimit\s+(?:reached|hit|exceeded)\b|\bhit\s+(?:your|the)\s+(?:\w+\s+)?limit\b|\bout of (?:extra )?usage\b|\brate[_ -]?limit(?:ed|_error)?\b|\bquota\b|\b429\b|too many requests|\bresets?\s+(?:at\s+|on\s+|in\s+)?\d/i;
const NOT_LIMIT = /context (?:window|length|limit)|max(?:imum)?[_ ]tokens|output token|prompt is too long|file size limit|line limit/i;

export const isLimitText = (text) => {
  const s = String(text || '');
  return !!s && LIMIT_HIT.test(s) && !NOT_LIMIT.test(s);
};

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };

/** Offset of an IANA zone at a UTC instant, in ms (local = utc + offset). Unknown zone: null. */
export function zoneOffset(ms, zone) {
  try {
    const f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
  } catch { return null; }
}

/** UTC ms of a wall-clock time in a zone (DST aware: the offset is checked at the result). */
function zonedToUtc(y, mo, d, h, mi, zone) {
  const wall = Date.UTC(y, mo, d, h, mi);
  if (!zone) return new Date(y, mo, d, h, mi).getTime(); // the server's local zone
  let off = zoneOffset(wall, zone);
  if (off == null) return new Date(y, mo, d, h, mi).getTime();
  const guess = wall - off;
  const off2 = zoneOffset(guess, zone);
  return off2 != null && off2 !== off ? wall - off2 : guess;
}

/** Calendar date (y, m, d) of an instant in a zone. */
function zonedDate(ms, zone) {
  const off = zone ? zoneOffset(ms, zone) : -new Date(ms).getTimezoneOffset() * 60000;
  const d = new Date(ms + (off ?? 0));
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate() };
}

/**
 * The reset time a limit message names, as unix seconds, or null.
 *   "resets 3pm (Europe/Vienna)", "resets 3:30pm", "resets at 15:00", "resets Dec 2, 9am (Europe/Berlin)",
 *   "resets 2026-12-02T09:00:00Z", "resets in 2h 30m", "try again in 45 minutes", "limit reached|1764600000"
 * A time without a date is the next such time after `now`; without a zone, the server's local zone.
 * @param {string} text
 * @param {{ now?: number, zone?: string }} [o]  now in unix seconds; zone: fallback IANA zone
 */
export function parseReset(text, { now = Date.now() / 1000, zone } = {}) {
  const s = String(text || '');
  if (!s) return null;
  // Claude Code's older format: "Claude AI usage limit reached|<epoch seconds>".
  const epoch = s.match(/limit reached\|(\d{10})\b/i);
  if (epoch) return Number(epoch[1]);
  const iso = s.match(/\b(?:resets?|reset(?:s|ting)? at|until|retry after)\s*(?:at|on)?\s*(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)/i);
  if (iso) {
    const ms = Date.parse(/Z|[+-]\d{2}:?\d{2}$/.test(iso[1]) ? iso[1].replace(' ', 'T') : `${iso[1].replace(' ', 'T')}Z`);
    if (!Number.isNaN(ms)) return Math.floor(ms / 1000);
  }
  const rel = s.match(/\b(?:resets?|try again|retry|available)\s+in\s+((?:\d+\s*(?:d|days?|h|hrs?|hours?|m|mins?|minutes?)\s*,?\s*(?:and\s+)?)+)/i);
  if (rel) {
    let secs = 0;
    for (const [, n, u] of rel[1].matchAll(/(\d+)\s*(d|h|m)/gi)) secs += Number(n) * ({ d: 86400, h: 3600, m: 60 }[u.toLowerCase()]);
    if (secs) return Math.floor(now + secs);
  }
  const m = s.match(/\bresets?\s+(?:at\s+|on\s+)?(?:([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?:\s*\(([A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*)\))?/i);
  if (!m) return null;
  const [, monName, dayStr, hStr, minStr, ampm, zoneName] = m;
  let h = Number(hStr);
  const mi = Number(minStr || 0);
  if (!ampm && !minStr) return null; // "resets 3" alone is not a time
  if (ampm) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (ampm.toLowerCase() === 'pm' ? 12 : 0);
  }
  if (h > 23 || mi > 59) return null;
  const z = zoneName && zoneOffset(0, zoneName) != null ? zoneName : zone && zoneOffset(0, zone) != null ? zone : undefined;
  const nowMs = now * 1000;
  const today = zonedDate(nowMs, z);
  if (monName) {
    const mo = MONTHS[monName.toLowerCase().slice(0, 4)] ?? MONTHS[monName.toLowerCase().slice(0, 3)];
    if (mo == null) return null;
    let at = zonedToUtc(today.y, mo, Number(dayStr), h, mi, z);
    if (at < nowMs - 2 * 86400000) at = zonedToUtc(today.y + 1, mo, Number(dayStr), h, mi, z); // "Jan 2" seen in December
    return Math.floor(at / 1000);
  }
  let at = zonedToUtc(today.y, today.mo, today.d, h, mi, z);
  if (at <= nowMs) at = zonedToUtc(today.y, today.mo, today.d + 1, h, mi, z);
  return Math.floor(at / 1000);
}

/** The limit an agent hit, or null: { at, resetAt, text } (at = when, unix seconds). */
export function agentLimit(a, { now = Date.now() / 1000, zone, extraText } = {}) {
  if (!a || (a.provider === 'hermes' && a.kind === 'process')) return null;
  const text = [a.lastError, extraText].filter(Boolean).find(isLimitText);
  if (!text) return null;
  // Only an agent that stopped: error (or needs-attention because of the error), or archived with the error.
  if (['running', 'background', 'finished', 'idle'].includes(a.state)) return null;
  // A lastError that outlived a later good turn (Paseo status no longer "error") is history.
  if (!a.archived && a.state !== 'archived' && a.status && !['error', 'closed'].includes(a.status)) return null;
  const at = toSecs(a.updatedAt) ?? now;
  return { at, resetAt: parseReset(text, { now: at, zone }), text: limitSentence(text) };
}

const toSecs = (v) => {
  if (v == null) return null;
  if (typeof v === 'number') return v > 1e12 ? Math.floor(v / 1000) : v;
  const ms = Date.parse(v);
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
};

/** The sentence of a message that names the limit (nothing else of it is kept or shown). */
export function limitSentence(text) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  const parts = s.split(/(?<=[.!?])\s+|\n/);
  const hit = parts.find((p) => isLimitText(p)) || s;
  return hit.length > 160 ? `${hit.slice(0, 159)}…` : hit;
}

/**
 * Times in seconds. grace: after a reset before the work counts as free (clocks, cached usage);
 * fallbackWait: a limit without a known reset is over after this (Claude's session window);
 * resumeTimeout: how long "resuming" shows (and no second resume is sent) before it gives up;
 * maxAge: older hits are history; poolLag: pool data must be this much newer than the hit to say "free";
 * backoff / maxBackoff: after a continuation of the same agent (or chat) another one waits this long,
 * doubling per continuation within a day, at most maxBackoff (a limit that comes right back is not retried).
 */
export const LIMIT_DEFAULTS = { grace: 2 * 60, fallbackWait: 5 * 3600, resumeTimeout: 10 * 60, maxAge: 7 * 86400, poolLag: 150, backoff: 30 * 60, maxBackoff: 6 * 3600 };

const cfgOf = (opts) => ({ ...LIMIT_DEFAULTS, ...Object.fromEntries(Object.entries(opts || {}).filter(([, v]) => v != null)) });

/**
 * The limit that blocks a card's Paseo work, or null.
 * The newest limited agent the chat started or steers, unless the work went on: a successor (successorOf) of
 * it exists, or an agent of the chat was created after the hit. An archived agent was let go on purpose (by
 * the chat, after its limit event): it blocks only until the chat is active again after the archiving (the
 * gap until a successor) and is never continued.
 * @param {object} o
 * @param {object[]} o.agents  the card's agents (paseo chips with lastError/updatedAt/createdAt/successorOf)
 * @param {number} [o.now]  unix seconds
 * @param {(agentId: string) => string|null} [o.limitTextOf]  limit text at the end of an agent's timeline
 * @param {number} [o.chatActivity]  the chat's last activity (unix s)
 * @returns {null | { source: 'paseo', agentId: string, agentTitle: string, account: string|null, poolAccount: string|null, archived: boolean, since: number, resetAt: number|null, text: string }}
 */
export function paseoBlock({ agents, now = Date.now() / 1000, opts = {}, limitTextOf = () => null, chatActivity = 0 }) {
  const { maxAge } = cfgOf(opts);
  const owned = (agents || []).filter((a) => a.rel !== 'watches' && a.provider !== 'hermes');
  const handled = new Set(owned.map((a) => a.successorOf).filter(Boolean));
  let best = null;
  for (const a of owned) {
    if (handled.has(a.id)) continue;
    const lim = agentLimit(a, { now, zone: opts.zone, extraText: limitTextOf(a.id) });
    if (!lim || now - lim.at > maxAge) continue;
    if (!best || lim.at > best.lim.at) best = { a, lim };
  }
  if (!best) return null;
  const { a, lim } = best;
  // Restarted without the label: a newer agent of the chat carries the work on.
  if (owned.some((x) => x.id !== a.id && (toSecs(x.createdAt) ?? 0) > lim.at)) return null;
  const archived = !!a.archived || a.state === 'archived';
  // Archived, and the chat went on after that (it saw the limit and let the agent go): nothing is open.
  const archivedAt = toSecs(a.archivedAt);
  if (archived && (!archivedAt || (chatActivity && chatActivity > archivedAt))) return null;
  return { source: 'paseo', agentId: a.id, agentTitle: a.title || a.id.slice(0, 8), account: a.account || null, poolAccount: a.poolAccount || null, archived, since: lim.at, resetAt: lim.resetAt, text: lim.text };
}

/** The block of Hermes' own chat from its last turn's limit (hermesLimit, stored), or null while a turn runs. */
export function hermesBlock(lim, { now = Date.now() / 1000, running = false, opts = {} } = {}) {
  if (!lim || running || now - lim.at > cfgOf(opts).maxAge) return null;
  return { source: 'hermes', agentId: null, agentTitle: 'Hermes', account: null, archived: false, since: lim.at, resetAt: lim.resetAt ?? null, text: lim.text, provider: lim.provider || null };
}

/** Free once the reset (+ grace) passed, or, with no reset known, after fallbackWait. */
function byTime(block, now, o) {
  const at = block.resetAt ? block.resetAt + o.grace : block.since + o.fallbackWait;
  return now >= at ? { recovered: true, resetAt: null } : { recovered: false, resetAt: block.resetAt ?? null };
}

const norm = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
/** The pool entry of an account ref: its id, label, or a short form of either ("bot-02" for "claude-bot-02"). */
export function findAccount(pool, ...refs) {
  for (const ref of refs.map(norm).filter(Boolean)) {
    const hit = pool.find((x) => norm(x.id) === ref || norm(x.label) === ref)
      || pool.find((x) => norm(x.id).endsWith(ref) || norm(x.label).endsWith(ref));
    if (hit) return hit;
  }
  return null;
}

/**
 * Whether a Paseo block is over by the agent's own account (paseo-multi-account keeps an agent on the
 * account it was assigned; other free accounts do not help it). The reset the limit message names always
 * counts: never free before it. The pool adds the account's own reset, and says "free" for a message
 * without a reset only when read well after the hit (`poolAt`; the usage is cached). Without either, the
 * fallback wait.
 * @returns {{ recovered: boolean, resetAt: number|null }}  resetAt: when that account is free (unknown: null)
 */
export function paseoRecovery(block, pool, { now = Date.now() / 1000, poolAt = 0, opts = {} } = {}) {
  const o = cfgOf(opts);
  const list = Array.isArray(pool) && pool.length ? pool : [];
  const own = findAccount(list, block.poolAccount, block.account);
  const ownReset = own?.usable !== false && own?.limited ? own.resetAt : null;
  const msgReset = block.resetAt && block.resetAt + o.grace > now ? block.resetAt : null;
  const until = Math.max(msgReset || 0, ownReset || 0) || null;
  if (until) return { recovered: now >= until + o.grace, resetAt: until };
  if (own?.usable !== false && own?.limited) return byTime(block, now, o); // limited, no reset known
  if (block.resetAt) return { recovered: true, resetAt: null }; // the named reset is over
  if (own && own.usable !== false && poolAt >= block.since + o.poolLag) return { recovered: true, resetAt: null };
  return byTime(block, now, o);
}

/**
 * Hermes' credential pool for one provider from ~/.hermes/auth.json (credential_pool), status fields only:
 * [{ label, status: 'ok'|'exhausted'|'dead', until }]. Hermes clears an exhausted credential lazily (on its
 * next pick), so `until` is computed here the way Hermes does: last_error_reset_at, else last_status_at +
 * ttl. Nothing else of the file is read or kept.
 */
export function hermesPoolFromAuth(doc, provider, { ttl = 3600 } = {}) {
  const pools = doc?.credential_pool;
  if (!pools || typeof pools !== 'object') return null;
  const names = provider && Array.isArray(pools[provider]) ? [provider] : Object.keys(pools).filter((k) => Array.isArray(pools[k]));
  const out = [];
  for (const name of names) {
    for (const c of pools[name]) {
      if (!c || typeof c !== 'object') continue;
      const status = c.last_status === 'exhausted' || c.last_status === 'dead' ? c.last_status : 'ok';
      const until = status === 'exhausted' ? (Number(c.last_error_reset_at) || (Number(c.last_status_at) ? Number(c.last_status_at) + ttl : null)) : null;
      out.push({ provider: name, label: String(c.label || ''), status, until, clearedAt: Number(c.status_cleared_at) || null });
    }
  }
  return out;
}

/**
 * Whether Hermes' block is over: a credential that was exhausted is due again, or the pool was reset by
 * hand after the hit (`hermes auth reset`). Without exhausted credentials in the file (a model cooldown,
 * an upstream limit), by the reset time Hermes named.
 */
export function hermesRecovery(block, creds, { now = Date.now() / 1000, opts = {} } = {}) {
  const o = cfgOf(opts);
  const list = Array.isArray(creds) ? creds.filter((c) => c.status !== 'dead') : [];
  if (list.some((c) => c.clearedAt && c.clearedAt > block.since)) return { recovered: true, resetAt: null };
  const out = list.filter((c) => c.status === 'exhausted' && c.until);
  if (!out.length) return byTime(block, now, o);
  const first = Math.min(...out.map((c) => c.until));
  return now >= first + o.grace ? { recovered: true, resetAt: null } : { recovered: false, resetAt: first };
}

/** One resume per limit event: the key of a block (its source, agent or chat, and the time of the hit). */
export const blockKey = (block, sessionId) => `${block.source}:${block.agentId || sessionId}:${Math.floor(block.since)}`;

/**
 * The indicator of a card and whether to continue the work now.
 * @param {object} o
 * @param {object|null} o.block  paseoBlock / hermesBlock
 * @param {{ recovered: boolean, resetAt: number|null }} o.recovery
 * @param {{ at: number, ok?: boolean }|null} [o.resume]  the resume sent for this block (key), if any
 * @param {boolean} [o.canResume]  a way to continue exists (paseo write path / gateway) and is switched on
 * @param {boolean} [o.busy]  the chat itself runs a turn or a wake is on its way: it may take over; wait
 * @param {{ count: number, lastAt: number }|null} [o.previous]  earlier continuations of the same agent/chat (24 h)
 * @returns {{ limit: object|null, resume: boolean }}
 */
export function limitState({ block, recovery, resume = null, previous = null, canResume = true, busy = false, now = Date.now() / 1000, opts = {} }) {
  if (!block) return { limit: null, resume: false };
  const o = cfgOf(opts);
  const view = { source: block.source, agentId: block.agentId, agentTitle: block.agentTitle, account: block.account, since: block.since, text: block.text };
  if (resume?.at) {
    // Sent: "resuming" until the work runs (the block ends) or the timeout; a failed send counts the same,
    // nothing is sent twice for one limit.
    return { limit: now - resume.at < o.resumeTimeout ? { ...view, state: 'resuming', resetAt: null } : null, resume: false };
  }
  // Continued before and limited again: back off (doubling) instead of retrying.
  const wait = previous?.count ? Math.min(o.maxBackoff, o.backoff * 2 ** (previous.count - 1)) : 0;
  const notBefore = previous?.lastAt ? previous.lastAt + wait : 0;
  if (!recovery?.recovered || now < notBefore) {
    const resetAt = Math.max(recovery?.resetAt ?? block.resetAt ?? 0, now < notBefore ? notBefore : 0) || null;
    return { limit: { ...view, state: 'limited', resetAt }, resume: false };
  }
  // Free again: continue now (unless the chat is busy and may do it itself); an archived agent is never
  // continued, nothing to continue with either: gone.
  if (!canResume || block.archived) return { limit: null, resume: false };
  return { limit: { ...view, state: 'resuming', resetAt: null }, resume: !busy };
}

// Codes of Hermes' error surface (tui_gateway contracts: ErrorSurface.code, the failover reason) that
// mean a usage/rate limit. Billing (credits used up) has no reset and stays a plain error.
const HERMES_LIMIT_CODES = new Set(['rate_limit', 'upstream_rate_limit', 'usage_window', 'usage_limit']);

/**
 * The limit a Hermes turn ended with (message.complete payload), or null: { at, resetAt, text, provider }.
 * Hermes rotates within its credential pool and retries inside the turn by itself, so a turn that still
 * ends on a limit means no credential of the pool is free: the chat is blocked until one is.
 */
export function hermesLimit(p, { now = Date.now() / 1000, zone } = {}) {
  if (!p?.error) return null;
  const es = p.error_surface || {};
  const usage = es.usage_limit || null;
  if (!HERMES_LIMIT_CODES.has(es.code) && !usage && !isLimitText(p.error)) return null;
  if (es.code === 'billing') return null;
  const resetAt = Number(es.resets_at) || (usage?.resets_at_ms ? Math.floor(usage.resets_at_ms / 1000) : null) || parseReset(p.error, { now, zone });
  return { at: now, resetAt: resetAt ? Math.floor(resetAt) : null, text: limitSentence(usage?.message || p.error), provider: es.provider || null };
}

/**
 * Hermes waits inside a running turn for a rate limit ("⏳ rate limited — resets in 12m, retrying in 60s
 * (attempt 1/3)", a thinking.delta / status.update line): { at, resetAt, text }, or null.
 */
export function hermesRetryLimit(text, { now = Date.now() / 1000, zone } = {}) {
  const s = String(text || '');
  if (!/rate[ -]?limited|usage limit|limit reached/i.test(s) || !isLimitText(s)) return null;
  const reset = s.match(/resets?\s+in\s+([^,;()]+)/i);
  return { at: now, resetAt: parseReset(reset ? `resets in ${reset[1]}` : s, { now, zone }), text: limitSentence(s.replace(/^[^\p{L}\d]+/u, '')) };
}

/**
 * The account pool from `paseo-claude-accounts list --usage` (paseo-multi-account): per account whether
 * it is limited now (a usage window at 100 %) and when it is free again (the latest reset among its full
 * windows). Accounts whose login does not work count as not usable (neither free nor a reset to wait for).
 * @returns {{ id: string, label: string, active: boolean, usable: boolean, limited: boolean, resetAt: number|null }[]}
 */
export function poolFromList(json, { now = Date.now() / 1000 } = {}) {
  const out = [];
  for (const a of json?.accounts || []) {
    if (!a?.id) continue;
    const u = a.usage;
    const usable = !u || u.status === 'available';
    const full = (u?.windows || []).filter((w) => typeof w.usedPct === 'number' && w.usedPct >= 100);
    const resets = full.map((w) => toSecs(w.resetsAt)).filter((x) => x != null && x > now);
    // A full window whose reset has passed is free again (the cached usage is up to 2 minutes old).
    const limited = full.length > 0 && (resets.length > 0 || full.some((w) => !w.resetsAt));
    out.push({ id: a.id, label: a.label || a.id, active: !!a.active, usable, limited: usable && limited, resetAt: resets.length ? Math.max(...resets) : null });
  }
  return out;
}
