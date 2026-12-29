import * as React from 'react'
import { Dialog as D } from 'radix-ui'
import { X } from 'lucide-react'
import { cn } from './cn'

export const Dialog = D.Root
export const DialogTrigger = D.Trigger
export const DialogClose = D.Close

export const DialogContent = React.forwardRef<HTMLDivElement, React.ComponentPropsWithoutRef<typeof D.Content> & { hideClose?: boolean; overlayClassName?: string }>(
  ({ className, children, hideClose, overlayClassName, ...props }, ref) => (
    <D.Portal>
      <D.Overlay className={cn('ui-overlay fixed inset-0 z-[90] bg-black/55 backdrop-blur-sm', overlayClassName)} />
      <D.Content ref={ref} aria-modal="true" className={cn('ui-pop glass-strong fixed left-1/2 top-1/2 z-[91] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-[var(--radius-card)] p-6 shadow-[var(--shadow-dialog)] focus:outline-none', className)} {...props}>
        {children}
        {!hideClose && (
          <D.Close className="btn btn-ghost btn-icon absolute right-3 top-3" aria-label="Close">
            <X size={16} aria-hidden="true" />
          </D.Close>
        )}
      </D.Content>
    </D.Portal>
  ),
)

export function DialogTitle({ className, ...props }: React.ComponentPropsWithoutRef<typeof D.Title>) {
  return <D.Title className={cn('pr-10 text-heading font-semibold text-ink', className)} {...props} />
}
export function DialogDescription({ className, ...props }: React.ComponentPropsWithoutRef<typeof D.Description>) {
  return <D.Description className={cn('mt-1 text-body text-dim', className)} {...props} />
}
