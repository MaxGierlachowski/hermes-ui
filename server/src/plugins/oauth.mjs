// OAuth 2.0 for plugins with the `oauth` capability (ADR 0024): the authorization-code flow with PKCE (S256)
// and a one-time `state`, the redirect to the backend's own loopback address, the tokens kept by the host
// (never handed to clients), refresh before expiry and after a 401, `invalid_grant` → reconnect, disconnect
// with revocation. No Node imports, like core.mjs: the host wires the network, the token file, randomness
// and hashing in; the app's demo mode wires fakes.

// A started flow waits this long for its redirect.
export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
// An access token this close to its expiry is refreshed before use.
const REFRESH_EARLY_MS = 60_000;
const RESERVED_PARAMS = new Set(['client_id', 'redirect_uri', 'response_type', 'scope', 'state', 'code_challenge', 'code_challenge_method']);
const HOST_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;

const fail = (message, status = 400, extra) => Object.assign(new Error(message), { status, ...(extra ? { extra } : {}) });

/** The host of an https URL, or null. */
export function httpsHost(u) {
  try {
    const url = new URL(String(u));
    return url.protocol === 'https:' && HOST_RE.test(url.hostname) && !url.username && !url.password ? url.hostname : null;
  } catch { return null; }
}
export const isHost = (h) => HOST_RE.test(String(h || ''));

/** Problems with a manifest's `oauth` block (empty = fine); `settings` and `capabilities` are the manifest's. */
export function validateOAuth(o, { settings = [], capabilities = [] } = {}) {
  const errors = [];
  if (!o || typeof o !== 'object' || Array.isArray(o)) return ['oauth must be an object'];
  if (typeof o.provider !== 'string' || !o.provider.trim() || o.provider.length > 40) errors.push('oauth.provider is required (at most 40 characters)');
  if (!httpsHost(o.authorizeUrl)) errors.push('oauth.authorizeUrl must be an https URL');
  const net = new Set(capabilities.filter((c) => String(c).startsWith('net:')).map((c) => c.slice(4)));
  for (const k of ['tokenUrl', 'revokeUrl', 'accountUrl']) {
    if (o[k] == null && k !== 'tokenUrl') continue;
    const h = httpsHost(o[k]);
    if (!h) errors.push(`oauth.${k} must be an https URL`);
    // The backend talks to these hosts itself: the consent lists them like the plugin's own.
    else if (!net.has(h)) errors.push(`oauth.${k}: its host ${h} must be in the capabilities (net:${h})`);
  }
  if (o.accountUrl != null && (typeof o.accountField !== 'string' || !/^[\w.]{1,80}$/.test(o.accountField))) errors.push('oauth.accountField is required with accountUrl (a field path like emailAddress)');
  if (!Array.isArray(o.scopes) || !o.scopes.length || o.scopes.length > 20 || o.scopes.some((s) => typeof s !== 'string' || !s || s.length > 300 || /\s/.test(s))) errors.push('oauth.scopes must be 1–20 scope strings');
  if (o.pkce != null && o.pkce !== true) errors.push('oauth.pkce cannot be switched off');
  const def = (key) => settings.find((s) => s?.key === key);
  if (def(o.clientIdSetting)?.type !== 'string') errors.push('oauth.clientIdSetting must name a string setting');
  if (o.clientSecretSetting != null && def(o.clientSecretSetting)?.type !== 'secret') errors.push('oauth.clientSecretSetting must name a secret setting');
  if (o.extraParams != null) {
    if (typeof o.extraParams !== 'object' || Array.isArray(o.extraParams)) errors.push('oauth.extraParams must be an object of strings');
    else for (const [k, v] of Object.entries(o.extraParams)) if (typeof v !== 'string' || RESERVED_PARAMS.has(k) || !/^[\w.-]{1,60}$/.test(k)) errors.push(`oauth.extraParams.${k}: not allowed`);
  }
  return errors;
}

const form = (o) => Object.entries(o).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
const pick = (obj, path) => path.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);
const json = (text) => { try { return JSON.parse(text); } catch { return null; } };

/**
 * @param {object} o
 * @param {(url: string, init: object) => Promise<{ status: number, ok: boolean, headers: object, text: string }>} o.http  the host's fetch (https, limits)
 * @param {{ get(id: string): object | null, set(id: string, v: object | null): void }} o.tokens  per plugin, never sent to clients
 * @param {(bytes: number) => string} o.random  base64url
 * @param {(s: string) => Promise<string> | string} o.sha256  base64url of the SHA-256 of s
 * @param {(id: string) => string} o.redirectUri  the backend's own callback URL for a plugin
 * @param {() => number} o.now
 * @param {(level: string, id: string, msg: string) => void} o.log
 */
