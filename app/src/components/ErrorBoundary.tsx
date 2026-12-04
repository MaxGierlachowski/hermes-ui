// A render error in one part of the UI stays in that part: it shows what went wrong and a way back
// instead of unmounting the whole app (React drops the entire tree on an uncaught render error, which
// left the desktop app as an empty grey window).
import { Component, type ReactNode } from 'react'
import { View } from 'react-native'
import { TriangleAlert } from 'lucide-react-native'
import { Text } from '@/components/ui/text'
import { Button } from '@/components/ui/button'
import { Icon } from '@/components/ui/icon'
import { t } from '@/lib/i18n'

export function ErrorView({ error, onRetry, onClose }: { error: Error; onRetry?: () => void; onClose?: () => void }) {
  return (
    <View className="flex-1 items-center justify-center gap-3 bg-background p-6" testID="error-view">
      <Icon as={TriangleAlert} size={20} tone="destructive" />
      <Text className="text-center text-sm font-medium">{t('Das konnte nicht angezeigt werden.')}</Text>
      <Text selectable className="max-w-md text-center font-mono text-xs text-muted-foreground" numberOfLines={4}>{error.message}</Text>
      <View className="flex-row gap-2">
        {onRetry && <Button variant="outline" size="sm" onPress={onRetry}><Text>{t('Erneut versuchen')}</Text></Button>}
        {onClose && <Button variant="ghost" size="sm" onPress={onClose}><Text>{t('Schließen')}</Text></Button>}
      </View>
    </View>
  )
}

/** Catches render errors of its children; `resetKey` changing (e.g. another chat opened) clears the error. */
export class ErrorBoundary extends Component<{ children: ReactNode; resetKey?: string; onClose?: () => void }, { error: Error | null; key?: string }> {
  state: { error: Error | null; key?: string } = { error: null, key: this.props.resetKey }
  static getDerivedStateFromError(error: Error) { return { error } }
  static getDerivedStateFromProps(props: { resetKey?: string }, state: { error: Error | null; key?: string }) {
    return props.resetKey !== state.key ? { error: null, key: props.resetKey } : null
  }
  componentDidCatch(error: Error) { console.error('[hermes-ui] render error', error) }
  render() {
    if (this.state.error) return <ErrorView error={this.state.error} onRetry={() => this.setState({ error: null })} onClose={this.props.onClose} />
    return this.props.children
  }
}
