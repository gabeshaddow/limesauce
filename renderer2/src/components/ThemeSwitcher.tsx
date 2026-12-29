import React, { useId } from 'react'
import { Moon, Sun, CloudRain, Flame, AudioLines, Gauge } from 'lucide-react'
import { useTheme } from '../lib/theme'
import type { SoundToggles } from '../lib/theme'
import { Popover, PopoverTrigger, PopoverContent } from '../design/ui/popover'
import { Segmented } from '../design/ui/toggle-group'
import { Switch } from '../design/ui/switch'
import { cn } from '../design/ui/cn'

const soundRows: { key: keyof SoundToggles; label: string; desc: string; icon: React.ReactNode }[] = [
  { key: 'rain', label: 'Rain', desc: 'Soft rain in the background', icon: <CloudRain size={14} /> },
  { key: 'fire', label: 'Fireplace', desc: 'A crackling fire in the background', icon: <Flame size={14} /> },
  { key: 'ui', label: 'UI sounds', desc: 'Soft blips on toggles and saves', icon: <AudioLines size={14} /> },
]

/** Light/dark toggle plus motion and sound. `compact` renders the round icon trigger used in the rail footer. */
export default function ThemeSwitcher({ className, side = 'bottom' }: { className?: string; side?: 'bottom' | 'right' | 'top' }) {
  const { theme, setTheme, reducedMotion, setReducedMotion, sounds, setSound } = useTheme()
  const dark = theme !== 'light'
  return (
    <Popover>
      <PopoverTrigger className={cn('btn btn-ghost btn-icon', className)} aria-label="Appearance and sound" title="Appearance and sound">
        {dark ? <Moon size={16} aria-hidden="true" /> : <Sun size={16} aria-hidden="true" />}
      </PopoverTrigger>
      <PopoverContent side={side} aria-label="Appearance and sound" className="w-[300px] flex flex-col gap-2">
        <div className="ui-caps">Theme</div>
        <Segmented label="Theme" value={dark ? 'dark' : 'light'} onValueChange={v => setTheme(v)} className="self-start"
          items={[
            { value: 'dark', label: <><Moon size={14} aria-hidden="true" />Dark</> },
            { value: 'light', label: <><Sun size={14} aria-hidden="true" />Light</> },
          ]} />
        <div className="ui-caps mt-2">Motion</div>
        <SwitchRow icon={<Gauge size={14} />} label="Reduced motion" desc="Stops interface animation" checked={reducedMotion} onChange={setReducedMotion} />
        <div className="ui-caps mt-2">Sound</div>
        <div className="flex flex-col gap-1">
          {soundRows.map(r => (
            <SwitchRow key={r.key} icon={r.icon} label={r.label} desc={r.desc} checked={sounds[r.key]} onChange={v => setSound(r.key, v)} />
          ))}
        </div>
        <div className="text-caption text-faint leading-relaxed">All sound is off by default and generated on this PC. No files, no network.</div>
      </PopoverContent>
    </Popover>
  )
}

function SwitchRow({ icon, label, desc, checked, onChange }: {
  icon: React.ReactNode; label: string; desc: string; checked: boolean; onChange: (v: boolean) => void
}) {
  const id = useId()
  return (
    <div className="flex items-center gap-3 rounded-[var(--radius-control)] px-2 py-2 hover:bg-elevated">
      <span className={checked ? 'text-accent' : 'text-faint'} aria-hidden="true">{icon}</span>
      <label htmlFor={id} className="flex-1 min-w-0 cursor-pointer">
        <span className="block text-body text-ink">{label}</span>
        <span className="block text-caption text-faint">{desc}</span>
      </label>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  )
}
