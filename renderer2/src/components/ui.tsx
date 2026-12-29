import React from 'react'
import { AlertCircle, CheckCircle2, LoaderCircle } from 'lucide-react'

export function Card(props: {
  children: React.ReactNode
  className?: string
  delay?: number
}) {
  return (
    <div
      className={`card ${props.className || ''}`}
      style={props.delay ? { animationDelay: `${props.delay}ms` } : undefined}
    >
      {props.children}
    </div>
  )
}

export function CardHead(props: { icon: React.ReactNode; title: string; sub?: string; right?: React.ReactNode }) {
  return (
    <div className="card-head">
      <span className="card-head-icon" aria-hidden="true">
        {props.icon}
      </span>
      <div className="min-w-0 flex-1">
        <div className="card-head-title">{props.title}</div>
        {props.sub && <div className="card-head-sub">{props.sub}</div>}
      </div>
      {props.right}
    </div>
  )
}

export function StatusDot({ state, className }: { state: 'ok' | 'warn' | 'bad' | 'idle'; className?: string }) {
  const labels = { ok: 'Ready', warn: 'Needs attention', bad: 'Unavailable', idle: 'Idle' }
  return <span className={`status-dot ${className || ''}`} data-state={state} role="img" aria-label={labels[state]} />
}

export function agentState(status: string): 'ok' | 'warn' | 'bad' | 'idle' {
  if (status === 'online' || status === 'ready' || status === 'connected') return 'ok'
  if (status === 'no-creds' || status === 'unknown') return 'warn'
  return 'bad'
}

export function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="kbd">
      {children}
    </kbd>
  )
}

export function EmptyNote({ text }: { text: string }) {
  return <div className="ui-empty-note">{text}</div>
}

/** The one page frame every rail page uses: same scroll container, padding and widths. */
export function Page({ children, width, className }: { children: React.ReactNode; width?: 'narrow' | 'wide'; className?: string }) {
  return (
    <div className="page">
      <div className={`page-inner space-y-6 ${className || ''}`} data-width={width}>{children}</div>
    </div>
  )
}

/** The one page header: title, one line of purpose, optional meta and actions on the right. */
export function PageHeader({ title, sub, meta, actions, as = 'h1' }: {
  title: string
  sub?: React.ReactNode
  meta?: React.ReactNode
  actions?: React.ReactNode
  as?: 'h1' | 'h2'
}) {
  const H = as
  return (
    <header className="page-head">
      {/* The title keeps 280 px; when that does not fit beside the actions, they go under it. */}
      <div className="min-w-0 flex-[1_1_280px]">
        <div className="flex items-center gap-3 flex-wrap">
          <H className="page-title">{title}</H>
          {meta}
        </div>
        {sub && <p className="page-sub">{sub}</p>}
      </div>
      {actions && <div className="flex min-w-0 max-w-full items-center gap-2 flex-wrap">{actions}</div>}
    </header>
  )
}

/** A section inside a page that already has its title (Control's tabs): an h2 at section size, never a second page title. */
export function SectionHeader({ title, sub, actions }: { title: string; sub?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <header className="space-y-1">
      <div className="flex items-center gap-2 flex-wrap">
        <h2 className="section-title flex-1">{title}</h2>
        {actions && <div className="flex min-w-0 max-w-full items-center gap-2 flex-wrap">{actions}</div>}
      </div>
      {sub && <p className="text-caption text-dim max-w-3xl">{sub}</p>}
    </header>
  )
}

export type PillTone = 'ok' | 'warn' | 'bad' | 'info' | 'busy' | 'neutral'

/** Static status badge: a dot plus a word. Never use it as a button. */
export function Pill({ tone = 'neutral', children, title, className }: { tone?: PillTone; children: React.ReactNode; title?: string; className?: string }) {
  return <span className={`pill ${className || ''}`} data-tone={tone} title={title}>{children}</span>
}

/** Typed companion to the existing .btn vocabulary; no alternate button system. */
export const Button = React.forwardRef<HTMLButtonElement, React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'secondary' | 'primary' | 'ghost'
  size?: 'normal' | 'small'
  busy?: boolean
}>(function Button({ variant = 'secondary', size = 'normal', busy = false, disabled, type = 'button', className = '', children, ...props }, ref) {
  return <button {...props} ref={ref} type={type} disabled={disabled || busy} aria-busy={busy || undefined}
    className={`btn ${variant === 'primary' ? 'btn-accent' : variant === 'ghost' ? 'btn-ghost' : ''} ${size === 'small' ? 'btn-sm' : ''} ${className}`}>
    {busy && <LoaderCircle size={14} className="spin" aria-hidden="true" />}{children}
  </button>
})

export function Skeleton({ className = '' }: { className?: string }) {
  return <div className={`skeleton ui-skeleton ${className}`} aria-hidden="true" />
}

type StateProps = {
  icon?: React.ReactNode
  title: string
  body?: React.ReactNode
  action?: React.ReactNode
  className?: string
}

/** One state layout; supplied text must explain the real cause/next action.
    Empty states stay quiet; dynamic success/loading are polite, errors assertive. */
function StateMessage({ icon, title, body, action, className = '', kind, children }: StateProps & {
  kind: 'empty' | 'loading' | 'error' | 'success'
  children?: React.ReactNode
}) {
  return <div className={`ui-state ${className}`} data-kind={kind}>
    <div role={kind === 'error' ? 'alert' : kind === 'success' || kind === 'loading' ? 'status' : undefined} aria-atomic={kind !== 'empty' || undefined}>
      {icon && <div className="ui-state-icon" aria-hidden="true">{icon}</div>}
      <p className="ui-state-title">{title}</p>
      {body && <div className="ui-state-body">{body}</div>}
    </div>
    {children}
    {action && <div className="ui-state-actions">{action}</div>}
  </div>
}

/** No invented progress or ETA; caller owns the actual loading lifetime. */
export function LoadingState({ label, className }: { label: string; className?: string }) {
  return <StateMessage kind="loading" title={label} className={className}>
    <div className="ui-loading-shapes" aria-busy="true" aria-hidden="true"><Skeleton /><Skeleton /><Skeleton /></div>
  </StateMessage>
}

/** Retains the existing page-loading API for current callers. */
export function PageLoading({ title, label }: { title: string; label: string }) {
  return <Page><PageHeader title={title} /><LoadingState label={label} /></Page>
}

/** Existing export, consolidated into the shared state layout. */
export function EmptyState(props: StateProps) {
  return <StateMessage {...props} kind="empty" />
}

export function ErrorState(props: StateProps) {
  return <StateMessage icon={<AlertCircle size={20} />} {...props} kind="error" />
}

/** Render only after the operation actually succeeds; never infer from a click. */
export function SuccessState(props: StateProps) {
  return <StateMessage icon={<CheckCircle2 size={20} />} {...props} kind="success" />
}
