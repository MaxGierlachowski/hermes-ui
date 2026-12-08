// One chat: header, messages, open approvals / questions and the composer. A screen on the phone
// (app/thread/[id].tsx), the right half of the split view on the desktop (embedded). A Chat-tab chat
// (ADR 0022) is the same pane as a thread: header "Thread", the message on top, a line with the number
// of replies under it, no board column.
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react'
import { ActivityIndicator, KeyboardAvoidingView, Pressable, View } from 'react-native'
import { useNavigation } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ArrowLeft, Bot, Check, Columns3, LayoutGrid, MessagesSquare, X } from 'lucide-react-native'
import { COLUMNS, type Column, type FileInfo, type OutgoingMessage, type PaseoChip, type ThreadMessage } from '@shared/types'
import { stripMediaTags } from '@shared/media-tags'
import { threadSummary } from '@shared/quick-chat'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { MessageView } from '@/components/MessageView'
import { Markdown } from '@/components/Markdown'
import { PendingPrompt } from '@/components/PendingPrompt'
import { Composer } from '@/components/Composer'
import { Lightbox } from '@/components/Lightbox'
import { FilePreview } from '@/components/files/FilePreview'
import { FileOpenContext } from '@/components/files/FileChip'
import { TransitionReady } from '@/components/Media'
import { Sheet } from '@/components/Sheet'
import { SyncBar } from '@/components/SyncBar'
import { COLUMN_COLOR, StatusDot, agentBusy, sourceIcon } from '@/components/status'
import { ThreadList, type OlderPages, type Row } from './ThreadList'
import { LimitBanner, LimitHeaderChip } from '@/components/LimitIndicator'
import { SUMMARY_PILL_SPACE, SummaryPill, useSummaryPill } from './SummaryPill'
import { clearHighlight, getState, interrupt, isQuick, loadOlderMessages, makeCard, openThread, sendMessage, sessionOf, setColumn, useStore } from '@/lib/store'
import { closeThread, showPaseo, showTab, showThread } from '@/lib/nav'
import { openMenu } from '@/lib/menu'
import { cn } from '@/lib/utils'
import { clock, t } from '@/lib/i18n'
import { haptic } from '@/lib/haptics'

function ColumnSheet({ open, onClose, current, onPick }: { open: boolean; onClose: () => void; current: Column; onPick: (c: Column | 'auto') => void }) {
  return (
    <Sheet open={open} onClose={onClose}>
        <Text className="mb-1 px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('Spalte')}</Text>
        {COLUMNS.map((c) => (
          <Pressable key={c.id} onPress={() => onPick(c.id)} className="min-h-12 flex-row items-center gap-3 rounded-lg px-2 active:bg-accent">
            <View className={cn('h-2.5 w-2.5 rounded-full', COLUMN_COLOR[c.id])} />
            <Text className="flex-1 text-touch">{c.label}</Text>
            {current === c.id && <Icon as={Check} size={18} tone="primary" />}
          </Pressable>
        ))}
        <Pressable onPress={() => onPick('auto')} className="min-h-12 flex-row items-center gap-3 rounded-lg px-2 active:bg-accent">
          <View className="h-2.5 w-2.5" />
          <Text className="flex-1 text-touch text-muted-foreground">{t('Automatisch')}</Text>
        </Pressable>
    </Sheet>
  )
}

/** Chat tab: the line between the message and its replies. */
function RepliesLine({ n }: { n: number }) {
  return (
    <View className="flex-row items-center gap-3" testID="thread-replies">
      <Text className="text-xs font-medium text-muted-foreground">{n === 1 ? t('1 Antwort') : t('{n} Antworten', { n })}</Text>
      <View className="h-px flex-1 bg-border" />
    </View>
  )
}

const NO_CHIPS: PaseoChip[] = []
// Stable keys also for messages without a database id (the cache keeps only the newest ones, so an
// index would shift when the full history arrives).
const rowKey = (m: ThreadMessage) => m.key ?? (m.id != null ? `m${m.id}` : `t${m.ts ?? 0}-${m.role}-${m.text.length}`)

