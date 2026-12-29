// Phone updates (upgrade 10): settings for the Discord messages Mission Control sends when a job, recipe or
// render finishes, fails or needs the owner. Notifications only. The bot token lives in Hermes, never here.
import { useEffect, useState } from 'react'
import { AlertTriangle, Bell, Loader2, RefreshCw, Send } from 'lucide-react'
import { Card, ErrorState, LoadingState } from './ui'

type Settings = { enabled: boolean; quietStart: string; quietEnd: string; tz: string; types: Record<string, boolean>; channels: Record<string, string>; minGapSec: number; maxPerHour: number }
type SentRec = { at: string; text: string; ok: boolean; error?: string | null; media?: string | null; mediaError?: string }
/** Set when the latest messages did not arrive. paused = nothing is sent until Try again or a settings change. */
type Trouble = { paused: boolean; pausedIn: string[]; text: string; how: string | null; nextAt: string | null; error: string | null }
type Status = { settings: Settings; pending: unknown[]; sent: SentRec[]; quietNow: boolean; trouble?: Trouble | null; dropped?: { at: string; line: string; reason: string }[]; types: Record<string, string>; configured?: boolean; hermes?: boolean }

const TYPE_HELP: Record<string, string> = { done: 'Something you made is ready', failed: 'Something failed', needs: 'Something waits for you' }

