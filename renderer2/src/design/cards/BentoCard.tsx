// Bento card: glass surface, 22px radius, hairline border, top highlight. `glow` = the one hero card.
import React from 'react'
import { ArrowUpRight, Info } from 'lucide-react'
import { cn } from '../ui/cn'
import { Tooltip } from '../ui/tooltip'

export function BentoCard({ title, icon, action, source, glow, className, bodyClassName, children, as: Tag = 'section', ...rest }: {
  title?: React.ReactNode
  icon?: React.ReactNode
  /** Top-right control, usually <ViewAll />. */
  action?: React.ReactNode
  /** "Where this came from", shown on the info button. */
  source?: string
  glow?: boolean
  className?: string
  bodyClassName?: string
  children?: React.ReactNode
  as?: 'section' | 'div' | 'article'
} & Omit<React.HTMLAttributes<HTMLElement>, 'title'>) {
  return (
    <Tag className={cn('bento', glow && 'bento-glow', className)} {...rest}>
      {(title || action || source) && (
        <header className="flex min-h-6 items-center gap-2 px-4 pt-3">
          {icon && <span className="icon-chip" aria-hidden="true">{icon}</span>}
          {title && <h2 className="min-w-0 flex-1 truncate text-body font-semibold text-ink">{title}</h2>}
          {!title && <span className="flex-1" />}
          {source && <SourceInfo text={source} />}
          {action}
        </header>
      )}
      <div className={cn('px-4 pb-3 pt-2', bodyClassName)}>{children}</div>
    </Tag>
  )
}

export function ViewAll({ onClick, label = 'View all' }: { onClick: () => void; label?: string }) {
  return (
    <button type="button" className="view-all" onClick={onClick}>
      {label}<ArrowUpRight size={14} aria-hidden="true" />
    </button>
  )
}

export function SourceInfo({ text }: { text: string }) {
  return (
    <Tooltip label={<span className="block max-w-[260px]">{text}</span>} side="top">
      <button type="button" className="btn btn-ghost btn-icon btn-sm text-faint" aria-label={`Where this came from: ${text}`}>
        <Info size={14} aria-hidden="true" />
      </button>
    </Tooltip>
  )
}
