// Native builds are no PWA: the same API as pwa.web.ts, all no-ops (deep links: +native-intent.tsx,
// push: notify.ts with FCM).
import type { PushSettings } from '@shared/types'
import type { StartLink } from './page-config'

export const registerServiceWorker = async () => null
export const takeStartLink = (): StartLink => ({ pairLink: null, route: null, compose: null, clean: '' })
export const onNavigateRequest = (_fn: (route: string) => void, _onPairLink: (link: string) => void) => () => {}
export type InstallState = 'installed' | 'prompt' | 'manual' | 'none'
export const installState = (): InstallState => 'none'
export const onInstallChange = (_l: () => void) => () => {}
export const promptInstall = async () => false
export const isIOS = false
export type WebPushResult = 'on' | 'denied' | 'unavailable' | 'backend-missing' | 'needs-install'
export const webPushEndpoint = async (): Promise<string | null> => null
export const enableWebPush = async (_settings: Partial<PushSettings>): Promise<{ state: WebPushResult; endpoint?: string }> => ({ state: 'unavailable' })
export const startPresence = () => {}
