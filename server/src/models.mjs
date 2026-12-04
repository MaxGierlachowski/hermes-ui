// Per-chat model choice for new chats. The list comes from Hermes' own `model.options` (the inventory the
// Hermes desktop picker uses); the pick rides on `session.create` as `model` + `provider`, which the
// gateway validates as a pair. No pick = neither field is sent, so the gateway's default applies.

const text = (value) => (typeof value === 'string' ? value.trim() : '');

/**
 * Models of one provider that are rate-limited right now (`limit` from Hermes' credential pool): model ->
 * ISO time it frees up, or null when Hermes does not know. `account` limits every model of the provider.
 */
function limitedModels(limit, models, now) {
  const active = (at) => !at || !(Date.parse(at) <= now);
  if (limit?.scope === 'account') return active(limit.resets_at) ? Object.fromEntries(models.map((model) => [model, limit.resets_at || null])) : {};
  if (limit?.scope === 'models' && limit.models && typeof limit.models === 'object') {
    return Object.fromEntries(Object.entries(limit.models).filter(([model, at]) => models.includes(model) && active(at)).map(([model, at]) => [model, at || null]));
  }
  return {};
}

/**
 * `model.options` result -> what the "new chat" picker shows: usable providers with their models, and
 * the ones that are rate-limited right now (`limited`, only when there are any). Signed out means
 * `authenticated: false`; the gateway sets it on every row, so a missing flag (older gateway) counts as usable.
 */
export function pickerOptions(result, now = Date.now()) {
  const providers = (Array.isArray(result?.providers) ? result.providers : [])
    .filter((provider) => text(provider?.slug) && provider.authenticated !== false)
    .map((provider) => {
      const unavailable = new Set(provider.unavailable_models || []);
      const models = [...new Set((provider.models || []).map(text).filter((model) => model && !unavailable.has(model)))];
      const limited = limitedModels(provider.limit, models, now);
      return { slug: text(provider.slug), name: text(provider.name) || text(provider.slug), models, ...(Object.keys(limited).length ? { limited } : {}) };
    })
    .filter((provider) => provider.models.length);
  const model = text(result?.model);
  const provider = text(result?.provider);
  return { current: model ? { model, provider: provider || null } : null, providers };
}

/** The `model` + `provider` pair of a create request, or nothing when the request does not carry both. */
export function modelChoice(body) {
  const model = text(body?.model);
  const provider = text(body?.provider);
  return model && provider ? { model, provider } : {};
}

export const MODELS_TTL_MS = 45000;

/**
 * `load` behind a short cache: one answer serves every caller for `ttlMs`, and calls while one is on its
 * way share it. A failed load is not cached (the next call tries again).
 */
export function cachedModelOptions(load, { ttlMs = MODELS_TTL_MS, now = Date.now } = {}) {
  let cache = null; // { at, value } | { pending }
  return async () => {
    if (cache?.pending) return cache.pending;
    if (cache && now() - cache.at < ttlMs) return cache.value;
    const pending = Promise.resolve().then(load);
    cache = { pending };
    try {
      const value = await pending;
      cache = { at: now(), value };
      return value;
    } catch (err) { cache = null; throw err; }
  };
}
