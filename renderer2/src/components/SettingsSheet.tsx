// Settings: its own window over the page you are on, a list on the left and one short page on the right. It opens on
// Setup when something is missing. Escape or Close goes back to the page underneath, which never moved.
import React, { useCallback, useEffect, useId, useRef, useState } from 'react'
import { FolderOpen, Wrench, UserRound, Palette, Plug, Bell, Brain, Info, type LucideIcon } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../design/ui/dialog'
import { Button, ErrorState, Kbd, LoadingState, Pill } from './ui'
import { Seg, Switch } from './fields'
import { PhoneUpdates } from './PhoneUpdates'
import { TemplateManager } from './TemplateManager'
import { OwnerProfile } from './OwnerProfile'
import { SetupList, useSetupCheck } from './SetupCheck'
import { openSetup } from '../lib/setupWindow'
import { ConnectionMap } from './ConnectionMap'
import { Credits } from './Credits'
import { reportUrl } from '../lib/report'
import { TEXT_SIZES, useTheme, type TextSize } from '../lib/theme'
import { useProfileName, setProfileName } from '../lib/profile'
import { usePaths } from '../lib/paths'
import { readRelock, writeRelock, syncRemember, RELOCK_MINUTES, type Relock } from '../lib/knowledgeLock'
import { cc } from '../lib/api'
import { openAccounts, totalsWords, useAccounts } from '../lib/accounts'
import {
  PREVIEW_LEVEL_WORDS, SHORTCUTS, backupDay, backupLine, isPreviewLevel, saveStateFrom, securityLine, settingsApi,
  type BackupReply, type BackupStatus, type PreviewLevel, type SaveState, type SettingsReply,
} from '../lib/settings'
import { EXPLICIT_TITLE, EXPLICIT_TEXT } from '../lib/explicitWarning'

type Load = { kind: 'loading' } | { kind: 'ready'; data: SettingsReply } | { kind: 'error'; message: string; missing?: boolean }

function Group({ title, sub, children }: { title: string; sub?: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3 border-t border-line pt-6 [h2+&]:border-t-0 [h2+&]:pt-0">
      <div className="space-y-1">
        <h3 className="section-title">{title}</h3>
        {sub && <p className="text-caption text-dim">{sub}</p>}
      </div>
      {children}
    </section>
  )
}

function ProfileName() {
  const saved = useProfileName()
  const [draft, setDraft] = useState(saved)
  const id = useId()
  useEffect(() => setDraft(saved), [saved])
  return (
    <form className="flex items-center gap-2" onSubmit={e => { e.preventDefault(); setProfileName(draft) }}>
      <label htmlFor={id} className="sr-only">Your name</label>
      <input id={id} className="input flex-1" value={draft} maxLength={40} placeholder="Your name" onChange={e => setDraft(e.target.value)} onBlur={() => setProfileName(draft)} />
      <Button type="submit" disabled={draft.trim() === saved}>Save</Button>
    </form>
  )
}

