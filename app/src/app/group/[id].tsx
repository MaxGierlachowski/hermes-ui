// One group chat (ADR 0025): a Hermes hosted room whose members are agents of the active Bereich. The log is
// read in deltas (groups.log after the last seq), again on every `groups` event and every few seconds.
// @name addresses one member, @all everyone; without a mention the room's routing decides.
import { useEffect, useRef, useState } from 'react'
import { KeyboardAvoidingView, ScrollView, View, type ScrollViewInstance } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Pencil, Send, Square, Trash2 } from 'lucide-react-native'
import type { GroupEvent } from '@shared/labels'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Icon } from '@/components/ui/icon'
import { Markdown } from '@/components/Markdown'
import { ProjectLogo, agentName, useAgent } from '@/components/labels'
import { ScreenHeader } from '@/components/settings/parts'
import { disbandGroup, groupLog, renameGroup, sendGroup, stopGroup, toast, useStore } from '@/lib/store'
import { confirm } from '@/lib/confirm'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'

const failed = (err: unknown) => toast(err instanceof Error ? err.message : String(err), 'error')
const back = () => (router.canGoBack() ? router.back() : router.replace('/agents'))
const SHOWN = new Set(['message.user', 'message.member', 'turn.failed'])

function Bubble({ e }: { e: GroupEvent }) {
  const p = useAgent(e.actor.profile)
  const mine = e.kind === 'message.user'
  const text = String(e.payload?.text ?? '')
  if (e.kind === 'turn.failed') return <Text className="self-center text-xs text-muted-foreground">⚠️ {agentName(p, e.actor.profile || e.actor.id)}: {t('Antwort fehlgeschlagen')}</Text>
  return (
    <View className={cn('max-w-[85%] gap-1', mine ? 'self-end' : 'self-start')} testID={`group-event-${e.seq}`}>
      {!mine && (
        <View className="flex-row items-center gap-1.5">
          <ProjectLogo profile={p ?? { name: e.actor.profile || e.actor.id, label: e.actor.display_name || e.actor.id, hasAvatar: false }} size={18} />
          <Text className="text-xs font-medium text-muted-foreground">{e.actor.display_name || agentName(p, e.actor.profile || e.actor.id)}</Text>
        </View>
      )}
      <View className={cn('rounded-2xl px-3 py-2', mine ? 'bg-primary/10' : 'bg-muted')}><Markdown text={text} /></View>
    </View>
  )
}

export default function GroupScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const insets = useSafeAreaInsets()
  const room = useStore((s) => s.groups.rooms.find((r) => r.room_id === id))
  const rev = useStore((s) => s.groupsRev)
  const [events, setEvents] = useState<GroupEvent[]>([])
  const [text, setText] = useState('')
  const [naming, setNaming] = useState<string | null>(null)
  const seq = useRef(0)
  const scroll = useRef<ScrollViewInstance>(null)

  const read = async () => {
    try {
      const r = await groupLog(id, seq.current)
      if (!r.events?.length) return
      seq.current = r.events[r.events.length - 1].seq
      setEvents((old) => [...old, ...r.events])
    } catch { /* the next read catches up */ }
  }
  useEffect(() => { seq.current = 0; setEvents([]); read() }, [id])
  useEffect(() => { read() }, [rev])
  useEffect(() => { const timer = setInterval(read, 3000); return () => clearInterval(timer) }, [id])

  const send = async () => {
    const body = text.trim()
    if (!body) return
    setText('')
    try { await sendGroup(id, body); await read() } catch (err) { setText(body); failed(err) }
  }
  const mention = (handle: string) => setText((s) => `${s}${s && !s.endsWith(' ') ? ' ' : ''}@${handle} `)
  const shown = events.filter((e) => SHOWN.has(e.kind))
  const header = naming != null ? (
    <View className="flex-1 flex-row items-center gap-2">
      <Input value={naming} onChangeText={setNaming} autoFocus className="flex-1" testID="group-rename-input"
        onSubmitEditing={async () => { try { if (naming.trim()) await renameGroup(id, naming.trim()); setNaming(null) } catch (err) { failed(err) } }} />
    </View>
  ) : null
  return (
    <KeyboardAvoidingView behavior="padding" className="flex-1 bg-background" testID="group-screen">
      <ScreenHeader title={naming == null ? room?.name || t('Gruppenchat') : ''} onBack={back} right={(
        <View className="flex-row items-center">
          {header}
          <Button variant="ghost" size="icon-sm" onPress={() => setNaming(naming == null ? room?.name || '' : null)} accessibilityLabel={t('Umbenennen')} testID="group-rename"><Icon as={Pencil} size={16} /></Button>
          <Button variant="ghost" size="icon-sm" onPress={() => stopGroup(id).then(() => toast(t('Gestoppt'), 'success'), failed)} accessibilityLabel={t('Stoppen')} testID="group-stop"><Icon as={Square} size={16} /></Button>
          <Button variant="ghost" size="icon-sm" accessibilityLabel={t('Auflösen')} testID="group-disband"
            onPress={async () => { if (await confirm(t('Gruppenchat auflösen?'), t('Der Verlauf des Raums wird gelöscht. Die Chats der Agenten bleiben.'), t('Auflösen'))) { try { await disbandGroup(id); back() } catch (err) { failed(err) } } }}>
            <Icon as={Trash2} size={16} tone="destructive" />
          </Button>
        </View>
      )} />
      <ScrollView ref={scroll} className="flex-1" contentContainerClassName="mx-auto w-full max-w-3xl gap-3 p-4" onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}>
        {shown.length === 0 && <Text className="self-center text-sm text-muted-foreground">{t('Noch keine Nachrichten. Schreib der Gruppe, mit @name an einen Agenten.')}</Text>}
        {shown.map((e) => <Bubble key={e.seq} e={e} />)}
      </ScrollView>
      <View className="mx-auto w-full max-w-3xl gap-2 border-t border-border px-3 pt-2" style={{ paddingBottom: insets.bottom + 8 }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="gap-1.5">
          {['all', ...(room?.members.map((m) => m.handle) ?? [])].map((h) => (
            <Button key={h} variant="outline" size="sm" onPress={() => mention(h)} testID={`group-mention-${h}`}><Text>@{h}</Text></Button>
          ))}
        </ScrollView>
        <View className="flex-row items-end gap-2">
          <Input value={text} onChangeText={setText} placeholder={t('Nachricht an die Gruppe …')} multiline className="max-h-40 min-h-10 flex-1" testID="group-input"
            onKeyPress={(e) => { const n = e.nativeEvent as { key: string; shiftKey?: boolean }; if (n.key === 'Enter' && !n.shiftKey) { (e as unknown as { preventDefault(): void }).preventDefault(); send() } }} />
          <Button size="icon" onPress={send} disabled={!text.trim()} accessibilityLabel={t('Senden')} testID="group-send"><Icon as={Send} size={16} tone="primary-foreground" /></Button>
        </View>
      </View>
    </KeyboardAvoidingView>
  )
}
