// One plugin's settings, inside Settings → Plugins: a form generated from its manifest (string, number,
// boolean, enum, list, secret; a field with `when` only while other fields have those values), what it may do
// (capabilities), its account connection (oauth block, OAuthConnection), switching it on/off, and its upkeep
// (reload, logs, remove). Secrets are write-only: the app shows whether one is set, never its value.
import { useEffect, useMemo, useState } from 'react'
import { Pressable, View } from 'react-native'
import { ArrowLeft, Check, ChevronRight, KeyRound, RotateCw, Trash2, TriangleAlert } from 'lucide-react-native'
import type { PluginInfo, SettingDef } from '@shared/plugins'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Segmented } from '@/components/ui/segmented'
import { Notice } from '@/components/ui/notice'
import { useConsent } from '@/components/plugins/PluginSettings'
import { capabilityLabel, pluginIcon, reloadPlugin, updatePlugin, whenHolds } from '@/lib/plugins'
import { closeSettings } from '@/lib/nav'
import { toast, useStore } from '@/lib/store'
import { haptic } from '@/lib/haptics'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'
import { isWebDesktop as D } from '@/lib/web-input'
import { SettingRow, SettingsGroup } from './parts'
import { PluginState, SourceBadge, askRemove } from './PluginsSection'
import { LogLines } from './LogsDialog'
import { OAuthConnection } from './OAuthConnection'

type Values = Record<string, unknown>
const asText = (def: SettingDef, v: unknown) => (def.type === 'string[]' ? (Array.isArray(v) ? v.join('\n') : '') : v == null ? '' : String(v))

function Field({ def, value, onChange, secret, onSecret, configured }: { def: SettingDef; value: unknown; onChange: (v: unknown) => void; secret: string | null | undefined; onSecret: (v: string | null | undefined) => void; configured: boolean }) {
  if (def.type === 'boolean') {
    return <SettingRow label={def.label} description={def.description}><Switch value={!!value} onValueChange={onChange} accessibilityLabel={def.label} /></SettingRow>
  }
  if (def.type === 'enum') {
    const options = def.options || []
    return (
      <SettingRow label={def.label} description={def.description} stack>
        {options.length <= 4 ? (
          <Segmented fit value={String(value ?? '')} options={options.map((o) => ({ id: o.value, label: o.label }))} onChange={onChange} />
        ) : (
          <View className="flex-row flex-wrap justify-end gap-1.5">
            {options.map((o) => (
              <Pressable key={o.value} onPress={() => { haptic('select'); onChange(o.value) }} className={cn('flex-row items-center gap-1 rounded-md border px-2.5', D ? 'h-7' : 'h-11', value === o.value ? 'border-primary bg-primary/10' : 'border-border')}>
                {value === o.value && <Icon as={Check} size={12} tone="primary" />}
                <Text className={D ? 'text-xs' : 'text-sm'}>{o.label}</Text>
              </Pressable>
            ))}
          </View>
        )}
      </SettingRow>
    )
  }
  if (def.type === 'secret') {
    return (
      <SettingRow
        label={def.label}
        description={(
          <View className="flex-row items-center gap-1.5">
            <Icon as={KeyRound} size={12} tone="muted-foreground" />
            <Text className="text-xs text-muted-foreground" testID={`secret-state-${def.key}`}>{secret === null ? t('wird gelöscht') : configured ? t('gesetzt (wird nie angezeigt)') : t('nicht gesetzt')}</Text>
            {!!def.description && <Text className="shrink text-xs text-muted-foreground" numberOfLines={2}>· {def.description}</Text>}
          </View>
        )}
        stack
      >
        <View className="flex-row items-center gap-2">
          <Input className={D ? 'w-64' : 'flex-1'} secureTextEntry autoCapitalize="none" autoCorrect={false} value={secret || ''} onChangeText={(v) => onSecret(v || undefined)} placeholder={configured ? t('Neuen Wert eingeben, um ihn zu ersetzen') : (def.placeholder || t('Wert eingeben'))} accessibilityLabel={def.label} />
          {configured && secret !== null && <Button variant="ghost" size="sm" onPress={() => onSecret(null)}><Text>{t('Löschen')}</Text></Button>}
        </View>
      </SettingRow>
    )
  }
  const multiline = def.type === 'string[]' || !!def.multiline
  const input = (
    <Input
      value={asText(def, value)}
      onChangeText={(v) => onChange(def.type === 'string[]' ? v.split('\n') : v)}
      keyboardType={def.type === 'number' ? 'numeric' : 'default'}
      multiline={multiline}
      placeholder={def.placeholder || (def.type === 'string[]' ? t('Ein Eintrag pro Zeile') : undefined)}
      autoCapitalize="none"
      className={cn(multiline ? 'min-h-24 py-2' : D && (def.type === 'number' ? 'w-24' : 'w-64'))}
      style={multiline ? { textAlignVertical: 'top' } : undefined}
      accessibilityLabel={def.label}
    />
  )
  if (multiline) {
    return (
      <View className="gap-2 px-4 py-3">
        <View className="gap-0.5">
          <Text className={cn('font-medium', D ? 'text-dense' : 'text-touch')}>{def.label}</Text>
          {!!def.description && <Text className="text-xs text-muted-foreground">{def.description}</Text>}
        </View>
        {input}
      </View>
    )
  }
  return <SettingRow label={def.label} description={def.description} stack>{input}</SettingRow>
}

