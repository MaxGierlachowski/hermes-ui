import { useEffect, useRef } from 'react'
import { useLocalSearchParams } from 'expo-router'
import { ThreadPane } from '@/components/thread/ThreadPane'
import { getState, openThread, useStore } from '@/lib/store'

/** A chat as a screen (phone, narrow window). The wide layout shows the same pane next to the board. */
export default function ThreadScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const sessionId = decodeURIComponent(id)
  const auth = useStore((s) => s.auth)
  // Opened by its URL (web: a reload, a bookmark) rather than through showThread(): load it once
  // connected. Through showThread() it is open and loaded or loading already (maybe at a search hit).
  const loaded = useRef<string | null>(null)
  useEffect(() => {
    if (auth !== 'ok' || loaded.current === sessionId) return
    loaded.current = sessionId
    const s = getState()
    if (s.openId === sessionId && (s.messages.length || s.loadingThread)) return
    openThread(sessionId)
  }, [auth, sessionId])
  return <ThreadPane sessionId={sessionId} />
}
