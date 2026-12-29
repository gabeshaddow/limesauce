import * as React from 'react'
import { Slot } from 'radix-ui'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from './cn'

// Wraps the one button system in index.css (.btn / .btn-accent / .btn-ghost / .btn-sm)
// so components get typed variants without a second set of button styles.
export const buttonVariants = cva('btn', {
  variants: {
    variant: { secondary: '', primary: 'btn-accent', ghost: 'btn-ghost' },
    size: { md: '', sm: 'btn-sm', icon: 'btn-icon' },
  },
  defaultVariants: { variant: 'secondary', size: 'md' },
})

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean
  busy?: boolean
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild, busy, type, ...props }, ref) => {
    const Comp = asChild ? Slot.Root : 'button'
    return (
      <Comp ref={ref} type={asChild ? undefined : (type ?? 'button')} aria-busy={busy || undefined}
        className={cn(buttonVariants({ variant, size }), className)} {...props} />
    )
  },
)
