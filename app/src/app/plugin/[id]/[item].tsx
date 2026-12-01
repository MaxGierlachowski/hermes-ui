import { useLocalSearchParams } from 'expo-router'
import { PluginDetail } from '@/components/plugins/PluginDetail'

/** A plugin item as a screen (phone, narrow window). The wide layout shows the same view next to the board. */
export default function PluginItemScreen() {
  const { id, item } = useLocalSearchParams<{ id: string; item: string }>()
  return <PluginDetail plugin={String(id)} item={String(item)} />
}