/** Desktop: "Plugins › Name" above the page; a phone shows the name in its screen header. */
function Crumbs({ p }: { p: PluginInfo }) {
  return (
    <View className="flex-row items-center gap-1">
      <Button variant="ghost" size="sm" onPress={closeSettings} accessibilityLabel={t('Zurück zu Plugins')} testID="plugin-settings-back" {...({ dataSet: { tip: `${t('Zurück')}  Esc` } } as object)}>
        <Icon as={ArrowLeft} size={14} /><Text>{t('Plugins')}</Text>
      </Button>
      <Icon as={ChevronRight} size={14} tone="muted-foreground" />
      <Text className="text-dense text-muted-foreground">{p.name}</Text>
    </View>
  )
}

export function PluginSettingsPage({ id }: { id: string }) {
  const p = useStore((s) => s.plugins.find((x) => x.id === id))
  const [values, setValues] = useState<Values>({})
  const [secrets, setSecrets] = useState<Record<string, string | null | undefined>>({})
  const [saving, setSaving] = useState(false)
  const [logs, setLogs] = useState(false)
  const { ask, node } = useConsent()
  useEffect(() => { if (p) setValues(p.values) }, [p?.id])
  const dirty = useMemo(() => !!p && (p.settings.some((d) => d.type !== 'secret' && JSON.stringify(values[d.key]) !== JSON.stringify(p.values[d.key])) || Object.values(secrets).some((v) => v !== undefined)), [p, values, secrets])

  if (!p) {
    return (
      <View className="items-start gap-3" testID="plugin-settings-missing">
        <Text className="text-muted-foreground">{t('Plugin nicht gefunden')}</Text>
        <Button variant="outline" onPress={closeSettings}><Text>{t('Zurück')}</Text></Button>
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
    <View className="gap-6" testID="plugin-settings-page">
      {D && <Crumbs p={p} />}
      <View className="flex-row items-start gap-3">
        <View className="h-11 w-11 items-center justify-center rounded-xl border border-border bg-muted"><Icon as={pluginIcon(p.icon)} size={22} /></View>
        <View className="min-w-0 flex-1 gap-1">
          <View className="flex-row flex-wrap items-center gap-x-2 gap-y-1">
            <Text className="text-lg font-semibold tracking-tight">{p.name}</Text>
            <Text className="text-xs tabular-nums text-muted-foreground">v{p.version}</Text>
            <SourceBadge p={p} />
          </View>
          <PluginState p={p} />
        </View>
        <Switch value={p.enabled} onValueChange={(on) => { if (!on) updatePlugin(p.id, { enabled: false }); else ask(p) }} accessibilityLabel={p.enabled ? t('ausschalten') : t('einschalten')} testID="plugin-settings-toggle" />
      </View>
      {!!p.description && <Text className="text-sm text-muted-foreground">{p.description}</Text>}
      {!!p.message && p.state !== 'ok' && (
        <Notice tone={p.state === 'error' ? 'danger' : 'warning'} icon={TriangleAlert} title={p.message} testID="plugin-state-message">
          {p.state === 'error' && <Pressable onPress={() => setLogs(true)}><Text className="text-xs text-muted-foreground underline">{t('Logs anzeigen')}</Text></Pressable>}
        </Notice>
      )}

      <SettingsGroup title={t('Darf')} description={p.requires.hermesPlugins.length ? t('Braucht in Hermes: {list}', { list: p.requires.hermesPlugins.join(', ') }) : undefined} testID="plugin-capabilities">
        {p.capabilities.length === 0 && <SettingRow label={t('nichts außer seine Ansicht zeigen')} />}
        {p.capabilities.map((c) => (
          <SettingRow
            key={c}
            label={<Text className={cn(D ? 'text-dense' : 'text-sm', !p.granted.includes(c) && 'text-muted-foreground')}>{capabilityLabel(c, p.oauth)}</Text>}
            description={<Text className="font-mono text-meta text-muted-foreground">{c}</Text>}
          >
            <Text className="text-xs text-muted-foreground">{p.granted.includes(c) ? t('erlaubt') : t('nicht erlaubt')}</Text>
          </SettingRow>
        ))}
      </SettingsGroup>
      {p.enabled && missing.length > 0 && (
        <Button className="self-start" onPress={() => updatePlugin(p.id, { consent: p.capabilities })}><Text>{t('Zustimmen')}</Text></Button>
      )}

      {p.settings.length > 0 && (
        <View className="gap-3" testID="plugin-settings-form">
          <SettingsGroup title={t('Einstellungen')}>
            {p.settings.filter((d) => whenHolds(d.when, values)).map((d) => (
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
          </SettingsGroup>
          <View className="flex-row justify-end">
            <Button disabled={!dirty || saving} onPress={save} testID="plugin-settings-save"><Text>{saving ? t('Speichert …') : t('Speichern')}</Text></Button>
          </View>
        </View>
      )}

      {!!p.oauth && whenHolds(p.oauth.when, values) && <OAuthConnection p={p} unsaved={dirty} />}

      <SettingsGroup title={t('Wartung')}>
        <SettingRow label={t('Neu laden')} description={t('Stoppt das Plugin, lädt seinen Code neu und startet es wieder, ohne das Backend neu zu starten.')}>
          <Button variant="outline" size="sm" onPress={() => reloadPlugin(p.id)} testID="plugin-reload"><Icon as={RotateCw} size={14} /><Text>{t('Neu laden')}</Text></Button>
        </SettingRow>
        <SettingRow label={t('Logs und Fehler')} description={t('Die letzten Meldungen des Plugins')}>
          <Button variant="outline" size="sm" onPress={() => setLogs((x) => !x)} testID="plugin-logs-toggle"><Text>{logs ? t('Ausblenden') : t('Anzeigen')}</Text></Button>
        </SettingRow>
        {logs && <View className="px-4 pb-4"><LogLines plugin={p} /></View>}
        {p.source === 'installed' ? (
          <SettingRow label={t('Entfernen')} description={p.installed ? t('Installiert von {from}', { from: p.installed.from }) : undefined}>
            <Button variant="destructive" size="sm" onPress={async () => { if (await askRemove(p)) closeSettings() }} testID="plugin-remove"><Icon as={Trash2} size={14} tone="primary-foreground" /><Text>{t('Entfernen …')}</Text></Button>
          </SettingRow>
        ) : (
          <SettingRow label={t('Gebündelt')} description={t('Kommt mit dem Backend und lässt sich nur ausschalten.')} />
        )}
      </SettingsGroup>
      {node}
    </View>
  )
}
