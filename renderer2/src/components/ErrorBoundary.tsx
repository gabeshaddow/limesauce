// View-level error boundary (Phase 8). Wraps each routed view in App.tsx so a
// render crash in one view shows a compact inline fallback instead of a blank
// window. "Reload view" remounts the children; "Copy details" puts the error
// message and component stack on the clipboard for a bug report.
//
// ViewStatus is the shared loading / empty / locked / error block for views
// that fetch, so every view has the same four states with the same look.
import React from 'react'
import { AlertTriangle, Lock, Loader2, Inbox, RefreshCw, Copy, Bug } from 'lucide-react'
import { cc } from '../lib/api'
import { reportUrl } from '../lib/report'

type BoundaryProps = { name: string; children: React.ReactNode }
type BoundaryState = { error: Error | null; info: string; copied: boolean; generation: number }

export class ErrorBoundary extends React.Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { error: null, info: '', copied: false, generation: 0 }

  static getDerivedStateFromError(error: Error): Partial<BoundaryState> {
    return { error }
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    this.setState({ info: info.componentStack || '' })
    try { console.error('[view:' + this.props.name + ']', error, info.componentStack) } catch { /* console unavailable */ }
  }

  reload = () => {
    this.setState(s => ({ error: null, info: '', copied: false, generation: s.generation + 1 }))
  }

  copy = async () => {
    const e = this.state.error
    const text = `view: ${this.props.name}\nerror: ${e?.message || String(e)}\n\n${e?.stack || ''}\n\ncomponent stack:${this.state.info}`
    try {
      await navigator.clipboard.writeText(text)
      this.setState({ copied: true })
      setTimeout(() => this.setState({ copied: false }), 2000)
    } catch { /* clipboard blocked; the text is still visible on screen */ }
  }

  render() {
    const { error } = this.state
    if (error) {
      return (
        <div role="alert" className="m-6 rounded-xl border border-bad/40 bg-bad/5 p-4 text-body max-w-[720px]">
          <div className="flex items-center gap-2 font-semibold text-bad">
            <AlertTriangle size={14} /> {this.props.name} view failed to render
          </div>
          <pre className="mt-2 whitespace-pre-wrap break-words text-caption text-dim font-mono">{error.message || String(error)}</pre>
          <div className="mt-3 flex gap-2">
            <button className="btn btn-accent" onClick={this.reload}><RefreshCw size={12} /> Reload view</button>
            <button className="btn" onClick={this.copy}><Copy size={12} /> {this.state.copied ? 'Copied' : 'Copy details'}</button>
            <button className="btn" onClick={() => void cc().openExternal?.(reportUrl('', `${this.props.name}: ${error.message || String(error)}`))}><Bug size={12} /> Report a problem</button>
          </div>
        </div>
      )
    }
    // Views load lazily (App.tsx), so every boundary also waits for its chunk.
    return <React.Fragment key={this.state.generation}><React.Suspense fallback={<div className="p-4 text-body text-dim">Loading...</div>}>{this.props.children}</React.Suspense></React.Fragment>
  }
}

export type ViewStatusKind = 'loading' | 'empty' | 'locked' | 'error'

/** One compact block for the four fetch states. `message` is optional for
    loading/empty/locked and is the error text for `error`. */
export function ViewStatus({ kind, message, onRetry, className = '' }: { kind: ViewStatusKind; message?: string | null; onRetry?: () => void; className?: string }) {
  const base = 'flex items-center gap-2 rounded-lg border px-3 py-2 text-caption ' + className
  if (kind === 'loading') return <div className={base + ' border-line text-dim'} aria-busy="true"><Loader2 size={14} className="animate-spin" /> {message || 'Loading'}</div>
  if (kind === 'empty') return <div className={base + ' border-line text-faint'}><Inbox size={14} /> {message || 'Nothing here yet'}</div>
  if (kind === 'locked') return <div className={base + ' border-warn/40 text-warn'}><Lock size={14} /> {message || 'Locked: unlock LimeSauce to read the vault'}</div>
  return (
    <div role="alert" className={base + ' border-bad/40 text-bad'}>
      <AlertTriangle size={14} className="shrink-0" /> <span className="flex-1 break-words">{message || 'Something went wrong'}</span>
      {onRetry && <button className="btn btn-sm" onClick={onRetry}><RefreshCw size={12} /> Retry</button>}
    </div>
  )
}

/** True when a bridge reply is the security gate's lockedReply(). */
export function isLocked(r: unknown): boolean {
  return !!r && typeof r === 'object' && (r as any).locked === true
}

export default ErrorBoundary
