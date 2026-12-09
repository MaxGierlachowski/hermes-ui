// The wide layout (desktop app, browser window, large tablet): header with the window's drag region,
// the board as four columns, the chat in a resizable split pane next to it, search as the ⌘K palette
// and "new chat" as a dialog. Keyboard: ⌘K / ⌘N / ⌘1–4 / ⌘5–9 / ↑↓←→ / Enter / Esc / ⌘, (see KEYS below).
// Skills & MCPs (⌘L) and plugin tabs (ADR 0015) sit next to Board and Inbox; a plugin item opens in the same pane as a chat.
// The Chat tab (⌘J, ADR 0022) opens its threads in the same pane; a Chat-tab thread shows only there, a board chat never there.
import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react'
import { Pressable, View, useWindowDimensions } from 'react-native'
import { router } from 'expo-router'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { Plus, Search, Settings, X } from 'lucide-react-native'
import { COLUMNS } from '@shared/types'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { Kbd } from '@/components/ui/kbd'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { TabArea, TabPage } from '@/components/ui/page'
import { DIALOG, DialogHeader, OVERLAY } from '@/components/ui/dialog'
import { Inbox } from '@/components/Inbox'
import { Library, focusLibrarySearch } from '@/components/library/Library'
import { OfflineBanner, SyncBar } from '@/components/SyncBar'
import { SearchPanel } from '@/components/SearchPanel'
import { UsageButton } from '@/components/UsageButton'
import { Composer } from '@/components/Composer'
import { MenuHost } from '@/components/MenuHost'
import { ModelPicker, useModelOptions } from '@/components/ModelPicker'
import { DEFAULT_MODEL, decodeChoice } from '@/lib/models'
import { ThreadPane } from '@/components/thread/ThreadPane'
import { PaseoPane } from '@/components/paseo/PaseoPane'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { QuickChat } from '@/components/chat/QuickChat'
import { BoardColumns, cardMenu } from './BoardColumns'
import { badgeCount, createChat, exitDemo, isQuick, switchBereich, toast, toggleAgentFilter, toggleLabelFilter, useBoardSessions, useStore, type Tab as TabId } from '@/lib/store'
import { AgentPicker, LabelFilterBar, LabelPicker, ProjectSwitcher, useLeadAgent } from '@/components/labels'
import { DEFAULT_LABEL } from '@shared/labels'
import { useTabs, type TabDef } from '@/lib/tabs'
import { PluginTab } from '@/components/plugins/PluginTab'
import { PluginDetail } from '@/components/plugins/PluginDetail'
import { groupSessions } from '@/lib/board'
import { closePluginItem, closeSettings, closeThread, hasLayer, setOverlay, setPane, showNewChat, showSearch, showSettings, showTab, showThread, useNav } from '@/lib/nav'
import { SettingsShell } from '@/components/settings/SettingsShell'
import { useKeydown, useSplitResize } from '@/lib/web-input'
import { isDesktop, isMac, onShellAction } from '@/lib/desktop'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'
import { shadow } from '@/lib/shadow'
import { takeSharedDraft } from '@/lib/share'

// The macOS window has no title bar (Tauri titleBarStyle "Overlay"): the header is the drag region
// and leaves room for the traffic lights.
const TRAFFIC_LIGHTS = isDesktop && isMac ? 88 : 0
const drag = isDesktop ? ({ dataSet: { tauriDragRegion: '' } } as object) : {}
// Enter animations (CSS in PlatformShell.web.tsx).
const anim = (kind: 'overlay' | 'dialog' | 'menu') => ({ dataSet: { hkAnim: kind } }) as object

