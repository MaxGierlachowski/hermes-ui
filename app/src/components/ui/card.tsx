// The app's two card surfaces. CardShell: the board's card (SessionCard, plugin cards, the items of
// Skills & MCPs), the web UI's density with a mouse and a size up on touch screens. Card: a box of grouped
// content on a sheet or page (settings sections, the blocks of a detail view).
import * as React from 'react'
import { Pressable, View } from 'react-native'
import { cn } from '@/lib/utils'
import { haptic } from '@/lib/haptics'
import { isWebDesktop as D } from '@/lib/web-input'

export const CARD_SHELL = D
  ? 'rounded-lg border border-border bg-card px-3 py-2.5 web:transition-[border-color,box-shadow] web:duration-150 web:hover:border-foreground/20'
  : 'rounded-xl border border-border bg-card px-3.5 py-3 active:bg-accent'
/** Radius of CardShell, for wrappers that draw its selection ring (BoardColumns). */
export const CARD_RADIUS = D ? 'rounded-lg' : 'rounded-xl'

export function CardShell({ className, onPress, ...props }: React.ComponentProps<typeof Pressable> & { className?: string }) {
  return (
    <Pressable
      accessibilityRole="button"
      {...props}
      onPress={(e) => { haptic('select'); onPress?.(e) }}
      className={cn(CARD_SHELL, className)}
    />
  )
}

export function Card({ className, ...props }: React.ComponentProps<typeof View> & { className?: string }) {
  return <View className={cn('rounded-xl border border-border bg-card', className)} {...props} />
}
