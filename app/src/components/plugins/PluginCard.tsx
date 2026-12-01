// A plugin board's card, drawn from the view's fields only (title, subtitle, preview, badges, time).
// The look of SessionCard: the same densities on desktop and touch.
import { memo } from 'react'
import { Pressable, View } from 'react-native'
import type { CardDef, Tone } from '@shared/plugins'
import type { Column } from '@shared/types'
import { StatusDot } from '@/components/status'
import { Text } from '@/components/ui/text'
import { cn } from '@/lib/utils'
import { relTime } from '@/lib/i18n'
import { haptic } from '@/lib/haptics'
import { isWebDesktop as D } from '@/lib/web-input'

/** Column dots and badges by tone. */
export const TONE_DOT: Record<Tone, string> = {
  default: 'bg-zinc-400 dark:bg-zinc-500',
  info: 'bg-indigo-500',
  success: 'bg-emerald-500',
  warning: 'bg-amber-500',
  danger: 'bg-red-500',
  muted: 'bg-zinc-300 dark:bg-zinc-600',
}
export const TONE_BADGE: Record<Tone, string> = {
  default: 'border-border bg-muted/40',
  info: 'border-indigo-500/30 bg-indigo-500/10',
  success: 'border-emerald-500/30 bg-emerald-500/10',
  warning: 'border-amber-500/30 bg-amber-500/10',
  danger: 'border-red-500/30 bg-red-500/10',
  muted: 'border-border bg-transparent',
}
export const TONE_TEXT: Record<Tone, string> = {
  default: 'text-muted-foreground',
  info: 'text-indigo-700 dark:text-indigo-300',
  success: 'text-emerald-700 dark:text-emerald-300',
  warning: 'text-amber-700 dark:text-amber-300',
  danger: 'text-red-700 dark:text-red-300',
  muted: 'text-muted-foreground/80',
}
export const tone = (t?: string): Tone => (t && t in TONE_DOT ? (t as Tone) : 'default')

/** `board`: the card sits on the board's columns and gets the board's status dot (pulsing in Doing). */
export const PluginCard = memo(function PluginCard({ card, dot, board, onPress, onLongPress }: { card: CardDef; dot?: Tone; board?: boolean; onPress: () => void; onLongPress?: () => void }) {
  return (
    <Pressable
      onPress={() => { haptic('select'); onPress() }}
      onLongPress={onLongPress}
      className={cn(
        D ? 'gap-1.5 rounded-lg border border-border bg-card px-3 py-2.5 web:transition-[border-color,box-shadow] web:duration-150 web:hover:border-foreground/20'
          : 'gap-1.5 rounded-xl border border-border bg-card px-3.5 py-3 active:bg-accent',
      )}
      accessibilityRole="button"
      accessibilityLabel={card.title}
      testID="plugin-card"
    >
      <View className={cn('flex-row items-start', D ? 'gap-2' : 'gap-2.5')}>
        {board
          ? <StatusDot column={card.column as Column} running={card.column === 'doing'} className={D ? 'mt-[5px]' : 'mt-1.5'} />
          : <View className={cn('rounded-full', D ? 'mt-[5px] h-2 w-2' : 'mt-1.5 h-2.5 w-2.5', card.unread ? 'bg-primary' : TONE_DOT[dot || 'default'])} />}
        <Text className={cn('flex-1', card.unread ? 'font-semibold' : 'font-medium', D ? 'text-[13px] leading-[18px]' : 'text-[15px] leading-snug')} numberOfLines={2}>{card.title}</Text>
      </View>
      {!!card.subtitle && <Text className={cn('text-muted-foreground', D ? 'text-xs' : 'text-[13px]')} numberOfLines={1}>{card.subtitle}</Text>}
      {!!card.preview && <Text className={cn('text-muted-foreground/80', D ? 'text-xs leading-4' : 'text-[13px]')} numberOfLines={2}>{card.preview}</Text>}
      {(!!card.badges?.length || !!card.time) && (
        <View className="flex-row flex-wrap items-center gap-1">
          {card.badges?.slice(0, 4).map((b, i) => (
            <View key={`${b.label}-${i}`} className={cn('rounded-md border px-1.5 py-0.5', TONE_BADGE[tone(b.tone)])}>
              <Text className={cn('text-[11px]', TONE_TEXT[tone(b.tone)])} numberOfLines={1}>{b.label}</Text>
            </View>
          ))}
          {!!card.time && <Text className={cn('ml-auto tabular-nums', D ? 'text-[11px] text-muted-foreground' : 'text-xs text-muted-foreground')}>{relTime(card.time)}</Text>}
        </View>
      )}
    </Pressable>
  )
})
