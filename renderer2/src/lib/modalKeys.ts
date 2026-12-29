// Keyboard manners for every window that opens over the page, in one place: Tab stays inside the window that is on top,
// and when it closes the keyboard goes back to the button that opened it. Windows that already do this keep their own way.
const MODAL = '[role="dialog"][aria-modal="true"], dialog[open]'
const FLOATING = '[role="menu"], [role="listbox"], [role="dialog"]:not([aria-modal="true"])'
const STOPS = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), video[controls], audio[controls], summary, [contenteditable="true"], [tabindex]'

/** Where Tab goes next inside a window: an index to focus, or null when the browser's own step is right. */
export function nextStop(count: number, at: number, back: boolean): number | null {
  if (!count) return null
  if (at < 0) return back ? count - 1 : 0
  if (back) return at === 0 ? count - 1 : null
  return at === count - 1 ? 0 : null
}

const shown = (e: Element) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' }

function topModal(): HTMLElement | null {
  const open = [...document.querySelectorAll<HTMLElement>(MODAL)].filter(shown)
  return open[open.length - 1] || null
}

/** Radio buttons of one group are one stop, on the picked one, as the browser does it. */
function stopsIn(box: HTMLElement): HTMLElement[] {
  return [...box.querySelectorAll<HTMLElement>(STOPS)].filter(e => e.tabIndex >= 0 && shown(e)
    && !(e instanceof HTMLInputElement && e.type === 'radio' && e.name && !e.checked && box.querySelector(`input[type="radio"][name="${CSS.escape(e.name)}"]:checked`)))
}

/** A window or menu is open over the page, so Escape belongs to it. */
export const windowOpen = (): boolean => [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"], dialog[open]')].some(shown)

/** Is this Escape one step back inside the page? Not while typing, and not while a window is open over it. */
export function isStepBack(e: Pick<KeyboardEvent, 'key' | 'defaultPrevented' | 'target'>, open: () => boolean = windowOpen): boolean {
  if (e.key !== 'Escape' || e.defaultPrevented) return false
  const el = e.target as { closest?: (q: string) => unknown } | null
  return !el?.closest?.('input:not([type="range"]):not([type="checkbox"]):not([type="radio"]), textarea, select, [contenteditable="true"]') && !open()
}

export function installModalKeys(): () => void {
  let opener: HTMLElement | null = null
  let last: HTMLElement | null = null
  const onFocus = (e: FocusEvent) => {
    const t = e.target
    if (!(t instanceof HTMLElement)) return
    if (t.closest(MODAL)) { if (last && !last.closest(MODAL)) opener = last }
    else if (!topModal()) opener = null
    last = t
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Tab' || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return
    const box = topModal(), at = document.activeElement
    if (!box || (at && !box.contains(at) && at.closest(FLOATING))) return
    const stops = stopsIn(box), i = at ? stops.indexOf(at as HTMLElement) : -1
    // Focus on the window itself, or on something in it that is not a stop: the browser finds the next one.
    if (i < 0 && at && at !== document.body && box.contains(at) && !(e.shiftKey && at === box)) return
    const to = nextStop(stops.length, i, e.shiftKey)
    if (to == null) { if (!stops.length) e.preventDefault(); return }
    e.preventDefault(); stops[to].focus()
  }
  const back = () => {
    if (!opener || topModal()) return
    const at = document.activeElement
    if (at && at !== document.body) return
    const to = opener; opener = null
    if (to.isConnected && shown(to)) to.focus({ preventScroll: true })
  }
  // A window closes right after a key or a click, some with a short fade.
  const after = () => { if (opener) { setTimeout(back, 0); setTimeout(back, 260) } }
  document.addEventListener('focusin', onFocus)
  window.addEventListener('keydown', onKey)
  window.addEventListener('keyup', after)
  window.addEventListener('click', after)
  return () => { document.removeEventListener('focusin', onFocus); window.removeEventListener('keydown', onKey); window.removeEventListener('keyup', after); window.removeEventListener('click', after) }
}
