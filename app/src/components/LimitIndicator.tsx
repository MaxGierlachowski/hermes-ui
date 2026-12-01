// Usage limit of a chat (Session.limit, server src/agent-limit.mjs), in three places with the same tones
// and words: a badge on the board card, a banner above the composer, a minimal chip in the chat header.
//   switching  info tone, ArrowRightLeft: limit hit, another account takes over
//   waiting    warning tone, Hourglass: every account is limited, the next is free at HH:MM (live countdown)
import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { ArrowRightLeft, Hourglass, type LucideIcon } from 'lucide-react-native'
import type { SessionLimit } from '@shared/types'
import { Text } from '@/components/ui/text'
import { Icon } from '@/components/ui/icon'
import { Badge } from '@/components/ui/badge'
import { Notice } from '@/components/ui/notice'
import { TONE_ICON, TONE_TEXT, type Tone } from '@/components/ui/tone'
import { atTime, t, timeLeft } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/** The clock, re-rendered every `ms` (the countdown counts minutes). */
export function useNow(ms = 15_000, on = true) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!on) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(timer)
  }, [ms, on])
  return now
}

const LOOK: Record<SessionLimit['state'], { tone: Tone; icon: LucideIcon }> = {
  switching: { tone: 'info', icon: ArrowRightLeft },
  waiting: { tone: 'warning', icon: Hourglass },
}

/** "15:00 (in 2 h 10 min)"; empty once the reset is due. */
function when(resetAt: number, now: number) {
  const left = timeLeft(resetAt, now)
  return left ? t('{time} (in {left})', { time: atTime(resetAt, now), left }) : ''
}

/** The texts of a limit: short (card, header), title and description (banner), tooltip. */
export function limitText(l: SessionLimit, now = Date.now()) {
  const hermes = l.source === 'hermes'
  const account = l.account ? t(' auf {account}', { account: l.account }) : ''
  if (l.state === 'switching') {
    const short = l.target ? t('Limit · wechselt zu {target}', { target: l.target }) : t('Limit · wird gewechselt')
    const title = l.target ? t('Limit erreicht, wechselt zu {target}', { target: l.target }) : t('Limit erreicht, wird gewechselt')
    const body = t('„{agent}“ ist{account} ins Nutzungslimit gelaufen. Ein anderer Account ist frei, die Arbeit geht dort weiter. Bis dahin bleibt die Karte in Doing, du musst nichts tun.', { agent: l.agentTitle, account })
    return { short, title, body, header: t('Wechsel'), tip: `${title} · ${l.text}` }
  }
  const at = l.resetAt ? when(l.resetAt, now) : ''
  const due = !!l.resetAt && !at
  const short = at ? t('Alle im Limit · {when}', { when: at }) : due ? t('Alle im Limit · gleich frei') : t('Alle Accounts im Limit')
  const title = hermes
    ? (at ? t('Hermes im Limit, wieder frei um {when}', { when: at }) : due ? t('Hermes im Limit, gleich wieder frei') : t('Hermes im Limit'))
    : (at ? t('Alle Accounts im Limit, übernimmt um {when}', { when: at }) : due ? t('Alle Accounts im Limit, übernimmt gleich') : t('Alle Accounts im Limit'))
  const body = hermes
    ? t('Alle Modell-Zugänge von Hermes sind im Nutzungslimit. Sobald einer wieder frei ist, kannst du hier weiterschreiben.')
    : t('„{agent}“ ist{account} ins Nutzungslimit gelaufen und gerade ist kein anderer Account frei. Sobald der nächste frei wird, übernimmt er. Bis dahin bleibt die Karte in Doing, du musst nichts tun.', { agent: l.agentTitle, account })
  return { short, title, body, header: l.resetAt ? atTime(l.resetAt, now) : t('Limit'), tip: `${title} · ${l.text}` }
}

/** Board card: a compact chip, info (switching) or warning (waiting, with the time). */
export function LimitBadge({ limit, dense }: { limit: SessionLimit; dense?: boolean }) {
  const now = useNow(15_000, limit.state === 'waiting' && !!limit.resetAt)
  const { tone, icon } = LOOK[limit.state]
  const x = limitText(limit, now)
  return (
    <Badge variant={tone} size="sm" className="max-w-full self-start" testID={`limit-badge-${limit.state}`} accessibilityLabel={x.title}>
      <Icon as={icon} size={dense ? 12 : 13} tone={TONE_ICON[tone]} />
      <Text className={cn('shrink tabular-nums', dense ? 'text-meta' : 'text-xs', TONE_TEXT[tone])} numberOfLines={1}>{x.short}</Text>
    </Badge>
  )
}

/** Chat detail, above the composer: what happened, on which account, what happens next and when. */
export function LimitBanner({ limit, className }: { limit: SessionLimit; className?: string }) {
  const now = useNow(15_000, limit.state === 'waiting' && !!limit.resetAt)
  const { tone, icon } = LOOK[limit.state]
  const x = limitText(limit, now)
  return (
    <Notice tone={tone} icon={icon} title={x.title} testID={`limit-banner-${limit.state}`} className={cn('rounded-lg p-2.5', className)}>
      <Text className="text-xs leading-4 text-muted-foreground">{x.body}</Text>
      {!!limit.text && <Text className="font-mono text-meta text-muted-foreground" numberOfLines={2}>{limit.text}</Text>}
    </Notice>
  )
}

/** Chat header: icon and a short time, the details in the tooltip. */
export function LimitHeaderChip({ limit }: { limit: SessionLimit }) {
  const now = useNow(15_000, limit.state === 'waiting' && !!limit.resetAt)
  const { tone, icon } = LOOK[limit.state]
  const x = limitText(limit, now)
  return (
    <View className="flex-row items-center gap-1 px-1.5" testID={`limit-header-${limit.state}`} accessibilityLabel={x.title} {...({ dataSet: { tip: x.tip } } as object)}>
      <Icon as={icon} size={14} tone={TONE_ICON[tone]} />
      <Text className={cn('text-xs tabular-nums', TONE_TEXT[tone])} numberOfLines={1}>{x.header}</Text>
    </View>
  )
}
