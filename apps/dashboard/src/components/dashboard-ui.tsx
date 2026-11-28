import { AlertCircle, type LucideIcon } from 'lucide-react';
import { Button } from './ui/button';

export const panel = 'rounded-2xl border border-border bg-card shadow-[0_1px_3px_#14264b0a]';

export function PageHeading({ title, description, action }: { title: string; description: string; action?: React.ReactNode }) {
    return <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
        <div><h1 className="text-3xl font-semibold tracking-tight">{title}</h1><p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">{description}</p></div>
        {action}
    </div>;
}

export function Empty({ icon: Icon, title, description, action }: { icon: LucideIcon; title: string; description: string; action?: React.ReactNode }) {
    return <div className="grid min-h-52 place-items-center px-5 py-10 text-center">
        <div><span className="mx-auto mb-4 grid size-11 place-items-center rounded-xl bg-primary/10 text-primary"><Icon size={21} aria-hidden="true"/></span>
            <h2 className="font-semibold">{title}</h2><p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-muted-foreground">{description}</p>
            {action && <div className="mt-5">{action}</div>}
        </div>
    </div>;
}

export function LoadError({ message, retry }: { message: string; retry?: () => void }) {
    return <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-red-300 bg-red-50 p-4 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200">
        <AlertCircle size={18} aria-hidden="true"/><span className="flex-1">{message}</span>
        {retry && <Button type="button" variant="outline" className="text-foreground" onClick={retry}>Retry</Button>}
    </div>;
}

export function Skeleton({ label = 'Loading workspace' }: { label?: string }) {
    return <div role="status" aria-label={label} className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 3 }, (_, i) => <div key={i} aria-hidden="true" className={`${panel} min-h-32 space-y-4 p-5 motion-safe:animate-pulse`}><div className="h-6 w-10 rounded bg-muted"/><div className="h-4 w-3/4 rounded bg-muted"/><div className="h-3 w-1/2 rounded bg-muted"/></div>)}
    </div>;
}
