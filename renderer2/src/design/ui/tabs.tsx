import * as React from 'react'
import { Tabs as T } from 'radix-ui'
import { cn } from './cn'

// Segmented sub-nav: the one level of navigation allowed under a rail tab.
export const Tabs = T.Root
export const TabsContent = T.Content

export function TabsList({ className, ...props }: React.ComponentPropsWithoutRef<typeof T.List>) {
  return <T.List className={cn('inline-flex items-center gap-1 rounded-full border border-line bg-surface p-1', className)} {...props} />
}
export const TabsTrigger = React.forwardRef<HTMLButtonElement, React.ComponentPropsWithoutRef<typeof T.Trigger>>(
  ({ className, ...props }, ref) => (
    <T.Trigger ref={ref} className={cn('ui-seg inline-flex min-h-7 items-center gap-2 rounded-full px-3 text-caption font-medium text-dim transition-colors hover:text-ink data-[state=active]:bg-elevated data-[state=active]:text-ink', className)} {...props} />
  ),
)
