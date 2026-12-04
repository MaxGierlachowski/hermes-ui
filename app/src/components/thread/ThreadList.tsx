// The messages of a thread, newest at the bottom. Native: an inverted FlashList (recycled cells, starts
// at the newest message, the composer sits right below). Web: ThreadList.web.tsx.
//
// Older pages (`older`): reaching the top loads the next page, once the list has settled at the newest
// message or the user dragged it. Inverted, the older rows are added at the end of the data, i.e. above
// the view: the offset (measured from the bottom) and so what the user looks at stay put.
import { useEffect, useRef, useState, type ReactElement } from 'react'
import { View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native'
import { FlashList, type FlashListRef } from '@shopify/flash-list'
import type { ThreadMessage } from '@shared/types'
import { Spinner } from '@/components/ui/spinner'

// replies: the Chat tab's line under the first message ("3 Antworten", ADR 0022).
export type Row = { key: string; kind: 'msg'; m: ThreadMessage } | { key: string; kind: 'stream'; text: string } | { key: string; kind: 'prompts' } | { key: string; kind: 'replies'; n: number }

/** Paging back through a long thread (store.loadOlderMessages). `load` gets a hook that runs right before the page lands. */
export type OlderPages = { more: boolean; loading: boolean; load: (beforePrepend: () => void) => void }

const RowGap = () => <View className="h-3" />
const noop = () => {}

/** `rows` come newest first (row 0 sits at the bottom of the screen). */
export function ThreadList<R extends { key: string; kind: string }>({ rows, renderRow, footer, bottomInset = 0, padX = 16, older, focusKey }: { rows: R[]; renderRow: (r: R) => ReactElement; footer?: ReactElement; /** Room below the newest row (e.g. for a pill floating above the composer). */ bottomInset?: number; /** Side padding (the Chat tab: the page's PAGE_PAD). */ padX?: number; older?: OlderPages; /** A row to scroll into view (a search hit). */ focusKey?: string | null }) {
  const list = useRef<FlashListRef<R>>(null)
  const [armed, setArmed] = useState(false)
  const focusIndex = focusKey ? rows.findIndex((r) => r.key === focusKey) : -1

  useEffect(() => {
    if (focusIndex < 0) return
    const t = setTimeout(() => list.current?.scrollToIndex({ index: focusIndex, viewPosition: 0.5, animated: false }), 50)
    return () => clearTimeout(t)
  }, [focusKey, focusIndex >= 0])

  const loadOlder = () => { if (armed && older?.more && !older.loading) older.load(noop) }
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent
    if (!armed) { if (!focusKey && contentOffset.y <= 2) setArmed(true); return }
    // Armed while already near the top (onEndReached fired before): load from here.
    if (contentSize.height - layoutMeasurement.height - contentOffset.y < layoutMeasurement.height * 0.5) loadOlder()
  }
  return (
    <FlashList
      ref={list}
      inverted
      data={rows}
      keyExtractor={(r) => r.key}
      getItemType={(r) => (r.kind === 'msg' && 'm' in r ? (r as unknown as { m: { role: string } }).m.role : r.kind)}
      // Inverted: the content's top edge is the bottom of the screen.
      contentContainerStyle={{ paddingHorizontal: padX, paddingTop: 16 + bottomInset, paddingBottom: 16 }}
      ItemSeparatorComponent={RowGap}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      renderItem={({ item }) => renderRow(item)}
      onScroll={onScroll}
      onScrollBeginDrag={() => setArmed(true)}
      onEndReached={loadOlder}
      onEndReachedThreshold={0.5}
      ListFooterComponent={(
        <>
          {footer}
          {older?.more && <View className="items-center py-2" testID="load-older"><Spinner /></View>}
        </>
      )}
    />
  )
}
