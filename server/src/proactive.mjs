// Hermes posts in the Chat tab by itself: a cron or webhook run whose result matters is moved into the
// feed as it is (the session with the whole analysis), Hermes as the author and a short headline on top.
// Whether a run may post is decided here, whatever the model wants (ADR 0024):
//  1. opt-in per automation (settings.proactive.sources: 'critical' or 'all'; nothing = off),
//  2. the same fingerprint within dedupeDays: a repeat on the existing post instead of a new one,
//  3. a daily budget and a pause per automation between two posts.
// Quiet hours only mute the push; the post itself still lands in the feed. Lives in <data-dir>/proactive.json.

import fs from 'node:fs';
import path from 'node:path';
import { inQuietHours } from './settings.mjs';

export const URGENCIES = ['critical', 'suggestion'];
const KEEP_DAYS = 400;

// A reply that asks for a post: its first line `[chat:critical] Headline` or `[chat:suggestion fp=x] Headline`.
const MARKER_RE = /^\s*\[chat:(critical|suggestion)(?:\s+(?:fp|fingerprint)=([^\]\s]{1,200}))?\]\s*(.+)$/i;

/** `{ urgency, fingerprint, headline }` from a cron or webhook reply that starts with a chat marker, else null. */
export function parseChatMarker(reply) {
  const first = String(reply || '').split('\n').find((l) => l.trim());
  const m = first?.match(MARKER_RE);
  return m ? { urgency: m[1].toLowerCase(), fingerprint: m[2] || null, headline: m[3].trim().slice(0, 200) } : null;
}

/** The reply without its chat marker line (what the inbox shows). */
export const stripChatMarker = (reply) => (parseChatMarker(reply) ? String(reply).replace(/^\s*\[chat:[^\]]*\][^\n]*\n?/i, '') : reply);

export class Proactive {
  constructor(dir, { settings, now = () => Date.now() }) {
    this.file = path.join(dir, 'proactive.json');
    this.settings = settings;
    this.now = now;
    try { this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.data = {}; }
    this.data.posts ||= []; // { at, sessionId, source, urgency, fingerprint }
    this.data.fingerprints ||= {}; // fingerprint -> { sessionId, at, count, lastAt, headline }
  }

  save() {
    const cut = this.now() - KEEP_DAYS * 86400e3;
    this.data.posts = this.data.posts.filter((p) => p.at >= cut);
    for (const [fp, r] of Object.entries(this.data.fingerprints)) if (r.lastAt < cut) delete this.data.fingerprints[fp];
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  /** Posts of the local calendar day of `now`. */
  postsToday() {
    const day = new Date(this.now()).toDateString();
    return this.data.posts.filter((p) => new Date(p.at).toDateString() === day).length;
  }

  /**
   * What happens to one offer. `isPosted(sessionId)`: whether that post is still in the feed.
   * @returns {{ action: 'post', push: boolean } | { action: 'repeat', threadId: string, count: number } | { action: 'refuse', reason: string }}
   */
  decide({ source, urgency, fingerprint }, { isPosted = () => true } = {}) {
    const s = this.settings.proactive;
    const level = s.sources[source] || 'off';
    if (level === 'off') return { action: 'refuse', reason: 'not-opted-in' };
    if (level === 'critical' && urgency !== 'critical') return { action: 'refuse', reason: 'suggestions-off' };
    const now = this.now();
    const seen = fingerprint && this.data.fingerprints[fingerprint];
    if (seen && now - seen.lastAt < s.dedupeDays * 86400e3 && isPosted(seen.sessionId)) {
      return { action: 'repeat', threadId: seen.sessionId, count: seen.count + 1 };
    }
    if (this.postsToday() >= s.budgetPerDay) return { action: 'refuse', reason: 'budget' };
    const last = this.data.posts.filter((p) => p.source === source).at(-1);
    if (last && now - last.at < s.pauseMinutes * 60e3) return { action: 'refuse', reason: 'pause' };
    const quiet = inQuietHours(s.quietHours, new Date(now)) && (urgency !== 'critical' || s.quietCritical);
    return { action: 'post', push: !quiet };
  }

  /** Remembers a post (or a repeat of one) for the budget, the pause and the dedupe. */
  record({ action, sessionId, threadId, source, urgency, fingerprint, headline }) {
    const at = this.now();
    if (action === 'post') {
      this.data.posts.push({ at, sessionId, source, urgency, fingerprint: fingerprint || null });
      if (fingerprint) this.data.fingerprints[fingerprint] = { sessionId, at, count: 1, lastAt: at, headline };
    } else if (action === 'repeat') {
      const r = this.data.fingerprints[fingerprint];
      Object.assign(r, { count: r.count + 1, lastAt: at, headline, lastSessionId: sessionId, sessionId: threadId });
    }
    this.save();
    return this.data.fingerprints[fingerprint] || null;
  }
}
