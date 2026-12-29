// Notes first run. Notes reads an Obsidian vault on this PC (plain notes in a folder). When none is found,
// this screen comes before the Notes password with one choice: make a new empty one in Documents, or pick
// the one you already have. A picked or new vault is used after LimeSauce restarts. Nothing here
// signs in anywhere or downloads anything; Get Obsidian only opens obsidian.md in the browser.
import React, { useEffect, useState } from 'react'
import { FolderOpen, NotebookPen, RotateCw, type LucideIcon } from 'lucide-react'
import { IconTile } from './CreateCards'
import { cc } from '../lib/api'

type Status = { ok: boolean; vault?: string; found?: boolean; obsidian?: string | null; error?: string }
type Done = { path: string; agents?: string | null } | null

export function VaultGate({ children }: { children: React.ReactNode }) {
  const [st, setSt] = useState<Status | null>(null)
  useEffect(() => {
    const api = cc().vaultSetup
    if (!api) { setSt({ ok: true, found: true }); return } // an older bridge: leave Notes as it was
    void api('status').then(r => setSt(r || { ok: true, found: true })).catch(() => setSt({ ok: true, found: true }))
  }, [])
  if (!st) return null
  if (st.found !== false) return <>{children}</>
  return <VaultSetup obsidian={st.obsidian || null} />
}

export function VaultSetup({ obsidian }: { obsidian: string | null }) {
  const [busy, setBusy] = useState<'' | 'pick' | 'create' | 'restart'>('')
  const [done, setDone] = useState<Done>(null)
  const [err, setErr] = useState('')
  const act = async (op: 'pick' | 'create') => {
    setBusy(op); setErr('')
    try {
      const r = await cc().vaultSetup?.(op)
      if (r?.ok && r.path) setDone({ path: r.path, agents: r.agents })
      else if (!r?.cancelled) setErr(r?.error || 'That did not work.')
    } finally { setBusy('') }
  }
  const restart = async () => { setBusy('restart'); await cc().vaultSetup?.('restart') }

  return (
    <div className="page">
      <div className="page-inner space-y-6" data-width="narrow" data-vault-setup>
        <header className="page-head">
          <div className="min-w-0 flex-1">
            <h1 className="page-title">Notes</h1>
            <p className="page-sub">Keep your notes here and ask them questions.</p>
          </div>
        </header>

        {done ? (
          <section className="card border border-line p-4 space-y-3" role="status">
            <h2 className="text-section font-semibold text-ink">Your notes are ready</h2>
            <p className="text-body text-dim break-all">{done.path}</p>
            {done.agents && <p className="text-body text-dim">What LimeSauce writes goes in {done.agents}. Your own notes stay as they are.</p>}
            <p className="text-body text-dim">Restart LimeSauce to use them.</p>
            <button type="button" className="btn btn-accent" disabled={busy === 'restart'} onClick={() => void restart()}>
              <RotateCw size={14} aria-hidden="true" />{busy === 'restart' ? 'Restarting' : 'Restart LimeSauce'}
            </button>
          </section>
        ) : (
          <>
            <div className="grid gap-4 md:grid-cols-2">
              <Choice n={4} icon={NotebookPen} title="I am new to this" body="Get an empty notebook in your Documents folder.">
                <button type="button" className="btn btn-accent" disabled={!!busy} onClick={() => void act('create')} data-vault-create>
                  {busy === 'create' ? 'Making it' : 'Make my notes'}
                </button>
              </Choice>
              <Choice n={1} icon={FolderOpen} title="I have notes already" body="Pick your Obsidian folder. LimeSauce adds one folder and never changes your notes.">
                <button type="button" className="btn" disabled={!!busy} onClick={() => void act('pick')} data-vault-pick>
                  {busy === 'pick' ? 'Choosing' : 'I already use Obsidian'}
                </button>
              </Choice>
            </div>
            {err && <p role="alert" className="text-body text-bad">{err}</p>}
            <p className="text-body text-dim">Your notes stay on this PC, unless you ask an online chat about them. {obsidian
              ? <button type="button" className="min-h-6 underline hover:text-ink" onClick={() => void cc().openApp?.('obsidian')}>Open Obsidian</button>
              : <>Want a nice app to write in? <button type="button" className="min-h-6 underline hover:text-ink" onClick={() => void cc().openExternal('https://obsidian.md/download')}>Get Obsidian, it is free</button></>}</p>
          </>
        )}
      </div>
    </div>
  )
}

function Choice({ n, icon, title, body, children }: { n: number; icon: LucideIcon; title: string; body: string; children: React.ReactNode }) {
  return (
    <section className="card group flex flex-col items-start gap-3 border border-line p-4">
      <IconTile icon={icon} n={n} />
      <div className="flex-1">
        <h2 className="text-section font-semibold text-ink">{title}</h2>
        <p className="text-body text-dim">{body}</p>
      </div>
      {children}
    </section>
  )
}