/** `bare` renders without its own card and title (inside Control > Settings, which supplies the heading). */
export function PhoneUpdates({ bare = false }: { bare?: boolean } = {}) {
  const api = (window as any).cc
  const [st, setSt] = useState<Status | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const load = () => api?.notify?.('status').then((r: any) => {
    if (r?.ok) { setSt(r as Status); setLoadError(null) }
    else setLoadError(r?.locked ? 'Unlock LimeSauce first.' : r?.error || 'Phone update settings could not be read.')
  }).catch((e: any) => setLoadError(e?.message || String(e)))
  useEffect(() => { load() }, [])
  if (!api?.notify) return bare ? <p className="text-caption text-faint">Phone updates are not available in this window.</p> : null
  const save = async (patch: Partial<Settings>) => {
    setMsg({ ok: true, text: 'Saving' })
    try {
      const r = await api.notify('set', patch)
      if (r?.ok) { setSt(s => (s ? { ...s, settings: r.settings } : s)); setMsg({ ok: true, text: 'Saved.' }); load() } else setMsg({ ok: false, text: r?.locked ? 'Unlock LimeSauce first.' : r?.error || 'Could not save.' })
    } catch (e: any) { setMsg({ ok: false, text: e?.message || String(e) }) }
  }
  const saveChannel = (k: string, raw: string) => {
    const value = raw.trim()
    if (!st || value === (st.settings.channels[k] || '')) return
    if (value && !/^\d{15,22}$/.test(value)) { setMsg({ ok: false, text: 'A channel ID is a long number. In Discord, turn on Developer Mode, right-click the channel and choose Copy Channel ID.' }); return }
    void save({ channels: { ...st.settings.channels, [k]: value } })
  }
  const test = async () => {
    setBusy(true); setMsg(null)
    try {
      const r = await api.notify('test')
      setMsg(r?.ok ? { ok: true, text: `Sent to Discord: ${r.sent?.text || ''}` } : { ok: false, text: r?.error || 'Not sent.' })
    } catch (e: any) { setMsg({ ok: false, text: e?.message || String(e) }) } finally { setBusy(false) }
    load()
  }
  const retry = async () => {
    setBusy(true); setMsg(null)
    try {
      const r = await api.notify('retry')
      if (r?.ok) setMsg({ ok: true, text: r.sent ? 'It arrived in Discord. Phone updates are on again.' : 'Nothing needed another try.' })
      else setMsg({ ok: false, text: r?.locked ? 'Unlock LimeSauce first.' : `Still not arriving. ${r?.error || ''}` })
    } catch (e: any) { setMsg({ ok: false, text: e?.message || String(e) }) } finally { setBusy(false) }
    load()
  }
  const s = st?.settings
  const trouble = st?.trouble
  const tooOld = (st?.dropped || []).filter(x => x.reason !== 'turned off')
  const body = (
      <div className={bare ? 'space-y-3' : 'p-4 space-y-3'} data-phone-updates>
        <div className="flex items-start gap-2">
          {!bare && <Bell size={16} className="mt-0.5 text-accent" />}
          <div className="flex-1">
            {!bare && <h2 className="section-title">Phone updates</h2>}
            <p className="text-caption text-dim">A short Discord message with a picture when something is ready, fails or needs you. Only messages: nothing is ever posted or approved from Discord.</p>
          </div>
          <label className="flex items-center gap-2 text-body"><input type="checkbox" checked={!!s?.enabled} disabled={!s} onChange={e => save({ enabled: e.currentTarget.checked })} data-notify-enabled /> On</label>
        </div>
        {!s && !loadError && <LoadingState label="Reading phone update settings" />}
        {!s && loadError && <ErrorState title="Phone updates unavailable" body={loadError} action={<button className="btn btn-sm" onClick={() => load()}>Try again</button>} />}
        {s && (
          <>
            {trouble && (
              <div role="alert" className="rounded-lg border border-line bg-elevated/40 p-3 text-caption space-y-2" data-notify-trouble>
                <p className="flex items-start gap-2 text-ink"><AlertTriangle size={14} className="mt-0.5 shrink-0 text-warn" aria-hidden="true" /><span>{trouble.text}{trouble.paused ? ` Sending to ${trouble.pausedIn.join(' and ')} is paused.` : ''}</span></p>
                {trouble.how && <p className="text-dim">{trouble.how}</p>}
                {!trouble.how && trouble.error && <p className="text-faint break-words">What came back: {trouble.error}</p>}
                {trouble.nextAt && !st.quietNow && st.pending.length > 0 && <p className="text-dim">Next try after {new Date(trouble.nextAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.</p>}
                <button className="btn btn-sm" onClick={retry} disabled={busy} data-notify-retry>{busy ? <Loader2 size={12} className="spin" /> : <RefreshCw size={12} />} Try again</button>
              </div>
            )}
            {st.configured === false && <p className="text-caption text-dim" data-notify-no-channel>No channel is set, so nothing is sent yet. Paste a Discord channel ID below.</p>}
            {st.hermes === false && <p className="text-caption text-dim" data-notify-no-hermes>Messages go out through Hermes with your own Discord bot. Hermes was not found on this PC.</p>}
            <div className={bare ? 'grid grid-cols-1 gap-3' : 'grid grid-cols-1 gap-3 md:grid-cols-3'}>
              {Object.keys(TYPE_HELP).map(k => (
                <div key={k} className="rounded-lg border border-line bg-elevated/40 p-3 text-caption space-y-3">
                  <label className="flex items-start gap-2">
                    <input type="checkbox" checked={s.types[k] !== false} onChange={e => save({ types: { ...s.types, [k]: e.currentTarget.checked } })} data-notify-type={k} />
                    <span><span className="text-ink">{st?.types?.[k] || k}</span><br /><span className="text-faint">{TYPE_HELP[k]}</span></span>
                  </label>
                  <label className="block text-faint">Discord channel ID<input type="text" inputMode="numeric" autoComplete="off" className="input mt-2 w-full" defaultValue={s.channels[k] || ''} onBlur={e => saveChannel(k, e.currentTarget.value)} data-notify-channel={k} /></label>
                </div>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-3 text-caption">
              <label>Quiet from<input type="time" className="input ml-2" value={s.quietStart} onChange={e => save({ quietStart: e.currentTarget.value })} data-quiet-start /></label>
              <label>to<input type="time" className="input ml-2" value={s.quietEnd} onChange={e => save({ quietEnd: e.currentTarget.value })} data-quiet-end /></label>
              <span className="basis-full text-faint">Times are in {s.tz.replace(/_/g, ' ')}. Updates wait until quiet hours end, then go out up to 5 in a message{st?.quietNow ? ' (quiet now)' : ''}. At most one message every {Math.round(s.minGapSec / 60)} min per channel, {s.maxPerHour} an hour.</span>
              <button className="btn btn-sm" onClick={test} disabled={busy || !s.channels.done} data-notify-test>{busy ? <Loader2 size={12} className="spin" /> : <Send size={12} />} Send a test now</button>
            </div>
            {msg && <div className={`text-caption ${msg.ok ? 'text-ok' : 'text-bad'}`} role="status">{msg.text}</div>}
            {!!st?.sent?.length && (
              <div className="text-caption text-dim space-y-0.5" data-notify-log>
                <div className="ui-caps">Latest</div>
                {st.sent.slice(0, 5).map((x, i) => <div key={i} className={x.ok ? '' : 'text-bad'}>{new Date(x.at).toLocaleString()}: {x.text}{x.ok ? (x.mediaError ? ' (sent without its picture)' : '') : ' (did not arrive)'}</div>)}
              </div>
            )}
            {!!tooOld.length && <div className="text-caption text-faint" data-notify-dropped>{tooOld.length === 1 ? '1 update was' : `${tooOld.length} updates were`} dropped after waiting more than 24 hours. Latest: {tooOld[0].line}</div>}
            {!!st?.pending?.length && <div className="text-caption text-faint">{st.pending.length} waiting to go out.</div>}
          </>
        )}
      </div>
  )
  return bare ? body : <Card>{body}</Card>
}
