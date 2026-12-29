import * as React from 'react'
import { Popover as P } from 'radix-ui'
import { cn } from './cn'

export const Popover = P.Root
export const PopoverTrigger = P.Trigger
export const PopoverAnchor = P.Anchor
export const PopoverClose = P.Close

export const PopoverContent = React.forwardRef<HTMLDivElement, React.ComponentPropsWithoutRef<typeof P.Content>>(
  ({ className, align = 'end', sideOffset = 8, ...props }, ref) => (
    <P.Portal>
      <P.Content ref={ref} align={align} sideOffset={sideOffset}
        className={cn('ui-pop glass-strong z-[80] rounded-[var(--radius-menu)] p-3 shadow-[var(--shadow-overlay)] focus:outline-none', className)} {...props} />
    </P.Portal>
  ),
)
