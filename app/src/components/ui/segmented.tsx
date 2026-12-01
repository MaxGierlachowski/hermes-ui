import { Pressable, View } from 'react-native'
import { Text } from './text'
import { cn } from '@/lib/utils'
import { haptic } from '@/lib/haptics'
import { isWebDesktop as D } from '@/lib/web-input'

/** A row of toggle buttons (the web UI's outline ToggleGroup). */
export function Segmented<T extends string>({ value, options, onChange, grow, fit }: { value: T; options: { id: T; label: string; testID?: string }[]; onChange: (v: T) => void; grow?: boolean; fit?: boolean }) {
  // fit: segments as wide as their label plus an equal share of the rest (long labels on a phone).
  return (
    <View className={cn('flex-row rounded-lg border border-border', grow && 'flex-1')}>
      {options.map((o, i) => (
        <Pressable key={o.id} testID={o.testID} onPress={() => { haptic('select'); onChange(o.id) }} accessibilityRole="tab" accessibilityState={{ selected: value === o.id }}
          className={cn('items-center justify-center px-2.5 web:transition-colors', D ? 'h-7' : fit ? 'h-11 grow' : 'h-11 flex-1', i > 0 && 'border-l border-border', i === 0 && 'rounded-l-[7px]', i === options.length - 1 && 'rounded-r-[7px]', value === o.id ? 'bg-muted' : 'web:hover:bg-muted/50')}>
          <Text className={cn(D ? 'text-xs' : 'text-[13px]', value === o.id ? 'font-medium' : 'text-muted-foreground')}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  )
}
