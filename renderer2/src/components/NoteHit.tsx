import type { SearchHit } from '../lib/useVaultSearch'

export function SearchHitContent({ hit }: { hit: SearchHit }) {
  return <span className="block min-w-0 break-words">
    <span className="block text-caption font-semibold">{hit.title || hit.ref}</span>
    <span className="block text-caption text-faint break-all">{hit.path || hit.ref}</span>
    {hit.snippet && <span className="block text-caption text-dim mt-1 whitespace-pre-wrap">{hit.snippet}</span>}
  </span>
}