function Line({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="min-w-[180px] flex-1"><p className="text-body text-ink">{label}</p>{hint && <p className="text-caption text-faint">{hint}</p>}</div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

export type SettingsPage = 'setup' | 'profile' | 'look' | 'folders' | 'connections' | 'notifications' | 'knowledge' | 'about'
const PAGES: { id: SettingsPage; label: string; icon: LucideIcon }[] = [
  { id: 'setup', label: 'Setup', icon: Wrench },
  { id: 'profile', label: 'Profile', icon: UserRound },
  { id: 'look', label: 'Look', icon: Palette },
  { id: 'folders', label: 'Folders', icon: FolderOpen },
  { id: 'connections', label: 'Connections', icon: Plug },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'knowledge', label: 'Notes', icon: Brain },
  { id: 'about', label: 'About', icon: Info },
]

/** section: the page asked for; without one it opens on Setup while something is missing, else on Profile. */
export function SettingsSheet({ section, onClose, onOpenSection }: { section?: string; onClose: () => void; onOpenSection?: (section: 'health' | 'activity') => void }) {
  const asked = PAGES.find(p => p.id === section)?.id
  const [picked, setPicked] = useState<SettingsPage | null>(asked || null)
  useEffect(() => { if (asked) setPicked(asked) }, [asked])
  const setup = useSetupCheck()
  const needsSetup = !!setup.r?.ok && !setup.r.ready
  const at: SettingsPage = picked || (needsSetup ? 'setup' : 'profile')
  const navRef = useRef<HTMLElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const go = (id: SettingsPage) => { setPicked(id); bodyRef.current?.scrollTo(0, 0) }
  const { theme, setTheme, reducedMotion, setReducedMotion, sounds, setSound, textSize, setTextSize } = useTheme()
  const paths = usePaths()
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [save, setSave] = useState<SaveState>({ kind: 'idle' })

  const refresh = useCallback(async () => {
    setLoad({ kind: 'loading' })
    try {
      const r = await settingsApi.read()
      setLoad(r.ok ? { kind: 'ready', data: r } : { kind: 'error', message: r.error || 'Settings could not be read.', missing: r.missing })
    } catch (e: any) {
      setLoad({ kind: 'error', message: e?.message || String(e) })
    }
  }, [])
  useEffect(() => { void refresh() }, [refresh])

  const setPreview = async (level: PreviewLevel) => {
    setSave({ kind: 'saving' })
    try {
      const r = await settingsApi.setPreview(level)
      setSave(saveStateFrom(r, level))
      if (r.ok) setLoad({ kind: 'ready', data: r })
    } catch (e: any) {
      setSave({ kind: 'error', message: e?.message || String(e) })
    }
  }

  const data = load.kind === 'ready' ? load.data : null
  const level = data?.preview && isPreviewLevel(data.preview.maxLevel) ? data.preview.maxLevel : 'safe'
  const [vaultPath, setVaultPath] = useState('')
  useEffect(() => { void cc().vaultSetup?.('status').then(r => setVaultPath(r?.found && r.vault ? r.vault : '')).catch(() => {}) }, [])
  const folders: { label: string; path: string; key?: 'comfyRoot' | 'modelsRoot' | 'agentApps' | 'ffmpegDir' | 'vaultRoot' }[] = paths ? [
    { label: 'Models', path: paths.modelsLibrary, key: 'modelsRoot' as const },
    { label: 'Picture engine', path: paths.comfyRoot || '', key: 'comfyRoot' as const },
    { label: 'Video tool', path: paths.ffmpegDir || '', key: 'ffmpegDir' as const },
    { label: 'Helper apps', path: paths.agentApps || '', key: 'agentApps' as const },
    { label: 'Made in Create', path: paths.comfyRoot ? paths.comfyRoot.replace(/[\\/]+$/, '') + '/output' : '' },
    { label: 'Clips, edits and GIFs', path: paths.higgsfieldDir },
    { label: 'Captions and uploads', path: paths.facelessRoot },
    { label: 'Notes', path: vaultPath, key: 'vaultRoot' as const },
    { label: 'Notes backups', path: paths.vaultBackups },
  ].filter(f => f.path) : []
  const [folderMsg, setFolderMsg] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null)
  const changeFolder = async (key: 'comfyRoot' | 'modelsRoot' | 'agentApps' | 'ffmpegDir' | 'vaultRoot', label: string) => {
    const r = await cc().folders?.('pick', { key })
    if (!r || r.cancelled) return
    setFolderMsg(r.ok ? { tone: 'ok', text: `${label} set to ${r.path}. Restart LimeSauce to use it.` } : { tone: 'bad', text: r.error || 'Could not save that folder.' })
  }

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose() }}>
      <DialogContent aria-describedby={undefined} data-settings-sheet className="w-[min(940px,calc(100vw-32px))] h-[min(680px,calc(100vh-32px))] p-0 overflow-hidden flex" onOpenAutoFocus={e => { e.preventDefault(); bodyRef.current?.focus() }}>
        <nav ref={navRef} aria-label="Settings sections" className="w-40 sm:w-[196px] shrink-0 border-r border-line p-3 overflow-y-auto flex flex-col gap-1">
          <DialogTitle className="px-3 pt-2 pb-3">Settings</DialogTitle>
          {PAGES.map(p => (
            <button key={p.id} type="button" aria-current={at === p.id ? 'page' : undefined} data-settings-page={p.id} onClick={() => go(p.id)}
              className={`flex items-center gap-3 rounded-full px-3 min-h-8 shrink-0 text-left text-body transition-colors ${at === p.id ? 'bg-elevated text-ink font-semibold' : 'text-dim hover:text-ink hover:bg-elevated/60'}`}>
              <p.icon size={16} aria-hidden="true" className={at === p.id ? 'text-accent' : 'text-faint'} /><span className="flex-1 truncate">{p.label}</span>
              {p.id === 'setup' && needsSetup && <span className="h-2 w-2 rounded-full bg-warn" role="img" aria-label="Something is missing" />}
            </button>
          ))}
        </nav>
        <div ref={bodyRef} className="flex-1 min-w-0 overflow-y-auto px-6 py-6 focus:outline-none" tabIndex={-1}>
          <div className="max-w-[600px] space-y-6" data-settings-body={at}>
          <h2 className="text-title font-semibold text-ink pr-10">{PAGES.find(p => p.id === at)!.label}</h2>
          {at === 'setup' && <>
        <Group title="Connect everything in one place" sub="Helpers, ComfyUI and a model, chat, accounts, notes and keys.">
          <Button variant="primary" onClick={() => openSetup()} data-settings-open-setup>Open setup</Button>
        </Group>
        <Group title="What this PC has" sub="Each line says what it is for. Green is ready.">
          <SetupList />
        </Group>
          </>}
          {at === 'profile' && <>
        <Group title="About you" sub="You can skip this. It stays on this PC.">
          <ProfileName />
          <OwnerProfile />
        </Group>
        <Group title="Accounts" sub="LimeSauce shows their follower counts. Nothing is ever posted.">
          <AccountsLine />
        </Group>
          </>}
          {at === 'look' && <>
        <Group title="Colors and motion">
          <Line label="Theme">
            <Seg label="Theme" value={theme === 'light' ? 'light' : 'dark'} onChange={v => setTheme(v === 'light' ? 'light' : 'dark')}
              options={[{ id: 'dark', label: 'Dark' }, { id: 'light', label: 'Light' }]} />
          </Line>
          <Line label="Text size" hint="Makes the whole app bigger. Ctrl and plus goes further.">
            <Seg label="Text size" value={String(textSize)} onChange={v => setTextSize(Number(v) as TextSize)}
              options={TEXT_SIZES.map(s => ({ id: String(s), label: s + '%' }))} />
          </Line>
          <Line label="Less motion" hint="Keeps the app still. Your Windows setting counts too.">
            <Switch on={reducedMotion} onChange={setReducedMotion} label="Reduced motion" />
          </Line>
          <Line label="Button sounds" hint="Soft blips when you switch or save something.">
            <Switch on={sounds.ui} onChange={v => setSound('ui', v)} label="UI sounds" />
          </Line>
        </Group>
        <Group title="Model previews" sub="Which example pictures the model cards may show.">
          <p className="text-caption text-warn" data-explicit-warning><strong>{EXPLICIT_TITLE}</strong> {EXPLICIT_TEXT}</p>
          {load.kind === 'loading' && <LoadingState label="Reading the saved preference" />}
          {load.kind === 'error' && <ErrorState title={load.missing ? 'Not loaded yet' : 'Could not read settings'} body={load.message}
            action={load.missing ? undefined : <Button size="small" onClick={() => void refresh()}>Try again</Button>} />}
          {data?.preview && <>
            <Seg label="Model preview content" value={level} disabled={save.kind === 'saving'} onChange={v => void setPreview(v)}
              options={data.preview.levels.filter(isPreviewLevel).map(l => ({ id: l, label: PREVIEW_LEVEL_WORDS[l].label, hint: PREVIEW_LEVEL_WORDS[l].hint }))} />
            <p className="text-caption text-faint">{PREVIEW_LEVEL_WORDS[level].hint}</p>
            <div role="status" aria-live="polite" className="text-caption min-h-[1em]">
              {save.kind === 'saving' && <span className="text-dim">Saving</span>}
              {save.kind === 'saved' && <span className="text-ok">Saved. Model cards use it on their next refresh.</span>}
            </div>
            {save.kind === 'error' && <p role="alert" className="text-caption text-bad">{save.message}</p>}
          </>}
        </Group>
        <Group title="Templates" sub="Choose which templates show, and in what order.">
          <TemplateManager />
        </Group>
          </>}
          {at === 'folders' && <>
        <Group title="Where things are kept">
          {!paths ? <p className="text-caption text-faint">Folder locations are not available in this window.</p> : (
            <ul className="space-y-1">
              {folders.map(f => (
                <li key={f.label} className="flex items-center gap-2 text-caption">
                  <span className="text-dim w-32 shrink-0">{f.label}</span>
                  <span className="truncate text-faint flex-1" title={f.path}>{f.path}</span>
                  <Button variant="ghost" size="small" className="btn-icon" aria-label={'Open ' + f.label + ' folder'} title="Open this folder" onClick={() => cc().openPath(f.path)}><FolderOpen size={14} aria-hidden="true" /></Button>
                  {f.key && cc().folders && <Button variant="ghost" size="small" aria-label={'Change the ' + f.label + ' folder'} onClick={() => void changeFolder(f.key!, f.label)} data-change-folder={f.key}>Change</Button>}
                </li>
              ))}
              {folderMsg && <li role="status" className={`text-caption ${folderMsg.tone === 'ok' ? 'text-ok' : 'text-bad'}`}>{folderMsg.text}</li>}
            </ul>
          )}
        </Group>
        {data?.stores && (
          <Group title="Where settings are saved">
            <ul className="space-y-1">
              {data.stores.map(s => (
                <li key={s.id} className="flex items-center gap-2 text-caption">
                  <span className="text-dim flex-1">{s.label}</span>
                  <Pill tone={s.exists ? 'ok' : 'neutral'}>{s.exists ? 'saved' : 'default'}</Pill>
                </li>
              ))}
              <li className="flex items-center gap-2 text-caption"><span className="text-dim flex-1">Appearance</span><Pill tone="neutral">this window</Pill></li>
            </ul>
          </Group>
        )}
        {data?.backup && <Backup status={data.backup} />}
          </>}
          {at === 'connections' && <>
        <Group title="What LimeSauce is connected to">
          <ConnectionMap onOpenHealth={() => onOpenSection?.('health')} />
        </Group>
        <Group title="More">
          <div className="flex flex-wrap gap-2">
            <Button size="small" onClick={() => onOpenSection?.('health')}>Is it working?</Button>
            <Button size="small" onClick={() => onOpenSection?.('activity')}>See what is running</Button>
          </div>
        </Group>
          </>}
          {at === 'notifications' && <>
        <Group title="Messages to your phone" sub="A Discord message when something is done, stuck or waiting.">
          <PhoneUpdates bare />
        </Group>
          </>}
          {at === 'knowledge' && <>
        <Group title="Notes password">
          {load.kind === 'loading' ? <LoadingState label="Checking the lock" /> : (
            <p className="text-caption text-dim">{data ? securityLine(data.security) : 'Password status loads with the other settings.'}</p>
          )}
          <p className="text-caption text-faint">It locks only your notes. You set it on the Notes page.</p>
          <KnowledgeRelock />
        </Group>
          </>}
          {at === 'about' && <>
        <Group title="Help">
          <Version />
        </Group>
        <Group title="Shortcuts">
          <ul className="space-y-1">
            {SHORTCUTS.map(s => <li key={s.keys} className="flex items-center gap-2 text-caption text-dim"><Kbd>{s.keys}</Kbd>{s.does}</li>)}
          </ul>
        </Group>
        <Group title="Licence">
          <p className="text-caption text-dim" data-licence>LimeSauce is free for noncommercial use, under the <a className="underline underline-offset-2 hover:text-ink" href="https://polyformproject.org/licenses/noncommercial/1.0.0" target="_blank" rel="noreferrer">PolyForm Noncommercial License 1.0.0</a>. What other people made keeps its own licence.</p>
        </Group>
        <Group title="Credits" sub="The people and projects LimeSauce is built on. Thank you.">
          <Credits />
        </Group>
          </>}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function Version() {
  const [v, setV] = useState('')
  useEffect(() => { void cc().updatesCheck?.().then(r => setV(r?.app?.version || '')).catch(() => {}) }, [])
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="min-w-0 flex-1 text-caption text-dim">{v ? `This is LimeSauce ${v}. ` : ''}Something does not work? Tell us on GitHub. You see everything before it is sent.</span>
      <Button size="small" onClick={() => void cc().openExternal?.(reportUrl(v))} data-report>Report a problem</Button>
    </div>
  )
}

