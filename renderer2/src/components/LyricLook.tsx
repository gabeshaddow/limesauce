// "Change the look" on the Lyrics videos page: background, font, size, colours and the title card. An empty
// font or colour means the template's own, so switching template always looks right.
import React from 'react'
import { Image as ImageIcon, Plus, Video, X } from 'lucide-react'
import { Segmented } from '../design/ui/toggle-group'
import { Switch } from '../design/ui/switch'
import { fileUrl } from '../lib/fileUrl'
import type { Project, Template } from '../lib/lyricStudio'
import type { Status } from '../lib/lyricApi'

const SWATCHES = ['#FFFFFF', '#101014', '#B6FF3B', '#FFD23F', '#FF5A4E', '#5EC8FF', '#FF7AC6']

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="space-y-3 border-b border-line py-4 first:pt-0 last:border-b-0 last:pb-0"><h3 className="section-title">{title}</h3>{children}</section>
}
function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="flex flex-wrap items-center gap-x-3 gap-y-2"><span className="w-20 shrink-0 text-caption text-dim">{label}</span>{children}</div>
}
/** A colour. "Template" goes back to the template's own. */
function Colour({ label, value, own, onChange }: { label: string; value: string; own?: string; onChange: (v: string) => void }) {
  return (
    <Row label={label}>
      <div className="flex flex-wrap items-center gap-2">
        {own && <button type="button" className="btn btn-sm rounded-full" aria-pressed={!value} onClick={() => onChange('')}><span className="h-3 w-3 rounded-full border border-line-strong" style={{ background: own }} /> Template</button>}
        {SWATCHES.map(c => <button key={c} type="button" aria-label={`${label} ${c}`} aria-pressed={value.toUpperCase() === c} onClick={() => onChange(c)} className={`h-6 w-6 rounded-full border ${value.toUpperCase() === c ? 'border-ink ring-2 ring-accent' : 'border-line-strong'}`} style={{ background: c }} />)}
        <input type="color" aria-label={`${label}, any colour`} title="Any colour" value={value || own || '#FFFFFF'} onChange={e => onChange(e.target.value)} className="h-7 w-8 cursor-pointer rounded border border-line bg-transparent p-0" />
      </div>
    </Row>
  )
}

