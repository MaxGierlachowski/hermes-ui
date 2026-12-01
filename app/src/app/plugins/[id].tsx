// One plugin's settings: a form generated from its manifest (string, number, boolean, enum, list, secret).
// Secrets are write-only: the app shows whether one is set, never its value. Also: what the plugin may
// do (capabilities), what it needs in Hermes, and switching it on/off.
import { useEffect, useMemo, useState } from 'react'
import { Pressable, ScrollView, View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ArrowLeft, Check, KeyRound } from 'lucide-react-native'
import type { SettingDef } from '@shared/plugins'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { STATE_COLOR, STATE_LABEL, useConsent } from '@/components/plugins/PluginSettings'
import { capabilityLabel, pluginIcon, updatePlugin } from '@/lib/plugins'
import { toast, useStore } from '@/lib/store'
import { haptic } from '@/lib/haptics'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'

type Values = Record<string, unknown>
const asText = (def: SettingDef, v: unknown) => (def.type === 'string[]' ? (Array.isArray(v) ? v.join('\n') : '') : v == null ? '' : String(v))

function Field({ def, value, onChange, secret, onSecret, configured }: { def: SettingDef; value: unknown; onChange: (v: unknown) => void; secret: string | null | undefined; onSecret: (v: string | null | undefined) => void; configured: boolean }) {
  const label = (
    <View className="gap-0.5">
      <Text className="text-sm font-medium">{def.label}</Text>
      {!!def.description && <Text className="text-xs text-muted-foreground">{def.description}</Text>}
    </View>
  )
  if (def.type === 'boolean') {
    return (
      <View className="flex-row items-center gap-3">
        <View className="min-w-0 flex-1">{label}</View>
        <Switch value={!!value} onValueChange={onChange} accessibilityLabel={def.label} />
      </View>
    )
  }
  if (def.type === 'enum') {
    return (
      <View className="gap-2">
        {label}
        <View className="flex-row flex-wrap gap-2">
          {(def.options || []).map((o) => (
            <Pressable key={o.value} onPress={() => { haptic('select'); onChange(o.value) }} className={cn('h-10 flex-row items-center gap-1.5 rounded-lg border px-3', value === o.value ? 'border-primary bg-primary/10' : 'border-border')}>
              {value === o.value && <Icon as={Check} size={14} tone="primary" />}
              <Text className="text-sm">{o.label}</Text>
            </Pressable>
          ))}
        </View>
      </View>
    )
  }
  if (def.type === 'secret') {
    return (
      <View className="gap-2">
        {label}
        <View className="flex-row items-center gap-2">
          <Icon as={KeyRound} size={14} tone="muted-foreground" />
          <Text className="text-xs text-muted-foreground" testID={`secret-state-${def.key}`}>{secret === null ? t('wird gelöscht') : configured ? t('gesetzt (wird nie angezeigt)') : t('nicht gesetzt')}</Text>
          {configured && secret !== null && <Button variant="ghost" size="sm" onPress={() => onSecret(null)}><Text>{t('Löschen')}</Text></Button>}
        </View>
        <Input secureTextEntry autoCapitalize="none" autoCorrect={false} value={secret || ''} onChangeText={(v) => onSecret(v || undefined)} placeholder={configured ? t('Neuen Wert eingeben, um ihn zu ersetzen') : (def.placeholder || t('Wert eingeben'))} accessibilityLabel={def.label} />
      </View>
    )
  }
  const multiline = def.type === 'string[]' || !!def.multiline
  return (
    <View className="gap-2">
      {label}
      <Input
        value={asText(def, value)}
        onChangeText={(v) => onChange(def.type === 'string[]' ? v.split('\n') : v)}
        keyboardType={def.type === 'number' ? 'numeric' : 'default'}
        multiline={multiline}
        placeholder={def.placeholder || (def.type === 'string[]' ? t('Ein Eintrag pro Zeile') : undefined)}
        autoCapitalize="none"
        className={multiline ? 'min-h-[88px] py-2' : undefined}
        style={multiline ? { textAlignVertical: 'top' } : undefined}
        accessibilityLabel={def.label}
      />
    </View>
  )
}

