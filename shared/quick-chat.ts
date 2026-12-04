// The thread line under a Chat-tab message (ADR 0022), like Slack's "3 replies · last reply …". One
// function for the backend's feed (server/src/quick-chat.mjs) and the app's demo backend. No runtime
// imports: node runs this file as it is (type stripping).

type Msg = { role: string; text?: string; ts?: number; attachments?: unknown[] }

export type ThreadSummary<M> = {
  /** The message itself: the thread's first user message. */
  message: M | null
  replies: number
  lastReplyAt: number | null
  /** Who wrote replies, the latest first. */
  participants: ('hermes' | 'user')[]
}

/**
 * From a thread as the backend sends it (server.mjs threadMessages): the first user message is the
 * message, every later user or assistant message with text or attachments a reply. Tools, Paseo items
 * and events are not replies.
 */
export function threadSummary<M extends Msg>(messages: M[]): ThreadSummary<M> {
  const first = messages.findIndex((m) => m.role === 'user')
  const isReply = (m: M) => (m.role === 'user' || m.role === 'assistant') && (String(m.text || '').trim() !== '' || (m.attachments?.length ?? 0) > 0)
  const replies = first < 0 ? [] : messages.slice(first + 1).filter(isReply)
  const who: ('hermes' | 'user')[] = []
  for (let i = replies.length - 1; i >= 0 && who.length < 2; i--) {
    const w = replies[i].role === 'assistant' ? 'hermes' : 'user'
    if (!who.includes(w)) who.push(w)
  }
  return { message: first < 0 ? null : messages[first], replies: replies.length, lastReplyAt: replies.at(-1)?.ts ?? null, participants: who }
}
