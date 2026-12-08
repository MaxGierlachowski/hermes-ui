// The Chat tab (ADR 0022): one channel with Hermes, like Slack with Hermes connected. Every message starts
// its own Hermes session; the line under it opens its thread (the split pane on the desktop, a screen on
// the phone), which is the regular thread pane. These chats become board cards only by hand (the board
// icon in the thread). Hermes posts here too: a cron or webhook run whose result matters, Hermes as the
// author, its headline as the message (server/src/proactive.mjs).
import { memo, useCallback, useMemo, useState } from 'react'
import { KeyboardAvoidingView, Pressable, View } from 'react-native'
import { MessagesSquare, User } from 'lucide-react-native'
import type { QuickChat as Item } from '@shared/types'
import { Text } from '@/components/ui/text'
import { Icon } from '@/components/ui/icon'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { EmptyState } from '@/components/ui/empty'
import { MEASURE, TabBar, usePage } from '@/components/ui/page'
import { Composer } from '@/components/Composer'
import { Attachments } from '@/components/MessageView'
import { Lightbox } from '@/components/Lightbox'
import { ThreadList } from '@/components/thread/ThreadList'
import { loadMoreQuick, sendQuick, useStore } from '@/lib/store'
import { showThread } from '@/lib/nav'
import { cn } from '@/lib/utils'
import { dayLabel, hm, relTime, t } from '@/lib/i18n'
import { isWebDesktop as D } from '@/lib/web-input'

type Row = { key: string; kind: 'msg'; item: Item } | { key: string; kind: 'day'; ts: number }

/** Hermes' tile (the app's "H") or the user's; `size` in px. */
export function ChatAvatar({ who, size }: { who: 'hermes' | 'user'; size: number }) {
  const box = { width: size, height: size }
  return who === 'hermes'
    ? <View style={box} className="items-center justify-center rounded-md bg-primary"><Text className={cn('font-bold text-primary-foreground', size >= 28 ? 'text-sm' : 'text-meta')}>H</Text></View>
    : <View style={box} className="items-center justify-center rounded-md border border-border bg-muted"><Icon as={User} size={Math.round(size * 0.55)} tone="muted-foreground" /></View>
}

/** Under a message: "3 Antworten · Letzte Antwort 5 min", or what Hermes is doing while there is no reply yet. */
function ThreadLine({ item }: { item: Item }) {
  const o = item.message.outbox
  const failed = o && (o.status === 'failed' || o.status === 'lost')
  const asking = !!item.pending?.length
  const status = failed ? t('nicht zugestellt')
    : o?.status === 'sending' ? t('wird gesendet …')
      : asking ? t('Hermes wartet auf dich')
        : item.running ? (item.replies ? t('Hermes schreibt …') : t('Hermes antwortet …')) : ''
  return (
    <View className="flex-row flex-wrap items-center gap-2">
      {item.replies > 0 && (
        <>
          <View className="flex-row gap-0.5">{item.participants.map((w) => <ChatAvatar key={w} who={w} size={20} />)}</View>
          <Text className="text-label font-semibold text-primary">{item.replies === 1 ? t('1 Antwort') : t('{n} Antworten', { n: item.replies })}</Text>
          {!!item.lastReplyAt && <Text className="text-label text-muted-foreground">{t('Letzte Antwort {when}', { when: relTime(item.lastReplyAt) })}</Text>}
        </>
      )}
      {!!status && (
        <View className="flex-row items-center gap-1.5">
          {item.running && !asking && !failed && <Spinner />}
          {asking && <View className="h-2 w-2 rounded-full bg-warning" />}
          <Text className={cn('text-label', failed ? 'text-destructive' : asking ? 'text-warning-foreground' : 'text-muted-foreground')}>{status}</Text>
        </View>
      )}
    </View>
  )
}

/** A post by Hermes: how urgent, and how often the same thing came again since. */
const PostBadge = ({ post }: { post: NonNullable<Item['post']> }) => (
  <Badge variant={post.urgency === 'critical' ? 'danger' : 'info'} size="sm"><Text>{post.urgency === 'critical' ? t('kritisch') : t('Vorschlag')}</Text></Badge>
)

/** "3 more times, last 10 min ago: …" under a post that came again with the same fingerprint. */
function PostRepeats({ repeats: r }: { repeats: NonNullable<Item['post']>['repeats'] }) {
  if (!r || r.count < 2) return null
  return (
    <Text className="text-label text-muted-foreground" numberOfLines={2}>
      {t('Weitere {n}×, zuletzt {when}: {headline}', { n: r.count - 1, when: relTime(r.lastAt), headline: r.headline })}
    </Text>
  )
}