export default function PluginSettingsScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const insets = useSafeAreaInsets()
  const p = useStore((s) => s.plugins.find((x) => x.id === id))
  const [values, setValues] = useState<Values>({})
  const [secrets, setSecrets] = useState<Record<string, string | null | undefined>>({})
  const [saving, setSaving] = useState(false)
  const { ask, node } = useConsent()
  useEffect(() => { if (p) setValues(p.values) }, [p?.id])
  const dirty = useMemo(() => !!p && (p.settings.some((d) => d.type !== 'secret' && JSON.stringify(values[d.key]) !== JSON.stringify(p.values[d.key])) || Object.values(secrets).some((v) => v !== undefined)), [p, values, secrets])

  if (!p) {
    return (
      <View className="flex-1 items-center justify-center bg-background p-6">
        <Text className="text-muted-foreground">{t('Plugin nicht gefunden')}</Text>
        <Button variant="outline" className="mt-4" onPress={() => router.back()}><Text>{t('Zurück')}</Text></Button>
      </View>
    )
  }
  const save = async () => {
    setSaving(true)
    const settings: Values = {}
    for (const d of p.settings) {
      if (d.type === 'secret' || JSON.stringify(values[d.key]) === JSON.stringify(p.values[d.key])) continue
      const v = values[d.key]
      settings[d.key] = d.type === 'string[]' ? (v as string[]).map((x) => x.trim()).filter(Boolean) : d.type === 'number' ? Number(v) : v
    }
    const sec = Object.fromEntries(Object.entries(secrets).filter(([, v]) => v !== undefined)) as Record<string, string | null>
    const next = await updatePlugin(p.id, { ...(Object.keys(settings).length ? { settings } : {}), ...(Object.keys(sec).length ? { secrets: sec } : {}) })
    setSaving(false)
    if (next) { setValues(next.values); setSecrets({}); toast(t('Gespeichert'), 'success') }
  }
  const missing = p.capabilities.filter((c) => !p.granted.includes(c))

  return (
    <View className="flex-1 bg-background">
      <View className="flex-row items-center gap-1 border-b border-border px-1 pb-1" style={{ paddingTop: insets.top + 2 }}>
        <Button variant="ghost" size="icon" onPress={() => router.back()} accessibilityLabel={t('Zurück')}><Icon as={ArrowLeft} /></Button>
        <Icon as={pluginIcon(p.icon)} size={18} />
        <Text className="flex-1 text-[17px] font-semibold">{p.name}</Text>
        <Switch value={p.enabled} onValueChange={(on) => { if (!on) updatePlugin(p.id, { enabled: false }); else ask(p) }} accessibilityLabel={p.enabled ? t('ausschalten') : t('einschalten')} />
        <View className="w-2" />
      </View>
      <ScrollView contentContainerClassName="mx-auto w-full max-w-[720px] gap-6 p-4" contentContainerStyle={{ paddingBottom: insets.bottom + 24 }} keyboardShouldPersistTaps="handled">
        <View className="gap-2">
          <View className="flex-row items-center gap-2">
            <View className={cn('h-2 w-2 rounded-full', STATE_COLOR[p.state])} />
            <Text className="text-sm">{t(STATE_LABEL[p.state])}</Text>
            <Text className="text-xs text-muted-foreground">v{p.version}</Text>
          </View>
          {!!p.message && p.state !== 'ok' && <Text className="text-sm text-muted-foreground" testID="plugin-state-message">{p.message}</Text>}
          {!!p.description && <Text className="text-sm text-muted-foreground">{p.description}</Text>}
        </View>

        <View className="gap-2">
          <Text className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('Darf')}</Text>
          <View className="gap-1.5 rounded-xl border border-border bg-card p-4">
            {p.capabilities.length === 0 && <Text className="text-sm text-muted-foreground">{t('nichts außer seine Ansicht zeigen')}</Text>}
            {p.capabilities.map((c) => (
              <View key={c} className="flex-row items-center gap-2">
                <Icon as={Check} size={14} tone={p.granted.includes(c) ? 'primary' : 'muted-foreground'} />
                <Text className={cn('flex-1 text-sm', !p.granted.includes(c) && 'text-muted-foreground')}>{capabilityLabel(c)}</Text>
                <Text className="font-mono text-[11px] text-muted-foreground">{c}</Text>
              </View>
            ))}
            {p.requires.hermesPlugins.length > 0 && <Text className="pt-2 text-xs text-muted-foreground">{t('Braucht in Hermes: {list}', { list: p.requires.hermesPlugins.join(', ') })}</Text>}
            {p.enabled && missing.length > 0 && (
              <Button className="mt-2" onPress={() => updatePlugin(p.id, { consent: p.capabilities })}><Text>{t('Zustimmen')}</Text></Button>
            )}
          </View>
        </View>

        {p.settings.length > 0 && (
          <View className="gap-2" testID="plugin-settings-form">
            <Text className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('Einstellungen')}</Text>
            <View className="gap-5 rounded-xl border border-border bg-card p-4">
              {p.settings.map((d) => (
                <Field
                  key={d.key}
                  def={d}
                  value={values[d.key]}
                  onChange={(v) => setValues((x) => ({ ...x, [d.key]: v }))}
                  secret={secrets[d.key]}
                  onSecret={(v) => setSecrets((x) => ({ ...x, [d.key]: v }))}
                  configured={!!(p.values[d.key] as { configured?: boolean } | undefined)?.configured}
                />
              ))}
            </View>
            <Button disabled={!dirty || saving} onPress={save} testID="plugin-settings-save"><Text>{saving ? t('Speichert …') : t('Speichern')}</Text></Button>
          </View>
        )}
      </ScrollView>
      {node}
    </View>
  )
}
