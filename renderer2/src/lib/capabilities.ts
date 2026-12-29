// The capability registry in the renderer: the same config/capabilities.json that capabilities.cjs
// enforces in main. The Home chat buttons and the command palette read it from here, so a tool added
// to the registry shows up in both without editing either.
import data from '../../../config/capabilities.json' with { type: 'json' }

export interface CapInput { name: string; type: string; required?: boolean }
export interface Capability {
  id: string; label: string; says: string; page: string | null
  inputs: CapInput[]; output: string; effects: string[]; bridge: string | null
  chat?: { kind: string; button: string; value: string }
  palette?: { label: string; hint?: string }
}

export const GATED_EFFECTS = ['publish', 'upload', 'spend', 'message']
export const CAPABILITIES: Capability[] = (data as { capabilities: Capability[] }).capabilities
export const PAGES: Record<string, string> = (data as { pages: Record<string, string> }).pages

export const needsApproval = (c: Capability) => c.effects.some(e => GATED_EFFECTS.includes(e))
export const capability = (id: string) => CAPABILITIES.find(c => c.id === id) || null

/** Capabilities the Home chat may offer as buttons. Gated ones never are (the JSON check refuses them too). */
export const chatCapabilities = () => CAPABILITIES.filter(c => c.chat && !needsApproval(c))
export const chatKinds = () => chatCapabilities().map(c => c.chat!.kind)
export const chatButton = (kind: string) => chatCapabilities().find(c => c.chat!.kind === kind)?.chat!.button || 'Open'

/** Command palette entries: label, hint and the page that runs it. */
export const paletteCapabilities = () => CAPABILITIES.filter(c => c.palette && c.page && !needsApproval(c))
  .map(c => ({ id: c.id, label: c.palette!.label, hint: c.palette!.hint || c.says, page: c.page! }))
