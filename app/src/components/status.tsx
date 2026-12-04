import { useEffect } from 'react'
import { View } from 'react-native'
import Animated, { cancelAnimation, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated'
import { Bot, Clock, Laptop, LayoutGrid, MessageCircle, Terminal, Webhook, type LucideIcon } from 'lucide-react-native'
import type { AgentState, Column } from '@shared/types'
import { TONE_DOT, TONE_TEXT, type Tone } from '@/components/ui/tone'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'
import { isWebDesktop } from '@/lib/web-input'

// 8 px like the web board with a mouse, 10 px on touch screens.
const DOT = isWebDesktop ? 'h-2 w-2' : 'h-2.5 w-2.5'

// Column dots in the state colours (ui/tone): new is idle grey, doing info, waiting warning, done success.
export const COLUMN_COLOR: Record<Column, string> = {
  new: TONE_DOT.default,
  doing: TONE_DOT.info,
  waiting: TONE_DOT.warning,
  done: TONE_DOT.success,
}

/**
 * Status as a dot (web board): pulsing while Hermes works or a prompt waits. A board card passes its
 * column; anything else (an item of Skills & MCPs) passes a tone.
 */
export function StatusDot({ column, tone, running, pending, className, testID, label }: { column?: Column; tone?: Tone; running?: boolean; pending?: boolean; className?: string; testID?: string; label?: string }) {
  const pulse = useSharedValue(0)
  const active = running || pending
  useEffect(() => {
    if (active) pulse.value = withRepeat(withTiming(1, { duration: 1100 }), -1, false)
    else { cancelAnimation(pulse); pulse.value = 0 }
  }, [active])
  const ring = useAnimatedStyle(() => ({ opacity: active ? 0.6 * (1 - pulse.value) : 0, transform: [{ scale: 1 + pulse.value * 1.4 }] }))
  const color = pending ? TONE_DOT.warning : tone ? TONE_DOT[tone] : COLUMN_COLOR[column ?? 'new']
  return (
    <View className={cn(DOT, 'items-center justify-center', className)} testID={testID} accessibilityLabel={label} {...(label ? ({ dataSet: { tip: label } } as object) : {})}>
      {/* The Animated.View only pulses; the ring's looks sit on a plain View (NativeWind does not style reanimated's views on the web). */}
      <Animated.View style={[{ position: 'absolute' }, ring]}><View className={cn('rounded-full', DOT, color)} /></Animated.View>
      <View className={cn('rounded-full', DOT, color)} />
    </View>
  )
}

export const SOURCE_ICON: Record<string, LucideIcon> = { slack: MessageCircle, desktop: Laptop, kanban: LayoutGrid, cron: Clock, webhook: Webhook, oneshot: Terminal, cli: Terminal }
export const sourceIcon = (source: string) => SOURCE_ICON[source] || Bot

export const AGENT_STATE: Record<AgentState, { label: string; dot: string; text?: string }> = {
  running: { label: t('läuft'), dot: TONE_DOT.info },
  background: { label: t('arbeitet im Hintergrund'), dot: TONE_DOT.info },
  'needs-attention': { label: t('wartet auf Freigabe'), dot: TONE_DOT.warning, text: TONE_TEXT.warning },
  finished: { label: t('fertig'), dot: TONE_DOT.success },
  idle: { label: 'idle', dot: TONE_DOT.default },
  closed: { label: t('beendet'), dot: TONE_DOT.default },
  error: { label: t('Fehler'), dot: TONE_DOT.danger, text: TONE_TEXT.danger },
  archived: { label: t('archiviert'), dot: TONE_DOT.muted },
  unknown: { label: t('unbekannt'), dot: TONE_DOT.muted },
}

/** The state label; an agent working in the background says how many tasks run. */
export const agentStateLabel = (a: { state: AgentState; backgroundTasks?: number }) =>
  a.state === 'background' && a.backgroundTasks ? t('arbeitet im Hintergrund ({n})', { n: a.backgroundTasks }) : (AGENT_STATE[a.state] || AGENT_STATE.unknown).label

/** States in which the agent still works: in its turn, or on background tasks after it. */
export const agentBusy = (state: AgentState | undefined) => state === 'running' || state === 'background'

/** What an agent runs in the background, e.g. "Subagent: review docs · Shell: npm test" (paseo-mcp's task list). */
export const backgroundTaskText = (a: { backgroundTaskList?: { kind: string; description: string | null }[] }) =>
  (a.backgroundTaskList || []).map((x) => {
    const kind = x.kind === 'agent' ? t('Subagent') : x.kind === 'shell' ? 'Shell' : x.kind === 'monitor' ? 'Monitor' : t('Aufgabe')
    return x.description ? `${kind}: ${x.description}` : kind
  }).join(' · ')
