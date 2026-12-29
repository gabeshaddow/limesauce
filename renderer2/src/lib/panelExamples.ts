// Empty-state examples for the creative panels: the owner's own renders, from the personal pack's
// panel-examples.json (lib/exampleFiles.ts usePackLists). Pure data helpers; the cards live in components/PanelExamples.tsx.

export type PanelId = 'studio' | 'clips' | 'upscale' | 'editor'
export const PANEL_IDS: PanelId[] = ['studio', 'clips', 'upscale', 'editor']
export interface PanelExample {
  id: string; title: string; type: 'image' | 'video'; url: string; poster?: string; from?: string
  prompt?: string; model?: string; presetName?: string; settings: Record<string, unknown>
}

/** The examples for one panel (at most 6), dropping anything malformed or not a local file. */
export function panelExamples(panel: PanelId, all: Record<string, unknown[]>): PanelExample[] {
  return ((all[panel] || []) as PanelExample[]).filter(e => e && e.id && /^file:\/\/\//.test(e.url) && (e.type === 'image' || e.type === 'video') && e.settings && typeof e.settings === 'object').slice(0, 6)
}
