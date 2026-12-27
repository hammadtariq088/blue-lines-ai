import { z } from 'zod';
import { wooCurrency, wooId, wooMoney } from '@blue-lines/shared';
import { decodeEntities } from '../knowledge/content.js';
import { WooError, type WooClient } from './client.js';

const priceDigits = z.string().regex(/^\d{1,16}$/);
const attributes = z.array(z.object({ name: z.string(), options: z.array(z.string()).optional(),
    option: z.string().optional() })).max(100).default([]);
const taxonomy = z.array(z.object({ name: z.string() })).max(150).default([]);
const prices = z.object({
    price: z.union([priceDigits, z.literal('')]), regular_price: z.union([priceDigits, z.literal('')]),
    sale_price: z.union([priceDigits, z.literal('')]), currency_code: wooCurrency, currency_minor_unit: z.number().int().min(0).max(8),
    price_range: z.object({ min_amount: priceDigits, max_amount: priceDigits }).nullable().optional(),
});
const images = z.array(z.object({ src: z.string() })).max(100).default([]);
const publicProduct = z.object({
    id: wooId, parent: z.number().int().nonnegative().optional(), type: z.string(), name: z.string(), permalink: z.string(), prices, images,
    is_password_protected: z.literal(false), is_in_stock: z.boolean(), is_purchasable: z.boolean(),
    is_on_backorder: z.boolean().optional(),
    attributes: z.array(z.object({ name: z.string(), taxonomy: z.string().nullable().optional(),
        has_variations: z.boolean(), terms: z.array(z.object({ name: z.string() })).max(150) })).max(100).default([]),
    variations: z.array(z.object({ id: wooId, attributes: z.array(z.object({
        name: z.string(), value: z.string().nullable(),
    })).max(30) })).max(500).default([]),
    description: z.string().default(''), short_description: z.string().default(''),
});
const restProduct = z.object({
    id: wooId, upsell_ids: z.array(wooId).max(100).default([]), cross_sell_ids: z.array(wooId).max(100).default([]),
    type: z.string(), status: z.string(), catalog_visibility: z.string(), sku: z.string().default(''),
    date_modified_gmt: z.string().nullable().optional(), categories: taxonomy, tags: taxonomy, attributes,
    stock_status: z.enum(['instock','outofstock','onbackorder']), weight: z.string().optional(),
    dimensions: z.object({ length: z.string(), width: z.string(), height: z.string() }).optional(),
});
const variation = z.object({
    id: wooId, status: z.string(), sku: z.string().default(''), attributes, stock_status: restProduct.shape.stock_status,
    price: wooMoney.or(z.literal('')), regular_price: wooMoney.or(z.literal('')), sale_price: wooMoney.or(z.literal('')),
    purchasable: z.boolean(),
});
const cardFields = 'id,type,name,permalink,prices,images,is_password_protected,is_in_stock,is_on_backorder,is_purchasable,description,short_description';
const catalogFields = 'id,type,status,catalog_visibility,sku,date_modified_gmt,categories,tags,attributes,stock_status,weight,dimensions,upsell_ids,cross_sell_ids';
const variationFields = 'id,status,sku,attributes,stock_status,price,regular_price,sale_price,purchasable';

function plain(value: string, max: number) {
    return decodeEntities(value.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, max);
}

export function storeLink(raw: string, origin: string) {
    if (raw.length>1200) return;
    try {
        const url = new URL(raw);
        if (url.origin === origin && !url.username && !url.password && !url.hash) return url.href;
    } catch { return; }
}

export function amount(minor: string, digits: number) {
    if (!minor) return null;
    const units = minor.padStart(digits + 1, '0');
    return digits ? units.slice(0, -digits) + '.' + units.slice(-digits) : units;
}

