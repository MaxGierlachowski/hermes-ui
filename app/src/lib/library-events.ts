// The `library` live event (skills or MCP servers changed on the backend), between the store's event
// stream and the library tab, without an import cycle between the two.
const listeners = new Set<(d: { rev: number; reason: string }) => void>()
export const onLibraryEvent = (fn: (d: { rev: number; reason: string }) => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }
export const emitLibraryEvent = (d: { rev: number; reason: string }) => listeners.forEach((l) => l(d))