function Header() {
  const live = useStore((s) => s.live)
  const gateway = useStore((s) => s.gateway)
  const currentTab = useStore((s) => s.tab)
  const demo = useStore((s) => s.demo)
  const badge = useStore((s) => badgeCount(s))
  const tabs = useTabs()
  const settings = useNav((n) => !!n.settings)
  // While Settings are open no tab is selected; a tab goes back to it.
  const tab = settings ? null : currentTab
  const Tab = ({ id, icon, label, plugin }: TabDef & { n: number }) => (
    <Pressable testID={`tab-${id}`} onPress={() => showTab(id)} {...(plugin ? ({ dataSet: { tip: label } } as object) : {})} className={cn('h-7 flex-row items-center gap-1.5 rounded-md border border-transparent px-2.5 web:transition-colors', tab === id ? 'bg-background dark:border-input dark:bg-input/30' : 'web:hover:bg-background/50')} style={tab === id ? shadow('sm') : undefined} accessibilityRole="tab" accessibilityState={{ selected: tab === id }}>
      <Icon as={icon} size={14} tone={tab === id ? 'foreground' : 'muted-foreground'} />
      <Text className={cn('text-dense font-medium', tab !== id && 'text-muted-foreground')}>{label}</Text>
      {id === 'inbox' && badge > 0 && <View className="h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1"><Text className="text-[10px] font-semibold tabular-nums text-primary-foreground">{badge > 99 ? '99+' : badge}</Text></View>}
    </Pressable>
  )
  return (
    // 48 px like the web UI's header; 52 px in the desktop app, where the traffic lights sit in it.
    <View {...drag} className={cn('flex-row items-center gap-2 border-b border-border bg-background pr-3', isDesktop ? 'h-[52px]' : 'h-12')} style={{ paddingLeft: TRAFFIC_LIGHTS || 16 }}>
      <View {...drag} className="mr-1 flex-row items-center gap-2">
        <ProjectSwitcher />
        <View className={cn('h-1.5 w-1.5 rounded-full', live && gateway ? 'bg-success' : live ? 'bg-warning' : 'bg-neutral')} {...({ dataSet: { tip: live && gateway ? t('Live mit dem Hermes-Gateway verbunden') : live ? t('Gateway nicht verbunden (nur Lesen)') : t('Nicht verbunden') } } as object)} accessibilityLabel={live ? 'live' : 'offline'} />
        {demo && (
          <Pressable onPress={async () => { await exitDemo(); router.replace('/pair') }} className="flex-row items-center gap-1 rounded-full bg-primary/15 px-2.5 py-0.5">
            <Text className="text-xs font-medium text-primary">Demo</Text><Icon as={X} size={12} tone="primary" />
          </Pressable>
        )}
      </View>
      <View className="flex-row items-center gap-0.5 rounded-lg bg-muted p-0.5">
        {tabs.map((x, i) => <Tab key={x.id} {...x} n={i} />)}
      </View>
      <Pressable onPress={showSearch} className="ml-2 h-8 w-64 min-w-24 shrink flex-row items-center gap-2 rounded-md border border-border bg-muted/40 px-2.5 web:transition-colors web:hover:bg-muted" accessibilityLabel={t('Suche')} {...({ dataSet: { tip: 'off' } } as object)}>
        <Icon as={Search} size={14} tone="muted-foreground" />
        <Text className="flex-1 text-xs text-muted-foreground" numberOfLines={1}>{t('Suchen oder Befehl …')}</Text>
        <Kbd>⌘K</Kbd>
      </Pressable>
      <View {...drag} className="flex-1 self-stretch" />
      <UsageButton />
      <Button variant="ghost" size="icon-sm" className={cn(settings && 'bg-muted')} onPress={() => (settings ? closeSettings() : showSettings())} accessibilityLabel={t('Einstellungen')} accessibilityState={{ selected: settings }} testID="header-settings" {...({ dataSet: { tip: `${t('Einstellungen')}  ⌘,` } } as object)}><Icon as={Settings} size={16} tone={settings ? 'foreground' : 'muted-foreground'} /></Button>
      <Button className="ml-1" onPress={showNewChat} accessibilityHint="⌘N"><Icon as={Plus} size={16} tone="primary-foreground" /><Text>{t('Neuer Chat')}</Text></Button>
    </View>
  )
}

