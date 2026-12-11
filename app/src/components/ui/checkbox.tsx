import { Pressable } from 'react-native'
import { Check } from 'lucide-react-native'
import { cn } from '@/lib/utils'
import { haptic } from '@/lib/haptics'
import { Icon } from '@/components/ui/icon'
import { isWebDesktop } from '@/lib/web-input'

/** The web UI's checkbox (shadcn): a rounded square, primary with a check when ticked; larger on touch. */
export function Checkbox({ checked, onCheckedChange, accessibilityLabel, disabled, testID, className }: { checked: boolean; onCheckedChange: (v: boolean) => void; accessibilityLabel?: string; disabled?: boolean; testID?: string; className?: string }) {
  const size = isWebDesktop ? 16 : 22
  return (
    <Pressable
      testID={testID}
      accessibilityRole="checkbox"
      accessibilityState={{ checked, disabled }}
      aria-checked={checked}
      accessibilityLabel={accessibilityLabel}
      disabled={disabled}
      hitSlop={isWebDesktop ? 6 : 11}
      onPress={() => { haptic('select'); onCheckedChange(!checked) }}
      style={{ width: size, height: size }}
      className={cn('items-center justify-center rounded-[4px] border web:transition-colors', checked ? 'border-primary bg-primary' : 'border-muted-foreground/50 bg-transparent dark:bg-input/30', disabled && 'opacity-50', className)}
    >
      {checked && <Icon as={Check} size={isWebDesktop ? 12 : 16} strokeWidth={3} tone="primary-foreground" />}
    </Pressable>
  )
}
