// Native builds: the app ships through the stores, a backend's UI build means nothing to it. The web
// variant (ui-build.web.ts) offers a reload when the backend serves a newer build.
import type { Backend } from './connection'

/** Whether the backend `b` serves the UI running here (only plain web from the backend's origin). */
export const servesThisUi = (_b: Backend | null) => false
export const runningBuild: string | null = null
export const handledBuild = (): string | null => null
export const markBuildHandled = (_build: string) => {}
export const reloadPage = () => {}
