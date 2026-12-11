import { useEffect } from 'react'
import { View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { requestRecordingPermissionsAsync } from 'expo-audio'
import { setTab, startDemo, toast, useStore } from '@/lib/store'
import { isSettingsSection, showInboxItem, showPluginItem, showSettings, showThread } from '@/lib/nav'
import { parsePluginTab } from '@shared/plugins'

/**
 * <scheme>://demo starts the demo mode without the pairing screen (for reviewers and screenshots).
 * Optional: ?mails=google (Mails with its own Gmail connection, an empty fake mailbox) with ?oauth=connected|reconnect (else not connected), ?tab=chat|inbox|library|plugin:<id>, ?quick=0 (an empty Chat tab), ?open=<plugin item> (with a plugin tab), ?plugins=off (no plugins), ?enable=<plugin,…> (switch on plugins the demo leaves off), ?thread=<demo chat id>, ?item=<inbox entry id> (the inbox at that entry, like a notification's tap), ?long=<n> (adds a chat with n messages, id demo-long, and a Chat-tab thread as long, id demo-q-long; paged like the server: 60 per window), ?board=<n> (n chats in Done), ?limits=1 (chats blocked by a usage limit: a Paseo agent and Hermes itself, and one being continued), ?settings=<section>[/<plugin>] (Settings at a section or a plugin's settings, e.g. plugins/example), ?models=off (the backend cannot list models: no model picker in New chat),
 * ?selftest=microphone|camera (asks for the device at once; checks a build's permission setup). Ignored while the app is paired with a backend.
 */
async function selfTest(kind: 'microphone' | 'camera') {
  const granted = kind === 'microphone'
    ? (await requestRecordingPermissionsAsync()).granted
    : await globalThis.navigator?.mediaDevices?.getUserMedia({ video: true }).then((s) => { s.getTracks().forEach((tr) => tr.stop()); return true }, () => false) ?? false
  toast(`${kind}: ${granted ? 'granted' : 'refused'}`, granted ? 'success' : 'error')
}

export default function DemoRoute() {
  const { tab, thread, item, long, board, limits, selftest, plugins, open, enable, settings, quick, models, mails, oauth } = useLocalSearchParams<{ tab?: string; thread?: string; item?: string; long?: string; board?: string; limits?: string; selftest?: string; plugins?: string; open?: string; enable?: string; settings?: string; quick?: string; models?: string; mails?: string; oauth?: string }>()
  const auth = useStore((s) => s.auth)
  const demo = useStore((s) => s.demo)
  useEffect(() => {
    if (auth === 'unknown') return
    ;(async () => {
      if (!demo && auth !== 'ok') await startDemo({ longThread: Number(long) || undefined, board: Number(board) || undefined, limits: limits === '1', plugins: plugins !== 'off', enable: enable ? String(enable).split(',') : undefined, quick: quick !== '0', models: models !== 'off', mails: mails ? String(mails) : undefined, oauth: oauth ? String(oauth) : undefined })
      const pluginTab = parsePluginTab(tab)
      setTab(tab === 'chat' || tab === 'inbox' || tab === 'library' ? tab : pluginTab ? (tab as `plugin:${string}`) : 'board')
      router.replace('/')
      if (pluginTab && open) showPluginItem(pluginTab.plugin, open)
      if (thread) showThread(thread)
      if (item) showInboxItem(item)
      const [section, plugin] = String(settings || '').split('/')
      if (isSettingsSection(section)) showSettings(section, plugin || undefined)
      // Permission check of a build: ask for the device at once, so the system dialog shows without
      // clicking (desktop-app: HERMES_UI_DESKTOP_ROUTE='/demo?selftest=microphone').
      if (selftest === 'microphone' || selftest === 'camera') selfTest(selftest)
    })()
  }, [auth === 'unknown'])
  return <View className="flex-1 bg-background" />
}
