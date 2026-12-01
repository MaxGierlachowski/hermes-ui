import * as React from 'react'
import { View } from 'react-native'
import { cva, type VariantProps } from 'class-variance-authority'
import { TextClassContext } from './text'
import { TONE_SURFACE, TONE_TEXT } from './tone'
import { cn } from '@/lib/utils'

// default: a pill (states, counts); sm: the board's chip (rounded-md, 11 px), for targets, labels and the
// badges of plugin cards. The tones are the state colours of ui/tone.
const badgeVariants = cva('flex-row items-center gap-1 border', {
  variants: {
    variant: {
      default: 'border-transparent bg-primary',
      secondary: 'border-transparent bg-secondary',
      outline: 'border-border',
      muted: TONE_SURFACE.default,
      info: TONE_SURFACE.info,
      success: TONE_SURFACE.success,
      warning: TONE_SURFACE.warning,
      danger: TONE_SURFACE.danger,
    },
    size: { default: 'rounded-full px-2 py-0.5', sm: 'rounded-md px-1.5 py-0.5' },
  },
  defaultVariants: { variant: 'default', size: 'default' },
})
const badgeText = cva('', {
  variants: {
    variant: {
      default: 'text-primary-foreground',
      secondary: 'text-secondary-foreground',
      outline: 'text-muted-foreground',
      muted: TONE_TEXT.default,
      info: TONE_TEXT.info,
      success: TONE_TEXT.success,
      warning: TONE_TEXT.warning,
      danger: TONE_TEXT.danger,
    },
    size: { default: 'text-xs font-medium', sm: 'text-meta' },
  },
  defaultVariants: { variant: 'default', size: 'default' },
})

export type BadgeVariant = NonNullable<VariantProps<typeof badgeVariants>['variant']>

export function Badge({ className, variant, size, ...props }: React.ComponentProps<typeof View> & VariantProps<typeof badgeVariants> & { className?: string }) {
  return (
    <TextClassContext.Provider value={badgeText({ variant, size })}>
      <View className={cn(badgeVariants({ variant, size }), className)} {...props} />
    </TextClassContext.Provider>
  )
}
