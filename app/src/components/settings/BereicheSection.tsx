// Settings → Bereiche (ADR 0025): life areas such as Arbeit or Privat. A Bereich is a Hermes Desktop bot
// section; its agents work side by side on one board, share its labels and can reach each other. The lead
// agent opens the Bereich (its board, inbox and New Chat default). Allgemein holds every agent without one.
import { useState } from 'react'
import { View } from 'react-native'
import { Crown, Pencil, Trash2 } from 'lucide-react-native'
import { GENERAL_BEREICH, type Bereich } from '@shared/labels'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Icon } from '@/components/ui/icon'
import { Badge } from '@/components/ui/badge'
import { Spinner } from '@/components/ui/spinner'
import { AgentChip, bereichName } from '@/components/labels'
import { createBereich, deleteBereich, switchBereich, toast, updateBereich, useStore } from '@/lib/store'
import { confirm } from '@/lib/confirm'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'
import { isWebDesktop as D } from '@/lib/web-input'
import { SettingRow, SettingsGroup } from './parts'

const failed = (err: unknown) => toast(err instanceof Error ? err.message : String(err), 'error')

function BereichEditor({ bereich, onDone }: { bereich: Bereich; onDone: () => void }) {
  const [name, setName] = useState(bereich.name)
  const [busy, setBusy] = useState(false)
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); try { await fn() } catch (err) { failed(err) } finally { setBusy(false) } }
  return (
    <View className="gap-3 px-4 py-3" testID={`bereich-editor-${bereich.id}`}>
      {bereich.id !== GENERAL_BEREICH && (
        <View className="flex-row items-center gap-2">
          <Input value={name} onChangeText={setName} maxLength={40} className="flex-1" testID="bereich-name" />
          <Button size="sm" disabled={busy || !name.trim() || name.trim() === bereich.name} onPress={() => run(async () => { await updateBereich(bereich.id, { name: name.trim() }); onDone() })} testID="bereich-save"><Text>{t('Umbenennen')}</Text></Button>
        </View>
      )}
      {bereich.agents.length > 1 && (
        <View className="gap-1.5">
          <Text className="text-xs text-muted-foreground">{t('Leitender Agent: öffnet den Bereich und ist im Neuen Chat vorgewählt')}</Text>
          <View className="flex-row flex-wrap gap-1.5">
            {bereich.agents.map((a) => <AgentChip key={a} name={a} selected={bereich.lead === a} onPress={() => run(() => updateBereich(bereich.id, { lead: a }))} testID={`bereich-lead-${a}`} />)}
          </View>
        </View>
      )}
      <View className="flex-row justify-end"><Button variant="ghost" size="sm" onPress={onDone}><Text>{t('Fertig')}</Text></Button></View>
    </View>
  )
}

export function BereicheSection() {
  const bereiche = useStore((s) => s.bereiche)
  const [editing, setEditing] = useState<string | null>(null)
  const [name, setName] = useState('')
  if (!bereiche) return <View className="items-center py-8"><Spinner /></View>
  const remove = async (b: Bereich) => {
    if (!(await confirm(t('Bereich „{name}“ löschen?', { name: b.name }), t('Seine Agenten kommen nach Allgemein. Ihre Chats und Labels bleiben erhalten.'), t('Löschen')))) return
    try { await deleteBereich(b.id) } catch (err) { failed(err) }
  }
  const create = async () => {
    try { await createBereich(name.trim()); setName(''); toast(t('Bereich angelegt. Ordne ihm unter Agenten welche zu.'), 'success') } catch (err) { failed(err) }
  }
  return (
    <>
      <SettingsGroup title={t('Bereiche')} description={t('Die Agenten eines Bereichs arbeiten zusammen auf einem Board. Hermes selbst zieht keine harte Grenze zwischen Bereichen.')} testID="bereiche-list">
        {bereiche.bereiche.map((b) => editing === b.id ? <BereichEditor key={b.id} bereich={b} onDone={() => setEditing(null)} /> : (
          <SettingRow key={b.id} testID={`bereich-row-${b.id}`}
            label={<Text className={cn('font-medium', D ? 'text-dense' : 'text-touch')}>{bereichName(b)}</Text>}
            description={b.agents.length ? (
              <View className="mt-1 flex-row flex-wrap items-center gap-1">
                {b.agents.map((a) => <View key={a} className="flex-row items-center gap-0.5">{a === b.lead && <Icon as={Crown} size={11} tone="muted-foreground" />}<Text className="text-xs text-muted-foreground">{a}</Text></View>)}
              </View>
            ) : t('Noch keine Agenten')}>
            <Button variant="ghost" size="icon-sm" onPress={() => setEditing(b.id)} accessibilityLabel={t('Bearbeiten')} testID={`bereich-edit-${b.id}`}><Icon as={Pencil} size={14} /></Button>
            {b.id !== GENERAL_BEREICH && <Button variant="ghost" size="icon-sm" onPress={() => remove(b)} accessibilityLabel={t('Löschen')} testID={`bereich-delete-${b.id}`}><Icon as={Trash2} size={14} tone="destructive" /></Button>}
            {b.id === bereiche.active ? <Badge variant="success"><Text>{t('Aktiv')}</Text></Badge>
              : <Button variant="outline" size="sm" disabled={!b.lead} onPress={() => switchBereich(b.id)} testID={`bereich-switch-${b.id}`}><Text>{t('Wechseln')}</Text></Button>}
          </SettingRow>
        ))}
      </SettingsGroup>
      <SettingsGroup title={t('Neuer Bereich')} testID="bereich-new">
        <View className="flex-row items-center gap-2 px-4 py-3">
          <Input value={name} onChangeText={setName} placeholder={t('Name, z. B. Arbeit')} maxLength={40} className="flex-1" onSubmitEditing={create} testID="bereich-new-name" />
          <Button size="sm" disabled={!name.trim()} onPress={create} testID="bereich-create"><Text>{t('Anlegen')}</Text></Button>
        </View>
      </SettingsGroup>
    </>
  )
}
