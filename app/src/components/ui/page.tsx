// One layout for every tab (Board, Inbox, Skills & MCPs, plugin tabs): the area the tabs share measures its
// own width (the chat pane next to it takes space, so the window's width says little) and tells each tab
// which size it has. Same outer padding, toolbar and breakpoints everywhere; docs/design.md "Layout".
import { createContext, useContext, useState, type ReactNode } from 'react'
import { View, useWindowDimensions, type ViewStyle } from 'react-native'
import { cn } from '@/lib/utils'

/** compact < 720 px (phones, a narrow window, a window with a wide chat pane) · medium 720–1199 · wide ≥ 1200. */
export type PageSize = 'compact' | 'medium' | 'wide'
export const PAGE_MEDIUM = 720
export const PAGE_WIDE = 1200
/** Outer padding of a tab (toolbar, lists, board): 12 px compact, 16 px from medium. */
export const PAGE_PAD: Record<PageSize, number> = { compact: 12, medium: 16, wide: 16 }
/** A board column side by side is at least this wide; more columns than fit scroll sideways. */
export const BOARD_COLUMN_MIN = 180
/** The gap between board columns. */
export const PAGE_GAP = 12
/** A readable line: text inside a row or card stops here, the row itself stays as wide as the tab. */
export const MEASURE = 680

export type Page = { size: PageSize; width: number; pad: number }
export const pageSize = (width: number): PageSize => (width >= PAGE_WIDE ? 'wide' : width >= PAGE_MEDIUM ? 'medium' : 'compact')
export const pageFor = (width: number): Page => { const size = pageSize(width); return { size, width, pad: PAGE_PAD[size] } }

/** Columns of a card grid (Skills & MCPs): 1 compact, 2 medium, 3 wide, 4 from 1600 px. */
export const gridColumns = ({ size, width }: Page) => (size === 'compact' ? 1 : size === 'medium' ? 2 : width >= 1600 ? 4 : 3)

/**
 * Width of a board column: undefined while `n` columns fit side by side with BOARD_COLUMN_MIN each (they
 * share the width, flex-1), else a fixed width and the row scrolls. `perScreen` (tablet): that many per screen.
 */
export function boardColumnWidth({ width, pad }: Page, n: number, perScreen?: number) {
  const space = width - 2 * pad
  if (perScreen) return Math.max(BOARD_COLUMN_MIN, (space - PAGE_GAP * (perScreen - 1)) / perScreen)
  return (space - PAGE_GAP * (n - 1)) / n >= BOARD_COLUMN_MIN ? undefined : BOARD_COLUMN_MIN
}

const PageContext = createContext<Page | null>(null)

/** The page the tab is on; outside a TabArea, from the window (a tab rendered alone). */
export function usePage(): Page {
  const page = useContext(PageContext)
  const { width } = useWindowDimensions()
  return page ?? pageFor(width)
}

/**
 * The area the tabs share (next to the chat pane, under the header): measures itself (onLayout) and gives
 * every tab in it that width. Measured once for all tabs, so a hidden tab already has the right size when
 * it is shown (it does not lay out for a stale width first).
 */
export function TabArea({ children }: { children: ReactNode }) {
  const { width: win } = useWindowDimensions()
  const [width, setWidth] = useState(0)
  return (
    <PageContext.Provider value={pageFor(width || win)}>
      <View className="min-w-0 flex-1" onLayout={(e) => { const w = Math.round(e.nativeEvent.layout.width); if (w > 0) setWidth(w) }}>
        {children}
      </View>
    </PageContext.Provider>
  )
}

/** One tab in a TabArea. `hidden`: it stays mounted but is not shown. */
export function TabPage({ children, hidden, testID }: { children: ReactNode; hidden?: boolean; testID?: string }) {
  const { size } = usePage()
  return (
    <View className="min-w-0 flex-1" style={hidden ? HIDDEN : undefined} testID={testID} {...({ dataSet: { hkPage: size } } as object)}>
      {children}
    </View>
  )
}
const HIDDEN: ViewStyle = { display: 'none' }

/** A tab's toolbar: the bordered bar above its content (filters, search, actions), padded like the page. */
export function TabBar({ children, className }: { children: ReactNode; className?: string }) {
  const { pad } = usePage()
  return <View className={cn('gap-2 border-b border-border py-2', className)} style={{ paddingHorizontal: pad }}>{children}</View>
}
