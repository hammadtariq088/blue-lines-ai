import { el, safeLink } from './format.js';

export function sameStore(raw, doc) {
    const url = safeLink(raw);
    return url && new URL(url).origin === doc.defaultView.location.origin ? url : undefined;
}

export function cartActions(script, authorize) {
    const doc = script.ownerDocument;
    const { blaiCartApi, blaiCartAdd, blaiWpNonce, blaiCart, blaiCheckout, blaiOrders } = script.dataset;
    const cart = sameStore(blaiCartApi, doc);
    const add = sameStore(blaiCartAdd, doc);
    const links = { cart: [blaiCart, 'View cart'], checkout: [blaiCheckout, 'Open checkout'], order: [blaiOrders, 'Open store account'] };
    let pending = false;
    return {
        supported: Boolean(cart && add && authorize),
        link(action) {
            const entry = links[action];
            const url = sameStore(entry?.[0], doc);
            if (!url) return;
            const node = el(doc, 'a', entry[1]);
            node.href = url;
            return node;
        },
        async add(id, quantity, choice) {
            if (!cart || !add || pending || !Number.isSafeInteger(id) || id < 1 ||
                !Number.isInteger(quantity) || quantity < 1 || quantity > 99) return false;
            pending = true;
            try {
                await authorize({ id, variation: choice?.id }, AbortSignal.timeout(14000));
                const options = { credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(12000) };
                const headers = new Headers(blaiWpNonce ? { 'X-WP-Nonce': blaiWpNonce } : {});
                const current = await fetch(cart, { ...options, headers });
                const nonce = current.headers.get('Nonce');
                if (!current.ok || !nonce) return false;
                headers.set('Nonce', nonce);
                headers.set('Content-Type', 'application/json');
                const result = await fetch(add, { ...options, method: 'POST', headers, body: JSON.stringify({ id: choice?.id ?? id, quantity, variation: choice?.attrs }) });
                if (!result.ok) return false;
                const updated = await result.json();
                return Array.isArray(updated.items) && updated.items.some(item => item.id === (choice?.id ?? id));
            } finally { pending = false; }
        },
    };
}
