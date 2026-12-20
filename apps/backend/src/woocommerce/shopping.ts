import { z } from 'zod';
import { wooCurrency, wooId, wooOrigin, wooShoppingFilter, type WooShoppingFilter } from '@blue-lines/shared';
import type { InputMessage } from '../chat/openai.js';
import { publicCatalog, publicVariations } from './catalog.js';
import { wooClient } from './client.js';

const translated: readonly [RegExp, string][] = [
    [/خوشبو|پرفیوم|\bkhushb[uoo]+\b/gu, 'perfume'],
    [/نمک|\bnamak\b/gu, 'salt'],
    [/گلابی|\bgulabi\b/gu, 'pink'],
    [/عود/gu, 'oud'],
    [/گرمی|\bgarmi\b/gu, 'summer'],
    [/دفتر|\bdaftar\b/gu, 'office'],
    [/لیمپ/gu, 'lamp'],
    [/تھوک|\bthok\b/gu, 'wholesale'],
];
const filler = /\b(?:a|an|and|for|in|the|my|me|i|want|need|show|find|buy|looking|search|some|suggest|recommend|please|compare|mujhe|mujhay|chahiye|chahye|ke|liye|kay|ki|koi|ka|tak|se|kam|wala|wali|budget|wholesale)\b/gu;
const intent = /\b(?:compare|price|stock|perfume|fragrance|salt|oud|sku|products?|wholesale|budget|khushboo|namak)\b|خوشبو|پرفیوم|نمک|خرید|قیمت/iu;
const hasOrder = /^(?:\/order\b|track (?:my )?order\b)|\b(?:where is|status of) (?:my )?order\b|\b(?:my )?order\s+#?[a-z0-9-]*\d|\border\b.{0,24}\b(?:status|kahan|track)\b/i;
const hasCart = /^\/(?:cart|checkout)$/i;
const budget = /(?:under|below|up to|maximum|less than|within|budget(?: of)?|سے کم)\s*(?:(pkr|usd|eur|gbp|rs\.?|\$|€|£)\s*)?(\d{1,3}(?:,\d{3})+|\d{1,15})(?:\.(\d{1,8}))?\s*(pkr|usd|eur|gbp|rs\.?|روپے)?|(?:(pkr|usd|eur|gbp|rs\.?|\$|€|£)\s*)?(\d{1,3}(?:,\d{3})+|\d{1,15})(?:\.(\d{1,8}))?\s*(pkr|usd|eur|gbp|rs\.?|روپے)?\s*(?:tak|se kam|سے کم|تک)\b/iu;

function normalizeDigits(input: string) {
    return input.replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) & 15));
}

