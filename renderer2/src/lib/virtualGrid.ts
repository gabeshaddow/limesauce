// Layout math for VirtualGrid, matching CSS `repeat(auto-fill, minmax(<min>px, 1fr))`.
export function columnsFor(width: number, minColWidth: number, gap: number): number {
  if (!(width > 0)) return 1
  return Math.max(1, Math.floor((width + gap) / (minColWidth + gap)))
}

export function rowsFor(count: number, columns: number): number {
  return Math.ceil(Math.max(0, count) / Math.max(1, columns))
}

// The items of one virtual row.
export function rowSlice<T>(items: readonly T[], row: number, columns: number): T[] {
  return items.slice(row * columns, row * columns + columns)
}

// Nearest ancestor that scrolls vertically (the element the virtualizer listens to).
export function scrollParentOf(el: Element | null): HTMLElement | null {
  let node = el?.parentElement || null
  while (node) {
    const oy = getComputedStyle(node).overflowY
    if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') return node
    node = node.parentElement
  }
  return (document.scrollingElement as HTMLElement | null) || null
}
