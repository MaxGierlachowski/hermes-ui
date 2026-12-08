// Projects of Hermes UI = Hermes profiles (docs/decisions/0024-projects-and-labels.md). Where a profile
// lives, where Hermes UI keeps its own state for it, and which one is active. The profiles themselves are
// created and changed through the gateway (`profiles.*`), never by writing into $HERMES_HOME here.

import fs from 'node:fs';
import path from 'node:path';

// Hermes' own rule for profile names (hermes_cli/profiles.py): lowercase letters, digits, - and _.
export const PROFILE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** 'default' for the root home, else the name of a `<root>/profiles/<name>` home. */
export function profileOf(hermesHome) {
  const home = path.resolve(hermesHome);
  return path.basename(path.dirname(home)) === 'profiles' ? path.basename(home) : 'default';
}

/** The root home every profile lives under, also when Hermes UI was started on a profile's home. */
export function hermesRoot(hermesHome) {
  const home = path.resolve(hermesHome);
  return profileOf(home) === 'default' ? home : path.dirname(path.dirname(home));
}

export const homeOf = (root, name) => (name === 'default' ? root : path.join(root, 'profiles', name));

/**
 * Hermes UI's own state per profile (board, inbox, Chat tab, limits). The launch profile keeps the data
 * directory itself, so an existing install loses nothing; every other one gets `profiles/<name>/` in it.
 */
export const dataDirOf = (dataDir, launch, name) => (name === launch ? dataDir : path.join(dataDir, 'profiles', name));

/** Which profile this backend talks to (data/profile.json), the launch profile until one was chosen. */
export class ActiveProfile {
  constructor(dataDir, launch) {
    this.file = path.join(dataDir, 'profile.json');
    this.launch = launch;
    let name = launch;
    try { name = JSON.parse(fs.readFileSync(this.file, 'utf8')).active || launch; } catch { /* first start */ }
    this.name = PROFILE_NAME.test(name) ? name : launch;
  }

  set(name) {
    this.name = name;
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ active: name }, null, 2));
    fs.renameSync(tmp, this.file);
  }
}

/** A row of `profiles.list` as the app shows it (shared/labels.ts ProjectProfile). */
export function profileEntry(row, active) {
  const name = String(row.name);
  const label = String(row.display_name || '').trim() || (name === 'default' ? 'Default' : name);
  return { name, label, description: String(row.description || ''), isDefault: !!row.is_default || name === 'default', active: name === active, hasAvatar: !!row.has_avatar };
}

/** `data:image/png;base64,…` → { mime, bytes }, or null. */
export function decodeDataUrl(data) {
  const m = String(data || '').match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/s);
  return m ? { mime: m[1], bytes: Buffer.from(m[2], 'base64') } : null;
}
