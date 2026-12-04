// A plugin board's card, drawn from the view's fields only (title, subtitle, preview, badges, time).
// The look of SessionCard: the same densities on desktop and touch.
import { memo } from 'react'
import { View } from 'react-native'
import type { CardDef, Tone } from '@shared/plugins'
import type { Column } from '@shared/types'
import { StatusDot } from '@/components/status'
import { Text } from '@/components/ui/text'
import { Badge, type BadgeVariant } from '@/components/ui/badge'
import { CardShell } from '@/components/ui/card'
import { TONE_DOT, tone } from '@/components/ui/tone'
import { cn } from '@/lib/utils'
import { relTime } from '@/lib/i18n'
import { isWebDesktop as D } from '@/lib/web-input'

// Column dots, badges and notices by tone: the app's state colours (ui/tone).
export { TONE_DOT, TONE_SURFACE as TONE_BADGE, TONE_TEXT, tone } from '@/components/ui/tone'

const BADGE: Record<Tone, BadgeVariant> = { default: 'muted', info: 'info', success: 'success', warning: 'warning', danger: 'danger', muted: 'outline' }

/** `board`: the card sits on the board's columns and gets the board's status dot (pulsing in Doing). */
export const PluginCard = memo(function PluginCard({ card, dot, board, onPress, onLongPress }: { card: CardDef; dot?: Tone; board?: boolean; onPress: () => void; onLongPress?: () => void }) {
  return (
    <CardShell onPress={onPress} onLongPress={onLongPress} className="gap-1.5" accessibilityLabel={card.title} testID="plugin-card">
      <View className={cn('flex-row items-start', D ? 'gap-2' : 'gap-2.5')}>
        {board
          ? <StatusDot column={card.column as Column} running={card.column === 'doing'} className={D ? 'mt-[5px]' : 'mt-1.5'} />
          : <View className={cn('rounded-full', D ? 'mt-[5px] h-2 w-2' : 'mt-1.5 h-2.5 w-2.5', card.unread ? 'bg-primary' : TONE_DOT[dot || 'default'])} />}
        <Text className={cn('flex-1', card.unread ? 'font-semibold' : 'font-medium', D ? 'text-dense leading-[18px]' : 'text-touch leading-snug')} numberOfLines={2}>{card.title}</Text>
      </View>
      {!!card.subtitle && <Text className={cn('text-muted-foreground', D ? 'text-xs' : 'text-dense')} numberOfLines={1}>{card.subtitle}</Text>}
      {!!card.preview && <Text className={cn('text-muted-foreground/80', D ? 'text-xs leading-4' : 'text-dense')} numberOfLines={2}>{card.preview}</Text>}
      {(!!card.badges?.length || !!card.time) && (
        <View className="flex-row flex-wrap items-center gap-1">
          {card.badges?.slice(0, 4).map((b, i) => (
            <Badge key={`${b.label}-${i}`} size="sm" variant={BADGE[tone(b.tone)]}><Text numberOfLines={1}>{b.label}</Text></Badge>
          ))}
          {!!card.time && <Text className={cn('ml-auto tabular-nums', D ? 'text-meta text-muted-foreground' : 'text-xs text-muted-foreground')}>{relTime(card.time)}</Text>}
        </View>
      )}
    </CardShell>
  )
})
