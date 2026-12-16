import { z } from 'zod';

export const conversationStatuses = ['open', 'pending', 'resolved', 'closed'] as const;
export const leadStages = ['new', 'contacted', 'qualified', 'proposal_sent', 'negotiation', 'converted', 'lost'] as const;
export const leadPriorities = ['low', 'medium', 'high', 'urgent'] as const;
export const notificationTypes = ['new_lead', 'handover', 'customer_message', 'assignment', 'follow_up', 'knowledge_failure', 'usage_limit'] as const;

const field = (max: number) => z.string().trim().min(1).max(max);
const optional = (max: number) => field(max).optional();
const phone = field(40).regex(/^\+?[0-9][0-9 ().-]{5,38}$/);
export const leadFields = z.object({
    fullName: optional(120), email: z.email().max(254).optional(), phone: phone.optional(), whatsapp: phone.optional(),
    company: optional(120), website: z.url({ protocol: /^https?:$/ }).max(500).optional(), country: optional(100),
    service: optional(160), description: optional(1800), budget: optional(100),
    contactMethod: z.enum(['email', 'phone', 'whatsapp']).optional(), followUpTime: optional(120),
}).strict();
export const leadFieldNames = Object.keys(leadFields.shape) as (keyof z.infer<typeof leadFields>)[];
export const leadFieldLabels: Record<keyof z.infer<typeof leadFields>, string> = {
    fullName: 'Full name', email: 'Email', phone: 'Phone', whatsapp: 'WhatsApp number', company: 'Company name',
    website: 'Website', country: 'Country', service: 'Required service', description: 'Project description',
    budget: 'Estimated budget', contactMethod: 'Preferred contact method', followUpTime: 'Preferred follow-up time',
};
export const leadForm = z.object({
    enabled: z.boolean(), gradual: z.boolean(), disclosure: field(500),
    fields: z.array(z.object({ key: z.enum(leadFieldNames), label: field(80), required: z.boolean() }).strict()).max(12),
}).strict().refine(data => new Set(data.fields.map(f => f.key)).size === data.fields.length &&
    (!data.enabled || data.fields.length > 0), 'Select distinct fields for the form');
export const leadSubmission = z.object({ requestId: z.uuid(), revision: z.uuid(), consent: z.literal(true), fields: leadFields })
    .strict().refine(data => Object.keys(data.fields).length > 0, 'Provide at least one field');
const date = z.iso.datetime({ offset: true });
const tags = z.array(field(40)).max(12).refine(values => new Set(values).size === values.length);
const page = z.coerce.number().int().min(0).max(1000).default(0);
const range = { from: z.iso.date().optional(), to: z.iso.date().optional() };
const scope = { website: z.uuid().optional(), bot: z.uuid().optional() };
export const conversationsQuery = z.object({
    ...scope, ...range, page, search: optional(120), status: z.enum(conversationStatuses).optional(), agent: z.uuid().optional(),
    unread: z.enum(['true']).optional(), handling: z.enum(['ai', 'human', 'requested']).optional(),
    channel: z.enum(['customer', 'test']).default('customer'),
}).strict();
export const leadsQuery = z.object({
    ...scope, ...range, page, search: optional(120), stage: z.enum(leadStages).optional(), priority: z.enum(leadPriorities).optional(),
    agent: z.uuid().optional(),
}).strict();
export const analyticsQuery = z.object({ ...scope, from: z.iso.date(), to: z.iso.date() }).strict();
export const detailQuery = z.object({ ...scope, page }).strict();
export const empty = z.object({}).strict();
export const conversationAction = z.discriminatedUnion('action', [
    z.object({ action: z.enum(['takeover', 'return_ai', 'delete']) }).strict(),
    z.object({ action: z.literal('read'), upTo: z.uuid() }).strict(),
    z.object({ action: z.literal('status'), status: z.enum(conversationStatuses) }).strict(),
    z.object({ action: z.literal('assign'), agent: z.uuid().nullable() }).strict(),
    z.object({ action: z.literal('message'), message: field(4000), requestId: z.uuid() }).strict(),
    z.object({ action: z.literal('note'), note: field(2000) }).strict(),
    z.object({ action: z.literal('tags'), tags }).strict(),
]);
export const leadAction = z.discriminatedUnion('action', [
    z.object({ action: z.literal('stage'), stage: z.enum(leadStages) }).strict(),
    z.object({ action: z.literal('edit'), fields: leadFields, priority: z.enum(leadPriorities), tags, followUp: date.nullable() }).strict(),
    z.object({ action: z.literal('assign'), agent: z.uuid().nullable() }).strict(),
    z.object({ action: z.literal('note'), note: field(2000) }).strict(),
    z.object({ action: z.literal('delete') }).strict(),
]);
export const notificationAction = z.discriminatedUnion('action', [
    z.object({ action: z.literal('read'), id: z.uuid() }).strict(),
    z.object({ action: z.literal('read_all') }).strict(),
    z.object({ action: z.literal('preference'), kind: z.enum(notificationTypes), enabled: z.boolean() }).strict(),
]);
export const retentionAction = z.object({ resource: z.enum(['conversations', 'leads']), before: z.iso.date() }).strict();
export type LeadFields = z.infer<typeof leadFields>;
export type LeadForm = z.infer<typeof leadForm>;
export type ConversationAction = z.infer<typeof conversationAction>;
export type LeadAction = z.infer<typeof leadAction>;
