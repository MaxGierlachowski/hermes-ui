// The agents of the active Bereich and its group chats (ADR 0025): each agent's Bot Chat (where the others
// reach it with message_agent) and routines, the Bereich's group chats and a new one.
import { useState } from 'react'
import { Pressable, ScrollView, View } from 'react-native'
import { router } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Bot, ChevronDown, ChevronRight, Crown, Info, MessagesSquare } from 'lucide-react-native'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Icon } from '@/components/ui/icon'
import { Notice } from '@/components/ui/notice'
import { AgentChip, ProjectLogo, agentName, bereichName, useAgent } from '@/components/labels'
import { Routines } from '@/components/agents/Routines'
import { ScreenHeader, SettingsGroup } from '@/components/settings/parts'
import { createGroup, openBotChat, toast, useStore } from '@/lib/store'
import { showThread } from '@/lib/nav'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'
import type { AgentInfo } from '@shared/labels'

const failed = (err: unknown) => toast(err instanceof Error ? err.message : String(err), 'error')
const back = () => (router.canGoBack() ? router.back() : router.replace('/'))

function AgentRow({ agent }: { agent: AgentInfo }) {
  const p = useAgent(agent.name)
  const [open, setOpen] = useState(false)
  const bot = async () => { try { showThread(await openBotChat(agent.name)) } catch (err) { failed(err) } }
  return (
    <View className="px-4" testID={`agent-row-${agent.name}`}>
      <View className="min-h-14 flex-row items-center gap-3 py-2">
        <ProjectLogo profile={p ?? { name: agent.name, label: agent.name, hasAvatar: false }} size={32} />
        <View className="min-w-0 flex-1">
          <View className="flex-row items-center gap-1.5">
            <Text className="font-medium" numberOfLines={1}>{agentName(p, agent.name)}</Text>
            {agent.lead && <Icon as={Crown} size={12} tone="muted-foreground" accessibilityLabel={t('Leitend')} />}
            <View className={cn('h-1.5 w-1.5 rounded-full', agent.connected ? 'bg-success' : 'bg-warning')} accessibilityLabel={agent.connected ? t('verbunden') : t('nicht verbunden')} />
          </View>
          {!!p?.description && <Text className="text-xs text-muted-foreground" numberOfLines={1}>{p.description}</Text>}
        </View>
        <Button variant="outline" size="sm" onPress={bot} testID={`agent-botchat-${agent.name}`}><Icon as={Bot} size={14} /><Text>{t('Bot Chat')}</Text></Button>
        <Button variant="ghost" size="sm" onPress={() => setOpen(!open)} accessibilityState={{ expanded: open }} testID={`agent-routines-${agent.name}`}>
          <Text>{t('Routinen')}</Text><Icon as={open ? ChevronDown : ChevronRight} size={14} />
        </Button>
      </View>
      {open && <Routines agent={agent.name} />}
    </View>
  )
}

function NewGroup({ agents }: { agents: AgentInfo[] }) {
  const [name, setName] = useState('')
  const [members, setMembers] = useState<string[]>([])
  const toggle = (a: string) => setMembers(members.includes(a) ? members.filter((x) => x !== a) : [...members, a])
  const create = async () => {
    try {
      const room = await createGroup({ name: name.trim(), members })
      setName(''); setMembers([])
      if (room) router.push({ pathname: '/group/[id]', params: { id: room.room_id } })
    } catch (err) { failed(err) }
  }
  return (
    <View className="gap-3 px-4 py-3" testID="group-new">
      <Input value={name} onChangeText={setName} placeholder={t('Name der Gruppe (optional)')} maxLength={80} testID="group-name" />
      <Text className="text-xs text-muted-foreground">{t('Mitglieder: 2 bis 6 Agenten dieses Bereichs')}</Text>
      <View className="flex-row flex-wrap gap-1.5">
        {agents.map((a) => <AgentChip key={a.name} name={a.name} selected={members.includes(a.name)} onPress={() => toggle(a.name)} testID={`group-member-${a.name}`} />)}
      </View>
      <View className="flex-row justify-end"><Button size="sm" disabled={members.length < 2 || members.length > 6} onPress={create} testID="group-create"><Text>{t('Gruppe anlegen')}</Text></Button></View>
    </View>
  )
}

export default function AgentsScreen() {
  const insets = useSafeAreaInsets()
  const agents = useStore((s) => s.agents)
  const groups = useStore((s) => s.groups)
  if (!agents) {
    return (
      <View className="flex-1 bg-background">
        <ScreenHeader title={t('Agenten und Gruppen')} onBack={back} />
        <View className="p-4"><Notice icon={Info} title={t('Braucht ein neueres Hermes UI Backend')}><Text className="text-sm text-muted-foreground">{t('Dieses Backend kennt keine Bereiche.')}</Text></Notice></View>
      </View>
    )
  }
  return (
    <View className="flex-1 bg-background" testID="agents-screen">
      <ScreenHeader title={`${t('Agenten und Gruppen')} · ${bereichName(agents.bereich)}`} onBack={back} />
      <ScrollView contentContainerClassName="mx-auto w-full max-w-3xl gap-6 p-4" contentContainerStyle={{ paddingBottom: insets.bottom + 24 }} keyboardShouldPersistTaps="handled">
        <SettingsGroup title={t('Agenten')} description={t('Ihr Bot Chat ist die Adresse, über die andere Agenten sie mit message_agent erreichen.')} testID="agents-list">
          {agents.agents.map((a) => <AgentRow key={a.name} agent={a} />)}
        </SettingsGroup>
        {!groups.supported ? (
          <Notice icon={Info} title={t('Gruppenchats braucht ein neueres Hermes')} testID="groups-unsupported">
            <Text className="text-sm text-muted-foreground">{t('Dieses Hermes-Gateway kennt keine Gruppenräume (groups.*).')}</Text>
          </Notice>
        ) : (
          <>
            {groups.rooms.length > 0 && (
              <SettingsGroup title={t('Gruppenchats')} testID="groups-list">
                {groups.rooms.map((g) => (
                  <Pressable key={g.room_id} onPress={() => router.push({ pathname: '/group/[id]', params: { id: g.room_id } })} className="min-h-12 flex-row items-center gap-3 px-4 py-2 active:bg-accent web:hover:bg-muted" testID={`group-row-${g.room_id}`}>
                    <Icon as={MessagesSquare} size={16} tone="muted-foreground" />
                    <Text className="flex-1 font-medium" numberOfLines={1}>{g.name}</Text>
                    <View className="flex-row -space-x-1">{g.members.map((m) => <MemberLogo key={m.member_id} profile={m.profile} />)}</View>
                    <Icon as={ChevronRight} size={16} tone="muted-foreground" />
                  </Pressable>
                ))}
              </SettingsGroup>
            )}
            {agents.agents.length > 1 && <SettingsGroup title={t('Neuer Gruppenchat')} description={t('Ein Raum, in dem mehrere Agenten mitlesen und antworten. Mit @name sprichst du einen gezielt an.')}><NewGroup agents={agents.agents} /></SettingsGroup>}
          </>
        )}
      </ScrollView>
    </View>
  )
}

function MemberLogo({ profile }: { profile: string }) {
  const p = useAgent(profile)
  return <ProjectLogo profile={p ?? { name: profile, label: profile, hasAvatar: false }} size={20} />
}