/** True once the screen's open transition has finished (or after 400 ms at the latest). */
function useTransitionDone(embedded: boolean) {
  const navigation = useNavigation()
  const [done, setDone] = useState(embedded)
  useEffect(() => {
    if (embedded) return
    const timer = setTimeout(() => setDone(true), 400)
    const off = navigation.addListener('transitionEnd' as never, () => { clearTimeout(timer); setDone(true) })
    return () => { clearTimeout(timer); off() }
  }, [navigation, embedded])
  return done
}

export function ThreadPane({ sessionId, embedded = false }: { sessionId: string; embedded?: boolean }) {
  const session = useStore((s) => sessionOf(s, sessionId))
  const quick = !!session?.quick || isQuick(sessionId)
  const profile = useStore((s) => s.quick.profile)
  const openId = useStore((s) => s.openId)
  const messages = useStore((s) => s.messages)
  const loading = useStore((s) => s.loadingThread)
  const hasMoreOlder = useStore((s) => s.hasMoreOlder)
  const loadingOlder = useStore((s) => s.loadingOlder)
  const highlight = useStore((s) => (s.highlight?.id === sessionId ? s.highlight.msgId : null))
  const streaming = useStore((s) => (s.streaming && s.streaming.id === sessionId ? s.streaming.text : ''))
  const insets = useSafeAreaInsets()
  const [lightbox, setLightbox] = useState<{ uri: string; source: string } | null>(null)
  const [file, setFile] = useState<FileInfo | null>(null)
  const [sheet, setSheet] = useState(false)
  const columnButton = useRef<ComponentRef<typeof View>>(null)
  const ready = useTransitionDone(embedded)
  const chips = session?.paseo?.length ? session.paseo : NO_CHIPS

  useEffect(() => { if (openId !== sessionId) openThread(sessionId) }, [sessionId])
  // Leaving the thread screen: stop treating it as open (live messages, toasts for its own turns).
  useEffect(() => () => { if (!embedded && getState().openId === sessionId) openThread(null) }, [sessionId, embedded])

  // Newest first: row 0 sits at the bottom, right above the composer.
  const rows = useMemo<Row[]>(() => {
    const out: Row[] = []
    if (session?.pending?.length) out.push({ key: 'prompts', kind: 'prompts' })
    if (streaming) out.push({ key: 'stream', kind: 'stream', text: streaming })
    // Chat tab: the message, then a line with the number of replies, then the replies (like Slack's thread).
    // Only once the thread is loaded back to its message (older pages pending: not the first one yet).
    const first = quick && !hasMoreOlder ? messages.findIndex((m) => m.role === 'user') : -1
    const replies = first >= 0 ? threadSummary(messages).replies : 0
    for (let i = messages.length - 1; i >= 0; i--) {
      if (i === first && replies) out.push({ key: 'replies', kind: 'replies', n: replies })
      out.push({ key: rowKey(messages[i]), kind: 'msg', m: messages[i] })
    }
    return out
  }, [messages, streaming, session?.pending, quick, hasMoreOlder])

  // Paging back through a long thread (lib/thread-window.ts).
  const older = useMemo<OlderPages>(() => ({ more: hasMoreOlder, loading: loadingOlder, load: (beforePrepend) => loadOlderMessages(sessionId, beforePrepend) }), [hasMoreOlder, loadingOlder, sessionId])
  // A search hit: its row is scrolled into view and marked for a few seconds.
  const hit = highlight == null ? undefined : messages.find((m) => m.id === highlight && !m.key) ?? messages.find((m) => m.id === highlight)
  const focusKey = hit ? rowKey(hit) : null
  useEffect(() => {
    if (!focusKey) return
    const timer = setTimeout(clearHighlight, 6000)
    return () => clearTimeout(timer)
  }, [focusKey])

  const pickColumn = (c: Column | 'auto') => { haptic('select'); setSheet(false); setColumn(sessionId, c) }
  const columnMenu = () => {
    if (!embedded) { setSheet(true); return }
    columnButton.current?.measureInWindow((x, y, w, h) => {
      openMenu([
        ...COLUMNS.map((c) => ({ id: c.id, text: c.label, checked: session?.column === c.id && session?.override })),
        '-' as const,
        { id: 'auto', text: t('Automatisch'), checked: !session?.override },
      ], { x: x + w, y: y + h, align: 'right' }, (id) => pickColumn(id as Column | 'auto'))
    })
  }

  // Chat tab → board: the thread becomes a card and stays open, now on the board.
  const toCard = async () => {
    if (!(await makeCard(sessionId))) return
    haptic('success')
    showTab('board')
    if (embedded) showThread(sessionId)
  }

  const openImage = useCallback((uri: string, source: string) => setLightbox({ uri, source }), [])
  const openFile = useCallback((f: FileInfo) => setFile(f), [])
  // The composer's send path, also used by the Summary pill.
  const submit = async (msg: OutgoingMessage) => {
    const next = await sendMessage(sessionId, msg)
    if (!next) return false // not delivered: the composer keeps the message (and a voice take)
    if (next !== sessionId) showThread(next, { replace: true })
  }
  const summary = useSummaryPill(sessionId, session?.draft ? 0 : messages.length, !!session?.running || !!session?.pending?.length)

  const agents = session?.paseo?.length || 0
  const agentsRunning = session?.paseo?.filter((a) => agentBusy(a.state) && a.rel !== 'watches').length || 0
  return (
    <View className="flex-1 bg-background">
      <View className={cn('flex-row gap-1 border-b border-border', embedded ? 'items-start px-2 py-2' : 'items-center px-1 pb-1')} style={embedded ? undefined : { paddingTop: insets.top + 2 }}>
        {!embedded && <Button variant="ghost" size="icon" onPress={closeThread} accessibilityLabel={t('Zurück')}><Icon as={ArrowLeft} /></Button>}
        {quick ? (
          // Chat tab: "Thread" and where it belongs (Chat · profile), Hermes' title of the session below.
          <View className={cn('min-w-0 flex-1 gap-0.5', embedded ? 'pl-2 pt-1' : 'pl-1')}>
            <View className="flex-row items-center gap-2">
              {session && <StatusDot column={session.column} running={session.running} pending={!!session.pending?.length} />}
              <Text className={cn('font-semibold', embedded ? 'text-touch leading-5' : 'text-title')}>{t('Thread')}</Text>
              <Icon as={MessagesSquare} size={12} tone="muted-foreground" />
              <Text className="text-xs text-muted-foreground">{t('Chat')}{profile ? ` · ${profile.label}` : ''}</Text>
            </View>
            {!!session?.title && <Text className={cn('text-xs text-muted-foreground', embedded && 'pl-4')} numberOfLines={1} selectable>{session.title}</Text>}
          </View>
        ) : embedded ? (
          // Desktop split: the web UI's thread header (title on up to two lines, source · created · id below).
          <View className="min-w-0 flex-1 gap-0.5 pl-2 pt-1">
            <View className="flex-row items-start gap-2">
              {session && <StatusDot column={session.column} running={session.running} pending={!!session.pending?.length} className="mt-[6px]" />}
              <Text className="flex-1 text-touch font-semibold leading-5" numberOfLines={2} selectable>{session?.title || t('Ohne Titel')}</Text>
            </View>
            {session && (
              <View className="flex-row items-center gap-2 pl-4">
                <View className="flex-row items-center gap-1"><Icon as={sourceIcon(session.source)} size={12} tone="muted-foreground" /><Text className="text-xs text-muted-foreground">{session.source}</Text></View>
                <Text className="text-xs tabular-nums text-muted-foreground">{clock(session.createdAt)}</Text>
                <Text selectable className="shrink font-mono text-meta text-muted-foreground" numberOfLines={1}>{session.id}</Text>
              </View>
            )}
          </View>
        ) : (
          <View className="flex-1 flex-row items-center gap-2">
            {session && <StatusDot column={session.column} running={session.running} pending={!!session.pending?.length} />}
            <Text className="flex-1 text-[16px] font-semibold" numberOfLines={1}>{session?.title || t('Ohne Titel')}</Text>
          </View>
        )}
        {session?.limit && <View className={embedded ? 'h-8 justify-center' : undefined}><LimitHeaderChip limit={session.limit} /></View>}
        {agents > 0 && (
          <Button variant="ghost" size="sm" onPress={() => showPaseo(sessionId)} accessibilityLabel={t('Agents')} {...({ dataSet: { tip: agentsRunning ? t('Agents ({n} laufen)', { n: agentsRunning }) : t('Agents') } } as object)}>
            <Icon as={Bot} size={embedded ? 16 : 18} /><Text className="text-sm tabular-nums">{agents}</Text>
            {agentsRunning > 0 && <View className="h-1.5 w-1.5 rounded-full bg-info web:animate-pulse" />}
          </Button>
        )}
        {quick && session && (
          <Button variant="ghost" size={embedded ? 'icon-sm' : 'icon'} onPress={toCard} accessibilityLabel={t('Als Karte aufs Board')} {...({ dataSet: { tip: t('Als Karte aufs Board') } } as object)}>
            <Icon as={LayoutGrid} size={embedded ? 16 : 20} />
          </Button>
        )}
        {!quick && (
          <View ref={columnButton} collapsable={false}>
            <Button variant="ghost" size={embedded ? 'icon-sm' : 'icon'} onPress={columnMenu} accessibilityLabel={t('Spalte')}><Icon as={Columns3} size={embedded ? 16 : 20} /></Button>
          </View>
        )}
        {embedded && <Button variant="ghost" size="icon-sm" onPress={closeThread} accessibilityLabel={`${t('Schließen')}`} {...({ dataSet: { tip: `${t('Schließen')}  Esc` } } as object)}><Icon as={X} size={16} /></Button>}
      </View>
      <SyncBar />
      <KeyboardAvoidingView behavior="padding" className="flex-1" keyboardVerticalOffset={0} enabled={!embedded}>
        {/* The Summary pill floats over the bottom of the list (inside its box), not out of the composer:
            Android only draws and hit-tests children inside their parent, and a percentage offset there
            ignores the parent's safe-area padding (the pill sank behind the composer). */}
        <View className="min-h-0 flex-1">
          {loading && !messages.length ? (
            <View className="flex-1 items-center justify-center"><ActivityIndicator /></View>
          ) : (
            <TransitionReady.Provider value={ready}>
              <FileOpenContext.Provider value={openFile}>
                <ThreadList
                  rows={rows}
                  renderRow={(item) => item.kind === 'msg'
                    ? item.key === focusKey
                      ? <View testID="thread-highlight" className="-m-1.5 rounded-lg border border-warning/60 bg-warning/10 p-1.5"><MessageView m={item.m} sessionId={sessionId} chips={chips} onImage={openImage} /></View>
                      : <MessageView m={item.m} sessionId={sessionId} chips={chips} onImage={openImage} />
                    : item.kind === 'stream'
                      ? <View className="opacity-90"><Markdown text={stripMediaTags(item.text)} /></View>
                      : item.kind === 'replies'
                      ? <RepliesLine n={item.n} />
                      : <View className="gap-3">{session?.pending.map((p) => <PendingPrompt key={p.promptId} sessionId={sessionId} prompt={p} />)}</View>}
                  footer={session?.initialPrompt && !messages.length ? <Text className="text-center text-sm text-muted-foreground">„{session.initialPrompt}“</Text> : undefined}
                  bottomInset={summary.state === 'hidden' ? 0 : SUMMARY_PILL_SPACE}
                  older={older}
                  focusKey={focusKey}
                />
              </FileOpenContext.Provider>
            </TransitionReady.Provider>
          )}
          <SummaryPill state={summary.state} onPress={() => summary.run((text) => submit({ text, images: [], audio: null }))} />
        </View>
        <View style={{ paddingBottom: embedded ? 0 : insets.bottom }} className="bg-background">
          {session?.limit && !session.pending?.length && <LimitBanner limit={session.limit} className="mx-3 mt-2" />}
          <Composer
            key={sessionId}
            draftKey={sessionId}
            autoFocus={embedded}
            running={session?.running}
            onStop={() => interrupt(sessionId)}
            onSend={submit}
          />
        </View>
      </KeyboardAvoidingView>
      {!embedded && <ColumnSheet open={sheet} onClose={() => setSheet(false)} current={session?.column || 'new'} onPick={pickColumn} />}
      <Lightbox uri={lightbox?.uri ?? null} source={lightbox?.source} onClose={() => setLightbox(null)} />
      <FilePreview file={file} onClose={() => setFile(null)} />
    </View>
  )
}
