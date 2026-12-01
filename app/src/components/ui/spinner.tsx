import { ActivityIndicator } from 'react-native'
import { useColorScheme } from 'nativewind'
import { THEME } from '@/lib/theme'

/** A small spinner in a theme colour (in a primary button: primary-foreground). */
export function Spinner({ tone = 'muted-foreground', size = 'small' }: { tone?: 'muted-foreground' | 'primary-foreground' | 'foreground'; size?: 'small' | 'large' }) {
  const { colorScheme } = useColorScheme()
  return <ActivityIndicator size={size} color={THEME[colorScheme === 'dark' ? 'dark' : 'light'][tone]} />
}