export function card(product: z.infer<typeof publicProduct>, origin: string) {
    const url = storeLink(product.permalink, origin);
    const title = plain(product.name, 120);
    if (!url || !title) return;
    const money = (value: string) => amount(value, product.prices.currency_minor_unit);
    const range = product.prices.price_range;
    return {
        id: product.id, title, url, type: product.type,
        image: product.images.map(image => storeLink(image.src, origin)).find(Boolean),
        currency: product.prices.currency_code, precision: product.prices.currency_minor_unit,
        price: money(range?.min_amount ?? product.prices.price),
        maxPrice: money(range?.max_amount ?? product.prices.price),
        regular: money(product.prices.regular_price), sale: money(product.prices.sale_price),
        attributes: product.attributes.slice(0, 5).map(a => plain(a.name, 60) + ': ' +
            a.terms.slice(0, 5).map(term => plain(term.name, 40)).join(', ')),
        available: product.is_in_stock, backorder: product.is_on_backorder === true, purchasable: product.is_purchasable,
    };
}

export async function publicCatalog(client: WooClient, origin: string, ids: number[], signal: AbortSignal) {
    if (!ids.length) return new Map<number, { card: NonNullable<ReturnType<typeof card>>; product: z.infer<typeof publicProduct> }>();
    const { body } = await client('catalog', { include: ids.join(','), per_page: String(ids.length),
        catalog_visibility: 'visible', return_price_range: 'true', _fields: cardFields }, signal);
    const rows = z.array(z.unknown()).max(ids.length).parse(body);
    const allowed = new Set(ids);
    const result = new Map<number, { card: NonNullable<ReturnType<typeof card>>; product: z.infer<typeof publicProduct> }>();
    for (const row of rows) {
        const parsed = publicProduct.safeParse(row);
        if (!parsed.success || !allowed.has(parsed.data.id)) continue;
        const normalized = card(parsed.data, origin);
        if (normalized) result.set(parsed.data.id, { card: normalized, product: parsed.data });
    }
    return result;
}

export async function publicVariations(client: WooClient, origin: string, product: z.infer<typeof publicProduct>, signal: AbortSignal) {
    const eligible = product.variations.filter(v => v.attributes.length && v.attributes.every(a => a.value && a.value.length <= 100))
        .slice(0, 12);
    if (!eligible.length) return [];
    const { body } = await client('catalog', { type: 'variation', parent: String(product.id),
        include: eligible.map(v => v.id).join(','), per_page: String(eligible.length), _fields: cardFields }, signal);
    const rows = z.array(z.unknown()).max(eligible.length).parse(body);
    return rows.flatMap(raw => {
        const match = publicProduct.safeParse(raw);
        if (!match.success || match.data.parent !== product.id || match.data.type !== 'variation' ||
            !match.data.is_in_stock || !match.data.is_purchasable ||
            match.data.prices.currency_code !== product.prices.currency_code) return [];
        const choice = eligible.find(v => v.id === match.data.id);
        if (!choice) return [];
        const attrs = choice.attributes.map(a => {
            const attribute = product.attributes.find(p => p.has_variations && p.name === a.name);
            return attribute && { attribute: attribute.taxonomy || attribute.name, value: a.value! };
        });
        if (attrs.some(a => !a)) return [];
        return [{ id: match.data.id, price: amount(match.data.prices.price, match.data.prices.currency_minor_unit),
            label: choice.attributes.map(a => plain(a.name + ': ' + a.value, 80)).join(', ').slice(0, 160), attrs }];
    });
}

export async function probeWoo(client: WooClient, signal: AbortSignal) {
    const store = await client('currencies', { _fields: 'code' }, signal);
    const currency = z.object({ code: wooCurrency }).safeParse(store.body);
    const products = await client('products', { per_page: '1', _fields: 'id' }, signal);
    const catalog = await client('catalog', { per_page: '1', catalog_visibility: 'visible', _fields: cardFields }, signal);
    const publicRows = z.array(z.unknown()).max(1).safeParse(catalog.body);
    if (!currency.success || !z.array(z.object({ id: wooId })).max(1).safeParse(products.body).success ||
        products.pages === undefined || !publicRows.success) {
        throw new WooError('Unexpected WooCommerce REST v3 or Store API response. Check API compatibility.');
    }
    // A configured password is allowed in the store but never imported.
    const first = publicRows.data[0];
    if (first && !publicProduct.extend({ is_password_protected: z.boolean() }).safeParse(first).success) {
        throw new WooError('Store API must supply currency, pricing and password visibility fields. Update WooCommerce.');
    }
    return { currency: currency.data.code, hasPublicProducts: publicProduct.safeParse(first).success };
}

