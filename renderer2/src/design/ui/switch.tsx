import * as React from 'react'
import { Switch as S } from 'radix-ui'
import { cn } from './cn'

export const Switch = React.forwardRef<HTMLButtonElement, React.ComponentPropsWithoutRef<typeof S.Root>>(
  ({ className, ...props }, ref) => (
    <S.Root ref={ref} className={cn('ui-switch relative before:absolute before:-inset-1 before:content-[\'\'] inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-[var(--control-border)] bg-elevated transition-colors data-[state=checked]:border-transparent data-[state=checked]:bg-[var(--action-fill)]', className)} {...props}>
      <S.Thumb className="block h-3.5 w-3.5 translate-x-[3px] rounded-full bg-dim transition-transform data-[state=checked]:translate-x-[18px] data-[state=checked]:bg-[var(--action-ink)]" />
    </S.Root>
  ),
)