function NewChatDialog() {
  const [title, setTitle] = useState('')
  const [draft, setDraft] = useState(false)
  // ?compose=<text> (web) hands its text over like "Share → Hermes UI" on the phone (lib/share.ts).
  const [initial] = useState(() => { const d = takeSharedDraft(); return d?.text ? { text: d.text } : undefined })
  // The dialog unmounts when it closes: a choice made without sending is gone the next time (default again).
  const [model, setModel] = useState(DEFAULT_MODEL)
  const [label, setLabel] = useState(DEFAULT_LABEL)
  const lead = useLeadAgent()
  const [agent, setAgent] = useState('')
  const models = useModelOptions()
  return (
    // The web UI's dialog: popover surface, hairline ring, 16 px padding, title 16 px medium.
    <View {...anim('dialog')} className={cn(DIALOG, 'w-[576px] max-w-full')} style={shadow('lg')}>
      <DialogHeader title={t('Neuer Chat')} subtitle={t('Hermes startet eine neue Session. Text, Bilder oder eine Sprachnachricht.')} onClose={() => setOverlay(null)} />
      <View className="px-4 pt-3">
        <Input value={title} onChangeText={setTitle} placeholder={t('Titel (optional)')} className="min-h-9" />
      </View>
      <AgentPicker value={agent || lead} onChange={setAgent} className="px-4 pt-3" />
      <LabelPicker value={label} onChange={setLabel} className="px-4 pt-3" />
      <Composer
        autoFocus
        initial={initial}
        draftKey="new-chat"
        placeholder={t('Worum geht es?')}
        onSend={async (msg) => {
          const s = await createChat({ ...msg, title: title.trim() || undefined, draft, label, agent: agent || lead || undefined, ...decodeChoice(model) }).catch((e) => { toast(e instanceof Error ? e.message : String(e), 'error'); return null })
          if (!s) return false
          showThread(s.id)
        }}
      />
      <View className="flex-row flex-wrap items-center gap-4 px-4 pb-4 pt-1">
        {models && <ModelPicker wide options={models} value={model} onChange={setModel} />}
        <View className="flex-row items-center gap-2">
          <Switch value={draft} onValueChange={setDraft} accessibilityLabel={t('Nur anlegen (New Task, noch nicht starten)')} />
          <Text className="text-xs text-muted-foreground">{t('Nur anlegen (New Task, noch nicht starten)')}</Text>
        </View>
      </View>
    </View>
  )
}

function Overlay() {
  const overlay = useNav((n) => n.overlay)
  if (!overlay) return null
  return (
    // The palette sits high like the web UI's command dialog; the new-chat dialog is centred like its Dialog.
    <View className={cn('absolute inset-0 z-40 items-center', overlay === 'search' ? 'pt-[12vh]' : 'justify-center')}>
      <Pressable {...anim('overlay')} className={OVERLAY} onPress={() => setOverlay(null)} accessibilityRole="none" />
      {overlay === 'search' ? (
        <View {...anim('dialog')} className="w-[640px] max-w-[92%]">
          <SearchPanel
            palette
            onClose={() => setOverlay(null)}
            onPick={(id, msgId) => showThread(id, { highlight: msgId })}
            onCommand={(id) => {
              setOverlay(null)
              if (id === 'new-chat') showNewChat()
              else if (id === 'board' || id === 'chat' || id === 'inbox' || id === 'library' || id.startsWith('plugin:')) showTab(id as TabId)
              else if (id === 'settings') showSettings()
              else if (id === 'projects' || id === 'labels' || id === 'bereiche') showSettings(id)
              else if (id === 'agents') router.push('/agents')
              else if (id.startsWith('label:')) { showTab('board'); toggleLabelFilter(id.slice(6)) }
              else if (id.startsWith('agent:')) { showTab('board'); toggleAgentFilter(id.slice(6)) }
              else if (id.startsWith('bereich:')) switchBereich(id.slice(8))
            }}
          />
        </View>
      ) : <NewChatDialog />}
    </View>
  )
}

const SPLIT_KEY = 'hk_split'
const HIDDEN = { display: 'none' } as const

/** The line between board and chat; drag it to resize (mounted with the pane, so the hook sees it). */
function SplitHandle({ onResize, onEnd }: { onResize: (dx: number) => void; onEnd: () => void }) {
  const ref = useRef<ComponentRef<typeof View>>(null)
  useSplitResize(ref, onResize, onEnd)
  return (
    <View ref={ref} className="w-[5px] items-center bg-transparent web:cursor-col-resize web:hover:bg-primary/20" accessibilityLabel={t('Breite ändern')}>
      <View className="h-full w-px bg-border" />
    </View>
  )
}

