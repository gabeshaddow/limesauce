import React, { useLayoutEffect, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { columnsFor, rowsFor, rowSlice, scrollParentOf } from '../lib/virtualGrid'

// A responsive card grid that only mounts the rows near the viewport once the list is long.
// Short lists render as a plain CSS grid, exactly like `repeat(auto-fill, minmax(min, 1fr))`.
// Rows are measured after render, so cards of uneven height still lay out correctly. Each cell is a
// one-cell grid so the card stretches to the column, as it did when it was the grid item itself.
type Props<T> = {
  items: readonly T[]
  getKey: (item: T) => string
  renderItem: (item: T) => React.ReactNode
  minColWidth: number
  gap: number
  estimateRowHeight: number
  className?: string
  ariaLabel?: string
  // Lists at or under this size are not virtualized.
  threshold?: number
}

export function VirtualGrid<T>({ items, getKey, renderItem, minColWidth, gap, estimateRowHeight, className = '', ariaLabel, threshold = 48 }: Props<T>) {
  const cols = `repeat(auto-fill, minmax(min(100%, ${minColWidth}px), 1fr))`
  if (items.length <= threshold) {
    return <div role="list" aria-label={ariaLabel} className={`grid ${className}`} style={{ gridTemplateColumns: cols, gap }} data-virtual-grid="plain">
      {items.map(item => <div role="listitem" key={getKey(item)} className="min-w-0 grid">{renderItem(item)}</div>)}
    </div>
  }
  return <Windowed items={items} getKey={getKey} renderItem={renderItem} minColWidth={minColWidth} gap={gap} estimateRowHeight={estimateRowHeight} className={className} ariaLabel={ariaLabel} />
}

function Windowed<T>({ items, getKey, renderItem, minColWidth, gap, estimateRowHeight, className, ariaLabel }: Props<T>) {
  const ref = useRef<HTMLDivElement | null>(null)
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null)
  const [width, setWidth] = useState(0)
  const [margin, setMargin] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const parent = scrollParentOf(el)
    setScrollEl(parent)
    const measure = () => {
      setWidth(el.clientWidth)
      if (parent) setMargin(el.getBoundingClientRect().top - parent.getBoundingClientRect().top + parent.scrollTop)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    if (parent) ro.observe(parent)
    return () => ro.disconnect()
  }, [])
  const columns = columnsFor(width, minColWidth, gap)
  const rows = rowsFor(items.length, columns)
  const virtualizer = useVirtualizer({
    count: rows,
    getScrollElement: () => scrollEl,
    estimateSize: () => estimateRowHeight + gap,
    overscan: 3,
    scrollMargin: margin,
  })
  return <div ref={ref} role="list" aria-label={ariaLabel} className={`relative ${className || ''}`} style={{ height: virtualizer.getTotalSize() }} data-virtual-grid="windowed" data-rows={rows}>
    {virtualizer.getVirtualItems().map(row => (
      <div key={`${columns}:${row.index}`} ref={virtualizer.measureElement} data-index={row.index} role="presentation"
        className="absolute left-0 right-0 top-0 grid" style={{ transform: `translateY(${row.start - margin}px)`, gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gap, paddingBottom: gap }}>
        {rowSlice(items, row.index, columns).map(item => <div role="listitem" key={getKey(item)} className="min-w-0 grid">{renderItem(item)}</div>)}
      </div>
    ))}
  </div>
}