export function createOAuth({ http, tokens, random, sha256, redirectUri, now, log }) {
  const pending = new Map(); // state -> { plugin, verifier, redirectUri, expiresAt }
  const refreshing = new Map(); // plugin -> Promise<access token>
  const sweep = () => { for (const [s, x] of pending) if (x.expiresAt <= now()) pending.delete(s); };

  /** Client id (a string setting) and secret (a secret setting) of a plugin; `p.cfg(key)` / `p.secret(key)` read them. */
  function client(p) {
    const o = p.manifest.oauth;
    const id = String(p.setting(o.clientIdSetting) || '').trim();
    const secret = o.clientSecretSetting ? p.secret(o.clientSecretSetting) || '' : '';
    return { id, secret };
  }

  async function tokenCall(p, params) {
    const o = p.manifest.oauth;
    const r = await http(o.tokenUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: form(params) });
    const body = json(r.text) || {};
    if (!r.ok || !body.access_token) {
      const code = typeof body.error === 'string' ? body.error : `http_${r.status}`;
      const err = fail(`${o.provider}: ${code}${body.error_description ? ` (${String(body.error_description).slice(0, 200)})` : ''}`, 502);
      err.code = code;
      throw err;
    }
    return body;
  }

  async function account(p, access) {
    const o = p.manifest.oauth;
    if (!o.accountUrl) return null;
    try {
      const r = await http(o.accountUrl, { method: 'GET', headers: { authorization: `Bearer ${access}`, accept: 'application/json' } });
      const v = r.ok ? pick(json(r.text), o.accountField) : null;
      return typeof v === 'string' ? v.slice(0, 200) : null;
    } catch (err) {
      log('warn', p.id, `oauth account: ${err.message}`);
      return null;
    }
  }

  const record = (body, prev) => ({
    access_token: body.access_token,
    refresh_token: body.refresh_token || prev?.refresh_token || null,
    expires_at: Number(body.expires_in) > 0 ? now() + Number(body.expires_in) * 1000 : null,
    scope: typeof body.scope === 'string' ? body.scope : prev?.scope || null,
    account: prev?.account ?? null,
    connected_at: prev?.connected_at || now(),
    needs_reconnect: false,
    error: null,
  });

  return {
    /** What a client may see: never a token. */
    status(p) {
      const o = p.manifest.oauth;
      const t = tokens.get(p.id);
      return {
        provider: o.provider,
        scopes: [...o.scopes],
        clientConfigured: !!client(p).id,
        connected: !!t?.refresh_token || !!(t?.access_token && !t.needs_reconnect),
        account: t?.account || null,
        needsReconnect: !!t?.needs_reconnect,
        error: t?.error || null,
        connectedAt: t?.connected_at || null,
        redirectUri: redirectUri(p.id),
        ...(o.when ? { when: { ...o.when } } : {}),
      };
    },

    /** Step 1: the provider's consent page (the client opens it). */
    async start(p) {
      sweep();
      const o = p.manifest.oauth;
      const c = client(p);
      if (!c.id) throw fail(`Enter the ${o.provider} client ID in the plugin's settings first`, 409);
      const state = random(24);
      const verifier = random(48);
      const challenge = await sha256(verifier);
      const ru = redirectUri(p.id);
      const expiresAt = now() + OAUTH_STATE_TTL_MS;
      for (const [s, x] of pending) if (x.plugin === p.id) pending.delete(s); // one flow per plugin at a time
      pending.set(state, { plugin: p.id, verifier, redirectUri: ru, expiresAt });
      const url = new URL(o.authorizeUrl);
      const params = { ...(o.extraParams || {}), client_id: c.id, redirect_uri: ru, response_type: 'code', scope: o.scopes.join(' '), state, code_challenge: challenge, code_challenge_method: 'S256' };
      for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
      return { url: url.toString(), redirectUri: ru, expiresAt };
    },

    /** The plugin a pending `state` belongs to (null: unknown, used or expired). */
    pluginOf(state) {
      sweep();
      return pending.get(String(state || ''))?.plugin || null;
    },

    /** Step 2: the redirect came back. The state is used up whatever happens next. */
    async finish(p, { code, state, error }) {
      sweep();
      const x = pending.get(String(state || ''));
      if (!x || x.plugin !== p.id) throw fail('unknown, used or expired state: start the connection again', 400);
      pending.delete(String(state));
      const o = p.manifest.oauth;
      if (error) throw fail(`${o.provider} refused the connection: ${String(error).slice(0, 100)}`, 400);
      if (typeof code !== 'string' || !code || code.length > 2000) throw fail('the redirect has no code', 400);
      const c = client(p);
      const body = await tokenCall(p, { grant_type: 'authorization_code', code, redirect_uri: x.redirectUri, client_id: c.id, client_secret: c.secret, code_verifier: x.verifier });
      const prev = tokens.get(p.id);
      const rec = { ...record(body, null), connected_at: now() };
      if (!rec.refresh_token && prev?.refresh_token) rec.refresh_token = prev.refresh_token;
      rec.account = await account(p, rec.access_token);
      tokens.set(p.id, rec);
      log('info', p.id, `connected to ${o.provider}${rec.account ? ` as ${rec.account}` : ''}`);
      return rec.account;
    },

    /**
     * A valid access token (refreshed when it is about to expire, or always with `force`). `invalid_grant`:
     * the grant is gone (revoked, expired, password changed) → tokens dropped, `onReconnect`, error code reconnect.
     */
    async token(p, { force = false, onReconnect } = {}) {
      const o = p.manifest.oauth;
      const t = tokens.get(p.id);
      const missing = () => Object.assign(fail(t?.needs_reconnect ? `Reconnect ${o.provider} in the plugin's settings` : `Not connected to ${o.provider}: connect it in the plugin's settings`, 409), { code: 'reconnect' });
      if (!t || t.needs_reconnect) throw missing();
      if (!force && t.access_token && (!t.expires_at || t.expires_at - REFRESH_EARLY_MS > now())) return t.access_token;
      if (!t.refresh_token) {
        tokens.set(p.id, { ...t, access_token: null, needs_reconnect: true, error: 'expired' });
        onReconnect?.(`Reconnect ${o.provider}: the access expired`);
        throw missing();
      }
      if (refreshing.has(p.id)) return refreshing.get(p.id);
      const run = (async () => {
        const c = client(p);
        try {
          const body = await tokenCall(p, { grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: c.id, client_secret: c.secret });
          const rec = record(body, tokens.get(p.id) || t);
          tokens.set(p.id, rec);
          return rec.access_token;
        } catch (err) {
          if (err.code === 'invalid_grant' || err.code === 'unauthorized_client' || err.code === 'invalid_client') {
            const cur = tokens.get(p.id) || t;
            tokens.set(p.id, { ...cur, access_token: null, refresh_token: null, needs_reconnect: true, error: err.code });
            log('warn', p.id, `${o.provider}: ${err.code}, reconnect needed`);
            onReconnect?.(`Reconnect ${o.provider}: ${err.code === 'invalid_grant' ? 'the access was revoked or has expired' : err.code}`);
            throw Object.assign(fail(`Reconnect ${o.provider} in the plugin's settings (${err.code})`, 409), { code: 'reconnect' });
          }
          throw err;
        } finally {
          refreshing.delete(p.id);
        }
      })();
      refreshing.set(p.id, run);
      return run;
    },

    /** Forgets the tokens; revokes the grant at the provider first when it has a revokeUrl (best effort). */
    async disconnect(p) {
      const o = p.manifest.oauth;
      const t = tokens.get(p.id);
      for (const [s, x] of pending) if (x.plugin === p.id) pending.delete(s);
      tokens.set(p.id, null);
      const tok = t?.refresh_token || t?.access_token;
      if (o.revokeUrl && tok) {
        try {
          const r = await http(o.revokeUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form({ token: tok }) });
          if (!r.ok) log('warn', p.id, `${o.provider}: revoke answered ${r.status}`);
        } catch (err) { log('warn', p.id, `${o.provider}: revoke failed: ${err.message}`); }
      }
      log('info', p.id, `disconnected from ${o.provider}`);
      return true;
    },

    /** A plugin was removed: its pending flows go (its tokens are the host's to delete). */
    forget(id) { for (const [s, x] of pending) if (x.plugin === id) pending.delete(s); refreshing.delete(id); },
  };
}

/** `code` and `state` (or `error`) of a pasted redirect URL ("paste the address from the browser" fallback). */
export function parseRedirect(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch { throw fail('that is not a URL: paste the whole address from the browser', 400); }
  const q = u.searchParams;
  if (!q.get('state')) throw fail('the address has no state: paste the whole address the browser ended up on', 400);
  return { code: q.get('code') || '', state: q.get('state'), error: q.get('error') || '' };
}
