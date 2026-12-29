// v3 Phase 2: views stay mounted for instant tab switching, but a hidden view runs no timers.
// App.tsx wraps every pane in <PaneVisible value={isCurrent}>. Anything outside a pane (the rail, the status strip)
// counts as visible while the window is. usePoll / useTicker only run while both the pane and the window show.
import React, { createContext, useContext, useEffect, useRef, useState } from 'react'

const PaneVisibleContext = createContext(true)

export function PaneVisible({ value, children }: { value: boolean; children: React.ReactNode }) {
  const parent = useContext(PaneVisibleContext)
  return <PaneVisibleContext.Provider value={parent && value}>{children}</PaneVisibleContext.Provider>
}

function useDocumentVisible(): boolean {
  const [shown, setShown] = useState(() => typeof document === 'undefined' || document.visibilityState !== 'hidden')
  useEffect(() => {
    const on = () => setShown(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', on)
    return () => document.removeEventListener('visibilitychange', on)
  }, [])
  return shown
}

/** True while this view's pane is the current one and the window is not minimized or hidden. */
export function useViewVisible(): boolean {
  const pane = useContext(PaneVisibleContext)
  const doc = useDocumentVisible()
  return pane && doc
}

/**
 * Calls fn every ms while the view is visible and `enabled` is true. It also runs once right away, and again as
 * soon as a hidden view comes back, so the data is fresh without polling in the background.
 */
export function usePoll(fn: () => unknown, ms: number, enabled = true, { immediate = true }: { immediate?: boolean } = {}) {
  const visible = useViewVisible()
  const fnRef = useRef(fn)
  fnRef.current = fn
  useEffect(() => {
    if (!enabled || !visible || !(ms > 0)) return
    if (immediate) void fnRef.current()
    const t = setInterval(() => { void fnRef.current() }, ms)
    return () => clearInterval(t)
  }, [enabled, visible, ms, immediate])
}

/** Date.now() refreshed every ms while visible: for "started 2 min ago" style labels. */
export function useTicker(ms = 1000, enabled = true): number {
  const [now, setNow] = useState(() => Date.now())
  usePoll(() => setNow(Date.now()), ms, enabled)
  return now
}

/**
 * useEffect that only runs while the view is visible: the effect's cleanup runs when the view is hidden (so its
 * timers stop) and the effect runs again when the view comes back.
 */
export function useVisibleEffect(effect: React.EffectCallback, deps: React.DependencyList) {
  const visible = useViewVisible()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => (visible ? effect() : undefined), [visible, ...deps])
}
