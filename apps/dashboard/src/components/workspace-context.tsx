'use client';

import { createContext, useContext, useEffect, useState } from 'react';
import type { Organization, Website } from '@blue-lines/shared';
import { api } from '@/lib/api';
import { websiteScope } from '@/lib/dashboard-data';

export function useWorkspaceData() {
    const [organizations, setOrganizations] = useState<Organization[]>([]);
    const [organizationId, setOrganizationId] = useState('');
    const [websiteId, setWebsiteId] = useState('');
    const [organizationLoading, setOrganizationLoading] = useState(true);
    const [organizationError, setOrganizationError] = useState('');
    const [siteResult, setSiteResult] = useState<{ org: string; rows: Website[]; error: string }>();
    const [orgRevision, setOrgRevision] = useState(0);
    const [siteRevision, setSiteRevision] = useState(0);

    useEffect(() => {
        const controller = new AbortController();
        api<Organization[]>('/organizations', { signal: controller.signal }).then(rows => {
            if (controller.signal.aborted) return;
            setOrganizations(rows);
            setOrganizationId(id => rows.some(row => row.id === id) ? id : rows[0]?.id ?? '');
            setOrganizationError('');
        }).catch((error: Error) => {
            if (!controller.signal.aborted) setOrganizationError(error.message);
        }).finally(() => {
            if (!controller.signal.aborted) setOrganizationLoading(false);
        });
        return () => controller.abort();
    }, [orgRevision]);

    useEffect(() => {
        if (!organizationId) return;
        const controller = new AbortController();
        api<Website[]>(`/organizations/${organizationId}/websites`, { signal: controller.signal }).then(rows => {
            if (!controller.signal.aborted) setSiteResult({ org: organizationId, rows, error: '' });
        }).catch((error: Error) => {
            if (!controller.signal.aborted) setSiteResult({ org: organizationId, rows: [], error: error.message });
        });
        return () => controller.abort();
    }, [organizationId, siteRevision]);

    const currentSites = siteResult?.org === organizationId ? siteResult : undefined;
    const { rows: websites, website } = websiteScope(currentSites?.rows ?? [], organizationId, websiteId);
    return {
        organizations, organizationId, organizationLoading, organizationError, websites,
        websiteLoading: Boolean(organizationId && !currentSites),
        websiteError: currentSites?.error ?? '',
        organization: organizations.find(row => row.id === organizationId),
        website,
        chooseOrganization(id: string) {
            if (id === organizationId || !organizations.some(row => row.id === id)) return;
            setSiteResult(undefined);
            setWebsiteId('');
            setOrganizationId(id);
        },
        chooseWebsite(id: string) { setWebsiteId(websites.some(row => row.id === id) ? id : ''); },
        reloadOrganizations() {
            setOrganizationLoading(true);
            setOrgRevision(v => v + 1);
        },
        reloadWebsites() {
            setSiteResult(undefined);
            setSiteRevision(v => v + 1);
        },
    };
}

const WorkspaceContext = createContext<ReturnType<typeof useWorkspaceData> | null>(null);

export function WorkspaceProvider({ children }: { children: React.ReactNode }) {
    const value = useWorkspaceData();
    return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace() {
    const context = useContext(WorkspaceContext);
    if (!context) throw new Error('Workspace provider is required');
    return context;
}
