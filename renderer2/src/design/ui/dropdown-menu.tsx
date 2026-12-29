import * as React from 'react'
import { DropdownMenu as M } from 'radix-ui'
import { Check } from 'lucide-react'
import { cn } from './cn'

export const DropdownMenu = M.Root
export const DropdownMenuTrigger = M.Trigger
export const DropdownMenuGroup = M.Group
export const DropdownMenuRadioGroup = M.RadioGroup

export const DropdownMenuContent = React.forwardRef<HTMLDivElement, React.ComponentPropsWithoutRef<typeof M.Content> & { /** Draw the menu inside this element: a modal <dialog> covers everything outside it. */ container?: HTMLElement | null }>(
  ({ className, sideOffset = 6, align = 'end', container, ...props }, ref) => (
    <M.Portal container={container ?? undefined}>
      <M.Content ref={ref} sideOffset={sideOffset} align={align}
        className={cn('ui-pop glass-strong z-[80] min-w-[180px] rounded-[var(--radius-menu)] p-1 shadow-[var(--shadow-overlay)]', className)} {...props} />
    </M.Portal>
  ),
)

const itemCls = 'ui-item relative flex min-h-8 cursor-default select-none items-center gap-2 rounded-[var(--radius-sm)] px-2 text-body text-ink outline-none data-[disabled]:pointer-events-none data-[disabled]:text-faint'

export const DropdownMenuItem = React.forwardRef<HTMLDivElement, React.ComponentPropsWithoutRef<typeof M.Item>>(
  ({ className, ...props }, ref) => <M.Item ref={ref} className={cn(itemCls, className)} {...props} />,
)

export const DropdownMenuRadioItem = React.forwardRef<HTMLDivElement, React.ComponentPropsWithoutRef<typeof M.RadioItem>>(
  ({ className, children, ...props }, ref) => (
    <M.RadioItem ref={ref} className={cn(itemCls, 'pl-6', className)} {...props}>
      <M.ItemIndicator className="absolute left-2 text-accent"><Check size={14} aria-hidden="true" /></M.ItemIndicator>
      {children}
    </M.RadioItem>
  ),
)

export function DropdownMenuLabel({ className, ...props }: React.ComponentPropsWithoutRef<typeof M.Label>) {
  return <M.Label className={cn('ui-caps px-2 pb-1 pt-2', className)} {...props} />
}
export function DropdownMenuSeparator({ className, ...props }: React.ComponentPropsWithoutRef<typeof M.Separator>) {
  return <M.Separator className={cn('my-1 h-px bg-line', className)} {...props} />
}
