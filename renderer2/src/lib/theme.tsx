import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { ambient } from './ambient'

/** Two intentional themes. Saved values from older builds (modern, runeforge) load as dark. */
export type ThemeId = 'dark' | 'light'
export interface SoundToggles {
  rain: boolean
  fire: boolean
  ui: boolean
}

interface ThemeState {
  theme: ThemeId
  setTheme: (t: ThemeId) => void
  reducedMotion: boolean
  setReducedMotion: (v: boolean) => void
  sounds: SoundToggles
  setSound: (k: keyof SoundToggles, v: boolean) => void
  textSize: TextSize
  setTextSize: (v: TextSize) => void
}

/** The whole app, in percent. Bigger text needs bigger boxes, so everything grows together and the pages re-flow. */
export const TEXT_SIZES = [100, 110, 125, 150] as const
export type TextSize = typeof TEXT_SIZES[number]

const LS = { theme: 'cc-theme-v2', motion: 'cc-reduced-motion', sounds: 'cc-sounds', textSize: 'ls-text-size' }
const defaultSounds: SoundToggles = { rain: false, fire: false, ui: false }

const ThemeCtx = createContext<ThemeState>({
  theme: 'dark',
  setTheme: () => {},
  reducedMotion: false,
  setReducedMotion: () => {},
  sounds: defaultSounds,
  setSound: () => {},
  textSize: 100,
  setTextSize: () => {},
})

export const useTheme = () => useContext(ThemeCtx)

function loadTheme(): ThemeId {
  try {
    const saved = localStorage.getItem(LS.theme)
    return saved === 'light' ? 'light' : 'dark'
  } catch { return 'dark' }
}
function loadMotion(): boolean {
  try {
    const v = localStorage.getItem(LS.motion)
    if (v !== null) return v === '1'
    return false // OS preference is tracked separately, never persisted as a user choice.
  } catch { return false }
}
function loadTextSize(): TextSize {
  try { return TEXT_SIZES.find(s => String(s) === localStorage.getItem(LS.textSize)) || 100 } catch { return 100 }
}
function loadSounds(): SoundToggles {
  try {
    const raw = localStorage.getItem(LS.sounds)
    if (!raw) return defaultSounds
    return { ...defaultSounds, ...(JSON.parse(raw) as Partial<SoundToggles>) }
  } catch { return defaultSounds }
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<ThemeId>(loadTheme)
  const [motionPreference, setReducedMotionState] = useState<boolean>(loadMotion)
  const [systemReducedMotion, setSystemReducedMotion] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  const reducedMotion = motionPreference || systemReducedMotion

  useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (!query) return
    const update = () => setSystemReducedMotion(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  const [sounds, setSounds] = useState<SoundToggles>(loadSounds)
  const [textSize, setTextSizeState] = useState<TextSize>(loadTextSize)
  // Only a saved choice is applied at the start, so a zoom set with Ctrl and plus is left alone.
  useEffect(() => { try { if (localStorage.getItem(LS.textSize)) window.cc?.setTextSize?.(loadTextSize()) } catch {} }, [])
  const setTextSize = useCallback((v: TextSize) => {
    setTextSizeState(v)
    window.cc?.setTextSize?.(v)
    try { localStorage.setItem(LS.textSize, String(v)) } catch {}
  }, [])

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
    // The boot screen in index.html pins the page colour it started with. Let go of it, or a switch to dark keeps a light page.
    document.documentElement.removeAttribute('data-boot-theme')
    try { localStorage.setItem(LS.theme, theme) } catch {}
  }, [theme])
  useEffect(() => {
    document.documentElement.setAttribute('data-motion', reducedMotion ? 'static' : 'full')
  }, [reducedMotion])
  useEffect(() => {
    try { localStorage.setItem(LS.motion, motionPreference ? '1' : '0') } catch {}
  }, [motionPreference])
  useEffect(() => {
    try { localStorage.setItem(LS.sounds, JSON.stringify(sounds)) } catch {}
  }, [sounds])

  // Ambience (rain, fireplace) and UI sounds follow their own toggles in either theme; all are off by default.
  useEffect(() => {
    ambient.setRain(sounds.rain)
    ambient.setFire(sounds.fire)
    ambient.setUi(sounds.ui)
  }, [sounds])

  useEffect(() => () => ambient.dispose(), [])

  const themeRef = useRef(theme); themeRef.current = theme
  // The search box's "Light or dark" flips it from outside the provider.
  useEffect(() => { const f = () => setTheme(themeRef.current === 'dark' ? 'light' : 'dark'); window.addEventListener('ls:flip-theme', f); return () => window.removeEventListener('ls:flip-theme', f) })
  const setTheme = useCallback((t: ThemeId) => {
    ambient.blip(t === 'light' ? 'on' : 'off')
    setThemeState(t)
  }, [])
  const setReducedMotion = useCallback((v: boolean) => setReducedMotionState(v), [])
  const setSound = useCallback((k: keyof SoundToggles, v: boolean) => {
    setSounds(s => ({ ...s, [k]: v }))
    if (k === 'ui') ambient.setUi(v)
    if (v) ambient.blip('on')
  }, [])

  const value = useMemo(
    () => ({ theme, setTheme, reducedMotion, setReducedMotion, sounds, setSound, textSize, setTextSize }),
    [theme, reducedMotion, sounds, textSize, setTheme, setReducedMotion, setSound, setTextSize],
  )

  return (
    <ThemeCtx.Provider value={value}>
      {children}
    </ThemeCtx.Provider>
  )
}
