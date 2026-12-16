import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const variants = cva('inline-flex items-center justify-center gap-2 rounded-lg text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-50 disabled:pointer-events-none', {
    variants: {
        variant: {
            default: 'bg-primary text-white hover:bg-primary/90',
            outline: 'border border-border bg-card hover:bg-muted',
            destructive: 'bg-red-600 text-white hover:bg-red-700',
            ghost: 'hover:bg-muted',
        },
        size: { default: 'h-10 px-4', sm: 'min-h-8 px-3' },
    },
    defaultVariants: { variant: 'default', size: 'default' },
});

export function Button({ className, variant, size, asChild = false, ...props }: React.ComponentProps<'button'> &
    VariantProps<typeof variants> & { asChild?: boolean }) {
    const Comp = asChild ? Slot : 'button';
    return <Comp className={cn(variants({ variant, size }), className)} {...props}/>;
}