export function DesktopHome() {
  const sessions = useBoardSessions()
  const tab = useStore((s) => s.tab)
  const openId = useStore((s) => s.openId)
  const pane = useNav((n) => n.pane)
  const overlay = useNav((n) => n.overlay)
  const settings = useNav((n) => n.settings)
  const { width } = useWindowDimensions()
  const { lists } = useMemo(() => groupSessions(sessions), [sessions])
  const [sel, setSel] = useState<{ col: number; idx: number } | null>(null)
  const [inboxSeen, setInboxSeen] = useState(tab === 'inbox')
  const [librarySeen, setLibrarySeen] = useState(tab === 'library')
  const [chatSeen, setChatSeen] = useState(tab === 'chat')
  useEffect(() => { if (tab === 'inbox') setInboxSeen(true); if (tab === 'library') setLibrarySeen(true); if (tab === 'chat') setChatSeen(true) }, [tab])
  // Plugin tabs mount on their first visit and stay mounted, like the inbox.
  const tabs = useTabs()
  const [seen, setSeen] = useState<TabId[]>([])
  useEffect(() => { if (tab.startsWith('plugin:') && !seen.includes(tab)) setSeen((s) => [...s, tab]) }, [tab])
  const pluginTabIds = tabs.filter((x) => x.plugin).map((x) => x.id)
  // The Chat tab and the other tabs keep their threads apart (ADR 0022): a Chat-tab thread shows in the pane
  // only on the Chat tab, a board chat or plugin item only on the other tabs.
  const onChat = tab === 'chat'
  const pluginPane = pane.kind === 'plugin' && !onChat ? pane : null
  const threadId = openId && isQuick(openId) === onChat ? openId : null

  // Split view: thread width in px, remembered; the board keeps at least 520 px.
  const [split, setSplit] = useState(Math.round(width * 0.42))
  useEffect(() => { AsyncStorage.getItem(SPLIT_KEY).then((v) => v && setSplit(Number(v))) }, [])
  const threadWidth = Math.max(380, Math.min(split, width - 520))

  const selected = sel ? lists[COLUMNS[sel.col].id][sel.idx] : undefined
  const move = (col: number, idx: number) => {
    const list = lists[COLUMNS[col].id]
    setSel({ col, idx: Math.max(0, Math.min(idx, list.length - 1)) })
  }
  const act = (id: string) => {
    if (id === 'search') showSearch()
    else if (id === 'new-chat') showNewChat()
    else if (id === 'board' || id === 'chat' || id === 'inbox' || id === 'library' || id.startsWith('plugin:')) showTab(id as TabId)
    else if (id === 'settings') { if (settings) closeSettings(); else showSettings() }
    else if (id === 'close') { if (overlay) setOverlay(null); else if (settings) closeSettings(); else if (pluginPane) closePluginItem(); else if (threadId) closeThread() }
    else if (id.startsWith('column-')) { showTab('board'); move(Number(id.slice(7)) - 1, 0) }
  }
  useEffect(() => onShellAction(act), [overlay, threadId, lists, pluginPane, settings])

  // KEYS: ⌘K or / search (in the library: its own search) · ⌘N or n new chat · ⌘B / ⌘J / ⌘I / ⌘L board / chat / inbox / library · ⌘1–4 a column · ⌘5–9 the plugin tabs · ↑ ↓ ← → move
  // in the board · Enter open · Esc close the dialog, then the chat · ⌘, settings.
  useKeydown((e) => {
    if (hasLayer() || e.prevented) return // a lightbox, sheet, menu or dialog is open (or just closed on this key): the keys are its own
    if (e.meta && e.key.toLowerCase() === 'k') { e.preventDefault(); setOverlay(overlay === 'search' ? null : 'search'); return }
    if (e.meta && e.key.toLowerCase() === 'n') { e.preventDefault(); act('new-chat'); return }
    if (e.meta && e.key === ',') { e.preventDefault(); act('settings'); return }
    if (e.meta && (e.key === 'b' || e.key === 'j' || e.key === 'i' || e.key === 'l')) { e.preventDefault(); showTab(e.key === 'b' ? 'board' : e.key === 'j' ? 'chat' : e.key === 'i' ? 'inbox' : 'library'); return }
    if (e.meta && /^[1-4]$/.test(e.key)) { e.preventDefault(); act(`column-${e.key}`); return }
    if (e.meta && /^[5-9]$/.test(e.key) && pluginTabIds[Number(e.key) - 5]) { e.preventDefault(); showTab(pluginTabIds[Number(e.key) - 5]); return }
    if (e.key === 'Escape') {
      if (overlay) { e.preventDefault(); setOverlay(null) } else if (settings && !e.typing) { e.preventDefault(); closeSettings() } else if (pluginPane && !e.typing) { e.preventDefault(); closePluginItem() } else if (threadId && !e.typing) { e.preventDefault(); closeThread() } else if (sel && !e.typing) setSel(null)
      return
    }
    if (e.typing || overlay || e.meta || settings) return
    if (e.key === '/') { e.preventDefault(); if (tab === 'library') focusLibrarySearch(); else showSearch(); return }
    if (e.key === 'n' && tab !== 'chat') { e.preventDefault(); showNewChat(); return }
    if (tab !== 'board') return
    if (!sel && ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'j', 'k'].includes(e.key)) { e.preventDefault(); move(Math.max(0, COLUMNS.findIndex((c) => lists[c.id].length)), 0); return }
    if (!sel) return
    if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); move(sel.col, sel.idx + 1) }
    else if (e.key === 'ArrowUp' || e.key === 'k') { e.preventDefault(); move(sel.col, sel.idx - 1) }
    else if (e.key === 'ArrowRight' || e.key === 'l') { e.preventDefault(); move(Math.min(3, sel.col + 1), sel.idx) }
    else if (e.key === 'ArrowLeft' || e.key === 'h') { e.preventDefault(); move(Math.max(0, sel.col - 1), sel.idx) }
    else if (e.key === 'Enter' && selected) { e.preventDefault(); showThread(selected.id) }
    else if (e.key === 'ContextMenu' && selected) { e.preventDefault(); cardMenu(selected, { x: width / 2, y: 200 }) }
  })

  return (
    <View className="flex-1 bg-background">
      <Header />
      <SyncBar />
      <OfflineBanner />
      {/* Settings take the area under the header; board, inbox and the open chat stay mounted behind them. */}
      {settings && <SettingsShell nav={settings} />}
      <View className="flex-1 flex-row" style={settings ? HIDDEN : undefined}>
        <TabArea>
          {/* The inbox stays mounted after its first visit: switching back is instant and keeps its scroll position.
              Every tab lays itself out for the width the tab area has (the chat pane takes some). */}
          <TabPage hidden={tab !== 'board'}><LabelFilterBar /><BoardColumns lists={lists} visible={4} selection={sel} openId={openId} /></TabPage>
          {chatSeen && <TabPage hidden={tab !== 'chat'}><QuickChat /></TabPage>}
          {inboxSeen && <TabPage hidden={tab !== 'inbox'}><Inbox /></TabPage>}
          {librarySeen && <TabPage hidden={tab !== 'library'}><Library /></TabPage>}
          {seen.map((id) => <TabPage key={id} hidden={tab !== id}><PluginTab tabId={id} layout="desktop" /></TabPage>)}
        </TabArea>
        {(threadId || pluginPane) && (
          <>
            <SplitHandle onResize={(dx) => setSplit((w) => Math.max(380, Math.min(w, width - 520)) - dx)} onEnd={() => setSplit((w) => { AsyncStorage.setItem(SPLIT_KEY, String(Math.round(w))); return w })} />
            <View style={{ width: threadWidth }} className="min-w-0">
              {/* A render error in the pane stays in the pane: the board stays usable (it used to take the whole window down). */}
              <ErrorBoundary resetKey={pluginPane ? `plugin:${pluginPane.plugin}:${pluginPane.item}` : `${pane.kind}:${threadId}:${pane.kind === 'paseo' ? pane.agent ?? '' : ''}`} onClose={() => (pluginPane ? closePluginItem() : closeThread())}>
                {pluginPane
                  ? <PluginDetail key={`${pluginPane.plugin}:${pluginPane.item}`} plugin={pluginPane.plugin} item={pluginPane.item} embedded />
                  : pane.kind === 'paseo' && threadId
                  ? <PaseoPane key={`${threadId}:${pane.agent ?? ''}`} id={threadId} agent={pane.agent} embedded onBack={() => setPane({ kind: 'thread' })} />
                  : threadId ? <ThreadPane key={threadId} sessionId={threadId} embedded /> : null}
              </ErrorBoundary>
            </View>
          </>
        )}
      </View>
      <Overlay />
      <MenuHost />
    </View>
  )
}
