// An agent's routines (ADR 0025): its Hermes cron jobs, listed, paused, removed and added here. A routine
// can deliver its result into the agent's Bot Chat.
import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { Trash2 } from 'lucide-react-native'
import type { Routine } from '@shared/labels'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Icon } from '@/components/ui/icon'
import { Switch } from '@/components/ui/switch'
import { Spinner } from '@/components/ui/spinner'
import { addRoutine, loadRoutines, removeRoutine, setRoutine, toast } from '@/lib/store'
import { confirm } from '@/lib/confirm'
import { t } from '@/lib/i18n'

const failed = (err: unknown) => toast(err instanceof Error ? err.message : String(err), 'error')
const scheduleText = (s: Routine['schedule']) => (typeof s === 'string' ? s : s?.display || s?.expr || '')

export function Routines({ agent }: { agent: string }) {
  const [jobs, setJobs] = useState<Routine[] | null>(null)
  const [form, setForm] = useState({ name: '', schedule: '', prompt: '', botChat: true })
  const reload = () => loadRoutines(agent).then(setJobs, (err) => { setJobs([]); failed(err) })
  useEffect(() => { reload() }, [agent])
  const run = async (fn: () => Promise<unknown>) => { try { await fn() } catch (err) { failed(err) } await reload() }
  const add = () => run(async () => { await addRoutine(agent, form); setForm({ name: '', schedule: '', prompt: '', botChat: true }) })
  if (!jobs) return <View className="items-center py-3"><Spinner /></View>
  return (
    <View className="gap-3 pb-3" testID={`routines-${agent}`}>
      {jobs.length === 0 && <Text className="text-sm text-muted-foreground">{t('Noch keine Routinen.')}</Text>}
      {jobs.map((j) => (
        <View key={j.job_id} className="flex-row items-center gap-2" testID={`routine-${j.job_id}`}>
          <View className="min-w-0 flex-1">
            <Text className="text-sm font-medium" numberOfLines={1}>{j.name || j.job_id}</Text>
            <Text className="text-xs text-muted-foreground" numberOfLines={1}>{[scheduleText(j.schedule), j.prompt_preview].filter(Boolean).join(' · ')}</Text>
          </View>
          <Switch value={j.enabled !== false} onValueChange={(on) => run(() => setRoutine(agent, j.job_id, on ? 'resume' : 'pause'))} accessibilityLabel={t('Aktiv')} testID={`routine-toggle-${j.job_id}`} />
          <Button variant="ghost" size="icon-sm" accessibilityLabel={t('Löschen')} testID={`routine-delete-${j.job_id}`}
            onPress={async () => { if (await confirm(t('Routine „{name}“ löschen?', { name: j.name || j.job_id }), '', t('Löschen'))) run(() => removeRoutine(agent, j.job_id)) }}>
            <Icon as={Trash2} size={14} tone="destructive" />
          </Button>
        </View>
      ))}
      <View className="gap-2 rounded-lg border border-border p-3">
        <Input value={form.name} onChangeText={(name) => setForm({ ...form, name })} placeholder={t('Name, z. B. Morgenplan')} testID="routine-name" />
        <Input value={form.schedule} onChangeText={(schedule) => setForm({ ...form, schedule })} placeholder={t('Zeitplan, z. B. 0 8 * * * oder every 2h')} autoCapitalize="none" autoCorrect={false} testID="routine-schedule" />
        <Input value={form.prompt} onChangeText={(prompt) => setForm({ ...form, prompt })} placeholder={t('Was der Agent jedes Mal tun soll')} multiline className="min-h-16" testID="routine-prompt" />
        <View className="flex-row items-center gap-2">
          <Switch value={form.botChat} onValueChange={(botChat) => setForm({ ...form, botChat })} accessibilityLabel={t('Ergebnis in den Bot Chat')} />
          <Text className="flex-1 text-sm">{t('Ergebnis in den Bot Chat')}</Text>
          <Button size="sm" disabled={!form.schedule.trim() || !form.prompt.trim()} onPress={add} testID="routine-add"><Text>{t('Routine anlegen')}</Text></Button>
        </View>
      </View>
    </View>
  )
}
