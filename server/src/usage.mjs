// Claude usage of every account Hermes UI knows, for the ⓘ overview in the header:
//   paseo   the accounts of paseo-multi-account (`paseo-claude-accounts list --usage`, src/accounts.mjs).
//   hermes  the Claude OAuth credentials in Hermes' credential pools (`<home>/auth.json`
//           `credential_pool.anthropic`), asked at Anthropic's usage endpoint like Hermes' own /usage.
// A token is only put into that one request: never returned, logged or kept. An expired token is not
// refreshed here (that would rotate Hermes' refresh token); Hermes renews it the next time it uses it.
import fs from 'node:fs';
import path from 'node:path';

const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const WINDOWS = { five_hour: 'session', seven_day: 'week', weekly: 'week', seven_day_opus: 'opus', seven_day_sonnet: 'sonnet' };
const pct = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : null);

/** Anthropic's usage payload → windows ({ id, kind, usedPct, resetsAt }); missing windows are left out. */
export function oauthWindows(payload) {
  return Object.keys(WINDOWS).filter((id) => payload?.[id]).map((id) => ({
    id, kind: WINDOWS[id], usedPct: pct(payload[id].utilization), resetsAt: payload[id].resets_at || null,
  }));
}

/** paseo-claude-accounts' list → accounts. */
export function paseoAccounts(list) {
  return (list?.accounts || []).filter((a) => a?.id).map((a) => ({
    key: `paseo:${a.id}`, source: 'paseo', label: a.label || a.id, active: !!a.active,
    windows: (a.usage?.windows || []).map((w) => ({ id: w.id, kind: WINDOWS[w.id] || null, label: w.label || w.id, usedPct: pct(w.usedPct), resetsAt: w.resetsAt || null })),
    ...(a.usage && a.usage.status !== 'available' ? { error: a.usage.status || 'unavailable' } : {}),
  }));
}

/** The Claude OAuth credentials of one Hermes home: [{ id, label, token, expired }]. */
export function hermesClaudeCreds(home, now = Date.now()) {
  let doc;
  try { doc = JSON.parse(fs.readFileSync(path.join(home, 'auth.json'), 'utf8')); } catch { return []; }
  const list = doc?.credential_pool?.anthropic;
  if (!Array.isArray(list)) return [];
  return list
    .filter((c) => typeof c?.access_token === 'string' && (c.auth_type === 'oauth' || c.access_token.startsWith('sk-ant-oat')))
    .map((c) => ({ id: c.id, label: c.label || c.id || 'Claude', token: c.access_token, expired: Number(c.expires_at_ms) > 0 && Number(c.expires_at_ms) < now }));
}

export class Usage {
  /** homes(): [{ profile, home }] to look for Hermes credentials in. */
  constructor({ accounts, homes, fetch = globalThis.fetch, ttl = 120_000 }) {
    Object.assign(this, { accounts, homes, fetch, ttl });
    this.cache = new Map(); // account key → { at, windows, error }
  }

  async report({ fresh = false } = {}) {
    const [list, hermes] = await Promise.all([this.accounts?.usage(fresh ? 0 : 60_000).catch(() => null), this.#hermes(fresh)]);
    return { paseo: !!this.accounts?.enabled, accounts: [...paseoAccounts(list), ...hermes] };
  }

  async #hermes(fresh) {
    const seen = new Set(); // the same login in several profiles counts once
    const creds = [];
    for (const { profile, home } of this.homes()) {
      for (const c of hermesClaudeCreds(home)) {
        if (seen.has(c.token)) continue;
        seen.add(c.token);
        creds.push({ ...c, profile });
      }
    }
    return Promise.all(creds.map(async (c) => {
      const key = `hermes:${c.profile}:${c.id}`;
      const u = c.expired ? { windows: [], error: 'expired' } : await this.#ask(key, c.token, fresh);
      return { key, source: 'hermes', label: c.label, profile: c.profile, windows: u.windows, ...(u.error ? { error: u.error } : {}) };
    }));
  }

  async #ask(key, token, fresh) {
    const hit = this.cache.get(key);
    if (hit && !fresh && Date.now() - hit.at < this.ttl) return hit;
    let out;
    try {
      const res = await this.fetch(USAGE_URL, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'anthropic-beta': 'oauth-2025-04-20' },
        signal: AbortSignal.timeout(15_000),
      });
      out = res.ok ? { windows: oauthWindows(await res.json()) } : { windows: [], error: res.status === 401 ? 'expired' : `http ${res.status}` };
    } catch { out = { windows: [], error: 'unreachable' }; }
    this.cache.set(key, { ...out, at: Date.now() });
    return out;
  }
}