export async function catalogPage(client: WooClient, job: { page: number; origin: string; modifiedAfter: string | null; currency: string },
    signal: AbortSignal) {
    const perPage = 20;
    const { body, pages } = await client('products', {
        per_page: String(perPage), page: String(job.page), _fields: catalogFields, orderby: 'id', order: 'asc',
        ...(job.modifiedAfter ? { modified_after: new Date(job.modifiedAfter).toISOString(), dates_are_gmt: 'true' } : {}),
    }, signal);
    const rest = z.array(restProduct).max(perPage).safeParse(body);
    if (!rest.success || pages === undefined || pages > 1000 || (job.page > 1 && job.page > pages) ||
        (pages > job.page && rest.data.length !== perPage)) {
        throw new WooError('Catalog pagination or product format is unsupported. Check the store and rerun a full sync.');
    }
    const publicIds = rest.data.filter(p => p.status === 'publish' && p.catalog_visibility === 'visible').map(p => p.id);
    const confirmed = await publicCatalog(client, job.origin, publicIds, signal);
    const parseProduct = async (p: z.infer<typeof restProduct>) => {
        const live = confirmed.get(p.id);
        if (!live) return { id: p.id };
        if (live.card.currency !== job.currency) throw new WooError('Store currency changed. Reconnect with the current read-only key.');
        const description = plain(live.product.description, 6000);
        const shortDescription = plain(live.product.short_description, 1000);
        const categories = p.categories.slice(0, 30).map(c => plain(c.name, 100));
        const tags = p.tags.slice(0, 30).map(t => plain(t.name, 100));
        const values = live.product.attributes.slice(0, 30).flatMap(a => a.terms.slice(0, 20).map(v => plain(v.name, 100)));
        let variations: Array<z.infer<typeof variation>> = [];
        if (p.type === 'variable') {
            const result = await client('variations', { per_page: '100', _fields: variationFields }, signal, p.id);
            const parsed = z.array(variation).max(100).safeParse(result.body);
            if (!parsed.success || result.pages === undefined || result.pages > 1) {
                throw new WooError('Variable product response is incompatible or exceeds 100 variations.');
            }
            const publicVariationIds = new Set(live.product.variations.map(v => v.id));
            variations = parsed.data.filter(v => v.status === 'publish' && publicVariationIds.has(v.id)).map(v => ({ ...v, sku: plain(v.sku, 100),
                attributes: v.attributes.slice(0, 30).map(a => ({ name: plain(a.name, 100), option: plain(a.option ?? '', 100) })) }));
        }
        const sku = plain(p.sku, 100);
        const attributes = [...new Set([...values, ...variations.flatMap(v => v.attributes.map(a => a.option ?? ''))])].slice(0, 150);
        return { id: p.id, vector: undefined as string | undefined, product: { ...live.card, description, shortDescription, sku, categories, tags, attributes, variations,
            relatedIds: [...new Set([...p.upsell_ids, ...p.cross_sell_ids])].slice(0, 24),
            type: p.type, stock: p.stock_status, modifiedAt: p.date_modified_gmt?.slice(0, 40), weight: p.weight?.slice(0, 40),
            dimensions: p.dimensions && Object.fromEntries(Object.entries(p.dimensions).map(([k, v]) => [k, v.slice(0, 40)])),
            embeddingText: [live.card.title, ...categories, ...tags, ...attributes, shortDescription, description].join(' ').slice(0, 1800),
            searchText: [sku, ...categories, ...tags, ...attributes, ...variations.map(v => v.sku), shortDescription, description].join(' ').slice(0, 10000),
        } };
    };
    // Cap upstream concurrency per store. A single oversized product stops the page.
    const rows = [];
    for (let i = 0; i < rest.data.length; i += 5) {
        rows.push(...await Promise.all(rest.data.slice(i, i + 5).map(parseProduct)));
    }
    return { rows, page: job.page, pages };
}
