// Settings → Labels: the labels of the active Bereich (Hermes projects in each of its agents, ADR 0024, 0025). Default is fixed; every
// other label can be renamed, recoloured and deleted. A new label gets its own folder for its chats.
import { useState } from 'react'
import { Pressable, View } from 'react-native'
import { Info, Lock, Pencil, Trash2 } from 'lucide-react-native'
import { LABEL_COLOR_KEYS, type Label, type LabelColor } from '@shared/labels'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Icon } from '@/components/ui/icon'
import { Notice } from '@/components/ui/notice'
import { LabelDot, bereichName, labelName, useLabels } from '@/components/labels'
import { createLabel, deleteLabel, toast, updateLabel, useStore } from '@/lib/store'
import { confirm } from '@/lib/confirm'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'
import { isWebDesktop as D } from '@/lib/web-input'
import { SettingRow, SettingsGroup } from './parts'

const SWATCH = D ? 'h-7 w-7' : 'h-11 w-11'
const failed = (err: unknown) => toast(err instanceof Error ? err.message : String(err), 'error')

/** The fixed palette: one swatch per theme token. */
export function ColorPicker({ value, onChange }: { value: LabelColor; onChange: (c: LabelColor) => void }) {
  return (
    <View className="flex-row flex-wrap gap-1.5" accessibilityRole="radiogroup">
      {LABEL_COLOR_KEYS.map((c) => (
        <Pressable key={c} onPress={() => onChange(c)} accessibilityRole="radio" accessibilityState={{ checked: value === c }} accessibilityLabel={c} testID={`color-${c}`}
          className={cn(SWATCH, 'items-center justify-center rounded-full border', value === c ? 'border-foreground' : 'border-transparent')}>
          <LabelDot color={c} className="h-4 w-4" />
        </Pressable>
      ))}
    </View>
  )
}

function LabelEditor({ label, onDone }: { label?: Label; onDone: () => void }) {
  const [name, setName] = useState(label?.name ?? '')
  const [color, setColor] = useState<LabelColor>(label?.color ?? 'blue')
  const [folder, setFolder] = useState('')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      if (label) await updateLabel(label.id, { name: name.trim(), color })
      else await createLabel({ name: name.trim(), color, ...(folder.trim() ? { folder: folder.trim() } : {}) })
      onDone()
    } catch (err) { failed(err) } finally { setBusy(false) }
  }
  return (
    <View className="gap-3 px-4 py-3" testID={label ? `label-editor-${label.id}` : 'label-new'}>
      <Input value={name} onChangeText={setName} placeholder={t('Name des Labels')} maxLength={40} autoFocus={!!label} testID="label-name" onSubmitEditing={save} />
      <ColorPicker value={color} onChange={setColor} />
      {!label && <Input value={folder} onChangeText={setFolder} placeholder={t('Ordner (optional, sonst ein eigener)')} autoCapitalize="none" autoCorrect={false} testID="label-folder" />}
      <View className="flex-row justify-end gap-2">
        {label && <Button variant="ghost" size="sm" onPress={onDone}><Text>{t('Abbrechen')}</Text></Button>}
        <Button size="sm" disabled={busy || !name.trim()} onPress={save} testID="label-save"><Text>{label ? t('Speichern') : t('Label anlegen')}</Text></Button>
      </View>
    </View>
  )
}

export function LabelsSection() {
  const labels = useLabels()
  const supported = useStore((s) => s.labels.supported)
  const counts = useStore((s) => s.labelCounts)
  const bereich = useStore((s) => s.agents?.bereich)
  const [editing, setEditing] = useState<string | null>(null)
  const remove = async (l: Label) => {
    const n = counts[l.id] ?? 0
    const ok = await confirm(t('Label „{name}“ löschen?', { name: l.name }), n === 1 ? t('Ein Chat trägt es. Er bleibt erhalten und zählt danach zu Default.') : n ? t('{n} Chats tragen es. Sie bleiben erhalten und zählen danach zu Default.', { n }) : t('Kein Chat trägt dieses Label.'), t('Löschen'))
    if (!ok) return
    try { await deleteLabel(l.id) } catch (err) { failed(err) }
  }
  if (!supported) {
    return (
      <Notice icon={Info} title={t('Labels braucht ein neueres Hermes')} testID="labels-unsupported">
        <Text className="text-sm text-muted-foreground">{t('Dieses Hermes-Gateway kennt keine Projekte (projects.*). Alle Chats tragen das Label Default.')}</Text>
      </Notice>
    )
  }
  return (
    <>
      <SettingsGroup title={t('Labels')} description={t('Im Bereich {name}, in jedem seiner Agenten. Jeder Chat trägt genau ein Label, gewählt beim Anlegen.', { name: bereich ? bereichName(bereich) : t('Allgemein') })} testID="labels-list">
        {labels.map((l) => editing === l.id ? <LabelEditor key={l.id} label={l} onDone={() => setEditing(null)} /> : (
          <SettingRow key={l.id} testID={`label-row-${l.id}`}
            label={<View className="flex-row items-center gap-2"><LabelDot color={l.color} /><Text className={cn('font-medium', D ? 'text-dense' : 'text-touch')}>{labelName(l)}</Text></View>}
            description={l.isDefault ? t('Alle Chats ohne eigenes Label. Fest, kann nicht gelöscht werden.') : l.path ? <Text className="font-mono text-xs text-muted-foreground" numberOfLines={1} ellipsizeMode="middle">{l.path}</Text> : undefined}>
            <Text className="text-xs tabular-nums text-muted-foreground">{(counts[l.id] ?? 0) === 1 ? t('1 Chat') : t('{n} Chats', { n: counts[l.id] ?? 0 })}</Text>
            {l.isDefault ? <Icon as={Lock} size={14} tone="muted-foreground" accessibilityLabel={t('Fest')} /> : (
              <>
                <Button variant="ghost" size="icon-sm" onPress={() => setEditing(l.id)} accessibilityLabel={t('Bearbeiten')} testID={`label-edit-${l.id}`}><Icon as={Pencil} size={14} /></Button>
                <Button variant="ghost" size="icon-sm" onPress={() => remove(l)} accessibilityLabel={t('Löschen')} testID={`label-delete-${l.id}`}><Icon as={Trash2} size={14} tone="destructive" /></Button>
              </>
            )}
          </SettingRow>
        ))}
      </SettingsGroup>
      <SettingsGroup title={t('Neues Label')}>
        <LabelEditor key={labels.length} onDone={() => toast(t('Label angelegt'), 'success')} />
      </SettingsGroup>
    </>
  )
}