export function shoppingQuery(message: string, prior: readonly InputMessage[]) {
    const text = normalizeDigits(message).normalize('NFKC').trim();
    if (hasOrder.test(text)) return { action: 'order' } as const;
    if (hasCart.test(text)) return { action: text.toLowerCase() === '/cart' ? 'cart' : 'checkout' } as const;
    if (!/^\/shop(?:\s|$)/i.test(text) && !intent.test(text) && !budget.test(text)) return;
    if (/@|(?:\+?\d[() .-]*){10,}/.test(text)) return;
    if (!/^\//.test(text) && /\b(policy|shipping|delivery|return|refund|support|tracking|human|contact|quotation|quote|order)\b/i.test(text)) return;
    let query = text.replace(/^\/shop\s*/i, '').toLowerCase().slice(0, 300);
    const matchedBudget = budget.exec(query);
    const groups = matchedBudget?.[2] ? matchedBudget.slice(1, 5) : matchedBudget?.slice(5, 9);
    const [, value, decimal] = groups ?? [];
    const unit = (groups?.[0] ?? groups?.[3] ?? '').toLowerCase();
    const currency = ({ 'rs': 'PKR', 'rs.': 'PKR', 'روپے': 'PKR', '$': 'USD', '€': 'EUR', '£': 'GBP' } as Record<string,string>)[unit]
        ?? (unit ? unit.toUpperCase() : undefined);
    if (matchedBudget) query = query.replace(matchedBudget[0], ' ');
    else if (/(?:under|below|up to|budget|se kam|تک)\b/i.test(query)) return { action: 'clarify' } as const;
    const compare = /^(?:compare|muqabla)\s+([a-z\d._-]+(?:\s*(?:,|\band\b|\bvs\.?|\baur\b)\s*[a-z\d._-]+){1,2})$/i.exec(query.trim());
    const related = /^(?:related|alternatives|goes with|cross-sell|upsell)\s+(?:sku\s+)?([a-z\d._-]{1,100})$/i.exec(query.trim());
    const skuList = compare?.[1]?.split(/\s*(?:,|\band\b|\bvs\.?|\baur\b)\s*/i);
    const facet = /^(category|attribute):\s*(.{1,100})$/i.exec(query.trim());
    if (skuList || related || facet) query = '';
    const sku = /^(?:sku\s*[:#]?\s*)([a-z\d._-]{1,100})$/i.exec(query.trim());
    if (!sku) {
        for (const [pattern, replacement] of translated) query = query.replace(pattern, replacement);
        query = query.replace(filler, ' ').replace(/(?:چاہیے|کے لیے|مجھے|اور|دکھائیں)/gu, ' ');
        query = query.replace(/[^\p{L}\p{M}\p{N}.\s-]/gu, ' ').trim().replace(/\s+/g, ' ');
    }
    if (!query && matchedBudget) {
        const previous = [...prior].reverse().find(row => row.role === 'user');
        if (previous) {
            const old = shoppingQuery(previous.content, []);
            if (old?.action === 'search') query = old.filters.q;
        }
    }
    const filters = wooShoppingFilter.safeParse({ q: sku?.[1] ?? query.slice(0, 160), currency, skuList,
        relatedSku: related?.[1], ...(facet ? { [facet[1]]: facet[2] } : {}),
        ...(value ? { maxPrice: value.replaceAll(',', '') + (decimal ? '.' + decimal : '') } : {}) });
    return filters.success ? { action: 'search', filters: filters.data } as const : { action: 'clarify' } as const;
}

// Compare exact scaled integers. A variable product's entire displayed range
// must fit the requested budget unless the shopper selects an individual option.
export function withinBudget(value: string | null, cap: string | undefined) {
    if (!cap) return true;
    if (!value) return false;
    const scaled = (raw: string) => {
        const [whole, fraction = ''] = raw.split('.');
        return BigInt(whole + fraction.padEnd(8, '0'));
    };
    return scaled(value) <= scaled(cap);
}

const scopeResult = z.object({ origin: wooOrigin, currency: wooCurrency, cards: z.boolean(), inStockOnly: z.boolean(), cart: z.boolean(),
    orderTracking: z.boolean(), semanticAvailable: z.boolean(), ids: z.array(wooId).max(6) });
const messages = {
    en: {
        results: 'Here are matching products. Check the product page for options and final pricing.',
        empty: 'I couldn’t find a public product matching those filters. Try a product name or SKU.',
        offline: 'The store could not confirm current prices or availability. Please try again or contact the store.',
        currency: 'Please state your budget in the store currency',
        budget: 'What is your maximum budget? Include the amount and currency.',
        handoff: 'Continue on the store’s website to use your existing account or cart.',
    },
    ur: {
        results: 'یہ مصنوعات آپ کی تلاش سے ملتی ہیں۔ اختیارات اور حتمی قیمت کے لیے پروڈکٹ کا صفحہ ملاحظہ کریں۔',
        empty: 'کوئی ملتی جلتی دستیاب پروڈکٹ نہیں ملی۔ نام یا SKU سے تلاش کریں۔',
        offline: 'اسٹور موجودہ قیمت یا دستیابی کی تصدیق نہیں کر سکا۔ دوبارہ کوشش کریں یا اسٹور سے رابطہ کریں۔',
        currency: 'براہ کرم اسٹور کی کرنسی میں اپنا بجٹ بتائیں',
        budget: 'آپ کا زیادہ سے زیادہ بجٹ کیا ہے؟ رقم اور کرنسی بتائیں۔',
        handoff: 'اپنا اکاؤنٹ یا کارٹ استعمال کرنے کے لیے اسٹور کی ویب سائٹ دیکھیں۔',
    },
    'ur-Latn': {
        results: 'Yeh products aap ki talash se milte hain. Options aur final qeemat product page par dekhein.',
        empty: 'Koi matching public product nahin mila. Product name ya SKU se talash karein.',
        offline: 'Store abhi qeemat aur stock verify nahin kar saka. Dobara koshish karein ya store se rabta karein.',
        currency: 'Apna budget store ki currency mein batayein',
        budget: 'Aap ka maximum budget kya hai? Raqam aur currency batayein.',
        handoff: 'Apna account ya cart istemal karne ke liye store ki website kholein.',
    },
};
type ShoppingOptions = { cart: boolean; order: boolean };
export async function shopTurn(message: string, history: readonly InputMessage[], language: keyof typeof messages | undefined,
    resolve: (filters: WooShoppingFilter & { vector?: string }) => Promise<unknown>, options: ShoppingOptions, signal: AbortSignal,
    embedQuery?: (query: string) => Promise<number[]>) {
    const request = shoppingQuery(message, history);
    if (!request) return;
    const text = messages[language ?? 'en'];
    const result = await resolve(request.action === 'search' ? request.filters : { q: '', page: 1 });
    if (result === null) return;
    let scope = scopeResult.parse(result);
    if (request.action === 'order' || request.action === 'cart' || request.action === 'checkout') {
        if (!(request.action === 'order' ? scope.orderTracking && options.order : scope.cart && options.cart)) {
            return { answer: text.handoff };
        }
        return { answer: text.handoff, commerce: { action: request.action } };
    }
    if (request.action === 'clarify') return { answer: text.budget };
    if (request.action !== 'search') return;
    if (request.filters.currency && request.filters.currency !== scope.currency) {
        return { answer: text.currency + ' (' + scope.currency + ').' };
    }
    try {
        if (!scope.ids.length && scope.semanticAvailable && embedQuery && /^\/shop\s/i.test(message) &&
            !request.filters.maxPrice && !request.filters.currency && !request.filters.skuList && !request.filters.relatedSku &&
            !request.filters.category && !request.filters.attribute && request.filters.q.includes(' ') && !/\b(?:sku|order|checkout|email|tracking)\b/i.test(message)) {
            const vector = await embedQuery(request.filters.q).catch(() => undefined);
            if (vector) {
                const ranked = await resolve({ ...request.filters, vector: JSON.stringify(vector) });
                if (ranked === null) return;
                scope = scopeResult.parse(ranked);
            }
        }
        const client = wooClient(scope.origin);
        const verified = await publicCatalog(client, scope.origin, scope.ids, signal);
        const products = scope.ids.flatMap(id => {
            const entry = verified.get(id)?.card;
            return entry && entry.currency === scope.currency && (!scope.inStockOnly || entry.available) && withinBudget(entry.maxPrice, request.filters.maxPrice) ? [entry] : [];
        }).slice(0, 3);
        const cards = scope.cards ? await Promise.all(products.map(async product => {
            const choices = product.type === 'variable' && scope.cart && options.cart
                ? await publicVariations(client, scope.origin, verified.get(product.id)!.product, signal).catch(() => []) : [];
            return { ...product, choices: choices.filter(v => withinBudget(v.price, request.filters.maxPrice)) };
        })) : undefined;
        const links = !scope.cards ? products.map(p => {
            const title = p.title.replace(/[[\]`*<>]/g, '');
            const url = p.url.replaceAll('(', '%28').replaceAll(')', '%29');
            return '- [' + title + '](' + url + ')' + (p.price ? ' · ' + p.currency + ' ' + p.price : '');
        }).join('\n') : '';
        return { searched: true, answer: products.length ? text.results + (links ? '\n' + links : '') : text.empty, products: cards,
            commerce: scope.cart && options.cart ? { action: 'products' } : undefined };
    } catch {
        return { searched: true, answer: text.offline };
    }
}

export async function authorizeCart(id: number, variation: number | undefined, resolve: () => Promise<unknown>, signal: AbortSignal) {
    const scope = scopeResult.nullable().parse(await resolve());
    if (!scope?.cart || !scope.ids.includes(id)) return false;
    const client = wooClient(scope.origin);
    try {
        const verified = (await publicCatalog(client, scope.origin, [id], signal)).get(id);
        if (!verified?.card.available) return false;
        if (variation === undefined) return verified.card.type === 'simple' && verified.card.purchasable;
        if (verified.card.type !== 'variable') return false;
        return (await publicVariations(client, scope.origin, verified.product, signal)).some(v => v.id === variation);
    } catch { return false; }
}