const FeedRow = memo(function FeedRow({ item, open, onImage }: { item: Item; open: boolean; onImage: (uri: string, source: string) => void }) {
  const local = item.id.startsWith('local:')
  const hermes = item.message.author === 'hermes'
  return (
    <Pressable
      testID={`quick-${item.id}`}
      disabled={local}
      onPress={() => showThread(item.id)}
      accessibilityRole="button"
      accessibilityLabel={t('Thread öffnen')}
      className={cn('w-full flex-row gap-3 rounded-lg border border-transparent px-2 py-2 web:transition-colors', open ? 'border-border bg-muted' : 'web:hover:bg-muted/50 active:bg-muted', local && 'opacity-70')}
    >
      <ChatAvatar who={hermes ? 'hermes' : 'user'} size={D ? 36 : 32} />
      <View className="min-w-0 flex-1 gap-1" style={{ maxWidth: MEASURE }}>
        <View className="flex-row flex-wrap items-baseline gap-2">
          <Text className="text-sm font-semibold">{hermes ? t('Hermes') : t('Du')}</Text>
          <Text className="text-meta tabular-nums text-muted-foreground">{hm(item.message.ts || item.createdAt)}</Text>
          {item.post && <PostBadge post={item.post} />}
        </View>
        {!!item.message.text && <Text selectable={D} className={D ? 'text-sm leading-5' : 'text-touch leading-6'} numberOfLines={12}>{item.message.text}</Text>}
        {item.message.attachments.length > 0 && <Attachments atts={item.message.attachments} onImage={onImage} />}
        {item.post && <PostRepeats repeats={item.post.repeats} />}
        <ThreadLine item={item} />
      </View>
    </Pressable>
  )
})

function DayDivider({ ts }: { ts: number }) {
  return (
    <View className="flex-row items-center gap-3 py-1">
      <View className="h-px flex-1 bg-border" />
      <Text className="rounded-full border border-border bg-background px-2.5 py-0.5 text-meta font-medium text-muted-foreground">{dayLabel(ts)}</Text>
      <View className="h-px flex-1 bg-border" />
    </View>
  )
}

const dayOf = (ts: number) => new Date(ts * 1000).toDateString()

export function QuickChat() {
  const quick = useStore((s) => s.quick)
  const openId = useStore((s) => s.openId)
  const { pad, size } = usePage()
  const [lightbox, setLightbox] = useState<{ uri: string; source: string } | null>(null)
  const onImage = useCallback((uri: string, source: string) => setLightbox({ uri, source }), [])

  // Oldest at the top like a channel; ThreadList wants the newest row first (it sits right above the composer).
  const rows = useMemo<Row[]>(() => {
    const list = Object.values(quick.items).sort((a, b) => (a.message.ts || a.createdAt) - (b.message.ts || b.createdAt))
    const out: Row[] = []
    let day = ''
    for (const item of list) {
      const ts = item.message.ts || item.createdAt
      if (dayOf(ts) !== day) { day = dayOf(ts); out.push({ key: `day:${day}`, kind: 'day', ts }) }
      out.push({ key: item.id, kind: 'msg', item })
    }
    return out.reverse()
  }, [quick.items])

  const older = quick.nextCursor
    ? <View className="items-center py-2"><Button variant="ghost" size="sm" disabled={quick.loadingMore} onPress={loadMoreQuick} testID="quick-older">{quick.loadingMore ? <Spinner /> : null}<Text>{t('Ältere Nachrichten laden')}</Text></Button></View>
    : undefined

  return (
    <View className="flex-1 bg-background" testID="quick-chat">
      <TabBar className="flex-row items-center">
        <Icon as={MessagesSquare} size={16} tone="muted-foreground" />
        <Text className="text-dense font-semibold">{t('Chat')}</Text>
        {quick.profile && <Badge variant="muted" size="sm" testID="quick-profile" {...(D ? ({ dataSet: { tip: t('Hermes-Profil dieses Backends') } } as object) : {})}><Text>{quick.profile.label}</Text></Badge>}
        {size !== 'compact' && <Text className="ml-1 shrink text-xs text-muted-foreground" numberOfLines={1}>{t('Jede Nachricht startet eine eigene Session mit eigenem Thread. Nicht auf dem Board.')}</Text>}
      </TabBar>
      <KeyboardAvoidingView behavior="padding" className="flex-1" enabled={!D}>
        <View className="min-h-0 flex-1">
          {quick.loaded && !rows.length ? (
            <EmptyState icon={MessagesSquare} title={t('Noch keine Nachrichten')} text={t('Eine kurze Frage an Hermes, ohne Karte: Jede Nachricht startet eine eigene Session, die Antwort kommt im Thread darunter.')} testID="quick-empty" />
          ) : (
            <ThreadList
              rows={rows}
              padX={pad}
              renderRow={(r) => r.kind === 'day' ? <DayDivider ts={r.ts} /> : <FeedRow item={r.item} open={openId === r.item.id} onImage={onImage} />}
              footer={older}
            />
          )}
        </View>
        {/* The composer pads itself by 12 px; the rest lines it up with the page (PAGE_PAD). */}
        <View className="bg-background" style={{ paddingHorizontal: pad - 12 }}>
          <Composer draftKey="quick-chat" placeholder={t('Nachricht an Hermes …')} onSend={async (msg) => { if (!(await sendQuick(msg))) return false }} />
        </View>
      </KeyboardAvoidingView>
      <Lightbox uri={lightbox?.uri ?? null} source={lightbox?.source} onClose={() => setLightbox(null)} />
    </View>
  )
}
