// Pure helpers behind components/fields.tsx (unit-tested without a DOM).
export const HEX_COLOR = /^#[0-9a-fA-F]{6}$/

/** Caption engines store upper-case #RRGGBB. */
export function normalizeHex(v: string): string {
  return String(v || '').toUpperCase()
}

/** What the colour input shows: the stored value, or the fallback when the stored value is not a hex colour. */
export function colorInputValue(value: unknown, fallback?: string): string {
  if (fallback === undefined) return String(value ?? '')
  return HEX_COLOR.test(String(value || '')) ? String(value) : fallback
}