/** Settings > Folders > Backup: save everything of yours in a folder, or put such a folder back at the next start. */
function Backup({ status }: { status: BackupStatus }) {
  const [busy, setBusy] = useState<'' | 'save' | 'pick' | 'put' | 'cancel'>('')
  const [msg, setMsg] = useState<{ tone: 'ok' | 'bad'; text: string; folder?: string } | null>(null)
  const [ask, setAsk] = useState<BackupReply | null>(null)
  const [waiting, setWaiting] = useState(status.waiting)
  const run = async (kind: 'save' | 'pick' | 'put' | 'cancel', call: () => Promise<BackupReply>, then: (r: BackupReply) => void) => {
    setBusy(kind); setMsg(null)
    try { const r = await call(); if (!r.cancelled) then(r) } catch (e: any) { setMsg({ tone: 'bad', text: e?.message || String(e) }) } finally { setBusy('') }
  }
  const bad = (r: BackupReply, text: string) => setMsg({ tone: 'bad', text: r.error || text })
  const save = () => run('save', () => settingsApi.saveBackup(status.prefKeys), r => setMsg({ ...backupLine(r), folder: r.folder }))
  const pick = () => run('pick', settingsApi.pickBackup, r => { if (r.ok) setAsk(r); else bad(r, 'That backup could not be used.') })
  const put = () => run('put', () => settingsApi.putBack(status.prefKeys), r => { setAsk(null); if (r.ok) setWaiting(true); else bad(r, 'The backup was not put back.') })
  const cancel = () => run('cancel', settingsApi.cancelBack, r => { if (r.ok) { setWaiting(false); setMsg({ tone: 'ok', text: 'The backup will not go in. Everything stays as it is now.' }) } else bad(r, 'The backup is still set to go in.') })
  const last = status.last
  const open = (folder: string) => <Button variant="ghost" size="small" onClick={() => cc().openPath(folder)}>Open folder</Button>
  return (
    <Group title="Backup" sub="Passwords, keys, chats and your videos are not in it.">
      <p className="text-caption text-faint" data-backup-new-pc>On a new PC you may need to pick the folders of your helper programs again.</p>
      <div className="flex flex-wrap gap-2" data-settings-backup>
        <Button busy={busy === 'save'} disabled={!!busy} onClick={() => void save()}>Save a backup</Button>
        <Button busy={busy === 'pick'} disabled={!!busy} onClick={() => void pick()}>Put a backup back</Button>
      </div>
      {msg && <p role={msg.tone === 'bad' ? 'alert' : 'status'} className={`flex flex-wrap items-center gap-2 text-caption ${msg.tone === 'ok' ? 'text-ok' : 'text-bad'}`}>{msg.text}{msg.folder && open(msg.folder)}</p>}
      {waiting ? (
        <div role="status" className="space-y-2" data-backup-waiting>
          <p className="text-caption text-dim">Your backup is ready to go in. {cc().vaultSetup ? 'It happens when LimeSauce restarts. Anything being made right now stops.' : 'Close and open LimeSauce to finish.'}</p>
          <div className="flex flex-wrap gap-2">
            {cc().vaultSetup && <Button variant="primary" disabled={!!busy} onClick={() => void cc().vaultSetup?.('restart')}>Restart now</Button>}
            <Button busy={busy === 'cancel'} disabled={!!busy} onClick={() => void cancel()} data-backup-cancel>Do not put it back</Button>
          </div>
        </div>
      ) : last && (
        <p className={`flex flex-wrap items-center gap-2 text-caption ${last.ok ? 'text-dim' : 'text-bad'}`} data-backup-last>
          {last.ok ? `The backup from ${backupDay(last.made)} was put back on ${backupDay(last.at)}. What you had before is kept.` : last.error}{last.folder && open(last.folder)}
        </p>
      )}
      <Dialog open={!!ask} onOpenChange={o => { if (!o && busy !== 'put') setAsk(null) }}>
        <DialogContent overlayClassName="z-[96]" className="z-[97]" data-backup-ask>
          <DialogTitle>Put this backup back?</DialogTitle>
          <DialogDescription>It was saved on {backupDay(ask?.made)} and has {ask?.count} {ask?.count === 1 ? 'file' : 'files'}. Your settings, projects, people and prompts go back to how they were then. What you have now is copied to a folder first.</DialogDescription>
          {ask && !ask.complete && <p role="alert" className="mt-2 text-caption text-warn">This backup is not whole.{ask.missing?.length ? ` Missing: ${ask.missing.join(', ')}.` : ''} Those stay as they are now.</p>}
          <div className="mt-4 flex justify-end gap-2">
            <Button disabled={busy === 'put'} onClick={() => setAsk(null)}>Cancel</Button>
            <Button variant="primary" busy={busy === 'put'} onClick={() => void put()}>Put it back</Button>
          </div>
        </DialogContent>
      </Dialog>
    </Group>
  )
}

