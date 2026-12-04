// Desktop input on the web build (web-input.web.ts): keyboard sending and images by paste / drop in
// the composer, drag & drop of cards, right-click menus. Native: all no-ops.
import type { RefObject } from 'react'
import type { Upload } from '@shared/types'

export type DroppedImage = { uri: string; upload: Upload }
export function useComposerKeys(_ref: RefObject<unknown>, _opts: { onSend: () => void; onImages: (images: DroppedImage[]) => void }) {}
export function useCardDrag(_ref: RefObject<unknown>, _id: string, _onContextMenu?: (at: { x: number; y: number }) => void, _mime?: string) {}
export function useColumnDrop(_ref: RefObject<unknown>, _onDrop: (id: string) => void, _mime?: string): boolean { return false }
export function useSplitResize(_ref: RefObject<unknown>, _onResize: (dx: number) => void, _onEnd?: () => void) {}
export const isWebDesktop = false
/** Window-wide key handler (web); return true when the key was handled. */
export function useKeydown(_fn: (e: { key: string; meta: boolean; shift: boolean; alt: boolean; typing: boolean; prevented: boolean; preventDefault(): void }) => boolean | void) {}
export function useFileDrop(_ref: RefObject<unknown>, _onFile: (f: File) => void): boolean { return false }
export const pickFile = async (_accept: string): Promise<File | null> => null
