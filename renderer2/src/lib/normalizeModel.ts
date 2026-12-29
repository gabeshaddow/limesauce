// One model row as the lists use it. On its own so Home can count models without loading the whole Models page.
import type { ModelCatalogEntry, ModelCatalogItem } from './api'

export function normalizeModel(item: ModelCatalogItem, index: number): ModelCatalogEntry {
  const m = item as Partial<ModelCatalogEntry>
  const compatible = m.compatible === true && Boolean(m.id)
  return { ...m, id: m.id || `legacy:${index}:${item.name}`, name: item.name,
    path: m.path || '', bytes: Number.isFinite(item.bytes) && item.bytes >= 0 ? item.bytes : 0,
    kind: m.kind || 'Unknown', description: m.description?.trim() || 'No description available in local metadata.',
    compatible, blocker: m.blocker || (compatible ? undefined : 'Local compatibility has not been confirmed.') }
}
