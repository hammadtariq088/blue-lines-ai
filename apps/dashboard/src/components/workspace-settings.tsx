'use client';

import Link from 'next/link';
import { useTheme } from 'next-themes';
import { Button } from './ui/button';
import { LoadError, PageHeading, Skeleton, panel } from './dashboard-ui';
import { useWorkspace } from './workspace-context';

export function WorkspaceSettings({ email }: { email: string }) {
    const { setTheme } = useTheme();
    const w = useWorkspace();
    return <>
        <PageHeading title="Settings" description="Review your account and the selected organization."/>
        <div className="grid items-start gap-5 lg:grid-cols-2">
            <section className={`${panel} p-6`}><h2 className="text-lg font-semibold">Account</h2>
                <dl className="mt-5"><dt className="text-sm text-muted-foreground">Signed-in email</dt><dd className="mt-1 break-all font-medium">{email}</dd></dl>
                <fieldset className="mt-6 border-t border-border pt-4"><legend className="pr-2 text-sm font-semibold">Appearance</legend>
                    <div className="flex flex-wrap gap-2">{(['light', 'dark', 'system'] as const).map(value => <Button key={value} variant="outline" className="capitalize" onClick={() => setTheme(value)}>{value}</Button>)}</div>
                </fieldset>
            </section>
            <section className={`${panel} p-6`}><h2 className="mb-5 text-lg font-semibold">Organization</h2>
                {w.organizationError ? <LoadError message={w.organizationError} retry={w.reloadOrganizations}/> : w.organizationLoading ? <Skeleton/> :
                    <><p className="break-words font-medium">{w.organization?.name ?? 'No organization selected'}</p>
                        <p className="mt-2 mb-4 text-sm text-muted-foreground">Organization membership and role changes are managed by your administrator.</p>
                        <Button asChild variant="outline"><Link href="/organizations">Manage organizations</Link></Button></>}
            </section>
        </div>
    </>;
}
