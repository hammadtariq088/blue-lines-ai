import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { wooOrigin, wooSearch } from '@blue-lines/shared';
import { amount, catalogPage, probeWoo, publicCatalog, publicVariations, storeLink } from '../src/woocommerce/catalog.js';
import { wooClient } from '../src/woocommerce/client.js';
import * as storeClient from '../src/woocommerce/client.js';
import { authenticDelivery } from '../src/woocommerce/routes.js';
import { shoppingQuery, shopTurn, withinBudget } from '../src/woocommerce/shopping.js';

const origin = 'https://store.example.com';
const signal = new AbortController().signal;
const publicRow = { id: 42, type: 'simple', name: 'Pink salt', permalink: origin + '/product/salt/',
    prices: { currency_code: 'PKR', currency_minor_unit: 2, price: '280025', regular_price: '350000', sale_price: '280025' },
    images: [{ src: origin + '/wp-content/salt.jpg' }], is_password_protected: false as const, is_purchasable: true, is_in_stock: true };
const restRow = { id: 42, status: 'publish', catalog_visibility: 'visible', stock_status: 'instock', type: 'simple', sku: 'SALT-1' };

describe('WooCommerce transport and public boundaries', () => {
    it('rejects noncanonical origins and private DNS answers before connecting', async () => {
        for (const url of ['https://127.0.0.1', 'https://[::1]', origin + '/products', 'https://admin@store.example.com', 'http://store.example.com']) {
            expect(wooOrigin.safeParse(url).success).toBe(false);
        }
        expect(storeLink('https://elsewhere.example.com/product', origin)).toBeUndefined();
        const transport = vi.fn();
        const unsafe = wooClient(origin, undefined, async () => ['93.184.216.34','169.254.169.254'], transport);
        await expect(unsafe('products', {}, signal)).rejects.toThrow('public IPv4');
        expect(transport).not.toHaveBeenCalled();
    });

    it('pins the transport to the resolved address and omits credentials from public catalog requests', async () => {
        const transport = vi.fn(async () => ({ body: [] }));
        const client = wooClient(origin, { consumerKey: 'ck_' + 'a'.repeat(40), consumerSecret: 'cs_' + 'b'.repeat(40) },
            async () => ['93.184.216.34'], transport);
        await client('catalog', { include: '42' }, signal);
        expect(transport).toHaveBeenLastCalledWith(new URL(origin + '/wp-json/wc/store/v1/products?include=42'),
            '93.184.216.34', undefined, expect.any(AbortSignal));
        await client('products', {}, signal);
        expect(transport).toHaveBeenLastCalledWith(new URL(origin + '/wp-json/wc/v3/products'),
            '93.184.216.34', expect.stringMatching(/^Basic /), expect.any(AbortSignal));
    });

    it('checks currency, REST pagination and current public eligibility', async () => {
        const fixture = vi.fn(async route => route === 'currencies' ? { body: { code: 'PKR' } } :
            route === 'catalog' ? { body: [publicRow] } : { body: [restRow], pages: 1 });
        await expect(probeWoo(fixture, signal)).resolves.toEqual({ currency: 'PKR', hasPublicProducts: true });
        await expect(publicCatalog(async () => ({ body: [{ ...publicRow, is_password_protected: true }] }), origin, [42], signal))
            .resolves.toEqual(new Map());
        await expect(publicCatalog(async () => ({ body: [{ ...publicRow, id: 43 }] }), origin, [42], signal))
            .resolves.toEqual(new Map());
    });

    it('reconciles a checkpoint using public results and drops hidden or unpublished products', async () => {
        const after = '2026-12-18T00:00:00.000Z';
        const client = vi.fn(async route => route === 'products' ? { pages: 1, body: [
            restRow, { ...restRow, id: 43, catalog_visibility: 'hidden' }, { ...restRow, id: 44, status: 'private' },
        ] } : { body: [publicRow] });
        const result = await catalogPage(client, { page: 1, origin, currency: 'PKR', modifiedAfter: after }, signal);
        expect(result.rows).toMatchObject([{ id: 42, product: { price: '2800.25', regular: '3500.00', stock: 'instock' } },
            { id: 43 }, { id: 44 }]);
        expect(result.rows.slice(1).every(row => row.product === undefined)).toBe(true);
        expect(client).toHaveBeenCalledWith('products', expect.objectContaining({ modified_after: after, dates_are_gmt: 'true' }), signal);
        expect(client).toHaveBeenCalledWith('catalog', expect.objectContaining({ include: '42' }), signal);
    });

    it('requires published, available variations bound to the refreshed parent', async () => {
        const parent = { ...publicRow, type: 'variable', description: '', short_description: '',
            attributes: [{ name: 'Size', taxonomy: 'pa_size', has_variations: true, terms: [{ name: '50 ml' }] }],
            variations: [{ id: 51, attributes: [{ name: 'Size', value: '50-ml' }] }, { id: 52, attributes: [{ name: 'Size', value: null }] }] };
        const variant = { ...publicRow, id: 51, parent: 42, type: 'variation' };
        await expect(publicVariations(async () => ({ body: [variant] }), origin, parent, signal))
            .resolves.toEqual([{ id: 51, label: 'Size: 50-ml', price: '2800.25', attrs: [{ attribute: 'pa_size', value: '50-ml' }] }]);
        await expect(publicVariations(async () => ({ body: [{ ...variant, parent: 45 }] }), origin, parent, signal))
            .resolves.toEqual([]);
    });

    it('verifies the exact bounded webhook bytes with the per-store secret', () => {
        const body = Buffer.from('{"id":42,"status":"publish"}');
        const stamp = createHmac('sha256', 'fixture-secret').update(body).digest('base64');
        expect(authenticDelivery(body, stamp, 'fixture-secret')).toBe(true);
        expect(authenticDelivery(Buffer.from(body.toString() + '\n'), stamp, 'fixture-secret')).toBe(false);
        expect(authenticDelivery(body, stamp, 'other-store')).toBe(false);
        expect(authenticDelivery(body, stamp.slice(1), 'fixture-secret')).toBe(false);
    });
});

