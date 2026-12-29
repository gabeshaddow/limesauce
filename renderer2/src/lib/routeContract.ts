// Renderer-side consumer of the committed route contract (config/route-aliases.json,
// version 1, committed in 51e7380). Registry-level enforcement lives in
// route-registry.cjs (main process + tests); the renderer reads the same data file
// exactly like config/workspaces.json and mirrors the registry's resolution
// semantics one-to-one — tests/route-contract.test.ts asserts parity against the
// committed registry module across the whole contract surface.
import contractJson from '../../../config/route-aliases.json' with { type: 'json' }

export interface RouteDestination {
  id: string
  label: string
  hint: string
  sections: string[]
}

export interface RouteResolution {
  destination: string | null
  section: string | null
  record: { kind: string; id: string; label?: string | null } | null
  alias: string | null
  known: boolean
  fallback: boolean
  reason: string | null
}

export interface RoutePlace { label?: string; hint?: string; keywords?: string; of?: string; route?: string }

interface RouteAliasTarget {
  destination: string
  section?: string
  tabs?: Record<string, RouteAliasTarget>
  hidden?: boolean
  kind?: string
}

export const CONTRACT = contractJson as {
  name: string
  version: number
  railMax: number
  destinations: RouteDestination[]
  legacyRailIds: string[]
  aliases: Record<string, RouteAliasTarget>
  /** The one source for place names: every section, plus aliases and in-view places that need a name. */
  places?: Record<string, RoutePlace>
  recordPrefixes: Record<string, { destination: string }>
  workspaceDestination?: string
  fallback: { destination: string }
}

export const DESTINATIONS: RouteDestination[] = CONTRACT.destinations

export function destinationById(id: string): RouteDestination | undefined {
  return DESTINATIONS.find(d => d.id === id)
}

const PLACES: Record<string, RoutePlace> = CONTRACT.places || {}

/** Name, one-line hint and search words of a section, alias or destination, from the contract. */
export function place(id: string): RoutePlace {
  return PLACES[id] || {}
}

/** Human labels for the one-level section selectors, read from the contract's places. */
export const SECTION_LABELS: Record<string, string> = Object.fromEntries(
  DESTINATIONS.flatMap(d => d.sections).filter(s => PLACES[s]?.label).map(s => [s, PLACES[s].label as string]),
)

export function sectionLabel(section: string): string {
  return SECTION_LABELS[section] || section.charAt(0).toUpperCase() + section.slice(1)
}

/** Places inside a destination that are not sections (Figgsfield > History): label, route and owner. */
export function inViewPlaces(): { id: string; of: string; route: string; label: string; hint: string; keywords: string }[] {
  return Object.entries(PLACES).filter(([, p]) => p.of && p.route && p.label)
    .map(([id, p]) => ({ id, of: p.of as string, route: p.route as string, label: p.label as string, hint: p.hint || '', keywords: p.keywords || '' }))
}

/**
 * Faithful port of resolveWithContract in route-registry.cjs: same inputs, same
 * outputs (destination, section, record, known, fallback, reason). The registry
 * module remains the enforcement point for main-process code and the .cjs test
 * suite; this port exists so the renderer (a browser context without fs) can
 * resolve through the identical contract semantics.
 */
export function resolveContractParts(path: string, query: string, workspaces: { id: string; label?: string }[]): RouteResolution {
  const byId = new Map(DESTINATIONS.map(d => [d.id, d] as const))
  const fallbackDest =
    CONTRACT.fallback && byId.has(CONTRACT.fallback.destination)
      ? CONTRACT.fallback.destination
      : byId.size
        ? byId.keys().next().value
        : null

  const out: RouteResolution = { destination: null, section: null, record: null, alias: null, known: false, fallback: false, reason: null }
  if (!fallbackDest) {
    out.reason = 'contract declares no destinations'
    return out
  }
  const recover = (reason: string) => {
    out.destination = fallbackDest
    out.known = false
    out.fallback = true
    out.reason = reason
    return out
  }

  if (typeof path !== 'string' || (!path.trim() && !query.trim())) return recover('empty route')
  let explicit: string | null = null
  if (query) {
    const q = new URLSearchParams(query)
    explicit = q.get('tab') || q.get('section') || null
  }

  let id = path
  let pathSection: string | null = null
  const colon = id.indexOf(':')
  if (colon > 0) {
    const prefix = id.slice(0, colon)
    const rec = CONTRACT.recordPrefixes && CONTRACT.recordPrefixes[prefix]
    if (rec && byId.has(rec.destination)) {
      const recId = id.slice(colon + 1)
      if (!recId) return recover(`record route "${id}" is missing its id`)
      out.destination = rec.destination
      out.record = { kind: prefix, id: recId }
      out.alias = id
      out.known = true
      out.reason = `record route via prefix "${prefix}"`
      return out
    }
    pathSection = id.slice(colon + 1)
    if (pathSection === '') pathSection = null
    id = prefix
  }
  const section = explicit != null ? explicit : pathSection

  const entry = CONTRACT.aliases[id]
  if (!entry) {
    // Config-driven workspace records (hidden xport, future local tools) keep
    // working when explicitly linked: records of their destination, not a new tier.
    const ws = workspaces.find(w => w && w.id === id)
    if (ws && CONTRACT.workspaceDestination && byId.has(CONTRACT.workspaceDestination)) {
      out.destination = CONTRACT.workspaceDestination
      out.record = { kind: 'workspace', id: ws.id, label: typeof ws.label === 'string' ? ws.label : null }
      out.alias = id
      out.known = true
      out.reason = 'config-driven workspace record stays directly addressable'
      return out
    }
    return recover(`unknown route "${id}"`)
  }

  out.alias = id
  let target = entry
  if (section != null && entry.tabs && entry.tabs[section]) {
    target = entry.tabs[section]
  }
  if (!byId.has(target.destination)) {
    return recover(`alias "${id}" points at missing destination "${target.destination}"`)
  }

  out.destination = target.destination
  out.known = true
  if (target.section) {
    out.section = target.section
    if (section != null && section !== target.section) {
      out.reason = `section "${section}" is not a declared "${id}" section; using the destination default`
    }
  } else if (section != null) {
    const dest = byId.get(out.destination)
    if (dest && Array.isArray(dest.sections) && dest.sections.includes(section)) {
      out.section = section
    } else {
      out.reason = `section "${section}" is not a declared ${out.destination} section; opening the destination without it`
    }
  }
  return out
}

export function resolveContract(input: string, workspaces: { id: string; label?: string }[]): RouteResolution {
  if (typeof input !== 'string') return resolveContractParts('', '', workspaces)
  const raw = input.trim().replace(/^#\/?/, '')
  const [rawPath, query = ''] = raw.split('?')
  return resolveContractParts(rawPath, query, workspaces)
}

/** The name of the place a route id opens: its own name, else its section's, else its destination's. */
export function placeLabel(id: string): string {
  const res = resolveContractParts(id, '', [])
  if (res.fallback || !res.destination) return id
  if (PLACES[id]?.label && !PLACES[id].of) return PLACES[id].label as string
  return res.section ? sectionLabel(res.section) : destinationById(res.destination)?.label || id
}
