// What the composers hold that is not sent yet, so a page reload for a new UI build never throws it away.
// Text kept under a draft key (a chat id, the new-chat box) survives the reload: it is stashed in the
// tab's session storage first and read back on start. Attachments, a voice note, a running recording or
// text without a key cannot be kept: then nothing reloads by itself and the reload button asks first.
// No platform imports: unit-tested with node --test (app/test/unsent.test.ts).

type Composer = { text: string; keyed: boolean; other: boolean }
type Storage = { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }

const STASH = 'hermes-ui.drafts'

// Unsent text per chat survives closing and reopening it (like the web UI) and a reload.
const drafts = new Map<string, string>()
const composers = new Map<number, Composer>()
let nextId = 0

export const draftText = (key: string) => drafts.get(key)
export function setDraft(key: string, text: string) {
  if (text) drafts.set(key, text)
  else drafts.delete(key)
}

/** A mounted composer: an id for reportComposer / dropComposer. */
export const composerId = () => ++nextId
export function reportComposer(id: number, s: Composer) {
  if (!s.text.trim() && !s.other) composers.delete(id)
  else composers.set(id, s)
}
export const dropComposer = (id: number) => { composers.delete(id) }

/** none: nothing unsent; kept: only keyed text (it survives a reload); lost: a reload would lose something. */
export function unsentState(): 'none' | 'kept' | 'lost' {
  let kept = false
  for (const c of composers.values()) {
    if (c.other || (c.text.trim() && !c.keyed)) return 'lost'
    if (c.text.trim()) kept = true
  }
  return kept || drafts.size ? 'kept' : 'none'
}

/** Before a reload: every keyed draft into the tab's storage. */
export function stashDrafts(storage: Storage) {
  if (drafts.size) storage.setItem(STASH, JSON.stringify(Object.fromEntries(drafts)))
}

/** On start: the drafts a reload stashed (once). */
export function restoreDrafts(storage: Storage) {
  const raw = storage.getItem(STASH)
  if (!raw) return
  storage.removeItem(STASH)
  try {
    for (const [k, v] of Object.entries(JSON.parse(raw) as Record<string, unknown>)) if (typeof v === 'string' && v) drafts.set(k, v)
  } catch { /* a broken stash is dropped */ }
}