/** Settings > Accounts: how many are added and what they add up to, with the doors to manage and add. */
function AccountsLine() {
  const { snap, loaded } = useAccounts()
  const t = totalsWords(snap.totals)
  return (
    <div className="space-y-2" data-settings-accounts>
      <p className="text-caption text-dim">{!loaded ? 'Reading your accounts.' : t.value ? `${t.value} ${t.label}.` : t.note ? t.note + '.' : 'No account added yet.'}</p>
      <div className="flex flex-wrap gap-2">
        <Button size="small" onClick={() => openAccounts()} data-settings-manage-accounts>Manage accounts</Button>
        <Button size="small" onClick={() => openAccounts({ add: true })} data-settings-add-account>Add account</Button>
      </div>
    </div>
  )
}

/** Knowledge relock: idle minutes and relock-on-window-switch, saved on this PC. */
function KnowledgeRelock() {
  const [r, setR] = useState<Relock>(() => readRelock())
  const save = (next: Relock) => { setR(next); writeRelock(next); syncRemember() }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-caption text-dim">
        <span>Relock after</span>
        <Seg label="Relock after idle minutes" value={String(r.minutes)} onChange={v => save({ ...r, minutes: Number(v) })}
          options={RELOCK_MINUTES.map(m => ({ id: String(m), label: m === 0 ? 'Never' : m + ' min' }))} />
      </div>
      <label className="flex items-center gap-2 text-caption text-dim">
        <Switch on={r.onBlur} onChange={v => save({ ...r, onBlur: v })} label="Relock when you switch away from the window" />
        Relock when you switch away from the window
      </label>
    </div>
  )
}