export function LyricLook({ project, template, fonts, change, onPick }: {
  project: Project; template: Template | undefined; fonts: Status['fonts']; change: (p: Partial<Project> | ((p: Project) => Project)) => void; onPick: (kind: 'image' | 'video', add?: boolean) => void
}) {
  const bg = project.background, media = bg.kind === 'image' || bg.kind === 'video'
  const setBg = (patch: Partial<Project['background']>) => change(p => ({ ...p, background: { ...p.background, ...patch } }))
  const dim = bg.dim ?? template?.photo ?? 0.5
  const changed = !!(project.font || project.textColor || project.accent || project.size !== 1 || bg.kind !== 'template' || project.visual !== 'none')
  return (
    <div className="card p-4" data-lyric-look>
      <Group title="Background">
        <Segmented label="Background" value={bg.kind} className="max-w-full flex-wrap"
          onValueChange={v => { if (v === 'template' || v === 'solid') setBg({ kind: v }); else onPick(v) }}
          items={[{ value: 'template', label: 'Template' }, { value: 'image', label: 'My pictures' }, { value: 'video', label: 'My video' }, { value: 'solid', label: 'One colour' }]} />
        {bg.kind === 'solid' && <Colour label="Colour" value={bg.color} onChange={v => setBg({ color: v })} />}
        {media && (
          <>
            <div className="flex flex-wrap gap-2">
              {bg.files.map(f => (
                <div key={f} className="relative h-24 w-[54px] overflow-hidden rounded-lg border border-line bg-black" title={f.split(/[\\/]/).pop()}>
                  {bg.kind === 'image' ? <img src={fileUrl(f)} alt={f.split(/[\\/]/).pop()} className="h-full w-full object-cover" /> : <video src={fileUrl(f)} muted preload="metadata" className="h-full w-full object-cover" />}
                  <button type="button" className="absolute right-0.5 top-0.5 grid h-6 w-6 place-items-center rounded-full bg-black/75 text-white" aria-label={`Take out ${f.split(/[\\/]/).pop()}`} title="Take out" onClick={() => { const files = bg.files.filter(x => x !== f); setBg(files.length ? { files } : { files, kind: 'template' }) }}><X size={12} /></button>
                </div>
              ))}
              <button type="button" className="flex h-24 w-14 flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-line-strong text-caption text-dim hover:text-ink" onClick={() => onPick(bg.kind as 'image' | 'video', true)}>
                {bg.kind === 'image' ? <Plus size={14} /> : <Video size={14} />}{bg.kind === 'image' ? 'Add' : 'Change'}
              </button>
            </div>
            <p className="text-caption text-faint">{bg.kind === 'image' ? (bg.files.length > 1 ? 'The pictures change as new lines start. Each one fills the frame.' : 'The picture fills the frame and slowly moves in. Add more and they change with the lines.') : 'The video fills the frame, plays without its sound and starts again when it ends.'}</p>
            <Row label="Fade it back"><input type="range" className="min-w-0 max-w-60 flex-1" min={0} max={0.9} step={0.05} value={dim} aria-label="Fade the background back" onChange={e => setBg({ dim: Number(e.target.value) })} /><span className="w-10 text-right text-caption tabular-nums text-faint">{Math.round(dim * 100)}%</span></Row>
          </>
        )}
        {bg.kind === 'template' && <p className="flex items-center gap-2 text-caption text-faint"><ImageIcon size={12} aria-hidden="true" /> Made by the template. Pick My pictures or My video to use your own.</p>}
      </Group>
      <Group title="Words">
        <Row label="Font">
          <select className="input min-w-0 max-w-72 flex-1" aria-label="Font" value={project.font} onChange={e => change({ font: e.target.value })}><option value="">The template font</option>{fonts.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}</select>
        </Row>
        <Row label="Size"><input type="range" className="min-w-0 max-w-60 flex-1" min={0.6} max={1.2} step={0.05} value={project.size} aria-label="Size of the words" onChange={e => change({ size: Number(e.target.value) })} /><span className="w-10 text-right text-caption tabular-nums text-faint">{Math.round(project.size * 100)}%</span></Row>
        <Colour label="Words" value={project.textColor} own={template?.colours.text} onChange={v => change({ textColor: v })} />
        <Colour label="Sung word" value={project.accent} own={template?.colours.accent} onChange={v => change({ accent: v })} />
      </Group>
      <Group title="Extras">
        <Row label="Title"><input className="input min-w-0 max-w-72 flex-1" placeholder="Name of the song" aria-label="Name of the song" value={project.title} onChange={e => change({ title: e.target.value })} /></Row>
        <Row label="Artist"><input className="input min-w-0 max-w-72 flex-1" placeholder="Who sings it" aria-label="Who sings it" value={project.artist} onChange={e => change({ artist: e.target.value })} /></Row>
        {project.mode === 'lyrics' && <label className="flex items-center gap-2 text-caption text-dim"><Switch checked={project.titleCard} onCheckedChange={v => change({ titleCard: !!v })} aria-label="Show the title before the first line" /> Show the title before the first line</label>}
        <Row label="Sound"><Segmented label="Picture of the sound" value={project.visual} onValueChange={v => change({ visual: v })} items={[{ value: 'none', label: 'Off' }, { value: 'bars', label: 'Bars' }, { value: 'wave', label: 'Wave' }]} /></Row>
      </Group>
      {changed && <button type="button" className="btn btn-sm mt-4" onClick={() => change({ font: '', textColor: '', accent: '', size: 1, visual: 'none', background: { kind: 'template', color: bg.color, files: [], dim: null } })}>Back to the template look</button>}
    </div>
  )
}