describe('Shopping intent and exact prices', () => {
    it('rechecks live stock and price and keeps only authorized cards on a bounded page', async () => {
        const row = { ...publicRow, prices: { ...publicRow.prices, currency_code: 'USD', price: '1999' } };
        const client = vi.spyOn(storeClient, 'wooClient').mockReturnValue(async () => ({ body: [
            row, { ...row, id: 43, is_in_stock: false }, { ...row, id: 44, prices: { ...row.prices, price: '2001' } },
        ] }));
        const resolve = vi.fn(async () => ({ origin, currency: 'USD', cards: true, cart: true, inStockOnly: true,
            orderTracking: false, semanticAvailable: false, ids: [42,43,44], hasMore: true }));
        try {
            const result = await shopTurn('Show me products under $20.', [], 'en', resolve, { cart: true, order: false }, signal);
            expect(resolve).toHaveBeenCalledWith(expect.objectContaining({ q: '', maxPrice: '20', page: 1 }));
            expect(result).toMatchObject({ nextPage: 2, commerce: { action: 'products' }, products: [
                { id: 42, price: '19.99', available: true, image: row.images[0].src, url: row.permalink },
            ] });
            expect(result?.products).toHaveLength(1);
        } finally { client.mockRestore(); }
    });
    it.each([
        ['What products do you sell?', { q: '', page: 1 }],
        ['List all the products.', { q: '', page: 1 }],
        ['Show me products under $20.', { q: '', maxPrice: '20', currency: 'USD' }],
        ['Show me smart plugs', { q: 'smart plugs' }],
        ['Show me HDMI cables', { q: 'hdmi cables' }],
        ['Show me SKU ABC-42', { q: 'abc-42', exactSku: true }],
        ['Show me products in the Electronics category', { q: '', category: 'electronics' }],
        ['List in stock products sorted by price low to high page 2', { q: '', stock: 'instock', sort: 'priceAsc', page: 2 }],
        ['آپ کے پاس کون سی مصنوعات ہیں؟', { q: '' }],
        ['۲۰ ڈالر سے کم مصنوعات دکھائیں', { q: '', maxPrice: '20', currency: 'USD' }],
        ['Mujhe sab products dikhao', { q: '' }],
        ['Products 20 USD se kam', { q: '', maxPrice: '20', currency: 'USD' }],
    ])('normalizes %s into catalog filters', (message, filters) => {
        expect(shoppingQuery(message, [])).toMatchObject({ action: 'search', filters });
    });
    it('keeps company and policy questions out of commerce', () => {
        for (const message of ['Tell me about ToolzStation', 'What is the return policy for smart plugs?',
            'Company ke bare mein batao', 'کمپنی کے بارے میں بتائیں', 'What do you do?']) {
            expect(shoppingQuery(message, [])).toBeUndefined();
        }
    });
    it('handles SKU, English, Urdu and Roman Urdu with no model request', () => {
        expect(shoppingQuery('/shop sku SALT-1', [])).toMatchObject({ filters: { q: 'salt-1' } });
        expect(shoppingQuery('Mujhe office ke liye perfume chahiye', [])).toMatchObject({ filters: { q: 'office perfume' } });
        expect(shoppingQuery('مجھے گلابی نمک چاہیے', [])).toMatchObject({ filters: { q: 'pink salt' } });
        expect(shoppingQuery('Long-lasting perfume under PKR 3,000.50', [])).toMatchObject({
            filters: { q: 'long-lasting perfume', maxPrice: '3000.50', currency: 'PKR' },
        });
        expect(shoppingQuery('50ml fragrance under my budget', [])).toEqual({ action: 'clarify' });
        expect(shoppingQuery('under 3000 PKR', [{ role: 'user', content: '/shop oud perfume' }])).toMatchObject({
            filters: { q: 'oud perfume', maxPrice: '3000' },
        });
        expect(wooSearch.safeParse({ q: 'salt', maxPrice: '2e3' }).success).toBe(false);
    });
    it('keeps scaled units and budget limits exact with no currency conversion', () => {
        expect(amount('1', 3)).toBe('0.001');
        expect(withinBudget('90071992547409.93', '90071992547409.92')).toBe(false);
        expect(withinBudget('3000.00', '3000')).toBe(true);
    });
    it('keeps store policies in the knowledge path and handles order queries without disclosure', async () => {
        const resolve = vi.fn(async () => ({ origin, currency: 'PKR', cards: true, version: 1, cart: false, inStockOnly: true,
            orderTracking: true, semanticAvailable: false, ids: [] }));
        const options = { cart: false, order: true };
        expect(await shopTurn('What is your return policy for perfume?', [], 'en', resolve, options, signal)).toBeUndefined();
        expect(resolve).not.toHaveBeenCalled();
        expect(await shopTurn('track my order ABC-123', [], 'en', resolve, options, signal)).toMatchObject({ commerce: { action: 'order' } });
        expect(JSON.stringify(resolve.mock.calls)).not.toContain('ABC-123');
    });
});
