import { z } from 'zod';

export const BUILDER_ASSET_BYTES = 24 * 1024;
export const pngAsset = z.string().regex(/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/).max(32_790).nullable();
const text = (max: number) => z.string().trim().max(max);
const color = z.string().regex(/^#[0-9a-f]{6}$/i, 'Use a six-digit hex color');
const https = z.url().max(600).refine(value => {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
}, 'Use an HTTPS URL');
export const language = z.enum(['en', 'ur', 'ur-Latn']);
export const personality = z.enum(['professional', 'friendly', 'concise', 'warm']);
export const domain = z.string().trim().max(253).toLowerCase().regex(
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/,
    'Enter an exact website hostname, without a scheme, port, or wildcard',
);

export const widgetSettings = z.object({
    name: text(120).min(2), description: text(500), avatar: pngAsset, logo: pngAsset,
    primary: color, header: color, background: color, assistantBubble: color, visitorBubble: color,
    welcome: text(500).min(1), suggestions: z.array(text(120).min(1)).max(5),
    placeholder: text(100).min(1), icon: z.enum(['message', 'sparkles', 'help']),
    position: z.enum(['left', 'right']), width: z.number().int().min(280).max(480),
    height: z.number().int().min(360).max(720), radius: z.number().int().min(0).max(32),
    theme: z.enum(['light', 'dark', 'system']), language, supportMessage: text(320),
    whatsapp: z.union([z.literal(''), z.string().regex(/^\+[1-9][0-9]{6,14}$/)]),
    email: z.union([z.literal(''), z.email().max(160)]),
    leads: z.object({ enabled: z.boolean(), name: z.boolean(), email: z.boolean(), consent: text(320) }).strict(),
    privacyUrl: z.union([z.literal(''), https]),
    showBranding: z.boolean(), domains: z.array(domain).max(12),
}).strict();

export const privateChatSettings = z.object({
    personality, instructions: text(3000),
    dailyTokens: z.number().int().min(1000).max(1_000_000),
    knowledgeDailyTokens: z.number().int().min(1000).max(10_000_000).optional(),
    catalogDailyTokens: z.number().int().min(1000).max(10_000_000).optional(),
    monthlyUsd: z.number().min(0.01).max(1_000_000).multipleOf(0.01).optional(),
    requestsPerMinute: z.number().int().min(1).max(10),
    knowledgeSourceIds: z.array(z.uuid()).max(50),
}).strict();

export const builderDraft = z.object({ widget: widgetSettings, ai: privateChatSettings }).strict();
export const builderSave = z.object({ draft: builderDraft, revision: z.number().int().nonnegative() }).strict();
export const builderPublish = builderDraft.superRefine(({ widget }, ctx) => {
    if (!widget.domains.length) ctx.addIssue({ code: 'custom', path: ['widget', 'domains'], message: 'Add at least one allowed domain' });
    if (widget.leads.enabled && (!widget.privacyUrl || !widget.leads.consent || (!widget.leads.name && !widget.leads.email))) {
        ctx.addIssue({ code: 'custom', path: ['widget', 'leads'], message: 'Lead capture requires a field, consent text, and a privacy policy' });
    }
});

export type BuilderDraft = z.infer<typeof builderDraft>;
export type WidgetSettings = z.infer<typeof widgetSettings>;

export function starterDraft(name = 'Website assistant', host = ''): BuilderDraft {
    const parsed = domain.safeParse(host);
    return {
        widget: {
            name, description: '', avatar: null, logo: null, primary: '#2459e0', header: '#183978',
            background: '#f5f7fb', assistantBubble: '#ffffff', visitorBubble: '#dbe7ff',
            welcome: 'Hello! How can I help you today?', suggestions: [], placeholder: 'Type your question…',
            icon: 'message', position: 'right', width: 390, height: 520, radius: 20,
            theme: 'light', language: 'en', supportMessage: 'Please contact our team for help.',
            whatsapp: '', email: '', leads: { enabled: false, name: true, email: true, consent: '' },
            privacyUrl: '', showBranding: true, domains: parsed.success ? [parsed.data] : [],
        },
        ai: { personality: 'professional', instructions: '', dailyTokens: 100000, requestsPerMinute: 3, knowledgeSourceIds: [] },
    };
}

export const chatbotTemplates = [
    { name: 'Blue Lines Art', description: 'Signage enquiries and quotation assistant',
        suggestions: ['How can I request a signage quote?', 'What should I include in an enquiry?'],
        instructions: 'Help visitors describe signage enquiries. Ask for relevant project requirements. Refer quote requests to the business team. Give no price or timeline unless an approved source provides it.' },
    { name: 'Blue Lines Tech', description: 'Software services and project enquiry assistant',
        suggestions: ['How do I discuss a software project?', 'What should I prepare for a project enquiry?'],
        instructions: 'Help visitors describe their software project and collect context for a human follow-up. Do not promise services, scope, pricing, or delivery dates without approved evidence.' },
    { name: 'Khoshbu', description: 'Perfume shopping and customer support assistant',
        suggestions: ['How can I ask about a fragrance?', 'How can I contact support?'],
        instructions: 'Ask about fragrance preferences and use approved information to help. Do not claim stock, price, order access, or store policies without evidence.' },
    { name: 'Comeraa', description: 'Himalayan salt products and shopping assistant',
        suggestions: ['How can I ask about a product?', 'How do I contact the team?'],
        instructions: 'Help with enquiries about Himalayan salt products using approved sources. Do not make health claims, promise availability, or claim order access.' },
] as const;
