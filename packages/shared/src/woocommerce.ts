import { z } from 'zod';

export const wooId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const wooCurrency = z.string().regex(/^[A-Z]{3}$/);
export const wooMoney = z.string().regex(/^\d{1,15}(?:\.\d{1,8})?$/);
export const wooCredentials = z.object({
    consumerKey: z.string().regex(/^ck_[a-f0-9]{40}$/i),
    consumerSecret: z.string().regex(/^cs_[a-f0-9]{40}$/i),
}).strict();
export const wooOrigin = z.url().max(300).refine(value => {
    const url = new URL(value);
    return value === url.origin && url.protocol === 'https:' && !url.port &&
        /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(url.hostname) && /[a-z]/.test(url.hostname.split('.').at(-1) ?? '') &&
        !/\.(local|internal|localhost|test|invalid|example|onion)$/.test(url.hostname);
}, 'Use an exact public HTTPS origin');
export const wooConnect = z.object({
    origin: wooOrigin, name: z.string().trim().min(2).max(120), credentials: wooCredentials,
}).strict();
export const wooSettings = z.object({
    intervalMinutes: z.union([z.literal(0), z.literal(60), z.literal(360), z.literal(1440)]),
    chatbotId: z.uuid().nullable(),
    excludedIds: z.array(wooId).max(100),
    inStockOnly: z.boolean(),
    cards: z.boolean(),
    cart: z.boolean(),
    orderTracking: z.boolean(),
}).strict();
export const wooSearch = z.object({
    q: z.string().trim().max(160).default(''),
    category: z.string().trim().max(100).optional(),
    attribute: z.string().trim().max(100).optional(),
    maxPrice: wooMoney.optional(), minPrice: wooMoney.optional(),
    currency: wooCurrency.optional(),
    stock: z.enum(['instock', 'outofstock', 'onbackorder']).optional(),
    page: z.coerce.number().int().min(1).max(500).default(1),
}).strict();
export type WooSettings = z.infer<typeof wooSettings>;
export type WooSearch = z.infer<typeof wooSearch>;

export const wooConsent = z.object({ enabled: z.boolean() }).strict();
export const wooInteraction = z.discriminatedUnion('kind', [
    z.object({ kind: z.enum(['display','checkout']), turn: z.uuid() }).strict(),
    z.object({ kind: z.enum(['click','add']), turn: z.uuid(), product: wooId }).strict(),
]);
export const wooAnalyticsQuery = z.object({
    website: z.uuid().optional(), bot: z.uuid().optional(), from: z.iso.date(), to: z.iso.date(),
}).strict();
export const wooCartIntent = z.object({ id: wooId, variation: wooId.optional() }).strict();

const skuText = z.string().regex(/^[A-Za-z0-9._-]{1,100}$/);
export const wooShoppingFilter = wooSearch.extend({
    sort: z.enum(['priceAsc','priceDesc','name']).optional(),
    exactSku: z.literal(true).optional(),
    skuList: z.array(skuText).min(2).max(3).optional(),
    relatedSku: skuText.optional(),
}).strict();
export type WooShoppingFilter = z.infer<typeof wooShoppingFilter>;
