// The ⓘ in the header: Claude usage of every account (Paseo's pool and Hermes' credentials, GET /api/usage),
// the 5-hour session and the weekly limit as bars with their reset.
import { useEffect, useState } from 'react'
import { Modal, Pressable, ScrollView, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Info, RefreshCw } from 'lucide-react-native'
import type { UsageAccount, UsageReport, UsageWindow } from '@shared/types'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { Spinner } from '@/components/ui/spinner'
import { EmptyBox } from '@/components/ui/empty'
import { DIALOG, DialogHeader, OVERLAY } from '@/components/ui/dialog'
import { api } from '@/lib/connection'
import { useLayer } from '@/lib/nav'
import { useKeydown } from '@/lib/web-input'
import { atTime, t } from '@/lib/i18n'
import { shadow } from '@/lib/shadow'
import { cn } from '@/lib/utils'

const KIND: Record<string, string> = { session: 'Sitzung (5 h)', week: 'Woche', opus: 'Woche Opus', sonnet: 'Woche Sonnet' }
const ERROR: Record<string, string> = { expired: 'Anmeldung abgelaufen, Hermes erneuert sie bei der nächsten Nutzung', unreachable: 'Nicht erreichbar' }
const barTone = (p: number) => (p >= 90 ? 'bg-destructive' : p >= 70 ? 'bg-warning' : 'bg-success')

function Bar({ w }: { w: UsageWindow }) {
  const p = Math.min(100, Math.max(0, w.usedPct ?? 0))
  const reset = w.resetsAt ? Date.parse(w.resetsAt) / 1000 : 0
  return (
    <View className="gap-1">
      <View className="flex-row items-baseline gap-2">
        <Text className="flex-1 text-sm">{w.kind ? t(KIND[w.kind]) : w.label || w.id}</Text>
        <Text className="text-sm font-medium tabular-nums">{w.usedPct == null ? '–' : `${Math.round(w.usedPct)} %`}</Text>
      </View>
      <View className="h-1.5 overflow-hidden rounded-full bg-muted">
        <View className={cn('h-full rounded-full', barTone(p))} style={{ width: `${p}%` }} />
      </View>
      {reset > 0 && <Text className="text-xs text-muted-foreground">{t('Reset {time}', { time: atTime(reset) })}</Text>}
    </View>
  )
}

function Account({ a }: { a: UsageAccount }) {
  const sub = a.source === 'paseo' ? `Paseo${a.active ? ` · ${t('aktiv')}` : ''}` : `Hermes · ${a.profile}`
  return (
    <View className="gap-3 rounded-lg border border-border p-3" testID={`usage-${a.key}`}>
      <View className="flex-row items-baseline gap-2">
        <Text className="flex-1 font-medium" numberOfLines={1}>{a.label}</Text>
        <Text className="text-xs text-muted-foreground">{sub}</Text>
      </View>
      {a.error
        ? <Text className="text-sm text-muted-foreground">{t(ERROR[a.error] || 'Keine Daten ({reason})', { reason: a.error })}</Text>
        : a.windows.length ? a.windows.map((w) => <Bar key={w.id} w={w} />) : <Text className="text-sm text-muted-foreground">{t('Keine Daten')}</Text>}
    </View>
  )
}

function UsageDialog({ onClose }: { onClose: () => void }) {
  const [report, setReport] = useState<UsageReport | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const insets = useSafeAreaInsets()
  const load = (fresh = false) => {
    setBusy(true)
    api<UsageReport>(`/api/usage${fresh ? '?fresh=1' : ''}`, { timeoutMs: 40_000 })
      .then((r) => { setReport(r); setError('') }, (e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false))
  }
  useEffect(() => load(), [])
  useLayer(true)
  useKeydown((e) => { if (e.key === 'Escape') { e.preventDefault(); onClose() } })
  return (
    <Modal transparent visible animationType="fade" onRequestClose={onClose}>
      <View className="flex-1 items-center justify-center p-4" style={{ paddingTop: insets.top + 16, paddingBottom: insets.bottom + 16 }}>
        <Pressable className={OVERLAY} onPress={onClose} accessibilityRole="none" />
        <View className={cn(DIALOG, 'max-h-full w-dialog max-w-full')} style={shadow('lg')} testID="usage-dialog">
          <DialogHeader title={t('Claude Nutzung')} subtitle={t('Alle Accounts von Paseo und Hermes')} onClose={onClose} />
          <ScrollView className="shrink" contentContainerClassName="gap-3 p-4">
            {error ? <Text className="text-sm text-destructive">{error}</Text>
              : !report ? <Spinner />
              : report.accounts.length ? report.accounts.map((a) => <Account key={a.key} a={a} />)
              : <EmptyBox>{t('Kein Claude Account gefunden.')}</EmptyBox>}
          </ScrollView>
          <View className="flex-row justify-end gap-2 border-t border-border px-4 py-3">
            <Button variant="outline" onPress={() => load(true)} disabled={busy} testID="usage-refresh"><Icon as={RefreshCw} size={14} /><Text>{t('Aktualisieren')}</Text></Button>
          </View>
        </View>
      </View>
    </Modal>
  )
}

export function UsageButton({ size = 'icon-sm' }: { size?: 'icon' | 'icon-sm' }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant="ghost" size={size} onPress={() => setOpen(true)} accessibilityLabel={t('Claude Nutzung')} testID="header-usage" {...({ dataSet: { tip: t('Claude Nutzung') } } as object)}>
        <Icon as={Info} size={size === 'icon' ? undefined : 16} tone="muted-foreground" />
      </Button>
      {open && <UsageDialog onClose={() => setOpen(false)} />}
    </>
  )
}
