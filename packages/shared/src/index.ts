import { z } from 'zod';
export const organizationSchema = z.object({ name: z.string().trim().min(2).max(120) }).strict();
export const websiteSchema = z.object({ name: z.string().trim().min(2).max(120), url: z.url().max(2048).refine(v => ['http:', 'https:'].includes(new URL(v).protocol), 'Use an HTTP or HTTPS URL') }).strict();
export const websitePatchSchema = websiteSchema.partial().refine(v => Object.keys(v).length > 0, 'Provide a field to update');
export const idSchema = z.uuid();
export type MemberRole = 'organization_owner' | 'organization_admin' | 'support_agent';
export type Organization = {
    id: string;
    name: string;
    created_at: string;
};
export type Website = {
    id: string;
    organization_id: string;
    name: string;
    url: string;
    created_at: string;
};

export * from './chatbot-builder';
export * from './widget-contract';
export * from './ai-quota';
export * from './retrieval';
export * from './knowledge';
export * from './support';
export * from './woocommerce';
