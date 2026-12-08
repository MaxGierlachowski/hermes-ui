// Settings that change at runtime from the app (Settings → Hermes), unlike the start-up configuration in
// config.mjs: default models per kind of work, the limits of Hermes' own posts in the Chat tab
// (src/proactive.mjs) and the cleanup service (src/cleanup.mjs). Lives in <data-dir>/settings.json.
// normalize() is the one place that knows the shape: unknown keys are dropped, bad values fall back.

import fs from 'node:fs';
import path from 'node:path';

export const LEVELS = ['off', 'critical', 'all'];
const MODEL_KINDS = ['chat', 'automation', 'cleanup'];

export const DEFAULTS = {
  // null = the gateway's default model. chat: new chats from the board and the Chat tab without a pick;
  // automation: runs hermes-ui starts for automations; cleanup: the cleanup service's runs.
  models: { chat: null, automation: null, cleanup: null },
  proactive: {
    budgetPerDay: 5, // posts by Hermes in the Chat tab per day (local time)
    pauseMinutes: 30, // per automation, between two posts
    dedupeDays: 7, // the same fingerprint within this time: a repeat on the existing post, no new one
    quietHours: { from: '22:00', to: '07:00' }, // no push in this window (null = none)
    quietCritical: false, // critical posts stay silent in quiet hours too
    sources: {}, // automation key ("cron:<job>", "webhook:<route>", "notify:<group>") -> 'critical' | 'all'
  },
  cleanup: {
    enabled: false,
    intervalMinutes: 60,
    idleHours: 24, // a card in Waiting this long without activity is looked at
    maxCards: 20, // per run
  },
};

const int = (v, def, min, max) => (Number.isFinite(Number(v)) ? Math.min(max, Math.max(min, Math.round(Number(v)))) : def);
const clock = (v) => (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null);
const str = (v, max = 200) => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : null);

function model(v) {
  const m = str(v?.model);
  const p = str(v?.provider);
  return m && p ? { model: m, provider: p } : null;
}

/** A full, valid settings object from `input` (partial is fine); missing parts come from `base`. */
export function normalize(input = {}, base = DEFAULTS) {
  const models = { ...base.models };
  for (const k of MODEL_KINDS) if (input.models && k in input.models) models[k] = model(input.models[k]);

  const p = { ...base.proactive, ...(input.proactive || {}) };
  const quiet = p.quietHours && clock(p.quietHours.from) && clock(p.quietHours.to) ? { from: p.quietHours.from, to: p.quietHours.to } : null;
  const sources = {};
  for (const [key, level] of Object.entries(p.sources || {})) {
    if (str(key, 300) && LEVELS.includes(level) && level !== 'off') sources[key] = level;
  }

  const c = { ...base.cleanup, ...(input.cleanup || {}) };
  return {
    models,
    proactive: {
      budgetPerDay: int(p.budgetPerDay, DEFAULTS.proactive.budgetPerDay, 0, 100),
      pauseMinutes: int(p.pauseMinutes, DEFAULTS.proactive.pauseMinutes, 0, 24 * 60),
      dedupeDays: int(p.dedupeDays, DEFAULTS.proactive.dedupeDays, 0, 365),
      quietHours: quiet,
      quietCritical: !!p.quietCritical,
      sources,
    },
    cleanup: {
      enabled: !!c.enabled,
      intervalMinutes: int(c.intervalMinutes, DEFAULTS.cleanup.intervalMinutes, 15, 24 * 60),
      idleHours: int(c.idleHours, DEFAULTS.cleanup.idleHours, 1, 24 * 30),
      maxCards: int(c.maxCards, DEFAULTS.cleanup.maxCards, 1, 100),
    },
  };
}

/** Whether `date` (local time) falls into quiet hours `{ from, to }`; the window may cross midnight. */
export function inQuietHours(quiet, date = new Date()) {
  if (!quiet) return false;
  const min = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
  const now = date.getHours() * 60 + date.getMinutes();
  const from = min(quiet.from);
  const to = min(quiet.to);
  return from <= to ? now >= from && now < to : now >= from || now < to;
}

export class Settings {
  constructor(dir, { onChange = () => {} } = {}) {
    this.file = path.join(dir, 'settings.json');
    this.onChange = onChange;
    fs.mkdirSync(dir, { recursive: true });
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* first start */ }
    this.data = normalize(saved);
  }

  get models() { return this.data.models; }
  get proactive() { return this.data.proactive; }
  get cleanup() { return this.data.cleanup; }

  /** Merges a partial change (PUT /api/settings) and saves; returns the full settings. */
  update(patch) {
    this.data = normalize(patch, this.data);
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
    this.onChange(this.data);
    return this.data;
  }
}
