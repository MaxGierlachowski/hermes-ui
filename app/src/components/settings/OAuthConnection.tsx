// A plugin's account connection (manifest oauth block, ADR 0024) inside its settings: connected as …, not
// connected, or connect again; "Connect with <provider>" opens the provider's page in the browser, whose
// redirect lands on the backend's own loopback address. A device elsewhere (a phone over iroh) ends on an error
// page there: the address it shows is pasted here instead. Generic: nothing here knows a provider.
import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { CircleCheck, CircleAlert, ExternalLink, Link2, Unlink } from 'lucide-react-native'
import type { OAuthStart, PluginInfo } from '@shared/plugins'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { Input } from '@/components/ui/input'
import { Notice } from '@/components/ui/notice'
import { ConfirmDialog } from '@/components/plugins/PluginDetail'
import { completePluginOAuth, disconnectPluginOAuth, scopeNames, startPluginOAuth } from '@/lib/plugins'
import { openExternal } from '@/lib/desktop'
import { toast } from '@/lib/store'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { isWebDesktop as D } from '@/lib/web-input'
import { SettingRow, SettingsGroup } from './parts'

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

export function OAuthConnection({ p, unsaved }: { p: PluginInfo; unsaved: boolean }) {
  const o = p.oauth!
  const [pending, setPending] = useState<OAuthStart | null>(null)
  const [busy, setBusy] = useState(false)
  const [pasted, setPasted] = useState('')
  const [ask, setAsk] = useState(false)
  // Connected meanwhile (the redirect reached the backend; SSE `plugins` refreshed the catalog): done.
  useEffect(() => { if (o.connected && pending) { setPending(null); setPasted(''); toast(t('Mit {provider} verbunden', { provider: o.provider }), 'success') } }, [o.connected])

  const connect = async () => {
    setBusy(true)
    try {
      const r = await startPluginOAuth(p.id)
      setPending(r)
      if (!r.demo) await openExternal(r.url)
    } catch (err) {
      toast(message(err), 'error')
    } finally { setBusy(false) }
  }
  const complete = async () => {
    setBusy(true)
    try {
      const r = await completePluginOAuth(p.id, pasted.trim())
      setPending(null)
      setPasted('')
      toast(r.account ? t('Verbunden als {account}', { account: r.account }) : t('Mit {provider} verbunden', { provider: o.provider }), 'success')
    } catch (err) {
      toast(message(err), 'error')
    } finally { setBusy(false) }
  }

  const state = o.connected ? 'connected' : o.needsReconnect ? 'reconnect' : 'off'
  const status = state === 'connected'
    ? (o.account ? t('Verbunden als {account}', { account: o.account }) : t('Verbunden'))
    : state === 'reconnect' ? t('Zugriff abgelaufen oder widerrufen: neu verbinden') : t('Nicht verbunden')
  const blocked = !o.clientConfigured || unsaved || !p.enabled

  return (
    <SettingsGroup title={t('Verbindung')} description={t('Zugriff: {scopes}', { scopes: scopeNames(o.scopes) })} testID="plugin-oauth">
      <SettingRow
        label={o.provider}
        description={(
          <View className="flex-row items-center gap-1.5">
            <Icon as={state === 'connected' ? CircleCheck : CircleAlert} size={13} tone={state === 'connected' ? 'success' : state === 'reconnect' ? 'warning' : 'muted-foreground'} />
            <Text className={cn('shrink text-xs', state === 'connected' ? 'text-foreground' : state === 'reconnect' ? 'text-warning' : 'text-muted-foreground')} testID="plugin-oauth-status">{status}</Text>
          </View>
        )}
        stack={!D}
      >
        <View className={cn('flex-row flex-wrap items-center gap-2', !D && 'justify-end')}>
          {state === 'connected' ? (
            <Button variant="outline" size="sm" onPress={() => setAsk(true)} disabled={busy} testID="plugin-oauth-disconnect"><Icon as={Unlink} size={14} /><Text>{t('Trennen')}</Text></Button>
          ) : (
            <Button size="sm" onPress={connect} disabled={busy || blocked} testID="plugin-oauth-connect">
              <Icon as={Link2} size={14} tone="primary-foreground" />
              <Text>{state === 'reconnect' ? t('Neu verbinden') : t('Mit {provider} verbinden', { provider: o.provider })}</Text>
            </Button>
          )}
        </View>
      </SettingRow>
      {state !== 'connected' && blocked && !pending && (
        <SettingRow label={<Text className="text-xs text-muted-foreground" testID="plugin-oauth-hint">{!p.enabled ? t('Schalte das Plugin zuerst ein.') : unsaved ? t('Erst speichern, dann verbinden.') : t('Trage zuerst Client-ID und Secret ein und speichere.')}</Text>} />
      )}
      {pending && state !== 'connected' && (
        <View className="gap-3 px-4 py-3" testID="plugin-oauth-pending">
          <Notice tone="info" icon={ExternalLink} title={t('Im Browser bei {provider} anmelden und zustimmen', { provider: o.provider })}>
            <Text className="text-xs text-muted-foreground">{t('Danach meldet sich das Backend hier von selbst. Die Seite öffnet sich nicht? Öffne sie erneut.')}</Text>
            {!pending.demo && <Button variant="ghost" size="sm" className="self-start" onPress={() => openExternal(pending.url)}><Text>{t('Seite erneut öffnen')}</Text></Button>}
          </Notice>
          <View className="gap-1.5">
            <Text className="text-xs text-muted-foreground">{t('Auf einem anderen Gerät (z. B. dem Handy) endet die Weiterleitung auf einer Fehlerseite, weil sie zum Backend-Rechner zeigt. Kopiere dann die Adresse aus der Adresszeile und füge sie hier ein:')}</Text>
            <Text selectable className="font-mono text-meta text-muted-foreground" numberOfLines={1}>{pending.redirectUri}?…</Text>
            <View className="flex-row items-center gap-2">
              <Input className="flex-1" value={pasted} onChangeText={setPasted} placeholder={t('Weiterleitungs-URL einfügen')} autoCapitalize="none" autoCorrect={false} accessibilityLabel={t('Weiterleitungs-URL einfügen')} testID="plugin-oauth-paste" />
              <Button variant="outline" size="sm" disabled={busy || !pasted.trim()} onPress={complete} testID="plugin-oauth-complete"><Text>{t('Abschließen')}</Text></Button>
            </View>
          </View>
        </View>
      )}
      <ConfirmDialog
        c={ask ? { title: t('Von {provider} trennen?', { provider: o.provider }), text: t('Das Backend widerruft den Zugriff bei {provider} und löscht seine Schlüssel. Das Plugin kann das Konto dann nicht mehr erreichen, bis du es neu verbindest.', { provider: o.provider }), confirmLabel: t('Trennen'), external: false } : null}
        onDone={async (yes) => { setAsk(false); if (yes && (await disconnectPluginOAuth(p.id))) toast(t('Getrennt'), 'success') }}
      />
    </SettingsGroup>
  )
}
