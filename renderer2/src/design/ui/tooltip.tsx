import * as React from 'react'
import { Tooltip as T } from 'radix-ui'
import { cn } from './cn'

export const TooltipProvider = T.Provider

/** One-line hint. The trigger must already have an accessible name; the tip only repeats it visually. */
export function Tooltip({ label, side = 'right', children, className }: { label: React.ReactNode; side?: 'top' | 'right' | 'bottom' | 'left'; children: React.ReactElement; className?: string }) {
  return (
    <T.Root>
      <T.Trigger asChild>{children}</T.Trigger>
      <T.Portal>
        <T.Content side={side} sideOffset={8}
          className={cn('ui-pop z-[95] rounded-[var(--radius-sm)] border border-line bg-elevated px-2 py-1 text-caption text-ink shadow-[var(--shadow-sm)]', className)}>
          {label}
        </T.Content>
      </T.Portal>
    </T.Root>
  )
}
