import { Redirect, useLocalSearchParams } from 'expo-router'

/** The old address of a plugin's settings (before Settings had sections): /settings/plugins/<id>. */
export default function OldPluginSettings() {
  const { id } = useLocalSearchParams<{ id: string }>()
  return <Redirect href={{ pathname: '/settings/plugins/[id]', params: { id: String(id) } }} />
}
