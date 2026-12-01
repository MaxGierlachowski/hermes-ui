// Usage limits: an agent (a Paseo agent on one Claude account, or Hermes' own model credentials) hit its
// session/usage limit. The chat is not done and does not need the user: someone (an orchestrator, a cron,
// the user) restarts the work on another account, or after the earliest reset. Until then the card stays
// in Doing with an indicator (docs/features.md "Usage limits").
//
//   switching  limit hit, another account is free: a successor takes over soon (target account if known)
//   waiting    limit hit, every account is limited: the next one is free at `resetAt`
//
// Ends when a successor (labels.predecessor) is at work, or when the window is over: `switchTimeout` after
// the hit for switching, `resetAt + grace` for waiting. After that the agent is a plain error again.
// Pure: no I/O here; the caller passes agents, accounts and the clock.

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

export const LIMIT_DEFAULTS = { switchTimeout: 15 * 60, grace: 10 * 60 };

/**
 * The usage-limit state of a card, or null.
 * @param {object} o
 * @param {object[]} o.agents  the card's agents (paseo chips with lastError/updatedAt/successorOf; archived ones too)
 * @param {{ id: string, label?: string, limited: boolean, resetAt: number|null, active?: boolean, usable?: boolean }[]|null} [o.accounts]
 *   the account pool (null: unknown). limited: no session left now; resetAt: when it is free again.
 * @param {number} [o.now]  unix seconds
 * @param {{ switchTimeout?: number, grace?: number, zone?: string }} [o.opts]
 * @param {(agentId: string) => string|null} [o.limitTextOf]  limit text found in an agent's timeline
 * @returns {null | { state: 'switching'|'waiting', agentId: string, agentTitle: string, account: string|null, target: string|null, since: number, resetAt: number|null, until: number, text: string }}
 */
export function cardLimit({ agents, accounts = null, now = Date.now() / 1000, opts = {}, limitTextOf = () => null }) {
  const { switchTimeout, grace } = { ...LIMIT_DEFAULTS, ...opts };
  const owned = (agents || []).filter((a) => a.rel !== 'watches');
  // Agents a successor took over from: the switch happened (if the successor hits a limit too, its own
  // limit counts from then on).
  const handled = new Set(owned.map((a) => a.successorOf).filter(Boolean));
  let best = null;
  for (const a of owned) {
    if (handled.has(a.id)) continue;
    const lim = agentLimit(a, { now, zone: opts.zone, extraText: limitTextOf(a.id) });
    if (!lim) continue;
    if (!best || lim.at > best.lim.at) best = { a, lim };
  }
  if (!best) return null;
  const { a, lim } = best;
  const pool = Array.isArray(accounts) ? accounts : null;
  const others = pool ? pool.filter((x) => x.id !== a.account && x.label !== a.account && x.usable !== false) : [];
  const free = others.filter((x) => !x.limited);
  // Earliest reset among the pool (the agent's own account included), else what the message says.
  const resets = pool ? pool.filter((x) => x.limited && x.resetAt).map((x) => x.resetAt) : [];
  const nextFree = resets.length ? Math.min(...resets) : lim.resetAt;
  const base = { agentId: a.id, agentTitle: a.title || a.id.slice(0, 8), account: a.account || null, since: lim.at, text: lim.text };
  if (pool?.length && !free.length) {
    // An old hit (its own reset long over, or older than a week) is history, not a wait.
    if ((lim.resetAt && now >= lim.resetAt + grace) || now - lim.at > 7 * 86400) return null;
    const until = (nextFree ?? lim.at + switchTimeout) + grace;
    return now < until ? { ...base, state: 'waiting', target: null, resetAt: nextFree ?? null, until } : null;
  }
  if (now < lim.at + switchTimeout) {
    const target = free.find((x) => x.active)?.label || free[0]?.label || free[0]?.id || null;
    return { ...base, state: 'switching', target, resetAt: nextFree ?? null, until: lim.at + switchTimeout };
  }
  // Switch window over and no successor: if the message names a reset still ahead, nobody was free after
  // all (or no account data): waiting until then. Otherwise a plain error.
  if (!pool && lim.resetAt && now < lim.resetAt + grace) return { ...base, state: 'waiting', target: null, resetAt: lim.resetAt, until: lim.resetAt + grace };
  return null;
}

// Codes of Hermes' error surface (tui_gateway contracts: ErrorSurface.code, the failover reason) that
// mean a usage/rate limit. Billing (credits used up) has no reset and stays a plain error.
const HERMES_LIMIT_CODES = new Set(['rate_limit', 'usage_window', 'usage_limit']);

/**
 * The limit a Hermes turn ended with (message.complete payload), or null: { at, resetAt, text }.
 * Hermes rotates within its credential pool by itself, so a turn that still ends on a limit means no
 * credential of the pool is free: the chat waits for the reset.
 */
export function hermesLimit(p, { now = Date.now() / 1000, zone } = {}) {
  if (!p?.error) return null;
  const es = p.error_surface || {};
  const usage = es.usage_limit || null;
  if (!HERMES_LIMIT_CODES.has(es.code) && !usage && !isLimitText(p.error)) return null;
  if (es.code === 'billing') return null;
  const resetAt = Number(es.resets_at) || (usage?.resets_at_ms ? Math.floor(usage.resets_at_ms / 1000) : null) || parseReset(p.error, { now, zone });
  return { at: now, resetAt: resetAt || null, text: limitSentence(usage?.message || p.error) };
}

/** The card limit of Hermes' own chat from its last turn's limit (hermesLimit), or null. */
export function hermesCardLimit(lim, { now = Date.now() / 1000, running = false, opts = {} } = {}) {
  if (!lim || running) return null;
  const { switchTimeout, grace } = { ...LIMIT_DEFAULTS, ...opts };
  const until = (lim.resetAt ?? lim.at + switchTimeout) + grace;
  if (now >= until) return null;
  return { state: 'waiting', source: 'hermes', agentId: null, agentTitle: 'Hermes', account: null, target: null, since: lim.at, resetAt: lim.resetAt, until, text: lim.text };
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
