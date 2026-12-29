// The file being dragged from the media bin to the timeline. A drag carries only text between elements,
// and the timeline needs the length while the pointer is still moving (to draw where the clip will land),
// so the facts wait here for the length of one drag.
import type { DropInfo } from './editorView.ts'

export const MEDIA_DRAG_TYPE = 'application/x-limesauce-media'
let current: DropInfo | null = null
export const setDragMedia = (info: DropInfo | null) => { current = info }
export const getDragMedia = (): DropInfo | null => current
